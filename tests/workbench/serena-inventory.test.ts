import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Approval } from '../../src/workbench/contracts.js';
import {
  inspectReadOnly,
  type SerenaHostProbeItem,
  type SerenaReadOnlyAccess,
} from '../../src/workbench/serena/inventory.js';
import {
  describeSerenaRuntimeGuidance,
  loadRuntimeLock,
  prepareRuntime,
  validateRuntimeLock,
} from '../../src/workbench/serena/runtime.js';
import type { GraphCommand, GraphPreview } from '../../src/workbench/tools/graphify.js';
import { planInstall, type InstallPreview } from '../../src/workbench/tools/install.js';
import { probeProject, type ProjectAccess } from '../../src/workbench/tools/project.js';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SECRET_CANARY = 'SERENA_SECRET_CANARY_DO_NOT_LEAK_19';
const tempRoots: string[] = [];
const lockedPaths: Array<{ path: string; mode: number }> = [];

afterEach(async () => {
  for (const item of lockedPaths.splice(0).reverse()) {
    await chmod(item.path, item.mode).catch(() => {});
  }
  for (const dir of tempRoots.splice(0)) {
    await rename(dir, join(homedir(), '.Trash', `${basename(dir)}-${randomUUID()}`)).catch(() => {});
  }
});

async function makeTempSandbox(prefix = 'bt-serena-'): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  tempRoots.push(dir);
  return dir;
}

interface TreeEntry {
  readonly path: string;
  readonly kind: 'dir' | 'file' | 'symlink' | 'unreadable';
  readonly mode: number;
  readonly digest?: string;
  readonly target?: string;
}

async function snapshotTree(root: string): Promise<TreeEntry[]> {
  const entries: TreeEntry[] = [];
  async function walk(current: string, rel: string): Promise<void> {
    const info = await lstat(current);
    const mode = info.mode & 0o777;
    if (info.isSymbolicLink()) {
      entries.push({ path: rel || '.', kind: 'symlink', mode, target: await readlink(current) });
      return;
    }
    if (info.isFile()) {
      try {
        const bytes = await readFile(current);
        entries.push({
          path: rel || '.',
          kind: 'file',
          mode,
          digest: createHash('sha256').update(bytes).digest('hex'),
        });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'EACCES' || code === 'EPERM') {
          entries.push({ path: rel || '.', kind: 'unreadable', mode });
        } else {
          throw err;
        }
      }
      return;
    }
    if (info.isDirectory()) {
      entries.push({ path: rel || '.', kind: 'dir', mode });
      let names: string[];
      try {
        names = (await readdir(current)).sort();
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'EACCES' || code === 'EPERM') {
          entries.push({ path: `${rel || '.'}/*`, kind: 'unreadable', mode });
          return;
        }
        throw err;
      }
      for (const name of names) {
        await walk(join(current, name), rel ? `${rel}/${name}` : name);
      }
    }
  }
  await walk(root, '');
  return entries.sort((a, b) => a.path.localeCompare(b.path));
}

async function makeProjectDir(parent: string, name: string): Promise<string> {
  const projectRoot = join(parent, name);
  await mkdir(join(projectRoot, '.git'), { recursive: true });
  return projectRoot;
}

async function writeRegistry(stateDir: string, content: unknown, mode = 0o600): Promise<string> {
  await mkdir(stateDir, { recursive: true });
  const file = join(stateDir, 'registry.json');
  const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
  await writeFile(file, text, { mode });
  await chmod(file, mode);
  return file;
}

async function writeExemptions(stateDir: string, roots: readonly string[], mode = 0o600): Promise<string> {
  await mkdir(stateDir, { recursive: true });
  const file = join(stateDir, 'exemptions.json');
  await writeFile(file, JSON.stringify({ schemaVersion: 1, roots }, null, 2), { mode });
  await chmod(file, mode);
  return file;
}

function fullProbes(root: string, port: number): Pick<SerenaReadOnlyAccess, 'probeProcess' | 'probeHosts' | 'probeSemantics'> {
  return {
    probeProcess: vi.fn(async (_project, queriedPort) => ({
      root,
      port: queriedPort,
      state: 'running' as const,
    })),
    probeHosts: vi.fn(async (_project, queriedPort): Promise<readonly SerenaHostProbeItem[]> => [
      { host: 'claude', root, state: 'connected', configuredPort: queriedPort },
      { host: 'codex', root, state: 'connected', configuredPort: queriedPort },
      { host: 'agy', root, state: 'connected', configuredPort: queriedPort },
    ]),
    probeSemantics: vi.fn(async (_project, queriedPort) => ({
      root,
      port: queriedPort,
      status: 'available' as const,
      matched: true,
    })),
  };
}

async function offlineVolume(): Promise<void> {
  const sandbox = await makeTempSandbox('bt-serena-rf4-');
  const stateDir = join(sandbox, 'state');

  // 1. 临时 ENOENT / 外置盘离线卷：保留原记录与停用意图，不注销、不清理、不写镜像
  const offlineRoot = join(sandbox, 'external-vol', 'proj-offline');
  const registryFile = await writeRegistry(stateDir, {
    schemaVersion: 1,
    services: [
      {
        root: offlineRoot,
        port: 39201,
        languages: ['typescript'],
        desiredState: 'stopped',
        serviceLabel: 'com.proxy-rs.serena.svc-offline',
        dataDir: join(stateDir, 'data-offline'),
      },
    ],
  });
  const beforeOffline = await snapshotTree(sandbox);
  const offlineFacts = await inspectReadOnly(offlineRoot, {
    selectedRoot: offlineRoot,
    projectId: 'proj-offline',
    stateDir,
    registryFile,
    volumeState: 'offline',
    probeProcess: async (_p, port) => ({ root: offlineRoot, port, state: 'stopped' }),
  });
  expect(offlineFacts.readOnly).toBe(true);
  expect(offlineFacts.mutations).toBe(0);
  expect(offlineFacts.overall).toBe('offline-volume');
  expect(offlineFacts.rootState).toBe('offline-or-missing');
  expect(offlineFacts.admission).toMatchObject({
    state: 'registered',
    port: 39201,
    desiredState: 'stopped',
    preservedRecord: true,
  });
  expect(await snapshotTree(sandbox)).toEqual(beforeOffline);

  // 2. 临时 ENOENT（未传 volumeState，目录本身暂时缺失）：同样归类离线/缺失并保留原登记，零清理
  const beforeEnoent = await snapshotTree(sandbox);
  const enoentFacts = await inspectReadOnly(offlineRoot, {
    selectedRoot: offlineRoot,
    projectId: 'proj-offline',
    stateDir,
    registryFile,
  });
  expect(enoentFacts.overall).toBe('offline-volume');
  expect(enoentFacts.rootState).toBe('offline-or-missing');
  expect(enoentFacts.admission.state).toBe('registered');
  expect(enoentFacts.admission.desiredState).toBe('stopped');
  expect(enoentFacts.admission.preservedRecord).toBe(true);
  expect(await snapshotTree(sandbox)).toEqual(beforeEnoent);

  // 3. 无权限（registry.json 无读权限 0o000）：零 chmod 修复、零删除重写，返回 permission-denied
  const permSandbox = await makeTempSandbox('bt-serena-perm-');
  const permProject = await makeProjectDir(permSandbox, 'proj-perm');
  const permState = join(permSandbox, 'state');
  const permReg = await writeRegistry(permState, {
    schemaVersion: 1,
    services: [
      {
        root: permProject,
        port: 39202,
        languages: ['typescript'],
        desiredState: 'running',
        dataDir: join(permState, 'data-perm'),
      },
    ],
  });
  const rawBeforeChmod = await readFile(permReg, 'utf8');
  await chmod(permReg, 0o000);
  lockedPaths.push({ path: permReg, mode: 0o600 });
  const beforePerm = await snapshotTree(permSandbox);
  const permFacts = await inspectReadOnly(permProject, {
    selectedRoot: permProject,
    projectId: 'proj-perm',
    stateDir: permState,
    registryFile: permReg,
  });
  expect(permFacts.overall).toBe('permission-denied');
  expect(permFacts.admission.state).toBe('permission-denied');
  expect(permFacts.admission.preservedRecord).toBe(true);
  expect(permFacts.mutations).toBe(0);
  expect(await snapshotTree(permSandbox)).toEqual(beforePerm);
  await chmod(permReg, 0o600);
  expect(await readFile(permReg, 'utf8')).toBe(rawBeforeChmod);

  // 3b. 项目根目录本身无权限（0o000）：仍只读保留登记记录与期望状态，零修复零注销
  await chmod(permProject, 0o000);
  lockedPaths.push({ path: permProject, mode: 0o755 });
  const beforeDirPerm = await snapshotTree(permSandbox);
  const dirPermFacts = await inspectReadOnly(permProject, {
    selectedRoot: permProject,
    projectId: 'proj-perm',
    stateDir: permState,
    registryFile: permReg,
  });
  expect(dirPermFacts.overall).toBe('permission-denied');
  expect(dirPermFacts.rootState).toBe('permission-denied');
  expect(dirPermFacts.admission.state).toBe('registered');
  expect(dirPermFacts.admission.port).toBe(39202);
  expect(dirPermFacts.admission.preservedRecord).toBe(true);
  expect(await snapshotTree(permSandbox)).toEqual(beforeDirPerm);
  await chmod(permProject, 0o755);

  // 4. 半登记（缺端口/缺语言，但保留停用意图）：零补齐、零清理删除
  const partialSandbox = await makeTempSandbox('bt-serena-partial-');
  const partialProject = await makeProjectDir(partialSandbox, 'proj-partial');
  const partialState = join(partialSandbox, 'state');
  const partialReg = await writeRegistry(partialState, {
    schemaVersion: 1,
    services: [
      {
        root: partialProject,
        languages: [],
        desiredState: 'stopped',
        status: 'partial',
      },
    ],
  });
  const beforePartial = await snapshotTree(partialSandbox);
  const partialFacts = await inspectReadOnly(partialProject, {
    selectedRoot: partialProject,
    projectId: 'proj-partial',
    stateDir: partialState,
    registryFile: partialReg,
  });
  expect(partialFacts.overall).toBe('degraded');
  expect(partialFacts.admission.state).toBe('partial');
  expect(partialFacts.admission.desiredState).toBe('stopped');
  expect(partialFacts.admission.preservedRecord).toBe(true);
  expect(await snapshotTree(partialSandbox)).toEqual(beforePartial);

  // 5. 重复端口：精准报告 duplicate-port，不改端口、不删条目
  const dupSandbox = await makeTempSandbox('bt-serena-dup-');
  const dupProjectA = await makeProjectDir(dupSandbox, 'proj-a');
  const dupProjectB = await makeProjectDir(dupSandbox, 'proj-b');
  const dupState = join(dupSandbox, 'state');
  const dupReg = await writeRegistry(dupState, {
    schemaVersion: 1,
    services: [
      { root: dupProjectA, port: 39205, languages: ['typescript'], desiredState: 'running', dataDir: join(dupState, 'a') },
      { root: dupProjectB, port: 39205, languages: ['go'], desiredState: 'stopped', dataDir: join(dupState, 'b') },
    ],
  });
  const beforeDup = await snapshotTree(dupSandbox);
  const dupFacts = await inspectReadOnly(dupProjectA, {
    selectedRoot: dupProjectA,
    projectId: 'proj-a',
    stateDir: dupState,
    registryFile: dupReg,
  });
  expect(dupFacts.overall).toBe('degraded');
  expect(dupFacts.admission.state).toBe('duplicate-port');
  expect(dupFacts.admission.duplicatePorts).toEqual([39205]);
  expect(dupFacts.admission.preservedRecord).toBe(true);
  expect(await snapshotTree(dupSandbox)).toEqual(beforeDup);

  // 6. 正常对照（含主动停用意图保留与全维度就绪两种）
  const okSandbox = await makeTempSandbox('bt-serena-ok-');
  const stoppedProj = await makeProjectDir(okSandbox, 'proj-stopped');
  const readyProj = await makeProjectDir(okSandbox, 'proj-ready');
  const okState = join(okSandbox, 'state');
  const okReg = await writeRegistry(okState, {
    schemaVersion: 1,
    services: [
      { root: stoppedProj, port: 39206, languages: ['typescript'], desiredState: 'stopped', dataDir: join(okState, 'stopped') },
      { root: readyProj, port: 39207, languages: ['typescript', 'go'], desiredState: 'running', dataDir: join(okState, 'ready') },
    ],
  });
  const beforeOk = await snapshotTree(okSandbox);

  const stoppedFacts = await inspectReadOnly(stoppedProj, {
    selectedRoot: stoppedProj,
    projectId: 'proj-stopped',
    stateDir: okState,
    registryFile: okReg,
    probeProcess: async (_p, port) => ({ root: stoppedProj, port, state: 'stopped' }),
  });
  expect(stoppedFacts.overall).toBe('stopped');
  expect(stoppedFacts.admission.desiredState).toBe('stopped');
  expect(stoppedFacts.process.state).toBe('stopped');

  const probes = fullProbes(readyProj, 39207);
  const readyFacts = await inspectReadOnly(readyProj, {
    selectedRoot: readyProj,
    projectId: 'proj-ready',
    stateDir: okState,
    registryFile: okReg,
    ...probes,
  });
  expect(readyFacts.overall).toBe('ready');
  expect(readyFacts.admission.state).toBe('registered');
  expect(readyFacts.process.state).toBe('running');
  expect(readyFacts.hostConnection.state).toBe('connected');
  expect(readyFacts.semantics.state).toBe('available');
  expect(await snapshotTree(okSandbox)).toEqual(beforeOk);
}

describe('Task 19: Serena 完全只读检查与无来源安全安装指引', () => {
  it('RF4 offlineVolume：离线卷、临时 ENOENT、无权限、半登记、重复端口及正常对照均读前读后零变更且保留原记录与停用意图', offlineVolume);

  it('严格区分准入、进程、宿主连接与语义四维度：不能靠一项推断全部，缺失/故障只报未知，跨根错配绝不放行且零私密泄露', async () => {
    const sandbox = await makeTempSandbox('bt-serena-layers-');
    const project = await makeProjectDir(sandbox, 'proj-layers');
    const other = await makeProjectDir(sandbox, 'proj-other');
    const stateDir = join(sandbox, 'state');
    const registryFile = await writeRegistry(stateDir, {
      schemaVersion: 1,
      services: [
        {
          root: project,
          port: 39210,
          languages: ['typescript'],
          desiredState: 'running',
          dataDir: join(stateDir, 'data-layers'),
          token: SECRET_CANARY,
          cookie: SECRET_CANARY,
        },
      ],
    });
    const before = await snapshotTree(sandbox);

    // 1. 仅登记、无外部探针 -> 进程/宿主/语义全部 unverified，overall 不得误报 ready
    const regOnly = await inspectReadOnly(project, {
      selectedRoot: project,
      projectId: 'proj-layers',
      stateDir,
      registryFile,
    });
    expect(regOnly.admission.state).toBe('registered');
    expect(regOnly.process.state).toBe('unverified');
    expect(regOnly.hostConnection.state).toBe('unverified');
    expect(regOnly.semantics.state).toBe('unverified');
    expect(regOnly.overall).toBe('unverified');
    expect(JSON.stringify(regOnly)).not.toContain(SECRET_CANARY);

    // 2. 进程运行但宿主配置指向错端口 -> hostConnection 降格为 mismatched，overall=degraded
    const portMismatch = await inspectReadOnly(project, {
      selectedRoot: project,
      projectId: 'proj-layers',
      stateDir,
      registryFile,
      probeProcess: async (_p, port) => ({ root: project, port, state: 'running' }),
      probeHosts: async () => [
        { host: 'claude', root: project, state: 'connected', configuredPort: 39999 },
      ],
      probeSemantics: async (_p, port) => ({ root: project, port, status: 'available', matched: true }),
    });
    expect(portMismatch.process.state).toBe('running');
    expect(portMismatch.hostConnection.state).toBe('mismatched');
    expect(portMismatch.semantics.state).toBe('available');
    expect(portMismatch.overall).toBe('degraded');

    // 3. 进程与宿主均通，但语义探针返回另一个项目根 -> semantics=root-mismatch，overall=degraded
    const semWrongRoot = await inspectReadOnly(project, {
      selectedRoot: project,
      projectId: 'proj-layers',
      stateDir,
      registryFile,
      probeProcess: async (_p, port) => ({ root: project, port, state: 'running' }),
      probeHosts: async (_p, port) => [{ host: 'claude', root: project, state: 'connected', configuredPort: port }],
      probeSemantics: async (_p, port) => ({ root: other, port, status: 'available', matched: true }),
    });
    expect(semWrongRoot.semantics.state).toBe('root-mismatch');
    expect(semWrongRoot.overall).toBe('degraded');

    // 4. 探针抛出含私密标记异常 -> 只报 unknown 且不回显原文
    const probeFailed = await inspectReadOnly(project, {
      selectedRoot: project,
      projectId: 'proj-layers',
      stateDir,
      registryFile,
      probeProcess: async () => { throw new Error(SECRET_CANARY); },
      probeHosts: async () => { throw new Error(SECRET_CANARY); },
      probeSemantics: async () => { throw new Error(SECRET_CANARY); },
    });
    expect(probeFailed.process.state).toBe('unknown');
    expect(probeFailed.hostConnection.state).toBe('unknown');
    expect(probeFailed.semantics.state).toBe('unknown');
    expect(probeFailed.overall).toBe('unverified');
    expect(JSON.stringify(probeFailed)).not.toContain(SECRET_CANARY);

    // 前 4 项检查全程零写入
    expect(await snapshotTree(sandbox)).toEqual(before);

    // 5. 未登记但命中白名单豁免 -> admission=exempted，overall=exempted
    const exemptionsFile = await writeExemptions(stateDir, [other]);
    const beforeWithExemptions = await snapshotTree(sandbox);
    const exempted = await inspectReadOnly(other, {
      selectedRoot: other,
      projectId: 'proj-other',
      stateDir,
      registryFile,
      exemptionsFile,
    });
    expect(exempted.admission.state).toBe('exempted');
    expect(exempted.overall).toBe('exempted');

    // 6. 合法登记表未含该根（无白名单）-> 已证实 not-registered；缺失登记文件不冒充未登记且零写入
    const confirmedUnreg = await inspectReadOnly(other, {
      selectedRoot: other,
      projectId: 'proj-other',
      stateDir,
      registryFile,
    });
    expect(confirmedUnreg.admission.state).toBe('unregistered');
    expect(confirmedUnreg.overall).toBe('not-registered');

    const freshState = join(sandbox, 'empty-state');
    const missingRegFile = join(freshState, 'registry.json');
    const missingSource = await inspectReadOnly(other, {
      selectedRoot: other,
      projectId: 'proj-other',
      stateDir: freshState,
      registryFile: missingRegFile,
    });
    expect(missingSource.admission.state).toBe('unverified');
    expect(missingSource.overall).toBe('unverified');
    expect(missingSource.reasonCode).toBe('missing-registry-source');
    await expect(lstat(missingRegFile)).rejects.toThrow();

    // 确认后两步同样全程零写入
    expect(await snapshotTree(sandbox)).toEqual(beforeWithExemptions);
  });

  it('安全边界：无受信输入保持待核验、拒绝软链越界与超大/越出隔离目录的登记文件、检测读期间漂移', async () => {
    const sandbox = await makeTempSandbox('bt-serena-sec-');
    const project = await makeProjectDir(sandbox, 'proj-real');
    const outside = await makeProjectDir(sandbox, 'proj-outside');
    const stateDir = join(sandbox, 'state');
    const regFile = await writeRegistry(stateDir, {
      schemaVersion: 1,
      services: [{ root: project, port: 39220, languages: ['typescript'], desiredState: 'running', dataDir: join(stateDir, 'd') }],
    });

    // 1. 不传受信输入 -> 保守返回 unverified，绝不读真实 ~/.local/share/serena-native
    const noSource = await inspectReadOnly(project);
    expect(noSource.overall).toBe('unverified');
    expect(noSource.reasonCode).toBe('no-trusted-source');
    expect(noSource.admission.state).toBe('unverified');

    // 2. 拒绝相对路径、家目录、非选定根
    const rel = await inspectReadOnly('.', { selectedRoot: project, projectId: 'p', stateDir, registryFile: regFile });
    expect(rel.rootState).toBe('invalid-root');
    expect(rel.overall).toBe('unverified');

    const homeRes = await inspectReadOnly(homedir(), { selectedRoot: homedir(), projectId: 'h', stateDir, registryFile: regFile });
    expect(homeRes.rootState).toBe('invalid-root');
    expect(homeRes.overall).toBe('unverified');

    const wrongRoot = await inspectReadOnly(outside, { selectedRoot: project, projectId: 'p', stateDir, registryFile: regFile });
    expect(wrongRoot.rootState).toBe('wrong-root');
    expect(wrongRoot.overall).toBe('unverified');

    // 3. 拒绝软链项目根与软链登记文件，不跟随越界
    const symRoot = join(sandbox, 'sym-root');
    await symlink(outside, symRoot);
    const symRootRes = await inspectReadOnly(symRoot, { selectedRoot: symRoot, projectId: 'sym', stateDir, registryFile: regFile });
    expect(symRootRes.rootState).toBe('symlink-rejected');
    expect(symRootRes.overall).toBe('unverified');

    // 软链父目录 + 不存在子目录：绝不伪装为 offline-volume，直接 symlink-rejected
    const symMissingChild = join(symRoot, 'not-exist-sub');
    const symChildRes = await inspectReadOnly(symMissingChild, { selectedRoot: symMissingChild, projectId: 'sym-sub', stateDir, registryFile: regFile });
    expect(symChildRes.rootState).toBe('symlink-rejected');
    expect(symChildRes.overall).toBe('unverified');

    const secretOutside = join(sandbox, 'outside-secret.json');
    await writeFile(secretOutside, JSON.stringify({
      schemaVersion: 1,
      services: [{ root: project, port: 39221, languages: ['typescript'], desiredState: 'running', secret: SECRET_CANARY }],
    }));
    const symReg = join(stateDir, 'sym-registry.json');
    await symlink(secretOutside, symReg);
    const symRegRes = await inspectReadOnly(project, { selectedRoot: project, projectId: 'p', stateDir, registryFile: symReg });
    expect(symRegRes.admission.state).toBe('invalid-registry');
    expect(symRegRes.overall).toBe('degraded');
    expect(JSON.stringify(symRegRes)).not.toContain(SECRET_CANARY);

    // 4. 拒绝逃出 stateDir 的登记文件路径与超过 1 MiB 的登记文件
    const escapedReg = await inspectReadOnly(project, {
      selectedRoot: project,
      projectId: 'p',
      stateDir,
      registryFile: secretOutside,
    });
    expect(escapedReg.admission.state).toBe('invalid-registry');
    expect(JSON.stringify(escapedReg)).not.toContain(SECRET_CANARY);

    const hugeReg = await writeRegistry(stateDir, 'x'.repeat(1024 * 1024 + 16));
    const hugeRes = await inspectReadOnly(project, { selectedRoot: project, projectId: 'p', stateDir, registryFile: hugeReg });
    expect(hugeRes.admission.state).toBe('invalid-registry');

    // 5. 重复根登记 -> duplicate-root，不清理
    const dupRootReg = await writeRegistry(stateDir, {
      schemaVersion: 1,
      services: [
        { root: project, port: 39230, languages: ['typescript'], desiredState: 'running', dataDir: join(stateDir, 'd1') },
        { root: project, port: 39231, languages: ['go'], desiredState: 'stopped', dataDir: join(stateDir, 'd2') },
      ],
    });
    const dupRootRes = await inspectReadOnly(project, { selectedRoot: project, projectId: 'p', stateDir, registryFile: dupRootReg });
    expect(dupRootRes.admission.state).toBe('duplicate-root');
    expect(dupRootRes.admission.preservedRecord).toBe(true);
    expect(dupRootRes.overall).toBe('degraded');

    // 6. 读期间登记文件被替换 -> 检测漂移降格 unverified
    const driftReg = await writeRegistry(stateDir, {
      schemaVersion: 1,
      services: [{ root: project, port: 39232, languages: ['typescript'], desiredState: 'running', dataDir: join(stateDir, 'd3') }],
    });
    const driftRes = await inspectReadOnly(project, {
      selectedRoot: project,
      projectId: 'p',
      stateDir,
      registryFile: driftReg,
      probeProcess: async (_p, port) => {
        await writeRegistry(stateDir, { schemaVersion: 1, services: [] });
        return { root: project, port, state: 'running' };
      },
      probeHosts: async (_p, port) => [{ host: 'claude', root: project, state: 'connected', configuredPort: port }],
      probeSemantics: async (_p, port) => ({ root: project, port, status: 'available', matched: true }),
    });
    expect(driftRes.overall).toBe('unverified');
    expect(driftRes.reasonCode).toBe('state-drifted');
  });

  it('无来源锁文件与 prepareRuntime：无占位哈希，仅输出安全指引，任何输入或伪批准均不能启用安装', async () => {
    const lockPath = join(REPO_ROOT, 'resources', 'workbench', 'serena', 'runtime.lock.json');
    const rawLockText = await readFile(lockPath, 'utf8');
    // 禁止任何占位哈希、TODO 或本机绝对路径
    expect(rawLockText).not.toMatch(/0{64}|deadbeef|\bplaceholder\b|\bTODO\b|\/Users\//i);

    const lock = await loadRuntimeLock();
    expect(lock.schemaVersion).toBe(1);
    expect(lock.status).toBe('guidance-only');
    expect(lock.installable).toBe(false);
    expect(lock.artifacts).toEqual([]);
    expect(lock.policy).toEqual({
      allowLocalRuntimeCopy: false,
      allowPlaceholderHashes: false,
      allowImplicitInstall: false,
    });

    const guide = describeSerenaRuntimeGuidance(lock);
    expect(guide.installable).toBe(false);
    expect(guide.missingSources).toEqual([
      'managementSource',
      'python313',
      'serena',
      'certificates',
      'arm64Dependencies',
      'hostCompatibility',
    ]);
    expect(guide.guidance.length).toBeGreaterThan(0);

    const preview = planInstall('serena');
    const forgedApproval: Approval = {
      action: 'prepare-serena-runtime',
      target: 'serena-runtime',
      fingerprint: 'a'.repeat(64),
    };

    // 1. 默认内置锁：返回 guidance-only，绝不安装或声称已就绪
    const check = await prepareRuntime(preview, forgedApproval);
    expect(check).toMatchObject({
      state: 'guidance-only',
      installable: false,
      installed: false,
      preservedPreviousVersion: true,
      reasonCode: 'unverified-runtime-source',
      executedSteps: [],
    });
    expect(check.missingSources).toHaveLength(6);

    // 2. 错误工具预览或篡改 requiresApproval：拒绝
    const wrongTool = await prepareRuntime(planInstall('graphifyy'), forgedApproval);
    expect(wrongTool.state).toBe('rejected');
    expect(wrongTool.reasonCode).toBe('invalid-preview');
    expect(wrongTool.installed).toBe(false);

    const tamperedPreview = { ...preview, requiresApproval: false } as unknown as InstallPreview;
    const tamperedRes = await prepareRuntime(tamperedPreview, forgedApproval);
    expect(tamperedRes.state).toBe('rejected');
    expect(tamperedRes.installed).toBe(false);

    // 3. 纯数据验证：拒绝含占位哈希、本机路径或多余字段的伪造锁描述（不读取任意磁盘路径）
    const placeholderCheck = validateRuntimeLock({
      schemaVersion: 1,
      status: 'verified',
      installable: true,
      architecture: 'arm64',
      requirements: {
        managementSource: 'verified',
        python313: 'verified',
        serena: 'verified',
        certificates: 'verified',
        arm64Dependencies: 'verified',
        hostCompatibility: 'verified',
      },
      artifacts: [
        { id: 'python313', version: '3.13.1', sha256: '0'.repeat(64), source: '/Users/me/python' },
      ],
      policy: { allowLocalRuntimeCopy: false, allowPlaceholderHashes: false, allowImplicitInstall: false },
      guidance: ['fake'],
    });
    expect(placeholderCheck).toEqual({ ok: false, reasonCode: 'invalid-runtime-lock' });

    // 4. 纯数据验证：无来源分支拒绝任何伪称 verified / installable=true 的合成锁
    const realisticHash = createHash('sha256').update('synthetic-artifact-test-only').digest('hex');
    const forgedVerifiedCheck = validateRuntimeLock({
      schemaVersion: 1,
      status: 'verified',
      installable: true,
      architecture: 'arm64',
      requirements: {
        managementSource: 'verified',
        python313: 'verified',
        serena: 'verified',
        certificates: 'verified',
        arm64Dependencies: 'verified',
        hostCompatibility: 'verified',
      },
      artifacts: [
        { id: 'python313', version: '3.13.1', sha256: realisticHash, license: 'PSF-2.0' },
      ],
      policy: { allowLocalRuntimeCopy: false, allowPlaceholderHashes: false, allowImplicitInstall: false },
      guidance: ['synthetic'],
    });
    expect(forgedVerifiedCheck).toEqual({ ok: false, reasonCode: 'unverified-runtime-source' });

    // 5. 纯数据验证：guidance-only 若夹带非空制品或 installable=true，拒绝
    const contradictoryGuidance = validateRuntimeLock({
      ...lock,
      artifacts: [{ id: 'serena', version: '1.0.0', sha256: realisticHash }],
    });
    expect(contradictoryGuidance).toEqual({ ok: false, reasonCode: 'invalid-runtime-lock' });
  });

  it('probeProject 按 Task 16 可选能力约定最小接入只读 Serena：未传保持原样，传入按四维映射且绝不跨根或假报就绪', async () => {
    const sandbox = await makeTempSandbox('bt-serena-probe-');
    const project = await makeProjectDir(sandbox, 'proj-probe');
    const other = await makeProjectDir(sandbox, 'proj-other');
    const stateDir = join(sandbox, 'state');
    const registryFile = await writeRegistry(stateDir, {
      schemaVersion: 1,
      services: [
        { root: project, port: 39240, languages: ['typescript'], desiredState: 'running', dataDir: join(stateDir, 'dp') },
      ],
    });
    const baseAccess = (): ProjectAccess => ({
      root: project,
      projectId: 'proj-probe',
      agents: ['claude'],
      required: ['claude'],
      inspect: async () => ({ root: project, head: 'abc123', headTime: 1_700_000_000_000, files: 12, graphify: 'not-installed' }),
      command: async () => 'available',
      graph: {
        query: async () => ({ root: project, matched: false }),
        confirm: async (_p: GraphPreview) => false,
        run: async (_r: string, _a: GraphCommand) => ({ root: project, exit: 1 }),
      },
    });

    // 1. 未传 access.serena：保持 Task 16 完全兼容（serena 工具 unverified 且不额外注入 serena 属性）
    const withoutSerena = await probeProject(project, baseAccess());
    expect(withoutSerena.state).toBe('checked');
    expect(withoutSerena.tools).toContainEqual({ id: 'serena', state: 'unverified', required: false });
    expect(Object.prototype.hasOwnProperty.call(withoutSerena, 'serena')).toBe(false);

    // 2. 传入四维全通只读 Serena 探针 -> serena 映射为 available，required=['serena'] 无阻塞
    const readyAccess: ProjectAccess = {
      ...baseAccess(),
      required: ['claude', 'serena'],
      serena: {
        selectedRoot: project,
        projectId: 'proj-probe',
        stateDir,
        registryFile,
        ...fullProbes(project, 39240),
      },
    };
    const beforeProbe = await snapshotTree(sandbox);
    const readyReport = await probeProject(project, readyAccess);
    expect(readyReport.state).toBe('checked');
    expect(readyReport.tools).toContainEqual({ id: 'serena', state: 'available', required: true });
    expect(readyReport.blockers).toEqual([]);
    expect(readyReport.serena?.overall).toBe('ready');
    expect(await snapshotTree(sandbox)).toEqual(beforeProbe);

    // 3. 仅登记、语义不可用 -> 绝不映射为 available；设为 required 时阻塞，非 required 时不阻塞无关能力
    const degradedSerena: SerenaReadOnlyAccess = {
      selectedRoot: project,
      projectId: 'proj-probe',
      stateDir,
      registryFile,
      probeProcess: async (_p, port) => ({ root: project, port, state: 'running' }),
      probeHosts: async (_p, port) => [{ host: 'claude', root: project, state: 'connected', configuredPort: port }],
      probeSemantics: async (_p, port) => ({ root: project, port, status: 'unavailable', matched: false }),
    };
    const optionalDegraded = await probeProject(project, { ...baseAccess(), serena: degradedSerena });
    expect(optionalDegraded.tools).toContainEqual({ id: 'serena', state: 'unverified', required: false });
    expect(optionalDegraded.blockers).toEqual([]);
    expect(optionalDegraded.serena?.semantics.state).toBe('unavailable');

    const requiredDegraded = await probeProject(project, { ...baseAccess(), required: ['claude', 'serena'], serena: degradedSerena });
    expect(requiredDegraded.blockers).toEqual(['serena']);

    // 4. 传入指向其他目录的 serena.selectedRoot -> 被 probeProject 前置拦截：不调内层探针、不返回错根事实、保持 unverified
    const otherProbes = fullProbes(other, 39240);
    const crossRootReport = await probeProject(project, {
      ...baseAccess(),
      serena: {
        selectedRoot: other,
        projectId: 'proj-other',
        stateDir,
        registryFile,
        ...otherProbes,
      },
    });
    expect(crossRootReport.tools).toContainEqual({ id: 'serena', state: 'unverified', required: false });
    expect(crossRootReport.serena).toBeUndefined();
    expect(otherProbes.probeProcess).not.toHaveBeenCalled();
    expect(otherProbes.probeHosts).not.toHaveBeenCalled();
    expect(otherProbes.probeSemantics).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // D3 返工缺口专项回归：身份错配/篡改、文件权限/白名单/状态冲突、禁止任意 lockFile 与祖先软链
  // -------------------------------------------------------------------------
  it('D3缺口1：外层projectId与内层serena.projectId错配绝不映为available、不调错项目探针且核验期篡改内层身份被拒', async () => {
    const sandbox = await makeTempSandbox('bt-serena-d3-1-');
    const project = await makeProjectDir(sandbox, 'proj-shared-root');
    const stateDir = join(sandbox, 'state');
    const registryFile = await writeRegistry(stateDir, {
      schemaVersion: 1,
      services: [
        { root: project, port: 39250, languages: ['typescript'], desiredState: 'running', dataDir: join(stateDir, 'd') },
      ],
    });
    const before = await snapshotTree(sandbox);

    const probesB = fullProbes(project, 39250);
    const mismatchAccess: ProjectAccess = {
      root: project,
      projectId: 'proj-a',
      agents: ['claude'],
      required: ['claude', 'serena'],
      inspect: async () => ({ root: project, head: 'abc123', headTime: 1_700_000_000_000, files: 12, graphify: 'not-installed' }),
      command: async () => 'available',
      graph: {
        query: async () => ({ root: project, matched: false }),
        confirm: async (_p: GraphPreview) => false,
        run: async (_r: string, _a: GraphCommand) => ({ root: project, exit: 1 }),
      },
      serena: {
        selectedRoot: project,
        projectId: 'proj-b',
        stateDir,
        registryFile,
        ...probesB,
      },
    };
    const mismatchReport = await probeProject(project, mismatchAccess);
    expect(mismatchReport.state).toBe('checked');
    expect(mismatchReport.tools).toContainEqual({ id: 'serena', state: 'unverified', required: true });
    expect(mismatchReport.blockers).toContain('serena');
    expect(mismatchReport.serena).toBeUndefined();
    expect(probesB.probeProcess).not.toHaveBeenCalled();
    expect(probesB.probeHosts).not.toHaveBeenCalled();
    expect(probesB.probeSemantics).not.toHaveBeenCalled();

    // 核验期间中途替换内层 serena.projectId -> 拒绝结果，不判 available
    const mutableSerena: {
      selectedRoot: string;
      projectId: string;
      stateDir: string;
      registryFile: string;
      probeProcess: NonNullable<SerenaReadOnlyAccess['probeProcess']>;
      probeHosts: NonNullable<SerenaReadOnlyAccess['probeHosts']>;
      probeSemantics: NonNullable<SerenaReadOnlyAccess['probeSemantics']>;
    } = {
      selectedRoot: project,
      projectId: 'proj-a',
      stateDir,
      registryFile,
      probeProcess: async (_p, port) => {
        mutableSerena.projectId = 'proj-b';
        return { root: project, port, state: 'running' as const };
      },
      probeHosts: async (_p, port) => [{ host: 'claude' as const, root: project, state: 'connected' as const, configuredPort: port }],
      probeSemantics: async (_p, port) => ({ root: project, port, status: 'available' as const, matched: true }),
    };
    const tamperedAccess: ProjectAccess = {
      ...mismatchAccess,
      serena: mutableSerena,
    };
    const tamperedReport = await probeProject(project, tamperedAccess);
    expect(tamperedReport.state).toBe('unverified');
    expect(tamperedReport.serena).toBeUndefined();
    expect(await snapshotTree(sandbox)).toEqual(before);
  });

  it('D3缺口2：0644权限不采信且不调探针、白名单整份校验拒非法/失效条目、缺失来源不冒充未登记、停用意图与运行冲突及畸形dataDir不报就绪', async () => {
    const sandbox = await makeTempSandbox('bt-serena-d3-2-');
    const project = await makeProjectDir(sandbox, 'proj-perm-check');
    const other = await makeProjectDir(sandbox, 'proj-other-check');
    const stateDir = join(sandbox, 'state');

    // 1. 登记文件权限 0644（非 0600）：即使探针全绿也不得 ready，且绝不据以调用任何探针，读前读后零变更
    const reg0644 = await writeRegistry(stateDir, {
      schemaVersion: 1,
      services: [
        { root: project, port: 39260, languages: ['typescript'], desiredState: 'running', dataDir: join(stateDir, 'd644'), secret: SECRET_CANARY },
      ],
    }, 0o644);
    const before644 = await snapshotTree(sandbox);
    const probes644 = fullProbes(project, 39260);
    const res644 = await inspectReadOnly(project, {
      selectedRoot: project,
      projectId: 'proj-perm-check',
      stateDir,
      registryFile: reg0644,
      ...probes644,
    });
    expect(res644.overall).not.toBe('ready');
    expect(res644.admission.state).toBe('invalid-registry');
    expect(res644.admission.unsafePermissions).toBe(true);
    expect(probes644.probeProcess).not.toHaveBeenCalled();
    expect(probes644.probeHosts).not.toHaveBeenCalled();
    expect(probes644.probeSemantics).not.toHaveBeenCalled();
    expect(JSON.stringify(res644)).not.toContain(SECRET_CANARY);
    expect(await snapshotTree(sandbox)).toEqual(before644);

    // 2. 白名单整份校验：0644 权限 / 混有非法路径 / 混有隔离内不存在失效条目均整份不采信，不得靠 some 命中返回 exempted
    const validEmptyReg = await writeRegistry(stateDir, { schemaVersion: 1, services: [] }, 0o600);
    const ex0644 = await writeExemptions(stateDir, [other], 0o644);
    const beforeEx644 = await snapshotTree(sandbox);
    const ex644Res = await inspectReadOnly(other, {
      selectedRoot: other,
      projectId: 'proj-other-check',
      stateDir,
      registryFile: validEmptyReg,
      exemptionsFile: ex0644,
    });
    expect(ex644Res.admission.state).not.toBe('exempted');
    expect(ex644Res.overall).not.toBe('not-registered');
    expect(await snapshotTree(sandbox)).toEqual(beforeEx644);

    const exMixedIllegal = await writeExemptions(stateDir, [other, '../escape', homedir()], 0o600);
    const exMixedRes = await inspectReadOnly(other, {
      selectedRoot: other,
      projectId: 'proj-other-check',
      stateDir,
      registryFile: validEmptyReg,
      exemptionsFile: exMixedIllegal,
    });
    expect(exMixedRes.admission.state).not.toBe('exempted');
    expect(exMixedRes.overall).not.toBe('not-registered');

    const staleInSandbox = join(sandbox, 'deleted-project-entry');
    const exStale = await writeExemptions(stateDir, [other, staleInSandbox], 0o600);
    const exStaleRes = await inspectReadOnly(other, {
      selectedRoot: other,
      projectId: 'proj-other-check',
      stateDir,
      registryFile: validEmptyReg,
      exemptionsFile: exStale,
      sandboxRoot: sandbox,
    });
    expect(exStaleRes.admission.state).toBe('invalid-exemptions');
    expect(exStaleRes.overall).toBe('degraded');

    // 白名单正常对照：在显式隔离 sandboxRoot 或受信 knownRoots 投影下，所有条目均合法且 0600 才采信
    const exValidMulti = await writeExemptions(stateDir, [other, project], 0o600);
    const exValidSandboxRes = await inspectReadOnly(other, {
      selectedRoot: other,
      projectId: 'proj-other-check',
      stateDir,
      registryFile: validEmptyReg,
      exemptionsFile: exValidMulti,
      sandboxRoot: sandbox,
    });
    expect(exValidSandboxRes.admission.state).toBe('exempted');
    expect(exValidSandboxRes.overall).toBe('exempted');

    const exValidKnownRes = await inspectReadOnly(other, {
      selectedRoot: other,
      projectId: 'proj-other-check',
      stateDir,
      registryFile: validEmptyReg,
      exemptionsFile: exValidMulti,
      knownRoots: [other, project],
    });
    expect(exValidKnownRes.admission.state).toBe('exempted');
    expect(exValidKnownRes.overall).toBe('exempted');

    // 白名单混入 sandboxRoot 之外的越界隔离路径 -> 整份不采信，绝不访问边界外目录
    const externalSandbox = await makeTempSandbox('bt-serena-ext-');
    const externalProj = await makeProjectDir(externalSandbox, `ext-${SECRET_CANARY}`);
    const exOutside = await writeExemptions(stateDir, [other, externalProj], 0o600);
    const exOutsideRes = await inspectReadOnly(other, {
      selectedRoot: other,
      projectId: 'proj-other-check',
      stateDir,
      registryFile: validEmptyReg,
      exemptionsFile: exOutside,
      sandboxRoot: sandbox,
    });
    expect(exOutsideRes.admission.state).toBe('invalid-exemptions');
    expect(exOutsideRes.overall).toBe('degraded');
    expect(JSON.stringify(exOutsideRes)).not.toContain(SECRET_CANARY);

    // 3. 缺失状态来源（不存在的 stateDir / registry.json）不能冒充已证实未登记
    const absentStateDir = join(sandbox, 'non-existent-state');
    const absentReg = join(absentStateDir, 'registry.json');
    const beforeAbsent = await snapshotTree(sandbox);
    const absentRes = await inspectReadOnly(other, {
      selectedRoot: other,
      projectId: 'proj-other-check',
      stateDir: absentStateDir,
      registryFile: absentReg,
    });
    expect(absentRes.overall).toBe('unverified');
    expect(absentRes.admission.state).toBe('unverified');
    expect(await snapshotTree(sandbox)).toEqual(beforeAbsent);

    // 4. desiredState=stopped 但观测进程 running（冲突）：不得宣称 ready，必须保留实际观测与停用意图且零写入
    const conflictReg = await writeRegistry(stateDir, {
      schemaVersion: 1,
      services: [
        { root: project, port: 39261, languages: ['typescript'], desiredState: 'stopped', dataDir: join(stateDir, 'd-conflict') },
      ],
    }, 0o600);
    const beforeConflict = await snapshotTree(sandbox);
    const conflictRes = await inspectReadOnly(project, {
      selectedRoot: project,
      projectId: 'proj-perm-check',
      stateDir,
      registryFile: conflictReg,
      ...fullProbes(project, 39261),
    });
    expect(conflictRes.overall).toBe('degraded');
    expect(conflictRes.reasonCode).toBe('desired-state-conflict');
    expect(conflictRes.admission.desiredState).toBe('stopped');
    expect(conflictRes.process.state).toBe('running');
    expect(await snapshotTree(sandbox)).toEqual(beforeConflict);

    // 5. 畸形登记（相对 dataDir）：即使探针全绿也不得 ready，不调用探针且零写入
    const relDataReg = await writeRegistry(stateDir, {
      schemaVersion: 1,
      services: [
        { root: project, port: 39262, languages: ['typescript'], desiredState: 'running', dataDir: './relative-data' },
      ],
    }, 0o600);
    const beforeRel = await snapshotTree(sandbox);
    const probesRel = fullProbes(project, 39262);
    const relRes = await inspectReadOnly(project, {
      selectedRoot: project,
      projectId: 'proj-perm-check',
      stateDir,
      registryFile: relDataReg,
      ...probesRel,
    });
    expect(relRes.overall).toBe('degraded');
    expect(relRes.admission.state).toBe('partial');
    expect(probesRel.probeProcess).not.toHaveBeenCalled();
    expect(await snapshotTree(sandbox)).toEqual(beforeRel);
  });

  it('D3缺口3：inventory校验stateDir父软链防越界，runtime不接受外部任意lockFile注入伪指引', async () => {
    const sandbox = await makeTempSandbox('bt-serena-d3-3-');
    const project = await makeProjectDir(sandbox, 'proj-d3-3');

    // 1. 隔离目录内构造 stateDir 父目录软链 + 安全哨兵：绝不跟随父软链读取哨兵
    const realParent = join(sandbox, 'real-parent');
    const realState = join(realParent, 'state');
    await writeRegistry(realState, {
      schemaVersion: 1,
      services: [{ root: project, port: 39270, languages: ['typescript'], desiredState: 'running', dataDir: join(realState, 'd'), secret: SECRET_CANARY }],
    }, 0o600);
    const symParent = join(sandbox, 'sym-parent');
    await symlink(realParent, symParent);
    const symStateDir = join(symParent, 'state');
    const symRegThroughParent = join(symStateDir, 'registry.json');
    const probes = fullProbes(project, 39270);
    const beforeSym = await snapshotTree(sandbox);
    const symParentRes = await inspectReadOnly(project, {
      selectedRoot: project,
      projectId: 'proj-d3-3',
      stateDir: symStateDir,
      registryFile: symRegThroughParent,
      ...probes,
    });
    expect(symParentRes.overall).not.toBe('ready');
    expect(symParentRes.admission.state).toBe('invalid-registry');
    expect(probes.probeProcess).not.toHaveBeenCalled();
    expect(JSON.stringify(symParentRes)).not.toContain(SECRET_CANARY);
    expect(await snapshotTree(sandbox)).toEqual(beforeSym);

    // 2. runtime 不允许通过外部 lockFile 注入任意伪造 guidance-only 指引
    const forgedGuidanceLock = join(sandbox, 'forged-guidance.lock.json');
    await writeFile(forgedGuidanceLock, JSON.stringify({
      schemaVersion: 1,
      status: 'guidance-only',
      installable: false,
      architecture: 'arm64',
      requirements: {
        managementSource: 'unverified',
        python313: 'unverified',
        serena: 'unverified',
        certificates: 'unverified',
        arm64Dependencies: 'unverified',
        hostCompatibility: 'unverified',
      },
      artifacts: [],
      policy: { allowLocalRuntimeCopy: false, allowPlaceholderHashes: false, allowImplicitInstall: false },
      guidance: [`INJECTED_GUIDANCE_${SECRET_CANARY}`],
    }));
    const approval: Approval = { action: 'prepare-serena-runtime', target: 'serena-runtime', fingerprint: 'b'.repeat(64) };
    const builtinLock = await loadRuntimeLock();
    const res = await (prepareRuntime as (p: InstallPreview, a: Approval, o?: unknown) => Promise<{ guidance: readonly string[] }>)(
      planInstall('serena'),
      approval,
      { lockFile: forgedGuidanceLock },
    );
    expect(JSON.stringify(res)).not.toContain(SECRET_CANARY);
    expect(res.guidance).toEqual(builtinLock.guidance);
  });
});
