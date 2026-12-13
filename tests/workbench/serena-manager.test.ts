import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { mount } from '../../desktop/ui/app.js';
import type { Approval, ProjectRef } from '../../src/workbench/contracts.js';
import { IPC_VERSION } from '../../src/workbench/ipc.js';
import { runNative } from '../../src/workbench/serena/cli.js';
import { previewBindings, type HostConfigSnapshot } from '../../src/workbench/serena/hosts.js';
import type { SerenaReadOnlyAccess } from '../../src/workbench/serena/inventory.js';
import {
  MAX_SERENA_PROJECT_FILES,
  SerenaManager,
  type Preview,
  type SerenaManagerAccess,
} from '../../src/workbench/serena/manager.js';
import { loadRuntimeLock } from '../../src/workbench/serena/runtime.js';
import { serveWorkbench, type ServiceHandle } from '../../src/workbench/service.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LOCK = JSON.parse(await fs.readFile(join(ROOT, 'desktop', 'runtime.lock.json'), 'utf8'));
const GO_BINARY = execFileSync('/bin/sh', ['-c', 'command -v go'], { encoding: 'utf8' }).trim();
const trashDirs: string[] = [];

afterAll(async () => {
  for (const dir of trashDirs.splice(0)) {
    await fs.rename(dir, join(homedir(), '.Trash', `baton-serena-mgr-${Date.now()}-${basename(dir)}`)).catch(() => {});
  }
});

async function scratchDir(prefix: string): Promise<string> {
  const raw = await fs.mkdtemp(`/tmp/${prefix}`);
  const canonical = await fs.realpath(raw);
  trashDirs.push(canonical);
  return canonical;
}

async function createFakeProject(parent: string, name: string, kind: 'git-dir' | 'worktree' | 'serena-yml' | 'none' = 'git-dir'): Promise<string> {
  const dir = join(parent, name);
  await fs.mkdir(dir, { recursive: true });
  if (kind === 'git-dir') {
    await fs.mkdir(join(dir, '.git'), { recursive: true });
  } else if (kind === 'worktree') {
    await fs.writeFile(join(dir, '.git'), 'gitdir: /nonexistent/worktree\n', 'utf8');
  } else if (kind === 'serena-yml') {
    await fs.mkdir(join(dir, '.serena'), { recursive: true });
    await fs.writeFile(join(dir, '.serena', 'project.yml'), 'project_name: sample\n', 'utf8');
  }
  return await fs.realpath(dir);
}

async function writePrivateJson(filePath: string, data: unknown, mode = 0o600): Promise<void> {
  await fs.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, { mode });
  await fs.chmod(filePath, mode);
}

async function snapshotTree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(cur: string, relBase: string): Promise<void> {
    const entries = (await fs.readdir(cur)).sort();
    for (const name of entries) {
      const full = join(cur, name);
      const rel = relBase ? `${relBase}/${name}` : name;
      const st = await fs.lstat(full);
      const perm = (st.mode & 0o777).toString(8).padStart(4, '0');
      if (st.isSymbolicLink()) {
        out[rel] = `symlink:${await fs.readlink(full)}`;
      } else if (st.isDirectory()) {
        out[rel] = `dir:${perm}`;
        await walk(full, rel);
      } else if (st.isFile()) {
        const hash = createHash('sha256').update(await fs.readFile(full)).digest('hex');
        out[rel] = `file:${perm}:${hash}`;
      }
    }
  }
  await walk(dir, '');
  return out;
}

function makeHostSnapshots(root: string, port = 39201): HostConfigSnapshot[] {
  return [
    {
      host: 'claude',
      root,
      existingMcpServers: ['github', 'chrome-devtools'],
      serenaEntry: { transport: 'stdio' },
    },
    {
      host: 'cursor',
      root,
      existingMcpServers: ['github', 'fast-tools'],
    },
    {
      host: 'codex',
      root,
      existingMcpServers: ['magpie', 'serena'],
      serenaEntry: { transport: 'http', url: `http://127.0.0.1:${port}/mcp`, port },
    },
    {
      host: 'kiro',
      root,
      existingMcpServers: ['postgres'],
    },
    {
      host: 'pi',
      root,
      existingMcpServers: ['context7'],
    },
    {
      host: 'agy',
      root,
      existingMcpServers: ['github', 'magpie'],
      serenaEntry: { transport: 'http', url: `http://127.0.0.1:${port}/mcp`, port },
    },
  ];
}

function allCheckIds(preview: Preview): string[] {
  return preview.requiredChecks.map(item => item.id);
}

// ---------------------------------------------------------------------------
// 极简无 GUI 轻 DOM（与 Task 18 保持同一语义与焦点清除行为）
// ---------------------------------------------------------------------------
class LightEvent {
  readonly type: string;
  readonly key: string;
  readonly bubbles: boolean;
  defaultPrevented = false;
  target: LightNode | null = null;
  currentTarget: LightNode | null = null;
  constructor(type: string, init: { key?: string; bubbles?: boolean } = {}) {
    this.type = type;
    this.key = init.key ?? '';
    this.bubbles = init.bubbles ?? true;
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

class LightNode {
  readonly tagName: string;
  readonly namespaceURI: string | null;
  readonly ownerDocument: LightDocument;
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly children: LightNode[] = [];
  readonly #listeners = new Map<string, Array<(event: LightEvent) => void>>();
  parentNode: LightNode | null = null;
  #text = '';
  className = '';
  disabled = false;
  checked = false;
  value = '';
  tabIndex = 0;

  constructor(doc: LightDocument, tagName: string, namespaceURI: string | null = null) {
    this.ownerDocument = doc;
    this.tagName = namespaceURI ? tagName : tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
  }

  get id(): string { return this.attributes.get('id') ?? ''; }
  set id(v: string) { this.setAttribute('id', v); }
  get textContent(): string {
    return this.children.length === 0 ? this.#text : this.#text + this.children.map(c => c.textContent).join('');
  }
  set textContent(v: string) {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this.#text = String(v ?? '');
  }
  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === 'class') this.className = str;
    if (name === 'disabled') this.disabled = true;
    if (name === 'tabindex') this.tabIndex = Number(str);
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(name: string): string | null {
    if (name === 'class') return this.className || null;
    if (name === 'disabled') return this.disabled ? '' : null;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      if (camel in this.dataset) return this.dataset[camel];
    }
    return this.attributes.get(name) ?? null;
  }
  appendChild(child: LightNode): LightNode {
    if (child.parentNode) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  replaceChildren(...nodes: LightNode[]): void {
    const active = this.ownerDocument.activeElement;
    if (active && isContainedIn(this, active) && active !== this) {
      this.ownerDocument.activeElement = null;
    }
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this.#text = '';
    for (const n of nodes) this.appendChild(n);
  }
  addEventListener(type: string, fn: (event: LightEvent) => void): void {
    const list = this.#listeners.get(type) ?? [];
    list.push(fn);
    this.#listeners.set(type, list);
  }
  dispatchEvent(event: LightEvent): boolean {
    event.target = this;
    let cur: LightNode | null = this;
    while (cur) {
      event.currentTarget = cur;
      const list = cur.#listeners.get(event.type);
      if (list) for (const fn of [...list]) fn(event);
      if (!event.bubbles) break;
      cur = cur.parentNode;
    }
    return !event.defaultPrevented;
  }
  focus(): void { this.ownerDocument.activeElement = this; }
  click(): void {
    if (this.disabled) return;
    if (this.tagName === 'INPUT' && this.getAttribute('type') === 'checkbox') {
      this.checked = !this.checked;
      this.dispatchEvent(new LightEvent('change', { bubbles: true }));
    }
    this.dispatchEvent(new LightEvent('click', { bubbles: true }));
  }
  querySelectorAll(selector: string): LightNode[] {
    const found: LightNode[] = [];
    const visit = (node: LightNode) => {
      for (const child of node.children) {
        if (matchesSimple(child, selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }
  querySelector(selector: string): LightNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function isContainedIn(parent: LightNode, child: LightNode): boolean {
  let cur: LightNode | null = child;
  while (cur) {
    if (cur === parent) return true;
    cur = cur.parentNode;
  }
  return false;
}

function matchesSimple(node: LightNode, selector: string): boolean {
  const s = selector.trim();
  if (s.startsWith('#')) return node.id === s.slice(1);
  const tagMatch = s.match(/^[a-zA-Z0-9-]+/);
  if (tagMatch && node.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
  const attrs = [...s.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
  for (const [, key, val] of attrs) {
    const got = node.getAttribute(key!);
    if (got === null) return false;
    if (val !== undefined && got !== val) return false;
  }
  return true;
}

class LightDocument {
  activeElement: LightNode | null = null;
  createElement(tag: string): LightNode { return new LightNode(this, tag); }
  createElementNS(ns: string, tag: string): LightNode { return new LightNode(this, tag, ns); }
}

async function flushUi(): Promise<void> {
  for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 10));
}

async function createSocketBridge(home: string, socketPath: string): Promise<{
  call(payload: string): Promise<string>;
  close(): Promise<void>;
}> {
  const key = await fs.readFile(join(home, 'workbench.key'));
  const socket: Socket = connect(socketPath);
  const rl = createInterface({ input: socket });
  const queue: string[] = [];
  let waiter: ((line: string) => void) | null = null;
  rl.on('line', line => {
    if (waiter) {
      const resolve = waiter;
      waiter = null;
      resolve(line);
    } else {
      queue.push(line);
    }
  });
  const nextLine = () => queue.length > 0
    ? Promise.resolve(queue.shift()!)
    : new Promise<string>(resolve => { waiter = resolve; });

  const challengeMsg = JSON.parse(await nextLine()) as { challenge: string };
  const proof = createHmac('sha256', key).update(`baton:${IPC_VERSION}:${challengeMsg.challenge}`).digest('hex');
  socket.write(`${JSON.stringify({ version: IPC_VERSION, action: 'hello', proof })}\n`);
  const ack = JSON.parse(await nextLine()) as { ok: boolean };
  if (!ack.ok) throw new Error('handshake-failed');

  return {
    async call(payload: string): Promise<string> {
      const decoded = Buffer.from(payload, 'base64').toString('utf8');
      socket.write(`${decoded}\n`);
      const reply = await nextLine();
      return Buffer.from(reply, 'utf8').toString('base64');
    },
    async close(): Promise<void> {
      rl.close();
      socket.destroy();
    },
  };
}

function projectToServicePreview(preview: Preview) {
  return {
    project: preview.project!,
    operation: preview.action,
    previewFingerprint: preview.fingerprint,
    confirmable: preview.confirmable,
    isolatedDrill: true as const,
    realExecutionEnabled: false as const,
    mutations: 0 as const,
    ...(preview.fileCount !== undefined ? { fileCount: preview.fileCount } : {}),
    maxFiles: MAX_SERENA_PROJECT_FILES,
    languages: [...preview.languages],
    hasJava: preview.hasJava,
    admissionState: preview.facts.admission.state,
    desiredState: preview.facts.admission.desiredState ?? 'unknown',
    processState: preview.facts.process.state,
    loopbackTrustNotice: preview.loopbackTrustNotice,
    ...(preview.javaCostNotice ? { javaCostNotice: preview.javaCostNotice } : {}),
    missingSources: [...preview.missingSources],
    requiredChecks: preview.requiredChecks.map(c => ({ id: c.id, label: c.label })),
    hostBindings: [
      ...(preview.hostBindings?.projectManagedHosts ?? []),
      ...(preview.hostBindings?.externalHookHosts ?? []),
    ].map(h => ({
      host: h.host,
      management: h.management,
      action: h.action,
      preservedMcpCount: h.preservedMcpServers.length,
    })),
    whitelistUiOnly: true as const,
    reasonCode: preview.reasonCode,
  };
}

describe('confirmedRoot', () => {
  it('真实 Go 子进程执行 TestStalePreview 全部子测试均通过', () => {
    const minimum = `-mmacosx-version-min=${LOCK.minimumSystemVersion}`;
    const result = spawnSync(
      GO_BINARY,
      ['-C', join(ROOT, 'desktop'), 'test', '-count=1', '-v', '-run', 'TestStalePreview', './...'],
      {
        encoding: 'utf8',
        timeout: 180_000,
        env: {
          ...process.env,
          GOTOOLCHAIN: 'local',
          GOWORK: 'off',
          GOPROXY: 'off',
          GOFLAGS: '-mod=readonly',
          MACOSX_DEPLOYMENT_TARGET: LOCK.minimumSystemVersion,
          CGO_CFLAGS: minimum,
          CGO_LDFLAGS: minimum,
        },
      },
    );
    expect(result.status, result.stdout + result.stderr).toBe(0);
    for (const sub of [
      '30000文件可预览且30001与非法数拒绝',
      '软链与预览后换根拒绝',
      '确认后指纹改变与事实漂移拒绝',
      '跨根换项目身份与换动作拒绝',
      '取消拒绝伪造漏勾与重放均不通过',
      '并发写互斥拒绝',
      '未停或状态未知禁止注销且停用意图保留',
      '白名单仅限受权UI与禁止解锁真实执行',
      'Bridge层serena.preview到serena.confirm防未预览伪造重放与跨项目',
    ]) {
      expect(result.stdout).toContain(`--- PASS: TestStalePreview/${sub} (`);
    }
    expect(result.stdout).toContain('--- PASS: TestStalePreview (');
    expect(result.stdout).not.toMatch(/--- (FAIL|SKIP):/);
  }, 200_000);

  it('30000/30001 上限、非法数、错误身份、软链与预览后换根拦截，且全过程零写入与锁保持 guidance-only', async () => {
    const lock = await loadRuntimeLock();
    expect(lock).toMatchObject({ status: 'guidance-only', installable: false, artifacts: [] });

    const sandbox = await scratchDir('baton-t20-limits-');
    const stateDir = join(sandbox, 'state');
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    const registryFile = join(stateDir, 'registry.json');
    await writePrivateJson(registryFile, { schemaVersion: 1, services: [] });

    const projectRoot = await createFakeProject(sandbox, 'proj-java', 'git-dir');
    const otherRoot = await createFakeProject(sandbox, 'proj-other', 'git-dir');
    const symlinkRoot = join(sandbox, 'proj-symlink');
    await fs.symlink(projectRoot, symlinkRoot);

    let currentFiles: unknown = 30_000;
    const access: SerenaManagerAccess = {
      serena: {
        selectedRoot: projectRoot,
        projectId: 'proj-java',
        stateDir,
        registryFile,
        sandboxRoot: sandbox,
      },
      async inspectProjectMeta(root: string) {
        return {
          root,
          files: currentFiles,
          languages: ['typescript', 'java'],
          hostSnapshots: makeHostSnapshots(root, 39201),
        };
      },
      proposedPort: 39201,
    };
    const manager = new SerenaManager(access);
    const beforeTree = await snapshotTree(sandbox);

    // 1. 30000 文件可预览并含回环信任、Java 内存成本、缺来源原因与宿主边界
    const okPreview = await manager.preview(projectRoot, { action: 'register', origin: 'ui' });
    expect(okPreview.confirmable).toBe(true);
    expect(okPreview.isolatedDrill).toBe(true);
    expect(okPreview.realExecutionEnabled).toBe(false);
    expect(okPreview.mutations).toBe(0);
    expect(okPreview.fileCount).toBe(30_000);
    expect(okPreview.hasJava).toBe(true);
    expect(okPreview.loopbackTrustNotice).toContain('127.0.0.1');
    expect(okPreview.javaCostNotice).toContain('JDTLS');
    expect(okPreview.missingSources.length).toBeGreaterThanOrEqual(6);
    expect(okPreview.requiredChecks.some(c => c.id === 'java-memory-cost')).toBe(true);

    // 正例确认并执行隔离演练：不得宣称真实已登记
    const issued = await manager.confirm(okPreview, {
      approved: true,
      acknowledgedChecks: allCheckIds(okPreview),
    });
    expect(issued.ok).toBe(true);
    if (!issued.ok) throw new Error('expected approval');
    const drill = await manager.execute(
      { kind: 'register', root: projectRoot, project: okPreview.project!, origin: 'ui' },
      issued.approval,
    );
    expect(drill.ok).toBe(true);
    expect(drill.status).toBe('drill-validated');
    expect(drill.policyApproved).toBe(true);
    expect(drill.realExecutionEnabled).toBe(false);
    expect(drill.realEffectApplied).toBe(false);
    expect(drill.mutations).toBe(0);
    expect(drill.reasonCode).toBe('isolated-drill-only');
    expect(drill.notice).not.toMatch(/已登记成功|已完成真实登记/);

    // 2. 30001 文件拒绝
    currentFiles = 30_001;
    const overPreview = await manager.preview(projectRoot, { action: 'register', origin: 'ui' });
    expect(overPreview.confirmable).toBe(false);
    expect(overPreview.reasonCode).toBe('over-limit');

    // 3. 非法文件数（负数、小数、NaN、字符串）全部拒绝
    for (const bad of [-1, 12.5, Number.NaN, '100']) {
      currentFiles = bad;
      const badPrev = await manager.preview(projectRoot, { action: 'register', origin: 'ui' });
      expect(badPrev.confirmable).toBe(false);
      expect(badPrev.reasonCode).toBe('invalid-file-count');
    }

    // 4. 软链与错根/错身份拒绝
    currentFiles = 120;
    const symPrev = await manager.preview(symlinkRoot, { action: 'register', origin: 'ui' });
    expect(symPrev.confirmable).toBe(false);
    expect(symPrev.reasonCode).toBe('symlink-root-rejected');

    const wrongRootPrev = await manager.preview(otherRoot, { action: 'register', origin: 'ui' });
    expect(wrongRootPrev.confirmable).toBe(false);
    expect(wrongRootPrev.reasonCode).toBe('wrong-root');

    const badIdMgr = new SerenaManager({
      ...access,
      serena: { ...access.serena, projectId: '../illegal/id' },
    });
    const badIdPrev = await badIdMgr.preview(projectRoot, { action: 'register', origin: 'ui' });
    expect(badIdPrev.confirmable).toBe(false);
    expect(badIdPrev.reasonCode).toBe('invalid-project-ref');

    // 5. 预览并确认后原地换根，执行必须拒绝
    const swapTarget = await createFakeProject(sandbox, 'proj-swap', 'git-dir');
    const swapMgr = new SerenaManager({
      serena: {
        selectedRoot: swapTarget,
        projectId: 'proj-swap',
        stateDir,
        registryFile,
        sandboxRoot: sandbox,
      },
      async inspectProjectMeta(root: string) {
        return { root, files: 50, languages: ['typescript'] };
      },
      proposedPort: 39209,
    });
    const preSwap = await swapMgr.preview(swapTarget, { action: 'register', origin: 'ui' });
    expect(preSwap.confirmable).toBe(true);
    const swapGrant = await swapMgr.confirm(preSwap, {
      approved: true,
      acknowledgedChecks: allCheckIds(preSwap),
    });
    expect(swapGrant.ok).toBe(true);
    if (!swapGrant.ok) throw new Error('expected swap grant');

    // 原地将目录替换为另一个全新物理目录（inode 改变）
    const movedAside = join(sandbox, 'proj-swap-old');
    await fs.rename(swapTarget, movedAside);
    await createFakeProject(sandbox, 'proj-swap', 'git-dir');
    const swappedRes = await swapMgr.execute(
      { kind: 'register', root: swapTarget, project: preSwap.project!, origin: 'ui' },
      swapGrant.approval,
    );
    expect(swappedRes.ok).toBe(false);
    expect(swappedRes.status).toBe('rejected');
    expect(swappedRes.reasonCode).toBe('root-changed');

    // 原先只读样本目录（除显式换根目录外）以及 stateDir 均零写入
    const stateAfter = await snapshotTree(stateDir);
    const stateBefore: Record<string, string> = {};
    for (const [k, v] of Object.entries(beforeTree)) {
      if (k.startsWith('state/')) stateBefore[k.slice('state/'.length)] = v;
    }
    expect(stateAfter).toEqual(stateBefore);
  });

  it('默认未授权、既有只读事实不授权、冲突事实、取消/拒绝/伪造/重放/陈旧/跨根/换动作全部拒绝', async () => {
    const defaultMgr = new SerenaManager();
    const unauthPrev = await defaultMgr.preview('/tmp/anything', { action: 'register', origin: 'ui' });
    expect(unauthPrev.confirmable).toBe(false);
    expect(unauthPrev.reasonCode).toBe('no-trusted-source');

    const sandbox = await scratchDir('baton-t20-auth-');
    const stateDir = join(sandbox, 'state');
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    const registryFile = join(stateDir, 'registry.json');
    const dataDirA = join(sandbox, 'data-a');
    await fs.mkdir(dataDirA, { recursive: true });
    const rootA = await createFakeProject(sandbox, 'proj-a', 'git-dir');
    const rootB = await createFakeProject(sandbox, 'proj-b', 'git-dir');

    // 先放已登记且运行健康的只读事实，证明既有只读事实绝不直接授权操作
    await writePrivateJson(registryFile, {
      schemaVersion: 1,
      services: [{
        root: rootA,
        port: 39211,
        desiredState: 'running',
        languages: ['typescript'],
        dataDir: dataDirA,
        serviceLabel: 'com.baton.serena.testa',
      }],
    });

    let metaFiles = 80;
    const makeAccess = (
      root: string,
      projectId: string,
      opts?: { processState?: 'running' | 'stopped' | 'unknown'; volumeState?: 'online' | 'offline' },
    ): SerenaManagerAccess => ({
      serena: {
        selectedRoot: root,
        projectId,
        stateDir,
        registryFile,
        sandboxRoot: sandbox,
        volumeState: opts?.volumeState,
        async probeProcess() {
          return { root, port: 39211, state: opts?.processState ?? 'running' };
        },
        async probeHosts() {
          return [{ host: 'claude', root, state: 'connected', configuredPort: 39211 }];
        },
        async probeSemantics() {
          return { root, port: 39211, status: 'available', matched: true };
        },
      },
      async inspectProjectMeta(r: string) {
        return { root: r, files: metaFiles, languages: ['typescript'], hostSnapshots: makeHostSnapshots(r, 39211) };
      },
    });

    const mgrA = new SerenaManager(makeAccess(rootA, 'proj-a'));
    const prevStop = await mgrA.preview(rootA, { action: 'stop', origin: 'ui' });
    expect(prevStop.confirmable).toBe(true);
    expect(prevStop.facts.overall).toBe('ready');

    // 1. 伪造 Approval（直接拼字段拷贝）必须拒绝
    const forgedApproval: Approval = Object.freeze({
      action: 'stop',
      target: prevStop.project!.rootBindingId,
      fingerprint: prevStop.fingerprint,
    });
    const forgedRes = await mgrA.execute(
      { kind: 'stop', root: rootA, project: prevStop.project!, origin: 'ui' },
      forgedApproval,
    );
    expect(forgedRes.ok).toBe(false);
    expect(forgedRes.reasonCode).toBe('forged-approval');

    // 2. 取消、取消后复用拦截、独立拒绝与漏勾逐项核对项均不签发批准
    const cancelled = await mgrA.confirm(prevStop, { approved: false, cancelled: true });
    expect(cancelled).toMatchObject({ ok: false, status: 'cancelled', reasonCode: 'cancelled' });
    const afterCancel = await mgrA.confirm(prevStop, { approved: true, acknowledgedChecks: allCheckIds(prevStop) });
    expect(afterCancel).toMatchObject({ ok: false, status: 'rejected', reasonCode: 'stale-preview' });

    const prevStopDeny = await mgrA.preview(rootA, { action: 'stop', origin: 'ui' });
    const denied = await mgrA.confirm(prevStopDeny, { approved: false });
    expect(denied).toMatchObject({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });

    const prevStopPartial = await mgrA.preview(rootA, { action: 'stop', origin: 'ui' });
    const missingChecks = await mgrA.confirm(prevStopPartial, { approved: true, acknowledgedChecks: ['loopback-trust'] });
    expect(missingChecks).toMatchObject({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });

    // 补充 restart 与 reconcile-hosts 正例演练
    for (const op of ['restart', 'reconcile-hosts'] as const) {
      const pOp = await mgrA.preview(rootA, { action: op, origin: 'ui' });
      expect(pOp.confirmable).toBe(true);
      const gOp = await mgrA.confirm(pOp, { approved: true, acknowledgedChecks: allCheckIds(pOp) });
      expect(gOp.ok).toBe(true);
      if (!gOp.ok) throw new Error(`expected grant for ${op}`);
      const rOp = await mgrA.execute({ kind: op, root: rootA, project: pOp.project!, origin: 'ui' }, gOp.approval);
      expect(rOp).toMatchObject({ ok: true, status: 'drill-validated', realEffectApplied: false, mutations: 0 });
    }

    // 3. 换动作与跨根复用批准必须拒绝
    const prevStop2 = await mgrA.preview(rootA, { action: 'stop', origin: 'ui' });
    const grantStop = await mgrA.confirm(prevStop2, { approved: true, acknowledgedChecks: allCheckIds(prevStop2) });
    expect(grantStop.ok).toBe(true);
    if (!grantStop.ok) throw new Error('expected grantStop');
    const wrongAction = await mgrA.execute(
      { kind: 'restart', root: rootA, project: prevStop2.project!, origin: 'ui' },
      grantStop.approval,
    );
    expect(wrongAction.ok).toBe(false);
    expect(wrongAction.reasonCode).toBe('action-mismatch');

    const prevStop3 = await mgrA.preview(rootA, { action: 'stop', origin: 'ui' });
    const grantCross = await mgrA.confirm(prevStop3, { approved: true, acknowledgedChecks: allCheckIds(prevStop3) });
    expect(grantCross.ok).toBe(true);
    if (!grantCross.ok) throw new Error('expected grantCross');
    const crossRoot = await mgrA.execute(
      { kind: 'stop', root: rootB, project: { projectId: 'proj-b', rootBindingId: 'root-other' }, origin: 'ui' },
      grantCross.approval,
    );
    expect(crossRoot.ok).toBe(false);
    expect(crossRoot.reasonCode).toBe('cross-root-approval');

    // 4. 一次通过后重放拒绝
    const prevStop4 = await mgrA.preview(rootA, { action: 'stop', origin: 'ui' });
    const grantOnce = await mgrA.confirm(prevStop4, { approved: true, acknowledgedChecks: allCheckIds(prevStop4) });
    expect(grantOnce.ok).toBe(true);
    if (!grantOnce.ok) throw new Error('expected grantOnce');
    const firstExec = await mgrA.execute(
      { kind: 'stop', root: rootA, project: prevStop4.project!, origin: 'ui' },
      grantOnce.approval,
    );
    expect(firstExec.ok).toBe(true);
    expect(firstExec.status).toBe('drill-validated');
    expect(firstExec.desiredStatePreserved).toBe(true);
    expect(firstExec.realEffectApplied).toBe(false);

    const replayExec = await mgrA.execute(
      { kind: 'stop', root: rootA, project: prevStop4.project!, origin: 'ui' },
      grantOnce.approval,
    );
    expect(replayExec.ok).toBe(false);
    expect(replayExec.reasonCode).toBe('approval-replayed');

    // 5. 批准后文件数变化（陈旧指纹）拒绝
    const prevRestart = await mgrA.preview(rootA, { action: 'restart', origin: 'ui' });
    const grantStale = await mgrA.confirm(prevRestart, { approved: true, acknowledgedChecks: allCheckIds(prevRestart) });
    expect(grantStale.ok).toBe(true);
    if (!grantStale.ok) throw new Error('expected grantStale');
    metaFiles = 85;
    const staleRes = await mgrA.execute(
      { kind: 'restart', root: rootA, project: prevRestart.project!, origin: 'ui' },
      grantStale.approval,
    );
    expect(staleRes.ok).toBe(false);
    expect(staleRes.reasonCode).toBe('stale-preview');

    // 6. 冲突事实（重复端口 / 宽权限 0644 / 停用意图与运行态冲突）一律拒绝预览确认
    await writePrivateJson(registryFile, {
      schemaVersion: 1,
      services: [
        { root: rootA, port: 39211, desiredState: 'stopped', languages: ['typescript'], dataDir: dataDirA },
      ],
    });
    const conflictPrev = await mgrA.preview(rootA, { action: 'unregister', origin: 'ui' });
    expect(conflictPrev.confirmable).toBe(false);
    expect(conflictPrev.reasonCode).toBe('desired-state-conflict');

    await writePrivateJson(registryFile, {
      schemaVersion: 1,
      services: [
        { root: rootA, port: 39211, desiredState: 'running', languages: ['typescript'], dataDir: dataDirA },
        { root: rootB, port: 39211, desiredState: 'running', languages: ['typescript'], dataDir: dataDirA },
      ],
    });
    const dupPortPrev = await mgrA.preview(rootA, { action: 'restart', origin: 'ui' });
    expect(dupPortPrev.confirmable).toBe(false);
    expect(dupPortPrev.reasonCode).toBe('duplicate-port');

    await fs.chmod(registryFile, 0o644);
    const unsafePermPrev = await mgrA.preview(rootA, { action: 'restart', origin: 'ui' });
    expect(unsafePermPrev.confirmable).toBe(false);
    expect(unsafePermPrev.reasonCode).toBe('unsafe-registry-permissions');
  });

  it('并发互斥、未停或状态未知禁止注销、已停受控注销与停用意图保留', async () => {
    const sandbox = await scratchDir('baton-t20-conc-');
    const stateDir = join(sandbox, 'state');
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    const registryFile = join(stateDir, 'registry.json');
    const dataDir = join(sandbox, 'data');
    await fs.mkdir(dataDir, { recursive: true });
    const projectRoot = await createFakeProject(sandbox, 'proj-svc', 'git-dir');

    let desired: 'running' | 'stopped' = 'running';
    let procState: 'running' | 'stopped' | 'unknown' = 'running';
    const concControl: { release: (() => void) | null; entered: (() => void) | null } = { release: null, entered: null };
    let holdNextMeta = false;

    const writeReg = async () => writePrivateJson(registryFile, {
      schemaVersion: 1,
      services: [{
        root: projectRoot,
        port: 39222,
        desiredState: desired,
        languages: ['typescript'],
        dataDir,
        serviceLabel: 'com.baton.serena.svc',
      }],
    });
    await writeReg();

    const mgr = new SerenaManager({
      serena: {
        selectedRoot: projectRoot,
        projectId: 'proj-svc',
        stateDir,
        registryFile,
        sandboxRoot: sandbox,
        async probeProcess() {
          return { root: projectRoot, port: 39222, state: procState };
        },
        async probeHosts() {
          return [{ host: 'claude', root: projectRoot, state: 'connected', configuredPort: 39222 }];
        },
        async probeSemantics() {
          return { root: projectRoot, port: 39222, status: procState === 'running' ? 'available' : 'unavailable', matched: procState === 'running' };
        },
      },
      async inspectProjectMeta(r: string) {
        if (holdNextMeta) {
          holdNextMeta = false;
          concControl.entered?.();
          await new Promise<void>(resolve => { concControl.release = resolve; });
        }
        return { root: r, files: 100, languages: ['typescript'], hostSnapshots: makeHostSnapshots(r, 39222) };
      },
    });

    // 运行中禁止注销
    const runUnreg = await mgr.preview(projectRoot, { action: 'unregister', origin: 'ui' });
    expect(runUnreg.confirmable).toBe(false);
    expect(runUnreg.reasonCode).toBe('not-stopped');

    // 状态未知禁止注销
    procState = 'unknown';
    const unkUnreg = await mgr.preview(projectRoot, { action: 'unregister', origin: 'ui' });
    expect(unkUnreg.confirmable).toBe(false);
    expect(unkUnreg.reasonCode).toBe('not-stopped');

    // 明确停用后允许受控注销演练，并保留停用意图
    desired = 'stopped';
    procState = 'stopped';
    await writeReg();
    const stopUnreg = await mgr.preview(projectRoot, { action: 'unregister', origin: 'ui' });
    expect(stopUnreg.confirmable).toBe(true);
    const unregGrant = await mgr.confirm(stopUnreg, { approved: true, acknowledgedChecks: allCheckIds(stopUnreg) });
    expect(unregGrant.ok).toBe(true);
    if (!unregGrant.ok) throw new Error('expected unregGrant');
    const unregRes = await mgr.execute(
      { kind: 'unregister', root: projectRoot, project: stopUnreg.project!, origin: 'ui' },
      unregGrant.approval,
    );
    expect(unregRes.ok).toBe(true);
    expect(unregRes.status).toBe('drill-validated');
    expect(unregRes.desiredStatePreserved).toBe(true);
    expect(unregRes.realEffectApplied).toBe(false);

    // 同根并发写互斥：两个独立已批准动作并发撞上同根时，第二个必须立拒 concurrent-write
    const prev1 = await mgr.preview(projectRoot, { action: 'start', origin: 'ui' });
    const grant1 = await mgr.confirm(prev1, { approved: true, acknowledgedChecks: allCheckIds(prev1) });
    const prev2 = await mgr.preview(projectRoot, { action: 'restart', origin: 'ui' });
    const grant2 = await mgr.confirm(prev2, { approved: true, acknowledgedChecks: allCheckIds(prev2) });
    expect(grant1.ok && grant2.ok).toBe(true);
    if (!grant1.ok || !grant2.ok) throw new Error('expected both grants');

    const heldReady = new Promise<void>(resolve => { concControl.entered = resolve; });
    holdNextMeta = true;
    const pFirst = mgr.execute({ kind: 'start', root: projectRoot, project: prev1.project!, origin: 'ui' }, grant1.approval);
    await heldReady;
    const secondRes = await mgr.execute({ kind: 'restart', root: projectRoot, project: prev2.project!, origin: 'ui' }, grant2.approval);
    expect(secondRes.ok).toBe(false);
    expect(secondRes.reasonCode).toBe('concurrent-write');

    concControl.release?.();
    const firstRes = await pFirst;
    expect(firstRes.ok).toBe(true);
    expect(firstRes.status).toBe('drill-validated');
  });

  it('区分项目内五类配置与外部 Hook 管理的 Antigravity，保留无关 MCP 并拦截配置冲突', () => {
    const root = '/tmp/baton-hosts-sample';
    const project: ProjectRef = { projectId: 'proj-hosts', rootBindingId: 'root-hosts' };
    const plan = previewBindings({
      project,
      canonicalRoot: root,
      operation: 'register',
      port: 39230,
      snapshots: makeHostSnapshots(root, 39230),
    });

    expect(plan.readOnly).toBe(true);
    expect(plan.mutations).toBe(0);
    expect(plan.hasConflict).toBe(false);
    expect(plan.expectedEndpoint).toBe('http://127.0.0.1:39230/mcp');
    expect(plan.projectManagedHosts.map(h => h.host)).toEqual(['claude', 'cursor', 'codex', 'kiro', 'pi']);
    expect(plan.projectManagedHosts.every(h => h.management === 'project-file' && h.preservesUnrelatedMcp)).toBe(true);
    expect(plan.projectManagedHosts.find(h => h.host === 'claude')?.replacesLegacyStdio).toBe(true);
    expect(plan.externalHookHosts.map(h => h.host)).toEqual(['agy']);
    expect(plan.externalHookHosts[0]).toMatchObject({
      host: 'agy',
      management: 'external-hook',
      directWriteAllowed: false,
      action: 'external-hook-managed',
      preservesUnrelatedMcp: true,
    });
    expect(plan.preservedMcpServers).toEqual(['chrome-devtools', 'context7', 'fast-tools', 'github', 'magpie', 'postgres']);

    // 跨根快照或损坏配置必须标冲突并阻断
    const conflictPlan = previewBindings({
      project,
      canonicalRoot: root,
      operation: 'reconcile-hosts',
      port: 39230,
      snapshots: [
        { host: 'claude', root: '/tmp/other-root', existingMcpServers: ['github'] },
        { host: 'cursor', root, existingMcpServers: [], parseError: true },
      ],
    });
    expect(conflictPlan.hasConflict).toBe(true);
    expect(conflictPlan.conflictReasons).toContain('cross-root-host-snapshot');
    expect(conflictPlan.conflictReasons).toContain('host-config-parse-error');
  });

  it('CLI 与桌面 UI 共用同一 SerenaManager 策略、白名单仅受权 UI 展示边界且防切项目串用与慢回包污染', async () => {
    const sandbox = await scratchDir('baton-t20-shared-');
    const stateDir = join(sandbox, 'state');
    const homeDir = join(sandbox, 'svc-home');
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(homeDir, { recursive: true, mode: 0o700 });
    const registryFile = join(stateDir, 'registry.json');
    await writePrivateJson(registryFile, { schemaVersion: 1, services: [] });

    const rootA = await createFakeProject(sandbox, 'proj-ui-a', 'git-dir');
    const rootB = await createFakeProject(sandbox, 'proj-ui-b', 'git-dir');

    const makeMgr = (root: string, projectId: string, files: number, languages: string[]) => new SerenaManager({
      serena: {
        selectedRoot: root,
        projectId,
        stateDir,
        registryFile,
        sandboxRoot: sandbox,
      },
      async inspectProjectMeta(r: string) {
        return { root: r, files, languages, hostSnapshots: makeHostSnapshots(r, 39240) };
      },
      proposedPort: 39240,
    });

    const sharedMgrA = makeMgr(rootA, 'proj-ui-a', 200, ['typescript', 'java']);
    const sharedMgrB = makeMgr(rootB, 'proj-ui-b', 40, ['typescript']);
    const managers = new Map<string, { root: string; manager: SerenaManager }>([
      ['proj-ui-a', { root: rootA, manager: sharedMgrA }],
      ['proj-ui-b', { root: rootB, manager: sharedMgrB }],
    ]);

    // 1. CLI 走同一 sharedMgrA：preview 成功、白名单越权拒绝、无逐项确认 --confirm 拒绝、危险参数拒绝、完整确认演练通过
    const outLines: string[] = [];
    const errLines: string[] = [];
    const prevCode = await runNative(['preview', '--root', rootA, '--action', 'register', '--json'], {
      manager: sharedMgrA,
      stdout: line => outLines.push(line),
      stderr: line => errLines.push(line),
    });
    expect(prevCode).toBe(0);
    const cliPrevJson = JSON.parse(outLines.join('\n')) as Preview;
    expect(cliPrevJson.isolatedDrill).toBe(true);
    expect(cliPrevJson.realExecutionEnabled).toBe(false);
    expect(cliPrevJson.hasJava).toBe(true);

    // CLI 试图操作白名单（新增与移除）必须直接拒绝
    for (const badCmd of ['exempt-add', 'exempt-remove', 'whitelist'] as const) {
      errLines.length = 0;
      const exemptCliCode = await runNative([badCmd, '--root', rootA], {
        manager: sharedMgrA,
        stdout: line => outLines.push(line),
        stderr: line => errLines.push(line),
      });
      expect(exemptCliCode).not.toBe(0);
      expect(errLines.join('\n')).toContain('ui-approval-required');
    }

    // 受权 UI 白名单新增与移除正例（隔离演练，零写入）
    const exemptPrevAdd = await sharedMgrA.preview(rootA, { action: 'exempt-add', origin: 'ui' });
    expect(exemptPrevAdd.confirmable).toBe(true);
    const exemptAddGrant = await sharedMgrA.confirm(exemptPrevAdd, { approved: true, acknowledgedChecks: allCheckIds(exemptPrevAdd) });
    expect(exemptAddGrant.ok).toBe(true);
    if (!exemptAddGrant.ok) throw new Error('expected exemptAddGrant');
    const exemptAddExec = await sharedMgrA.execute(
      { kind: 'exempt-add', root: rootA, project: exemptPrevAdd.project!, origin: 'ui' },
      exemptAddGrant.approval,
    );
    expect(exemptAddExec).toMatchObject({ ok: true, status: 'drill-validated', realEffectApplied: false, mutations: 0 });

    const exemptionsFile = join(stateDir, 'exemptions.json');
    await writePrivateJson(exemptionsFile, { schemaVersion: 1, roots: [rootB] });
    const exemptRemoveMgr = new SerenaManager({
      serena: { selectedRoot: rootB, projectId: 'proj-ui-b', stateDir, registryFile, exemptionsFile, sandboxRoot: sandbox },
      async inspectProjectMeta(r: string) {
        return { root: r, files: 40, languages: ['typescript'], hostSnapshots: makeHostSnapshots(r, 39240) };
      },
    });
    const exemptPrevRem = await exemptRemoveMgr.preview(rootB, { action: 'exempt-remove', origin: 'ui' });
    expect(exemptPrevRem.confirmable).toBe(true);
    const exemptRemGrant = await exemptRemoveMgr.confirm(exemptPrevRem, { approved: true, acknowledgedChecks: allCheckIds(exemptPrevRem) });
    expect(exemptRemGrant.ok).toBe(true);
    if (!exemptRemGrant.ok) throw new Error('expected exemptRemGrant');
    const exemptRemExec = await exemptRemoveMgr.execute(
      { kind: 'exempt-remove', root: rootB, project: exemptPrevRem.project!, origin: 'ui' },
      exemptRemGrant.approval,
    );
    expect(exemptRemExec).toMatchObject({ ok: true, status: 'drill-validated', realEffectApplied: false, mutations: 0 });

    // 仅传 --confirm 不走逐项确认必须拒绝
    errLines.length = 0;
    const rawConfirmCode = await runNative(['register', '--root', rootA, '--confirm'], {
      manager: sharedMgrA,
      stdout: line => outLines.push(line),
      stderr: line => errLines.push(line),
    });
    expect(rawConfirmCode).not.toBe(0);
    expect(errLines.join('\n')).toContain('approval-missing');

    // 危险越权参数直接拒绝
    const dangerousCode = await runNative(['register', '--root', rootA, '--force', '--unlock'], {
      manager: sharedMgrA,
      stdout: () => {},
      stderr: () => {},
    });
    expect(dangerousCode).not.toBe(0);

    // CLI 走完整逐项确认演练正例
    outLines.length = 0;
    const okCliCode = await runNative(['register', '--root', rootA, '--json'], {
      manager: sharedMgrA,
      confirm: async prev => ({ approved: true, acknowledgedChecks: allCheckIds(prev) }),
      stdout: line => outLines.push(line),
      stderr: line => errLines.push(line),
    });
    expect(okCliCode).toBe(0);
    const cliDrill = JSON.parse(outLines.join('\n')) as { status: string; realEffectApplied: boolean; realExecutionEnabled: boolean };
    expect(cliDrill).toMatchObject({ status: 'drill-validated', realEffectApplied: false, realExecutionEnabled: false });

    // 2. 服务端默认未配置 desktop 处理器时，serena.preview / serena.confirm 必须默认拒绝 action-unavailable
    const defaultHome = await scratchDir('baton-t20-defsvc-');
    const defaultSvc = await serveWorkbench(defaultHome, {});
    const defaultClient = await createSocketBridge(defaultHome, defaultSvc.socketPath);
    try {
      const req = Buffer.from(JSON.stringify({
        version: IPC_VERSION,
        requestId: randomUUID(),
        action: 'serena.preview',
        params: { projectId: 'proj-ui-a', rootBindingId: 'root-a', operation: 'register' },
      })).toString('base64');
      const reply = JSON.parse(Buffer.from(await defaultClient.call(req), 'base64').toString('utf8')) as { ok: boolean; code: string };
      expect(reply).toMatchObject({ ok: false, code: 'action-unavailable' });
    } finally {
      await defaultClient.close();
      await defaultSvc.close();
    }

    // 3. 完整受控桌面服务 + 轻 DOM UI（共享同一 sharedMgrA / sharedMgrB 实例）
    const rootBindingA = `root-${createHash('sha256').update(rootA).digest('hex')}`;
    const rootBindingB = `root-${createHash('sha256').update(rootB).digest('hex')}`;
    const previewsByFp = new Map<string, { preview: Preview; manager: SerenaManager; root: string }>();
    let holdPreviewA = false;
    const slowPreviewControl: { release: (() => void) | null } = { release: null };

    const svc: ServiceHandle = await serveWorkbench(homeDir, {}, {
      desktop: {
        async workbenchState(params) {
          return {
            ok: true,
            data: {
              mode: 'real',
              project: { projectId: params.projectId, rootBindingId: params.rootBindingId },
              projects: [
                { projectId: 'proj-ui-a', rootBindingId: rootBindingA, label: '项目 Alpha (Java)' },
                { projectId: 'proj-ui-b', rootBindingId: rootBindingB, label: '项目 Beta (TS)' },
              ],
              configured: false,
              workflow: { state: 'not-integrated', actionable: false, reasonCode: 'workflow-not-connected' },
              readiness: {
                state: 'checked',
                files: params.projectId === 'proj-ui-a' ? 200 : 40,
                graph: 'queryable',
                workflow: 'unverified',
                tools: [
                  { id: 'graphifyy', state: 'available', required: true },
                  { id: 'serena', state: 'missing', required: false },
                ],
                blockers: [],
              },
              templates: [],
              inventory: { state: 'disconnected', guidance: 'install-or-open-magpie' },
              serena: { managedBy: 'independent', state: 'unverified' },
              board: [],
            },
          };
        },
        async previewSerena(params) {
          const entry = managers.get(params.projectId);
          if (!entry) return { ok: false, code: 'project-mismatch' };
          if (params.projectId === 'proj-ui-a' && holdPreviewA) {
            holdPreviewA = false;
            await new Promise<void>(resolve => { slowPreviewControl.release = resolve; });
          }
          const preview = await entry.manager.preview(entry.root, { action: params.operation, origin: 'ui' });
          if (!preview.project || preview.project.rootBindingId !== params.rootBindingId) {
            return { ok: false, code: 'project-mismatch' };
          }
          previewsByFp.set(preview.fingerprint, { preview, manager: entry.manager, root: entry.root });
          return { ok: true, data: projectToServicePreview(preview) };
        },
        async confirmSerena(params) {
          const rec = previewsByFp.get(params.previewFingerprint);
          if (!rec || !rec.preview.project || rec.preview.project.projectId !== params.projectId
            || rec.preview.project.rootBindingId !== params.rootBindingId) {
            return { ok: false, code: 'stale-preview' };
          }
          if (params.decision === 'cancel') {
            await rec.manager.confirm(rec.preview, { approved: false, cancelled: true });
            previewsByFp.delete(params.previewFingerprint);
            return {
              ok: true,
              data: {
                project: rec.preview.project,
                operation: params.operation,
                previewFingerprint: params.previewFingerprint,
                outcome: 'cancelled',
                isolatedDrill: true,
                realExecutionEnabled: false,
                realEffectApplied: false,
                mutations: 0,
                desiredStatePreserved: true,
                reasonCode: 'cancelled',
                notice: '已取消本次 Serena 管理确认，未执行任何变更。',
              },
            };
          }
          const issued = await rec.manager.confirm(rec.preview, {
            approved: true,
            acknowledgedChecks: params.acknowledgedChecks,
          });
          if (!issued.ok) {
            return { ok: false, code: issued.reasonCode === 'stale-preview' ? 'stale-preview' : 'permission-denied' };
          }
          const exec = await rec.manager.execute(
            { kind: params.operation, root: rec.root, project: rec.preview.project, origin: 'ui' },
            issued.approval,
          );
          previewsByFp.delete(params.previewFingerprint);
          if (!exec.ok) {
            return { ok: false, code: exec.reasonCode === 'not-stopped' ? 'not-stopped' : 'stale-preview' };
          }
          return {
            ok: true,
            data: {
              project: rec.preview.project,
              operation: params.operation,
              previewFingerprint: params.previewFingerprint,
              outcome: 'drill-validated',
              isolatedDrill: true,
              realExecutionEnabled: false,
              realEffectApplied: false,
              mutations: 0,
              desiredStatePreserved: exec.desiredStatePreserved,
              reasonCode: exec.reasonCode,
              notice: exec.notice,
            },
          };
        },
      },
    });

    const client = await createSocketBridge(homeDir, svc.socketPath);
    try {
      const doc = new LightDocument();
      const rootEl = doc.createElement('div');
      await mount(rootEl, client.call, {
        initialProjects: [
          { projectId: 'proj-ui-a', rootBindingId: rootBindingA, label: '项目 Alpha (Java)' },
          { projectId: 'proj-ui-b', rootBindingId: rootBindingB, label: '项目 Beta (TS)' },
        ],
      });

      // 切到 Serena 管理标签并验证焦点可见、隔离标记、缺来源原因
      const serenaTab = rootEl.querySelector('[role="tab"][data-view="serena"]');
      expect(serenaTab).not.toBeNull();
      serenaTab!.focus();
      serenaTab!.click();
      await flushUi();
      expect(rootEl.dataset.view).toBe('serena');
      expect(rootEl.textContent).toContain('仅隔离演练');
      expect(rootEl.textContent).toContain('guidance-only');

      // 触发 register 预览，验证回环信任、Java JDTLS 成本、五类宿主 + agy 外部 Hook、白名单 UI 专属边界
      const prevBtn = rootEl.querySelector('button[data-serena-op="register"]');
      expect(prevBtn).not.toBeNull();
      prevBtn!.click();
      await flushUi();
      expect(rootEl.textContent).toContain('127.0.0.1');
      expect(rootEl.textContent).toContain('JDTLS');
      expect(rootEl.textContent).toContain('外部 Hook');
      expect(rootEl.textContent).toContain('白名单仅由受权 UI 逐项确认');

      // 未勾选完必填核对项时，批准按钮禁用
      const approveBtn = rootEl.querySelector('button[data-action="serena.confirm-approve"]');
      expect(approveBtn).not.toBeNull();
      expect(approveBtn!.disabled).toBe(true);

      // 逐项勾选全部核对项后启用批准并执行隔离演练
      const checkBoxes = rootEl.querySelectorAll('input[data-confirm-serena]');
      expect(checkBoxes.length).toBeGreaterThanOrEqual(4);
      for (const cb of checkBoxes) {
        cb.click();
      }
      const approveEnabled = rootEl.querySelector('button[data-action="serena.confirm-approve"]');
      expect(approveEnabled!.disabled).toBe(false);
      approveEnabled!.click();
      await flushUi();
      expect(rootEl.querySelector('[data-serena-outcome="drill-validated"]')).not.toBeNull();
      expect(rootEl.textContent).toContain('未真实执行');

      // 受权 UI 白名单边界预览与取消分支
      rootEl.querySelector('button[data-serena-op="exempt-add"]')!.click();
      await flushUi();
      const cancelBtn = rootEl.querySelector('button[data-action="serena.confirm-cancel"]');
      expect(cancelBtn).not.toBeNull();
      cancelBtn!.click();
      await flushUi();
      expect(rootEl.querySelector('[data-serena-outcome="cancelled"]')).not.toBeNull();

      // 慢响应期间切换项目到 Beta：Alpha 的慢回包到达后绝不污染 Beta 界面
      holdPreviewA = true;
      rootEl.querySelector('button[data-serena-op="register"]')!.click();
      await flushUi();
      // 切到首页切换工作区到 Beta，再回 Serena 视图
      rootEl.querySelector('[role="tab"][data-view="setup"]')!.click();
      await flushUi();
      const switchB = rootEl.querySelector(`button[data-select-project="proj-ui-b"][data-root-binding="${rootBindingB}"]`);
      expect(switchB).not.toBeNull();
      switchB!.click();
      await flushUi();
      rootEl.querySelector('[role="tab"][data-view="serena"]')!.click();
      await flushUi();
      slowPreviewControl.release?.();
      await flushUi();
      expect(rootEl.dataset.projectId).toBe('proj-ui-b');
      expect(rootEl.textContent).not.toContain('JDTLS');

      // 切换至本地演练 demo 模式：仅展示合成样例，不冒充实际状态，且不触发真实服务调用
      let realCallsDuringDemo = 0;
      const origCall = client.call;
      const demoDoc = new LightDocument();
      const demoRoot = demoDoc.createElement('div');
      await mount(demoRoot, async payload => {
        const decoded = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as { action: string };
        if (decoded.action !== 'health') realCallsDuringDemo++;
        return origCall(payload);
      }, { initialProjects: [{ projectId: 'proj-ui-a', rootBindingId: rootBindingA, label: '项目 Alpha (Java)' }] });
      demoRoot.querySelector('button[data-action="toggle-demo"]')!.click();
      demoRoot.querySelector('[role="tab"][data-view="serena"]')!.click();
      await flushUi();
      expect(demoRoot.textContent).toContain('本地合成演练模式');
      demoRoot.querySelector('button[data-serena-op="register"]')!.click();
      await flushUi();
      for (const cb of demoRoot.querySelectorAll('input[data-confirm-serena]')) cb.click();
      demoRoot.querySelector('button[data-action="serena.confirm-approve"]')!.click();
      await flushUi();
      expect(demoRoot.querySelector('[data-serena-outcome="drill-validated"]')).not.toBeNull();
      expect(realCallsDuringDemo).toBe(0);
    } finally {
      await client.close();
      await svc.close();
    }
  }, 60_000);
});
