import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, promises as fs, realpathSync, statSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseReceipt, type ProjectRef, type StatusFrame } from '../../src/workbench/contracts.js';
import {
  LocalExecutor,
  type CliAdapter,
  type CliCapabilities,
} from '../../src/workbench/execution/local.js';
import { createLocalCoordinator } from '../../src/workbench/execution/coordinator.js';
import {
  bindAttempt,
  createStatusChannel,
  describePersistentNotificationPlan,
  sendAttemptStatus,
  type StatusChannel,
} from '../../src/workbench/execution/status-channel.js';
import {
  focusOrigin,
  inspectTmuxPane,
  killTmuxServer,
  probeProcess,
  type ProcessProbeFn,
  type TmuxControllerConfig,
} from '../../src/workbench/execution/tmux.js';
import * as tmux from '../../src/workbench/execution/tmux.js';
import { compileRun } from '../../src/workbench/schedule/graph.js';
import { reconcile } from '../../src/workbench/schedule/recovery.js';
import { RunStore } from '../../src/workbench/schedule/run-store.js';
import { Scheduler } from '../../src/workbench/schedule/scheduler.js';
import type { Claim, Flow, Team } from '../../src/workbench/schedule/types.js';
import { serveWorkbench, type ServiceHandle } from '../../src/workbench/service.js';

const TMUX_BIN = '/opt/homebrew/bin/tmux';
const CLEAN_ENV_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';
const PREFIX = 'b8t-';

interface TestSandbox {
  readonly root: string;
  readonly home: string;
  readonly tmpHome: string;
  readonly work: string;
  readonly workKey: string;
  readonly otherWork: string;
  readonly otherWorkKey: string;
  readonly storeDir: string;
  readonly tmuxSocket: string;
  readonly tmuxConfig: TmuxControllerConfig;
  readonly fakeCliPath: string;
}

const sandboxes: TestSandbox[] = [];
const openSockets = new Set<Socket>();
const activeServices: ServiceHandle[] = [];
const activeChannels: StatusChannel[] = [];
const activeHosts = new Set<TestHost>();

function computeWorkspaceKey(dir: string): string {
  const real = realpathSync(dir);
  const digest = createHash('sha256').update(real).digest('hex').slice(0, 16);
  return `ws-${digest}`;
}

function cleanTmuxEnv(tmpHome: string): NodeJS.ProcessEnv {
  return {
    PATH: CLEAN_ENV_PATH,
    HOME: tmpHome,
    TERM: 'xterm-256color',
    LANG: 'C.UTF-8',
  };
}

function runIsolatedTmux(sandbox: TestSandbox, args: readonly string[]): string {
  return execFileSync(TMUX_BIN, ['-S', sandbox.tmuxSocket, '-f', '/dev/null', ...args], {
    env: cleanTmuxEnv(sandbox.tmpHome),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function writeFakeCliScript(scriptPath: string): void {
  const source = `
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { createInterface } from 'node:readline';

const mode = process.env.FAKE_MODE || 'interactive';
const sock = process.env.BATON_STATUS_SOCKET || '';
const keyFile = process.env.BATON_ATTEMPT_KEY_FILE || '';
const bindingId = process.env.BATON_BINDING_ID || '';
const attemptId = process.env.BATON_ATTEMPT_ID || '';
const sessionId = process.env.BATON_SESSION_ID || '';
const processEpoch = Number(process.env.BATON_PROCESS_EPOCH || '0');
const triggerDir = process.env.FAKE_TRIGGER_DIR || '';

async function sendReport(report) {
  const info = statSync(keyFile);
  if ((info.mode & 0o777) !== 0o600) throw new Error('bad-key-mode');
  const key = readFileSync(keyFile);
  const client = connect(sock);
  const rl = createInterface({ input: client });
  const it = rl[Symbol.asyncIterator]();
  const nextLine = async () => {
    const res = await it.next();
    if (res.done) throw new Error('eof');
    return JSON.parse(res.value);
  };
  try {
    const hello = await nextLine();
    const proof = createHmac('sha256', key)
      .update(\`baton-status:1:\${hello.challenge}:\${bindingId}:\${attemptId}:\${sessionId}:\${processEpoch}\`)
      .digest('hex');
    client.write(JSON.stringify({
      version: 1,
      action: 'auth',
      bindingId,
      attemptId,
      sessionId,
      processEpoch,
      proof,
    }) + '\\n');
    const authAck = await nextLine();
    if (!authAck.ok) throw new Error('auth-failed');
    client.write(JSON.stringify({ version: 1, action: 'report', ...report }) + '\\n');
    await nextLine();
  } finally {
    rl.close();
    client.destroy();
  }
}

process.on('SIGTERM', () => {
  if (mode === 'ignore-term') return;
  process.exit(0);
});

async function main() {
  if (mode === 'deferred-interactive') {
    writeFileSync(triggerDir + '/ready', JSON.stringify({ bindingId, sessionId, processEpoch, keyFile }));
    const deadline = Date.now() + 12000;
    let reported = false;
    try {
      while (!existsSync(triggerDir + '/finish') && Date.now() < deadline) {
        if (!reported && existsSync(triggerDir + '/report')) {
          reported = true;
          try {
            await sendReport({ seq: 1, state: 'succeeded', observedAt: Date.now() });
            writeFileSync(triggerDir + '/report-ok', '1');
          } catch (err) {
            writeFileSync(triggerDir + '/report-err', String(err));
          }
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    } finally {
      writeFileSync(triggerDir + '/finished', '1');
    }
    return;
  }
  if (mode === 'deferred-headless') {
    // 即使用例中途失败也会自行退出，不依赖未核实的 PID 清理。
    writeFileSync(triggerDir + '/ready', '1');
    const deadline = Date.now() + 4000;
    try {
      while (!existsSync(triggerDir + '/finish') && Date.now() < deadline) {
        if (existsSync(triggerDir + '/report')) {
          await sendReport({ seq: 1, state: 'succeeded', observedAt: Date.now() });
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    } finally {
      writeFileSync(triggerDir + '/finished', '1');
    }
    return;
  }
  if (mode === 'silent-exit0') {
    setTimeout(() => process.exit(0), 120);
    return;
  }
  if (mode === 'silent-alive') {
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === 'ignore-term') {
    await sendReport({ seq: 1, state: 'running', observedAt: Date.now(), requiredAction: 'none' });
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === 'headless-ok') {
    await sendReport({ seq: 1, state: 'running', observedAt: Date.now(), requiredAction: 'none' });
    setInterval(() => {}, 1000);
    return;
  }
  await sendReport({
    seq: 1,
    state: 'running',
    observedAt: Date.now(),
    actualModelRef: 'model-fake-1',
    requiredAction: 'none',
  });
  let sent2 = false;
  let sent3 = false;
  const timer = setInterval(async () => {
    try {
      if (!sent2 && triggerDir && existsSync(triggerDir + '/step2')) {
        sent2 = true;
        await sendReport({
          seq: 2,
          state: 'waiting-user',
          observedAt: Date.now(),
          requiredAction: 'answer-user',
        });
      }
      if (!sent3 && triggerDir && existsSync(triggerDir + '/step3')) {
        sent3 = true;
        await sendReport({
          seq: 3,
          state: 'succeeded',
          observedAt: Date.now(),
          requiredAction: 'none',
          artifactHandle: 'art-1',
        });
        clearInterval(timer);
        process.exit(0);
      }
    } catch {
      // 测试期间通道可能暂时不可用或已撤销，等待下一轮或外部终止
    }
  }, 40);
}

main().catch(() => process.exit(2));
`;
  writeFileSync(scriptPath, source.trimStart(), { mode: 0o600 });
}

function createSandbox(): TestSandbox {
  const root = mkdtempSync(join('/tmp', PREFIX));
  chmodSync(root, 0o700);
  const home = join(root, 'h');
  const tmpHome = join(root, 'th');
  const work = join(root, 'w');
  const otherWork = join(root, 'w2');
  const storeDir = join(root, 's');
  const binDir = join(root, 'b');
  for (const dir of [home, tmpHome, work, otherWork, storeDir, binDir]) {
    mkdirSync(dir, { mode: 0o700 });
  }
  mkdirSync(join(work, '.git'), { mode: 0o700 });
  mkdirSync(join(otherWork, '.git'), { mode: 0o700 });
  const fakeCliPath = join(binDir, 'fake-cli.mjs');
  writeFakeCliScript(fakeCliPath);

  const tmuxSocket = join(root, 't.sock');
  const sandbox: TestSandbox = {
    root,
    home,
    tmpHome,
    work,
    workKey: computeWorkspaceKey(work),
    otherWork,
    otherWorkKey: computeWorkspaceKey(otherWork),
    storeDir,
    tmuxSocket,
    tmuxConfig: {
      socketPath: tmuxSocket,
      tmuxBin: TMUX_BIN,
      homeDir: tmpHome,
    },
    fakeCliPath,
  };
  sandboxes.push(sandbox);
  return sandbox;
}

function makeAdapter(
  sandbox: TestSandbox,
  opts: {
    id?: 'claude' | 'codex' | 'pi' | 'agy';
    mode?: string;
    interactive?: boolean;
    rootSafe?: boolean;
    triggerDir?: string;
    badExecutable?: string;
    badCwd?: string;
    injectSecret?: string;
    onBuild?: (args: readonly string[], env: Readonly<Record<string, string>>) => void;
  } = {},
): CliAdapter {
  const capabilities: CliCapabilities = {
    discover: true,
    launch: true,
    exactResume: true,
    statusChannel: true,
    waitingUser: true,
    focusOrigin: opts.interactive !== false,
    rootSafe: opts.rootSafe ?? true,
    gracefulStop: true,
  };
  return {
    id: opts.id ?? 'claude',
    capabilities,
    buildStartCommand(ctx) {
      const env: Record<string, string> = {
        FAKE_MODE: opts.mode ?? 'interactive',
        ...(opts.triggerDir ? { FAKE_TRIGGER_DIR: opts.triggerDir } : {}),
        ...(opts.injectSecret ? { LEAKED_SECRET: opts.injectSecret } : {}),
      };
      const args = [sandbox.fakeCliPath];
      opts.onBuild?.(args, env);
      return {
        executable: opts.badExecutable ?? process.execPath,
        args,
        cwd: opts.badCwd ?? ctx.workspaceRoot,
        env,
        interactive: opts.interactive ?? true,
      };
    },
    buildResumeCommand(ctx) {
      return {
        executable: process.execPath,
        args: [sandbox.fakeCliPath, '--resume', ctx.sessionId],
        cwd: ctx.workspaceRoot,
        interactive: true,
      };
    },
  };
}

function makeClaim(sandbox: TestSandbox, overrides: Partial<Claim> = {}): Claim {
  return {
    ref: {
      projectId: 'proj-1',
      runId: 'run-1',
      taskId: 'task-1',
      attemptId: 'attempt-1',
      ...(overrides.ref ?? {}),
    },
    backend: overrides.backend ?? 'local',
    versions: overrides.versions ?? {
      planSchemaVersion: 1,
      flowId: 'flow-1',
      flowVersion: '1.0.0',
      teamId: 'team-1',
      teamVersion: '1.0.0',
      rulesVersion: '1.0.0',
    },
    roleId: overrides.roleId ?? 'dev',
    roleInstanceId: overrides.roleInstanceId ?? 'dev-1',
    contextId: overrides.contextId ?? 'ctx-dev-1',
    phase: overrides.phase ?? 'super-dev',
    cli: overrides.cli ?? 'claude',
    modelGroup: overrides.modelGroup ?? 'default-group',
    permissions: overrides.permissions ?? ['read', 'write'],
    rootSafe: overrides.rootSafe ?? false,
    workspaceBindingId: overrides.workspaceBindingId ?? 'root-main',
    workspaceKey: overrides.workspaceKey ?? sandbox.workKey,
    readScopes: overrides.readScopes ?? ['.'],
    writeScopes: overrides.writeScopes ?? ['.'],
    ownerEpoch: overrides.ownerEpoch ?? 1,
    requestId: overrides.requestId ?? randomUUID(),
    claimedAt: overrides.claimedAt ?? Date.now(),
    fresh: overrides.fresh ?? true,
    attemptState: overrides.attemptState,
  };
}

async function connectWindow(home: string) {
  const socket = connect(join(home, 'workbench.sock'));
  openSockets.add(socket);
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  const read = async () => {
    const line = await lines.next();
    if (line.done) throw new Error('窗口连接提前关闭');
    return JSON.parse(line.value);
  };
  const send = (value: unknown) => socket.write(`${JSON.stringify(value)}\n`);
  const challenge = await read();
  const key = await fs.readFile(join(home, 'workbench.key'));
  const proof = createHmac('sha256', key)
    .update(`baton:1:${challenge.challenge}`)
    .digest('hex');
  send({ version: 1, action: 'hello', proof });
  expect(await read()).toEqual({ version: 1, ok: true });
  return { socket, send, read };
}

function trashOwnedSandbox(sandbox: TestSandbox): void {
  const dirName = basename(sandbox.root);
  if (!dirName.startsWith(PREFIX)) {
    throw new Error(`refuse-trash-unexpected-dir:${sandbox.root}`);
  }
  const info = statSync(sandbox.root);
  if (info.uid !== process.getuid!()) {
    throw new Error(`refuse-trash-unowned-dir:${sandbox.root}`);
  }
  const dest = join(homedir(), '.Trash', `${dirName}.${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
  const res = spawnSync('/bin/mv', [sandbox.root, dest], { encoding: 'utf8' });
  if (res.status !== 0) {
    spawnSync('/usr/bin/trash', [sandbox.root], { encoding: 'utf8' });
  }
}

type TestHost = EventEmitter & Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode' | 'kill'>;

function trackHost(child: TestHost): void {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  activeHosts.add(child);
  const forget = () => activeHosts.delete(child);
  child.once('exit', forget);
  child.once('close', forget);
}

async function cleanupHosts(): Promise<void> {
  for (const child of activeHosts) {
    activeHosts.delete(child);
    if (child.exitCode !== null || child.signalCode !== null) continue;
    // 只使用本次 spawn 返回的活跃句柄，绝不按可能已复用的数字 PID 补杀。
    const closed = once(child, 'close');
    child.kill('SIGKILL');
    await closed;
  }
}

describe('hostCleanup', () => {
  it('正常关闭、异常退出或启动失败后，重复清理都不能向已复用的 PID 发信号', async () => {
    const signal = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const makeHost = () => Object.assign(new EventEmitter(), {
      pid: 2_147_483_647,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill: vi.fn(() => true),
    });
    try {
      const normal = makeHost();
      trackHost(normal);
      normal.exitCode = 0;
      normal.emit('exit', 0, null);
      normal.emit('close', 0, null);
      const early = makeHost();
      trackHost(early);
      early.signalCode = 'SIGTERM';
      early.emit('exit', null, 'SIGTERM');
      const failed = makeHost();
      trackHost(failed);
      failed.emit('close', -1, null);
      const reused = makeHost();
      await cleanupHosts();
      await cleanupHosts();
      expect(signal).not.toHaveBeenCalled();
      for (const host of [normal, early, failed, reused]) expect(host.kill).not.toHaveBeenCalled();

      // 相同编号的新对象只有被本次显式跟踪后才归清理器所有。
      reused.kill.mockImplementation(() => {
        reused.signalCode = 'SIGKILL';
        reused.emit('exit', null, 'SIGKILL');
        reused.emit('close', null, 'SIGKILL');
        return true;
      });
      trackHost(reused);
      await cleanupHosts();
      await cleanupHosts();
      expect(reused.kill).toHaveBeenCalledTimes(1);
      expect(signal).not.toHaveBeenCalled();
    } finally {
      await cleanupHosts();
      signal.mockRestore();
    }
  });
});

afterEach(async () => {
  for (const socket of openSockets) socket.destroy();
  openSockets.clear();
  while (activeServices.length > 0) {
    await activeServices.pop()!.close().catch(() => {});
  }
  while (activeChannels.length > 0) {
    await activeChannels.pop()!.close().catch(() => {});
  }
  await cleanupHosts();
  while (sandboxes.length > 0) {
    const sandbox = sandboxes.pop()!;
    await killTmuxServer(sandbox.tmuxConfig).catch(() => {});
    trashOwnedSandbox(sandbox);
  }
});

it('tmuxGeneration：同一专属 socket 重建后允许跨代复用编号，但同代重复和旧身份仍拒绝', async () => {
  const sandbox = createSandbox();
  const channel = await createStatusChannel(sandbox.home);
  activeChannels.push(channel);
  const options = {
    home: sandbox.home,
    adapters: new Map<Claim['cli'], CliAdapter>([['claude', makeAdapter(sandbox, { mode: 'silent-alive' })]]),
    workspaceRoots: new Map([['root-main', sandbox.work]]),
    tmux: sandbox.tmuxConfig,
  };
  const executor = new LocalExecutor({ ...options, statusChannel: channel });
  const first = makeClaim(sandbox);
  const second = makeClaim(sandbox, { ref: { ...first.ref, taskId: 'task-2', attemptId: 'attempt-2' } });
  expect((await executor.start(first)).state).toBe('delivered');
  const oldPane = executor.getTmuxBinding(first.ref)!;
  await killTmuxServer(sandbox.tmuxConfig);
  // tmux 退出后可能保留专属 socket 文件，不能用路径存在性代替进程身份。
  await vi.waitFor(() => expect(probeProcess(oldPane.serverPid, oldPane.serverStartedAt).status).toBe('exited'));
  expect((await executor.start(second)).state).toBe('delivered');
  const newPane = executor.getTmuxBinding(second.ref)!;
  expect(newPane).toMatchObject({
    socketPath: oldPane.socketPath, sessionId: oldPane.sessionId,
    windowId: oldPane.windowId, paneId: oldPane.paneId,
  });
  expect(newPane.serverPid).not.toBe(oldPane.serverPid);
  await executor.flushPersistence();
  await channel.close();
  const restored = await createStatusChannel(sandbox.home);
  activeChannels.push(restored);
  const cold = new LocalExecutor({ ...options, statusChannel: restored });
  await cold.recover();
  expect(await cold.focusAttempt(second.ref)).toMatchObject({ status: 'focused', matched: { panePid: newPane.panePid } });
  expect(await cold.focusAttempt(first.ref)).toMatchObject({ status: 'unlocated', reasonCode: 'server-replaced' });
  expect(restored.getBinding(first.ref.attemptId)).toBeUndefined();
  expect(restored.getBinding(second.ref.attemptId)?.instanceId).toBe(newPane.instanceId);

  // 在隔离副本上分别模拟服务 PID 复用、同一服务内重复和跨项目错配。
  const file = 'local-execution-bindings.json';
  const original = await fs.readFile(join(sandbox.home, file), 'utf8');
  for (const variant of ['reused-pid', 'duplicate', 'wrong-project']) {
    const home = join(sandbox.root, variant);
    mkdirSync(home, { mode: 0o700 });
    const snapshot = JSON.parse(original);
    const prior = snapshot.entries[0].tmuxBinding;
    prior.serverPid = newPane.serverPid;
    prior.serverStartedAt = variant === 'duplicate' ? newPane.serverStartedAt : 'previous-generation';
    if (variant === 'wrong-project') prior.projectId = 'other-project';
    const bytes = JSON.stringify(snapshot);
    writeFileSync(join(home, file), bytes, { mode: 0o600 });
    const copy = new LocalExecutor({ ...options, home, statusChannel: restored });
    await copy.recover();
    expect(copy.getTmuxBinding(second.ref)).toEqual(variant === 'reused-pid' ? newPane : undefined);
    expect((await copy.focusAttempt(first.ref)).status).toBe('unlocated');
    expect(await fs.readFile(join(home, file), 'utf8')).toBe(bytes);
  }
  expect((await cold.cancel(first.ref)).evidence).toBe('unverified');
  expect(await cold.inspectProcessPresence(second.ref)).toBe('present');
  expect((await cold.cancel(second.ref)).evidence).toBe('stop-proven');
});

it.each(['late', 'restart'])('headlessIdentity：已启动但暂缺出生时间时保守防重发（%s）', async scenario => {
  const sandbox = createSandbox();
  const triggerDir = sandbox.work;
  const channel = await createStatusChannel(sandbox.home);
  activeChannels.push(channel);
  let launches = 0;
  const adapter = makeAdapter(sandbox, {
    mode: 'deferred-headless', interactive: false, triggerDir,
    onBuild() { launches++; },
  });
  const options = {
    home: sandbox.home,
    adapters: new Map<Claim['cli'], CliAdapter>([['claude', adapter]]),
    workspaceRoots: new Map([['root-main', sandbox.work]]),
    tmux: sandbox.tmuxConfig,
  };
  const claim = makeClaim(sandbox);
  const executor = new LocalExecutor({ ...options, statusChannel: channel });
  const startTime = vi.spyOn(tmux, 'readProcessStartTime').mockReturnValue(undefined);
  const signal = vi.spyOn(process, 'kill').mockImplementation(() => true);
  const marker = (name: string) => join(triggerDir, name);
  try {
    const receipt = await executor.start(claim);
    await vi.waitFor(async () => expect(await fs.readFile(marker('ready'), 'utf8')).toBe('1'));
    expect(receipt).toMatchObject({ state: 'unknown', reasonCode: 'source-unavailable', ref: claim.ref });
    expect(await executor.start(claim)).toEqual(receipt);
    expect(await executor.start({ ...claim, fresh: false })).toEqual(receipt);
    expect(await executor.cancel(claim.ref)).toMatchObject({ state: 'unknown', evidence: 'unverified' });
    expect(await executor.observe(claim.ref)).toMatchObject({ state: 'unknown', evidence: 'unverified' });
    expect(signal).not.toHaveBeenCalled();
    await executor.flushPersistence();
    const saved = JSON.parse(await fs.readFile(join(sandbox.home, 'local-execution-bindings.json'), 'utf8'));
    expect(saved.entries[0]).not.toHaveProperty('headlessProcess');
    expect(saved.entries[0]).not.toHaveProperty('pendingChild');
    startTime.mockRestore();
    if (scenario === 'restart') {
      await channel.close();
      const restored = await createStatusChannel(sandbox.home);
      activeChannels.push(restored);
      const cold = new LocalExecutor({ ...options, statusChannel: restored });
      await cold.recover();
      expect(await cold.start(claim)).toEqual(receipt);
      expect(await cold.start({ ...claim, fresh: false })).toEqual(receipt);
      expect((await cold.cancel(claim.ref)).evidence).toBe('unverified');
      expect(restored.getBinding(claim.ref.attemptId)).toBeUndefined();
      expect(signal).not.toHaveBeenCalled();
    } else {
      signal.mockRestore();
      writeFileSync(marker('report'), '1');
      // 由原进程重新鉴别触发身份补证，不能依赖窗口先轮询 observe。
      await vi.waitFor(() => expect(channel.getBinding(claim.ref.attemptId)?.lastSeq()).toBe(1));
      expect(await executor.observe(claim.ref)).toMatchObject({
        state: 'succeeded', evidence: 'verified', seq: 1,
        instance: { instanceId: receipt.instanceId, processEpoch: receipt.processEpoch },
      });
      await executor.flushPersistence();
    }
    expect(launches).toBe(1);
  } finally {
    startTime.mockRestore();
    signal.mockRestore();
    writeFileSync(marker('finish'), '1');
    await vi.waitFor(async () => expect(await fs.readFile(marker('finished'), 'utf8')).toBe('1'));
  }
});

describe('paneReuse', () => {
  it('隔离探针：窗口断开与独立服务重启不停止原任务，重连后收到后续状态且专属 tmux 定位往返成立', async () => {
    const sandbox = createSandbox();
    const triggerDir = join(sandbox.root, 'tr');
    mkdirSync(triggerDir, { mode: 0o700 });

    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);
    let service = await serveWorkbench(sandbox.home, {}, { statusChannel: channel });
    activeServices.push(service);
    expect(service.statusSocketPath).toBe(channel.socketPath);

    const executor = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'interactive', triggerDir })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });

    const win1 = await connectWindow(sandbox.home);
    const subReq1 = { version: 1, requestId: randomUUID(), action: 'subscribe', params: { runId: 'run-1' } };
    win1.send(subReq1);
    expect(await win1.read()).toEqual({ version: 1, requestId: subReq1.requestId, ok: true });
    expect(service.subscriberCount()).toBe(1);

    const claim = makeClaim(sandbox);
    const receipt = parseReceipt(await executor.start(claim));
    expect(receipt.state).toBe('delivered');
    expect(receipt.instanceId).toBeTruthy();
    expect(receipt.processEpoch).toBe(1);
    expect(receipt.jumpRef).toBeTruthy();

    const firstEvent = await win1.read();
    expect(firstEvent).toMatchObject({
      version: 1,
      event: 'status',
      frame: {
        ref: claim.ref,
        source: 'local',
        state: 'running',
        seq: 1,
        actualModelRef: 'model-fake-1',
      },
    });

    // 1. 窗口 1 断开订阅，绝不停止 tmux 原任务
    const bindingBefore = executor.getTmuxBinding(claim.ref)!;
    expect(bindingBefore).toBeDefined();
    win1.socket.destroy();
    await once(win1.socket, 'close');
    await vi.waitFor(() => expect(service.subscriberCount()).toBe(0));

    const aliveAfterDisconnect = await inspectTmuxPane(bindingBefore, {
      tmuxBin: TMUX_BIN,
      homeDir: sandbox.tmpHome,
    });
    expect(aliveAfterDisconnect.status).toBe('alive');
    expect(aliveAfterDisconnect.panePid).toBe(bindingBefore.panePid);

    // 2. 独立服务退出并重连，原任务仍存活并向重连后的窗口发送后续状态
    await service.close();
    activeServices.pop();
    service = await serveWorkbench(sandbox.home, {}, { statusChannel: channel });
    activeServices.push(service);

    const win2 = await connectWindow(sandbox.home);
    const subReq2 = { version: 1, requestId: randomUUID(), action: 'subscribe', params: { runId: 'run-1' } };
    win2.send(subReq2);
    expect(await win2.read()).toEqual({ version: 1, requestId: subReq2.requestId, ok: true });

    // 触发伪交互子程序进入 waiting-user
    writeFileSync(join(triggerDir, 'step2'), '1', { mode: 0o600 });
    const waitEvent = await win2.read();
    expect(waitEvent).toMatchObject({
      version: 1,
      event: 'status',
      frame: { ref: claim.ref, state: 'waiting-user', seq: 2 },
    });

    // 3. 在专属 tmux 服务里新开窗口切走焦点，再验证 focusOrigin 精准回到原会话
    const extraWin = runIsolatedTmux(sandbox, [
      'new-window', '-t', bindingBefore.sessionId, '-c', sandbox.work,
      '-P', '-F', '#{window_id}\t#{pane_id}',
      '--', process.execPath, '-e', 'setInterval(() => {}, 1000)',
    ]);
    const [extraWindowId] = extraWin.split('\t');
    expect(extraWindowId).not.toBe(bindingBefore.windowId);

    const focused = await executor.focusAttempt(claim.ref);
    expect(focused.status).toBe('focused');
    expect(focused.mode).toBe('attach-origin');
    expect(focused.verifiedActive).toBe(true);
    expect(focused.matched).toMatchObject({
      socketPath: sandbox.tmuxSocket,
      serverPid: bindingBefore.serverPid,
      sessionId: bindingBefore.sessionId,
      windowId: bindingBefore.windowId,
      paneId: bindingBefore.paneId,
      panePid: bindingBefore.panePid,
    });
    expect(focused.userEntry).toEqual({
      mode: 'attach-origin',
      executable: TMUX_BIN,
      argv: ['-S', sandbox.tmuxSocket, '-f', '/dev/null', 'attach-session', '-t', bindingBefore.sessionId],
    });

    // 4. 触发伪交互子程序完成退出并核对 observe 给出可信终态
    writeFileSync(join(triggerDir, 'step3'), '1', { mode: 0o600 });
    const doneEvent = await win2.read();
    expect(doneEvent).toMatchObject({
      version: 1,
      event: 'status',
      frame: { ref: claim.ref, state: 'succeeded', seq: 3 },
    });

    const finalObs = await executor.observe(claim.ref);
    expect(finalObs.state).toBe('succeeded');
    expect(finalObs.evidence).toBe('verified');
    expect(finalObs.seq).toBe(3);
    expect(finalObs.instance).toEqual({
      instanceId: receipt.instanceId,
      processEpoch: receipt.processEpoch,
    });
  }, 20_000);

  it('RF2：窗格 ID 复用或进程更换、tmux 服务重启复用 $0/%0 时，拒绝旧身份且不自动跳转', async () => {
    const sandbox = createSandbox();
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);

    const executor = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'interactive' })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });

    const claim = makeClaim(sandbox);
    const receipt = await executor.start(claim);
    expect(receipt.state).toBe('delivered');
    const originalBinding = executor.getTmuxBinding(claim.ref)!;
    const attemptBinding = channel.getBinding(claim.ref.attemptId)!;
    expect(attemptBinding).toBeDefined();

    await vi.waitFor(() => expect(attemptBinding.latestEvent()?.frame.state).toBe('running'));

    // 1. 原位复用同一 paneId，但进程已更换为另一个进程
    runIsolatedTmux(sandbox, [
      'respawn-pane', '-k', '-t', originalBinding.paneId,
      '--', process.execPath, '-e', 'setInterval(() => {}, 1000)',
    ]);

    const inspected = await inspectTmuxPane(originalBinding, {
      tmuxBin: TMUX_BIN,
      homeDir: sandbox.tmpHome,
    });
    expect(inspected.status).toBe('pane-reused');
    expect(inspected.panePid).not.toBe(originalBinding.panePid);

    const focusAfterReuse = await executor.focusAttempt(claim.ref);
    expect(focusAfterReuse.status).toBe('unlocated');
    expect(focusAfterReuse.reasonCode).toBe('pane-reused');

    const obsAfterReuse = await executor.observe(claim.ref);
    expect(obsAfterReuse.state).toBe('unknown');
    expect(obsAfterReuse.evidence).toBe('unverified');
    expect(obsAfterReuse.reasonCode).toBe('identity-mismatch');
    expect(obsAfterReuse.instance).toBeUndefined();

    // 2. 窗格复用检出后原尝试通道绑定已吊销，旧凭据不能再冒充原尝试发状态
    const spoofed = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: attemptBinding.keyFilePath,
      bindingId: attemptBinding.bindingId,
      attemptId: claim.ref.attemptId,
      sessionId: attemptBinding.sessionId,
      processEpoch: attemptBinding.processEpoch,
      report: { seq: 2, state: 'succeeded', observedAt: Date.now() },
    });
    expect(spoofed.ok).toBe(false);
    expect(spoofed.error).toBe('rejected');

    // 3. 杀掉专属 tmux 服务后重建同 socket 的新服务（$0/%0 重生但 serverPid 变化）
    await killTmuxServer(sandbox.tmuxConfig);
    runIsolatedTmux(sandbox, [
      'new-session', '-d', '-s', originalBinding.sessionName, '-c', sandbox.work,
      '--', process.execPath, '-e', 'setInterval(() => {}, 1000)',
    ]);

    const inspectedReborn = await inspectTmuxPane(originalBinding, {
      tmuxBin: TMUX_BIN,
      homeDir: sandbox.tmpHome,
    });
    expect(inspectedReborn.status).toBe('server-replaced');

    const focusAfterReborn = await focusOrigin(
      {
        kind: 'tmux',
        expectedProjectId: claim.ref.projectId,
        expectedWorkspaceKey: claim.workspaceKey,
        candidates: [originalBinding],
      },
      { tmuxBin: TMUX_BIN, homeDir: sandbox.tmpHome },
    );
    expect(focusAfterReborn.status).toBe('unlocated');
    expect(focusAfterReborn.reasonCode).toBe('server-replaced');
  }, 20_000);

  it('RF2：两个合法存活候选时要求用户选择，绝不自动跳转或猜测最近会话', async () => {
    const sandbox = createSandbox();
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);

    const executor = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'interactive' })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });

    const claim1 = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-1', attemptId: 'att-1' },
    });
    const claim2 = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-2', attemptId: 'att-2' },
    });

    expect((await executor.start(claim1)).state).toBe('delivered');
    expect((await executor.start(claim2)).state).toBe('delivered');

    const b1 = executor.getTmuxBinding(claim1.ref)!;
    const b2 = executor.getTmuxBinding(claim2.ref)!;
    expect(b1.paneId).not.toBe(b2.paneId);

    const result = await focusOrigin(
      {
        kind: 'tmux',
        expectedProjectId: 'proj-1',
        expectedWorkspaceKey: sandbox.workKey,
        candidates: [b1, b2],
      },
      { tmuxBin: TMUX_BIN, homeDir: sandbox.tmpHome },
    );
    expect(result.status).toBe('selection-required');
    expect(result.reasonCode).toBe('multiple-candidates');
    expect(result.candidates).toHaveLength(2);
    expect(result.matched).toBeUndefined();
  }, 20_000);

  it('拒绝跨项目误绑定与非本机 backend；进程存活不等于执行中，静默退出和未知进程均不猜成功', async () => {
    const sandbox = createSandbox();
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);

    const executor = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([
        ['claude', makeAdapter(sandbox, { id: 'claude', mode: 'silent-alive' })],
        ['pi', makeAdapter(sandbox, { id: 'pi', mode: 'silent-exit0' })],
      ]),
      workspaceRoots: new Map([
        ['root-main', sandbox.work],
        ['root-other', sandbox.otherWork],
      ]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });

    // 1. 非 local backend 拒绝
    const orcaReceipt = await executor.start(makeClaim(sandbox, { backend: 'orca' }));
    expect(orcaReceipt.state).toBe('failed');
    expect(orcaReceipt.reasonCode).toBe('backend-mismatch');

    // 2. workspaceKey 与真实工作区根不匹配（跨项目误绑定）拒绝
    const wrongRootReceipt = await executor.start(
      makeClaim(sandbox, { workspaceBindingId: 'root-other', workspaceKey: sandbox.workKey }),
    );
    expect(wrongRootReceipt.state).toBe('failed');
    expect(wrongRootReceipt.reasonCode).toBe('identity-mismatch');

    // 3. 进程存活但从未发结构化状态帧：仅知存在（inspectProcessPresence='present'），对账观测保守标 unknown + unverified，reconcile 绝不释放写占用或判 running
    const aliveClaim = makeClaim(sandbox, {
      cli: 'claude',
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-alive', attemptId: 'att-alive' },
    });
    expect((await executor.start(aliveClaim)).state).toBe('delivered');
    expect(await executor.inspectProcessPresence(aliveClaim.ref)).toBe('present');
    const aliveObs = await executor.observe(aliveClaim.ref);
    expect(aliveObs.state).toBe('unknown');
    expect(aliveObs.evidence).toBe('unverified');
    expect(aliveObs.seq).toBe(0);
    const aliveDecision = reconcile(aliveClaim, aliveObs);
    expect(aliveDecision.kind).toBe('verify');
    expect(aliveDecision.releaseLease).toBe(false);

    // 4. focusOrigin 对跨项目期望（projectId 或 workspaceKey 不一致）绝不跳转
    const aliveBinding = executor.getTmuxBinding(aliveClaim.ref)!;
    const crossProjFocus = await focusOrigin(
      {
        kind: 'tmux',
        expectedProjectId: 'proj-other',
        expectedWorkspaceKey: sandbox.otherWorkKey,
        candidates: [aliveBinding],
      },
      { tmuxBin: TMUX_BIN, homeDir: sandbox.tmpHome },
    );
    expect(crossProjFocus.status).toBe('unlocated');
    expect(crossProjFocus.reasonCode).toBe('identity-mismatch');

    // 5. 静默 exit 0 未经状态通道报告：绝不猜 succeeded，只给 unknown + unverified
    const exitClaim = makeClaim(sandbox, {
      cli: 'pi',
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-exit', attemptId: 'att-exit' },
    });
    expect((await executor.start(exitClaim)).state).toBe('delivered');
    await vi.waitFor(async () => {
      const obs = await executor.observe(exitClaim.ref);
      expect(obs.state).toBe('unknown');
      expect(obs.evidence).toBe('unverified');
      expect(obs.reasonCode).toBe('source-unavailable');
    }, { timeout: 5_000 });

    // 6. 完全未知的 ref 不猜测最近会话
    const unknownObs = await executor.observe({
      projectId: 'proj-1',
      runId: 'run-1',
      taskId: 'missing',
      attemptId: 'att-missing',
    });
    expect(unknownObs.state).toBe('unknown');
    expect(unknownObs.evidence).toBe('unverified');
    expect(unknownObs.reasonCode).toBe('source-unavailable');
  }, 20_000);

  it('状态通道严格每尝试鉴别、秘密不进参数或日志，拒绝错误身份、重放、跨尝试、正文污染与双通道混用', async () => {
    const sandbox = createSandbox();
    const receivedFrames: StatusFrame[] = [];
    const channel = await createStatusChannel(sandbox.home, {
      onFrame: frame => receivedFrames.push(frame),
    });
    activeChannels.push(channel);
    const service = await serveWorkbench(sandbox.home, {}, { statusChannel: channel });
    activeServices.push(service);

    const claimA = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-a', attemptId: 'att-a' },
    });
    const claimB = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-b', attemptId: 'att-b' },
    });

    const bindA = await bindAttempt(channel, {
      claim: claimA,
      sessionId: 'sess-a',
      instanceId: 'inst-a',
      processEpoch: 1,
    });
    const bindB = await bindAttempt(channel, {
      claim: claimB,
      sessionId: 'sess-b',
      instanceId: 'inst-b',
      processEpoch: 1,
    });

    // 1. 凭据文件 0600，且密钥原文不出现在序列化对象中
    expect(bindA.keyFilePath.length).toBeGreaterThan(0);
    const keyStat = statSync(bindA.keyFilePath);
    expect(keyStat.mode & 0o777).toBe(0o600);
    const rawKeyHex = (await fs.readFile(bindA.keyFilePath)).toString('hex');
    expect(JSON.stringify(bindA)).not.toContain(rawKeyHex);

    // 2. 尝试 A 的密钥不能拿去冒充尝试 B
    const crossAttempt = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: bindA.keyFilePath,
      bindingId: bindB.bindingId,
      attemptId: claimB.ref.attemptId,
      sessionId: bindB.sessionId,
      processEpoch: bindB.processEpoch,
      report: { seq: 1, state: 'running', observedAt: 1000 },
    });
    expect(crossAttempt.ok).toBe(false);

    // 3. 尝试 A 的密钥不能在 report 里篡改 sessionId / processEpoch / attemptId
    const wrongIdentity = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: bindA.keyFilePath,
      bindingId: bindA.bindingId,
      attemptId: claimA.ref.attemptId,
      sessionId: bindA.sessionId,
      processEpoch: bindA.processEpoch,
      report: { seq: 1, state: 'running', observedAt: 1000, sessionId: 'sess-b' },
    });
    expect(wrongIdentity.ok).toBe(false);

    // 4. 直接连接 status.sock 验证重放旧 challenge 证明和正文污染被拒
    const readJsonLine = async (iter: AsyncIterator<string>): Promise<Record<string, unknown>> => {
      const next = await iter.next();
      if (next.done) throw new Error('unexpected-eof');
      return JSON.parse(next.value) as Record<string, unknown>;
    };
    const sock1 = connect(channel.socketPath);
    openSockets.add(sock1);
    const it1 = createInterface({ input: sock1 })[Symbol.asyncIterator]();
    const ch1 = await readJsonLine(it1);
    const keyA = await fs.readFile(bindA.keyFilePath);
    const proof1 = createHmac('sha256', keyA)
      .update(`baton-status:1:${String(ch1.challenge)}:${bindA.bindingId}:${claimA.ref.attemptId}:${bindA.sessionId}:${bindA.processEpoch}`)
      .digest('hex');
    const authPayload = {
      version: 1,
      action: 'auth',
      bindingId: bindA.bindingId,
      attemptId: claimA.ref.attemptId,
      sessionId: bindA.sessionId,
      processEpoch: bindA.processEpoch,
      proof: proof1,
    };
    sock1.write(`${JSON.stringify(authPayload)}\n`);
    expect(await readJsonLine(it1)).toEqual({ version: 1, ok: true });

    // 正文污染（带 subject/prompt）被拒
    sock1.write(`${JSON.stringify({ version: 1, action: 'report', seq: 1, state: 'running', observedAt: 1000, subject: '私密正文' })}\n`);
    expect(await readJsonLine(it1)).toEqual({ version: 1, ok: false, error: 'rejected' });

    // 同一 proof1 在新连接上重放被拒
    const sock2 = connect(channel.socketPath);
    openSockets.add(sock2);
    const it2 = createInterface({ input: sock2 })[Symbol.asyncIterator]();
    await readJsonLine(it2); // 读取新的 challenge
    sock2.write(`${JSON.stringify(authPayload)}\n`);
    expect(await readJsonLine(it2)).toEqual({ version: 1, ok: false, error: 'rejected' });

    // 5. 订阅通道与每尝试通道隔离：尝试密钥不能握手 workbench.sock
    const winSock = connect(service.socketPath);
    openSockets.add(winSock);
    const winIt = createInterface({ input: winSock })[Symbol.asyncIterator]();
    const winCh = await readJsonLine(winIt);
    const badWinProof = createHmac('sha256', keyA).update(`baton:1:${String(winCh.challenge)}`).digest('hex');
    winSock.write(`${JSON.stringify({ version: 1, action: 'hello', proof: badWinProof })}\n`);
    expect(await readJsonLine(winIt)).toEqual({ version: 1, ok: false, error: 'rejected' });

    // 6. attemptId + seq 幂等去重、乱序忽略、冲突拒绝与吊销失效
    const ok1 = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: bindA.keyFilePath,
      bindingId: bindA.bindingId,
      attemptId: claimA.ref.attemptId,
      sessionId: bindA.sessionId,
      processEpoch: bindA.processEpoch,
      report: { seq: 2, state: 'running', observedAt: 2000 },
    });
    expect(ok1).toEqual({ ok: true, status: 'accepted' });

    const dup = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: bindA.keyFilePath,
      bindingId: bindA.bindingId,
      attemptId: claimA.ref.attemptId,
      sessionId: bindA.sessionId,
      processEpoch: bindA.processEpoch,
      report: { seq: 2, state: 'running', observedAt: 2000 },
    });
    expect(dup).toEqual({ ok: true, status: 'duplicate' });

    const stale = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: bindA.keyFilePath,
      bindingId: bindA.bindingId,
      attemptId: claimA.ref.attemptId,
      sessionId: bindA.sessionId,
      processEpoch: bindA.processEpoch,
      report: { seq: 1, state: 'starting', observedAt: 1500 },
    });
    expect(stale).toMatchObject({ ok: true, status: 'ignored', reasonCode: 'stale-sequence' });

    const conflict = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: bindA.keyFilePath,
      bindingId: bindA.bindingId,
      attemptId: claimA.ref.attemptId,
      sessionId: bindA.sessionId,
      processEpoch: bindA.processEpoch,
      report: { seq: 2, state: 'succeeded', observedAt: 2001 },
    });
    expect(conflict.ok).toBe(false);
    expect(receivedFrames).toHaveLength(1);

    await bindA.revoke();
    expect(bindA.revoked).toBe(true);
    const afterRevoke = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: bindA.keyFilePath,
      bindingId: bindA.bindingId,
      attemptId: claimA.ref.attemptId,
      sessionId: bindA.sessionId,
      processEpoch: bindA.processEpoch,
      report: { seq: 3, state: 'succeeded', observedAt: 3000 },
    });
    expect(afterRevoke.ok).toBe(false);
  }, 20_000);

  it('遵守 fresh 首次派发权、不可重发、rootSafe 权限边界与受控命令防 Shell 注入', async () => {
    const sandbox = createSandbox();
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);
    let buildCalls = 0;

    const executor = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([
        ['claude', makeAdapter(sandbox, {
          id: 'claude',
          mode: 'interactive',
          rootSafe: false,
          onBuild() { buildCalls++; },
        })],
        ['codex', makeAdapter(sandbox, {
          id: 'codex',
          badExecutable: '/bin/sh',
        })],
        ['pi', makeAdapter(sandbox, {
          id: 'pi',
          badCwd: sandbox.otherWork,
        })],
      ]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });

    // 1. fresh=false 无已有记录时绝不启动进程
    const replayClaim = makeClaim(sandbox, { fresh: false });
    const replayReceipt = await executor.start(replayClaim);
    expect(replayReceipt.state).toBe('unknown');
    expect(replayReceipt.reasonCode).toBe('already-started');
    expect(buildCalls).toBe(0);

    // 2. rootSafe=true 但适配器不支持 rootSafe → 拒绝
    const rootClaim = makeClaim(sandbox, { rootSafe: true });
    const rootReceipt = await executor.start(rootClaim);
    expect(rootReceipt.state).toBe('failed');
    expect(rootReceipt.reasonCode).toBe('permission-denied');
    expect(buildCalls).toBe(0);

    // 3. 拒绝 Shell 可执行文件（/bin/sh）与越界 cwd
    const shellReceipt = await executor.start(makeClaim(sandbox, { cli: 'codex' }));
    expect(shellReceipt.state).toBe('failed');
    expect(shellReceipt.reasonCode).toBe('launch-failed');

    const escapeReceipt = await executor.start(makeClaim(sandbox, { cli: 'pi' }));
    expect(escapeReceipt.state).toBe('failed');
    expect(escapeReceipt.reasonCode).toBe('launch-failed');

    // 4. 合法 fresh=true 仅启动一次；同尝试重复 fresh=true 被拒，fresh=false 复用原回执不增启
    const goodClaim = makeClaim(sandbox);
    const first = await executor.start(goodClaim);
    expect(first.state).toBe('delivered');
    expect(buildCalls).toBe(1);

    const dupFresh = await executor.start(goodClaim);
    expect(dupFresh.state).toBe('failed');
    expect(dupFresh.reasonCode).toBe('already-started');
    expect(buildCalls).toBe(1);

    const idempotent = await executor.start({ ...goodClaim, fresh: false });
    expect(idempotent.state).toBe('delivered');
    expect(idempotent.instanceId).toBe(first.instanceId);
    expect(buildCalls).toBe(1);
  }, 20_000);

  it('显式取消对接 Task 7 调度器：仅证实原进程停止才签发 stop-proven 解锁，窗格替换缺停止证明绝不误杀且不解锁', async () => {
    const sandbox = createSandbox();
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);

    const project: ProjectRef = { projectId: 'proj-cancel', rootBindingId: 'root-main' };
    const flow: Flow = {
      id: 'flow-cancel',
      version: '1.0.0',
      steps: [
        {
          id: 'step-a',
          phase: 'super-dev',
          roleId: 'dev',
          entry: 'auto',
          dependsOn: [],
          requiredPermissions: ['read', 'write'],
          readScopes: ['.'],
          writeScopes: ['.'],
        },
        {
          id: 'step-b',
          phase: 'super-dev',
          roleId: 'dev',
          entry: 'auto',
          dependsOn: ['step-a'],
          requiredPermissions: ['read', 'write'],
          readScopes: ['.'],
          writeScopes: ['.'],
        },
      ],
    };
    const team: Team = {
      id: 'team-cancel',
      version: '1.0.0',
      rulesVersion: '1.0.0',
      roles: [
        {
          roleId: 'dev',
          cli: 'claude',
          modelGroup: 'default-group',
          count: 1,
          permissions: ['read', 'write', 'coordinate'],
          rootSafe: true,
        },
      ],
    };
    const plan = compileRun(flow, team, project, 'local', {
      runId: 'run-cancel',
      workspaceRoots: { 'root-main': sandbox.work },
    });
    const scheduler = new Scheduler(new RunStore(sandbox.storeDir));
    await scheduler.registerRun(plan);

    const executor = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'interactive' })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });

    // 场景 A：正常启动 → cancel 真实停止进程 → stop-proven → Scheduler.cancel 解锁
    const claim1 = await scheduler.claim('run-cancel', 'step-a', randomUUID());
    const receipt1 = await executor.start(claim1);
    expect(receipt1.state).toBe('delivered');
    await vi.waitFor(() => expect(channel.getBinding(claim1.ref.attemptId)?.latestEvent()?.frame.state).toBe('running'));
    const runningObs1 = await executor.observe(claim1.ref);
    await scheduler.reconcile(runningObs1);

    const cancelObs1 = await executor.cancel(claim1.ref);
    expect(cancelObs1.state).toBe('cancelled');
    expect(cancelObs1.evidence).toBe('stop-proven');
    expect(cancelObs1.instance).toEqual({
      instanceId: receipt1.instanceId,
      processEpoch: receipt1.processEpoch,
    });

    const cancelRes1 = await scheduler.cancel({
      ref: claim1.ref,
      backend: 'local',
      roleId: claim1.roleId,
      phase: claim1.phase,
      ownerEpoch: claim1.ownerEpoch,
      actorPermissions: ['coordinate'],
      observation: cancelObs1,
    });
    expect(cancelRes1.decision.kind).toBe('accept');
    expect(cancelRes1.decision.releaseLease).toBe(true);

    // 场景 B：重试新尝试，但窗格被陌生进程替换后调用 cancel：绝不误杀陌生进程，且返回 unverified 不解锁
    const claim2 = await scheduler.retry({
      projectId: claim1.ref.projectId,
      runId: claim1.ref.runId,
      taskId: claim1.ref.taskId,
      previousAttemptId: claim1.ref.attemptId,
      requestId: randomUUID(),
      backend: 'local',
      roleId: claim1.roleId,
      phase: claim1.phase,
      actorPermissions: ['coordinate'],
    });
    const receipt2 = await executor.start(claim2);
    expect(receipt2.state).toBe('delivered');
    const binding2 = executor.getTmuxBinding(claim2.ref)!;

    runIsolatedTmux(sandbox, [
      'respawn-pane', '-k', '-t', binding2.paneId,
      '--', process.execPath, '-e', 'setInterval(() => {}, 1000)',
    ]);
    const replacement = await inspectTmuxPane(binding2, { tmuxBin: TMUX_BIN, homeDir: sandbox.tmpHome });
    expect(replacement.status).toBe('pane-reused');
    const strangerPid = replacement.panePid!;

    const cancelObs2 = await executor.cancel(claim2.ref);
    expect(cancelObs2.state).toBe('unknown');
    expect(cancelObs2.evidence).toBe('unverified');
    expect(cancelObs2.reasonCode).toBe('identity-mismatch');

    // 陌生进程未被误杀
    expect(() => process.kill(strangerPid, 0)).not.toThrow();

    const cancelRes2 = await scheduler.cancel({
      ref: claim2.ref,
      backend: 'local',
      roleId: claim2.roleId,
      phase: claim2.phase,
      ownerEpoch: claim2.ownerEpoch,
      actorPermissions: ['coordinate'],
      observation: cancelObs2,
    });
    expect(cancelRes2.decision.kind).toBe('verify');
    expect(cancelRes2.decision.releaseLease).toBe(false);
  }, 20_000);

  it('区分按 ID 恢复、无头回协调会话、无 tmux 准备指引、外部终端手动入口，并声明不自动改宿主 Hook 的持久通知路径', async () => {
    const sandbox = createSandbox();
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);

    // 1. 无头工作单元（interactive=false）定位回到原协调会话，不伪称有交互终端
    const executor = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'headless-ok', interactive: false })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
      coordinatorOrigin: {
        coordinatorSessionId: 'coord-sess-1',
        workspaceBindingId: 'root-main',
        projectId: 'proj-1',
        workspaceKey: sandbox.workKey,
      },
    });

    const headlessClaim = makeClaim(sandbox);
    const headlessReceipt = await executor.start(headlessClaim);
    expect(headlessReceipt.state).toBe('delivered');
    await vi.waitFor(() => expect(channel.getBinding(headlessClaim.ref.attemptId)?.latestEvent()?.frame.state).toBe('running'));

    const headlessFocus = await executor.focusAttempt(headlessClaim.ref);
    expect(headlessFocus).toMatchObject({
      status: 'manual-entry-required',
      mode: 'coordinator-session',
      coordinatorSessionId: 'coord-sess-1',
      workspaceBindingId: 'root-main',
      interactiveTerminal: false,
      verifiedActive: false,
    });
    const stoppedHeadless = await executor.cancel(headlessClaim.ref);
    expect(stoppedHeadless.evidence).toBe('stop-proven');

    // 2. 按精确 ID 恢复已退出会话与存活原会话分开，且拒绝 --last
    const exactResume = await focusOrigin({
      kind: 'resume-by-id',
      ref: headlessClaim.ref,
      resume: {
        sessionId: 'sess-exact-42',
        executable: process.execPath,
        argv: [sandbox.fakeCliPath, '--resume', 'sess-exact-42'],
        workspaceBindingId: 'root-main',
      },
    });
    expect(exactResume).toMatchObject({
      status: 'resume-ready',
      mode: 'resume-by-id',
      sessionId: 'sess-exact-42',
    });

    const lastResume = await focusOrigin({
      kind: 'resume-by-id',
      ref: headlessClaim.ref,
      resume: {
        sessionId: 'sess-exact-42',
        executable: process.execPath,
        argv: [sandbox.fakeCliPath, '--last'],
        workspaceBindingId: 'root-main',
      },
    });
    expect(lastResume.status).toBe('unlocated');
    expect(lastResume.reasonCode).toBe('invalid-resume-args');

    // 3. 无 tmux 时给准备指引，不接管用户终端
    const missingTmux = await focusOrigin(
      {
        kind: 'tmux',
        expectedProjectId: 'proj-1',
        expectedWorkspaceKey: sandbox.workKey,
        candidates: [],
      },
      { tmuxBin: '/nonexistent/tmux-missing-bin', homeDir: sandbox.tmpHome },
    );
    expect(missingTmux.status).toBe('tmux-unavailable');
    expect(missingTmux.reasonCode).toBe('tmux-missing');
    expect(missingTmux.guidance).toMatchObject({
      prerequisite: 'tmux',
      takesOverUserTerminal: false,
    });

    // 4. 外部系统终端必须提供受支持的用户主动进入路径
    const externalEntry = await focusOrigin({
      kind: 'external-terminal',
      ref: headlessClaim.ref,
      projectId: 'proj-1',
      workspaceBindingId: 'root-main',
      sessionId: 'ext-1',
      entrySupported: true,
      guidance: '请在原终端切回工作区 root-main 的会话 ext-1',
    });
    expect(externalEntry).toMatchObject({
      status: 'manual-entry-required',
      mode: 'user-entry',
      workspaceBindingId: 'root-main',
      sessionId: 'ext-1',
    });

    // 5. 持久通知策略：明确确认、取消、卸载路径，绝不自动改动宿主 Hook
    const plan = describePersistentNotificationPlan('claude');
    expect(plan.modifiesHostConfigAutomatically).toBe(false);
    expect(plan.requiresUserConfirmation).toBe(true);
    expect(plan.cancelable).toBe(true);
    expect(plan.confirmationSummary.length).toBeGreaterThan(0);
    expect(plan.cancelPath.length).toBeGreaterThan(0);
    expect(plan.uninstallSteps.length).toBeGreaterThan(0);
    expect(plan.allowedFields).not.toContain('subject');
    expect(plan.allowedFields).not.toContain('prompt');
  }, 20_000);

  it('真实独立服务子进程退出重连且重启后的 LocalExecutor 仍保留原 tmux 会话绑定并拒绝重复启动与泄密参数', async () => {
    const sandbox = createSandbox();
    const serviceEntry = fileURLToPath(new URL('../../src/workbench/service.ts', import.meta.url));
    const serviceHome = join(sandbox.root, 'sh');
    mkdirSync(serviceHome, { mode: 0o700 });

    const startDetachedService = async () => {
      const child = spawn(process.execPath, ['--import', 'tsx', serviceEntry, serviceHome, '--bootstrap-fd3'], {
        env: cleanTmuxEnv(sandbox.tmpHome),
        stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
      });
      trackHost(child);
      const pipe = child.stdio[3];
      if (!(pipe instanceof Readable)) throw new Error('missing-fd3');
      const chunks: Buffer[] = [];
      for await (const chunk of pipe) chunks.push(chunk);
      expect(Buffer.concat(chunks).length).toBe(32);
      return child;
    };

    // 1. 启动独立服务子进程 1，窗口连接握手
    const svc1 = await startDetachedService();
    const svc1Exited = once(svc1, 'close');
    const winA = await connectWindow(serviceHome);
    const reqA = { version: 1, requestId: randomUUID(), action: 'health', params: {} };
    winA.send(reqA);
    expect(await winA.read()).toEqual({ version: 1, requestId: reqA.requestId, ok: true });

    // 2. 同时在专属 tmux 服务启动受控伪交互进程，再终止独立服务子进程 1 并启动服务子进程 2
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);
    const exec1 = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'interactive' })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });
    const claim = makeClaim(sandbox);
    const receipt = await exec1.start(claim);
    expect(receipt.state).toBe('delivered');
    const binding = exec1.getTmuxBinding(claim.ref)!;

    svc1.kill('SIGTERM');
    await svc1Exited;

    // 独立服务退出后，专属 tmux 原会话与受控进程依然精确存活
    const aliveMid = await inspectTmuxPane(binding, { tmuxBin: TMUX_BIN, homeDir: sandbox.tmpHome });
    expect(aliveMid.status).toBe('alive');
    expect(aliveMid.panePid).toBe(binding.panePid);

    // 启动独立服务子进程 2，窗口 B 成功重连
    const svc2 = await startDetachedService();
    const svc2Exited = once(svc2, 'close');
    try {
      const winB = await connectWindow(serviceHome);
      const reqB = { version: 1, requestId: randomUUID(), action: 'health', params: {} };
      winB.send(reqB);
      expect(await winB.read()).toEqual({ version: 1, requestId: reqB.requestId, ok: true });
    } finally {
      svc2.kill('SIGTERM');
      await svc2Exited;
    }

    // 3. 新建 LocalExecutor 实例（模拟冷恢复）：从最小 0600 持久化绑定恢复，拒绝重发且仍能精确聚焦原会话
    const exec2 = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([
        ['claude', makeAdapter(sandbox, { mode: 'interactive' })],
        ['agy', {
          id: 'agy',
          capabilities: {
            discover: true, launch: true, exactResume: false, statusChannel: true,
            waitingUser: false, focusOrigin: false, rootSafe: false, gracefulStop: true,
          },
          buildStartCommand(ctx) {
            // 故意模拟有缺陷适配器试图把凭据文件内容塞进命令行参数，应被 LocalExecutor 拦截
            const leaked = execFileSync('/bin/cat', [ctx.attemptKeyFilePath]).toString('hex');
            return {
              executable: process.execPath,
              args: [sandbox.fakeCliPath, '--bad-secret', leaked],
              cwd: ctx.workspaceRoot,
              interactive: false,
            };
          },
        }],
      ]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });

    const dupAfterRestart = await exec2.start(claim);
    expect(dupAfterRestart.state).toBe('failed');
    expect(dupAfterRestart.reasonCode).toBe('already-started');

    const focusAfterRestart = await exec2.focusAttempt(claim.ref);
    expect(focusAfterRestart.status).toBe('focused');
    expect(focusAfterRestart.matched?.panePid).toBe(binding.panePid);

    // 4. 校验适配器企图把密钥塞进命令行参数时直接拒绝启动且不留活跃绑定
    const leakClaim = makeClaim(sandbox, {
      cli: 'agy',
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-leak', attemptId: 'att-leak' },
    });
    const leakReceipt = await exec2.start(leakClaim);
    expect(leakReceipt.state).toBe('failed');
    expect(leakReceipt.reasonCode).toBe('launch-failed');
    expect(channel.getBinding('att-leak')).toBeUndefined();

    // 验证持久化文件权限严格为 0600 且不含任何凭据密钥
    const persistedPath = join(sandbox.home, 'local-execution-bindings.json');
    expect(statSync(persistedPath).mode & 0o777).toBe(0o600);
    const persistedText = await fs.readFile(persistedPath, 'utf8');
    expect(persistedText).not.toContain('keyFilePath');
  }, 20_000);

  it('加固边界：同尝试并发 start 仅启动一次、重启后 cancel 序号不倒退、普通 cancelled 不锁死通道、parseReceipt 拒正文与不成对实例', async () => {
    const sandbox = createSandbox();
    const triggerDir = join(sandbox.root, 'tr2');
    mkdirSync(triggerDir, { mode: 0o700 });
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);

    // 1. parseReceipt 拒收正文污染和不成对的 instanceId/processEpoch
    expect(() => parseReceipt({
      requestId: randomUUID(),
      ref: { projectId: 'p', runId: 'r', taskId: 't', attemptId: 'a' },
      source: 'local',
      ownerEpoch: 1,
      state: 'delivered',
      observedAt: 100,
      subject: '私密正文',
    })).toThrow('invalid-receipt');
    expect(() => parseReceipt({
      requestId: randomUUID(),
      ref: { projectId: 'p', runId: 'r', taskId: 't', attemptId: 'a' },
      source: 'local',
      ownerEpoch: 1,
      state: 'delivered',
      observedAt: 100,
      instanceId: 'loc-1',
    })).toThrow('invalid-receipt');

    // 2. 并发两次 fresh=true 启动同一尝试，只允许启动一个进程
    let concurrentBuilds = 0;
    const executor = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([
        ['claude', makeAdapter(sandbox, {
          id: 'claude',
          mode: 'interactive',
          triggerDir,
          onBuild() { concurrentBuilds++; },
        })],
        ['codex', {
          id: 'codex',
          capabilities: {
            discover: true, launch: true, exactResume: false, statusChannel: true,
            waitingUser: false, focusOrigin: false, rootSafe: false, gracefulStop: true,
          },
          buildStartCommand(ctx) {
            return {
              executable: process.execPath,
              args: [sandbox.fakeCliPath],
              cwd: ctx.workspaceRoot,
              env: { TMUX: '/tmp/hijack,1,0' },
              interactive: false,
            };
          },
        }],
      ]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });

    // 拒绝适配器注入保留环境变量 TMUX
    const envHijack = await executor.start(makeClaim(sandbox, {
      cli: 'codex',
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-hijack', attemptId: 'att-hijack' },
    }));
    expect(envHijack.state).toBe('failed');
    expect(envHijack.reasonCode).toBe('launch-failed');

    const raceClaim = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-race', attemptId: 'att-race' },
    });
    const [r1, r2] = await Promise.all([executor.start(raceClaim), executor.start(raceClaim)]);
    expect([r1.state, r2.state].sort()).toEqual(['delivered', 'failed']);
    expect(concurrentBuilds).toBe(1);

    // 3. 收到 seq=1 和 seq=2 后，新建 LocalExecutor 冷恢复并 cancel，seq 必须严格大于 2
    const binding = channel.getBinding(raceClaim.ref.attemptId)!;
    await vi.waitFor(() => expect(binding.latestEvent()?.frame.seq).toBe(1));
    writeFileSync(join(triggerDir, 'step2'), '1', { mode: 0o600 });
    await vi.waitFor(() => expect(binding.latestEvent()?.frame.seq).toBe(2));

    // 等待异步持久化落盘后新建冷恢复实例
    await executor.flushPersistence();
    const coldExec = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'interactive' })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });
    const cancelObs = await coldExec.cancel(raceClaim.ref);
    expect(cancelObs.evidence).toBe('stop-proven');
    expect(cancelObs.seq).toBeGreaterThan(2);

    // 4. 状态通道收到普通 cancelled 帧（非 stop-proven）后，不锁死该绑定，仍允许原持有者发出合法终结 succeeded
    const claimC = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-c', attemptId: 'att-c' },
    });
    const bindC = await bindAttempt(channel, {
      claim: claimC,
      sessionId: 'sess-c',
      instanceId: 'inst-c',
      processEpoch: 9,
    });
    const plainCancel = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: bindC.keyFilePath,
      bindingId: bindC.bindingId,
      attemptId: claimC.ref.attemptId,
      sessionId: bindC.sessionId,
      processEpoch: bindC.processEpoch,
      report: { seq: 1, state: 'cancelled', observedAt: 1000 },
    });
    expect(plainCancel).toEqual({ ok: true, status: 'accepted' });
    const lateSuccess = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: bindC.keyFilePath,
      bindingId: bindC.bindingId,
      attemptId: claimC.ref.attemptId,
      sessionId: bindC.sessionId,
      processEpoch: bindC.processEpoch,
      report: { seq: 2, state: 'succeeded', observedAt: 1001 },
    });
    expect(lateSuccess).toEqual({ ok: true, status: 'accepted' });
    await bindC.revoke();

    // 5. 持久化绑定文件被篡改（含多余正文或损坏 JSON）时安全忽略，不崩溃、不凭猜测恢复
    const corruptHome = join(sandbox.root, 'ch');
    mkdirSync(corruptHome, { mode: 0o700 });
    writeFileSync(
      join(corruptHome, 'local-execution-bindings.json'),
      JSON.stringify({ version: 1, nextEpoch: 2, entries: [{ ref: claimC.ref, subject: '私密正文' }] }),
      { mode: 0o600 },
    );
    const corruptExec = new LocalExecutor({
      home: corruptHome,
      adapters: new Map(),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });
    const corruptObs = await corruptExec.observe(claimC.ref);
    expect(corruptObs.state).toBe('unknown');
    expect(corruptObs.evidence).toBe('unverified');
    expect(corruptObs.reasonCode).toBe('source-unavailable');
  }, 20_000);

  it('返工缺口1：不先调 observe/focus 时，换窗格进程或重建同名服务后已有连接与新连接回报立即可拒，且并发 bindAttempt 仅一胜', async () => {
    const sandbox = createSandbox();
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);
    const service = await serveWorkbench(sandbox.home, {}, { statusChannel: channel });
    activeServices.push(service);

    const win = await connectWindow(sandbox.home);
    const subId = randomUUID();
    win.send({ version: 1, requestId: subId, action: 'subscribe', params: { runId: 'run-1' } });
    expect(await win.read()).toEqual({ version: 1, requestId: subId, ok: true });

    const receivedByChannel: StatusFrame[] = [];
    channel.subscribe(frame => receivedByChannel.push(frame));

    const executor = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive' })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });

    // 1. 并发同尝试 bindAttempt，在首次 await 两侧绝不能双赢
    const raceBindClaim = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-bind-race', attemptId: 'att-bind-race' },
    });
    const bindResults = await Promise.allSettled([
      bindAttempt(channel, {
        claim: raceBindClaim,
        sessionId: 'sess-race-1',
        instanceId: 'inst-race-1',
        processEpoch: 1,
      }),
      bindAttempt(channel, {
        claim: raceBindClaim,
        sessionId: 'sess-race-2',
        instanceId: 'inst-race-2',
        processEpoch: 2,
      }),
    ]);
    const bindWins = bindResults.filter(r => r.status === 'fulfilled');
    expect(bindWins).toHaveLength(1);
    if (bindWins[0]?.status === 'fulfilled') await bindWins[0].value.revoke();

    // 2. 启动受控进程并建立一条已认证的持久连接发 seq=1 running
    const claim = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-live-auth', attemptId: 'att-live-auth' },
    });
    const receipt = await executor.start(claim);
    expect(receipt.state).toBe('delivered');
    const tmuxBinding = executor.getTmuxBinding(claim.ref)!;
    const attemptBinding = channel.getBinding(claim.ref.attemptId)!;
    expect(attemptBinding).toBeDefined();

    const readJsonLine = async (iter: AsyncIterator<string>): Promise<Record<string, unknown>> => {
      const next = await iter.next();
      if (next.done) throw new Error('unexpected-eof');
      return JSON.parse(next.value) as Record<string, unknown>;
    };

    const persistentSock = connect(channel.socketPath);
    openSockets.add(persistentSock);
    const persistentIt = createInterface({ input: persistentSock })[Symbol.asyncIterator]();
    const ch = await readJsonLine(persistentIt);
    const keyBytes = await fs.readFile(attemptBinding.keyFilePath);
    const proof = createHmac('sha256', keyBytes)
      .update(`baton-status:1:${String(ch.challenge)}:${attemptBinding.bindingId}:${claim.ref.attemptId}:${attemptBinding.sessionId}:${attemptBinding.processEpoch}`)
      .digest('hex');
    persistentSock.write(`${JSON.stringify({
      version: 1,
      action: 'auth',
      bindingId: attemptBinding.bindingId,
      attemptId: claim.ref.attemptId,
      sessionId: attemptBinding.sessionId,
      processEpoch: attemptBinding.processEpoch,
      proof,
    })}\n`);
    expect(await readJsonLine(persistentIt)).toEqual({ version: 1, ok: true });

    persistentSock.write(`${JSON.stringify({ version: 1, action: 'report', seq: 1, state: 'running', observedAt: 1000 })}\n`);
    expect(await readJsonLine(persistentIt)).toEqual({ version: 1, ok: true, status: 'accepted' });
    const winMsg1 = await win.read();
    expect(winMsg1).toMatchObject({ version: 1, event: 'status', frame: { ref: claim.ref, state: 'running', seq: 1 } });

    // 3. 绝不先调用 observe/focus！直接原位 respawn-pane 换掉窗格进程
    runIsolatedTmux(sandbox, [
      'respawn-pane', '-k', '-t', tmuxBinding.paneId,
      '--', process.execPath, '-e', 'setInterval(() => {}, 1000)',
    ]);

    // 已有持久连接继续发 seq=2 succeeded：必须在接收回报时实时验出身份失效并拒绝，绝不推给窗口或推进序号
    persistentSock.write(`${JSON.stringify({ version: 1, action: 'report', seq: 2, state: 'succeeded', observedAt: 2000 })}\n`);
    const rejectedReply = await readJsonLine(persistentIt);
    expect(rejectedReply).toEqual({ version: 1, ok: false, error: 'rejected' });
    expect(attemptBinding.revoked).toBe(true);
    expect(attemptBinding.latestEvent()?.frame.seq).toBe(1);
    expect(attemptBinding.latestEvent()?.frame.state).toBe('running');
    expect(receivedByChannel.filter(f => f.ref.attemptId === claim.ref.attemptId)).toHaveLength(1);

    // 4. 再测试不先调用 observe/focus 直接重建同名 tmux 服务（$0/%0 重生但 serverPid 改变）
    const claim2 = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-reborn', attemptId: 'att-reborn' },
    });
    expect((await executor.start(claim2)).state).toBe('delivered');
    const tmuxBinding2 = executor.getTmuxBinding(claim2.ref)!;
    const binding2 = channel.getBinding(claim2.ref.attemptId)!;
    const ok2 = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: binding2.keyFilePath,
      bindingId: binding2.bindingId,
      attemptId: claim2.ref.attemptId,
      sessionId: binding2.sessionId,
      processEpoch: binding2.processEpoch,
      report: { seq: 1, state: 'running', observedAt: 3000 },
    });
    expect(ok2).toEqual({ ok: true, status: 'accepted' });

    await killTmuxServer(sandbox.tmuxConfig);
    runIsolatedTmux(sandbox, [
      'new-session', '-d', '-s', tmuxBinding2.sessionName, '-c', sandbox.work,
      '--', process.execPath, '-e', 'setInterval(() => {}, 1000)',
    ]);

    // 不先调 observe/focus，直接发 seq=2 succeeded：必须当场拒收并吊销
    const spoofAfterReborn = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: binding2.keyFilePath,
      bindingId: binding2.bindingId,
      attemptId: claim2.ref.attemptId,
      sessionId: binding2.sessionId,
      processEpoch: binding2.processEpoch,
      report: { seq: 2, state: 'succeeded', observedAt: 4000 },
    });
    expect(spoofAfterReborn).toEqual({ ok: false, error: 'rejected' });
    expect(binding2.revoked).toBe(true);
    expect(binding2.latestEvent()?.frame.seq).toBe(1);
  }, 20_000);

  it('返工缺口2：证明失败或出生时间缺失不得签发 stop-proven；未知取消不掐断原持有者迟到回报；无头异步 spawn 错误不崩服务', async () => {
    const sandbox = createSandbox();
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);

    // 1. 出生时间缺失的绑定绝不能误判 exited 或 alive
    const incompleteExec = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive' })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });
    const claimAlive = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-probe', attemptId: 'att-probe' },
    });
    expect((await incompleteExec.start(claimAlive)).state).toBe('delivered');
    const liveBinding = incompleteExec.getTmuxBinding(claimAlive.ref)!;

    const missingStartInspect = await inspectTmuxPane(
      { ...liveBinding, paneStartedAt: '' },
      { tmuxBin: TMUX_BIN, homeDir: sandbox.tmpHome },
    );
    expect(missingStartInspect.status).toBe('unverifiable');

    const missingServerStartInspect = await inspectTmuxPane(
      { ...liveBinding, serverStartedAt: '' },
      { tmuxBin: TMUX_BIN, homeDir: sandbox.tmpHome },
    );
    expect(missingServerStartInspect.status).toBe('unverifiable');

    // 2. 未知取消（如 cancel 时暂时无法核实 tmux 或超时未停）绝不能提前吊销原持有者状态通道，允许合法迟到回报
    const attemptBinding = channel.getBinding(claimAlive.ref.attemptId)!;
    const cancelUnverifiableExec = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive' })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      // 模拟 cancel 期间查询工具暂时不可用（tmux 二进制缺失）
      tmux: { socketPath: sandbox.tmuxSocket, tmuxBin: '/nonexistent/tmux-temporarily-down', homeDir: sandbox.tmpHome },
    });
    // 用同一个内存执行器在 ignore-term 场景下测超时未停也保留通道
    const ignoreExec = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([
        ['pi', makeAdapter(sandbox, { id: 'pi', mode: 'silent-alive', interactive: true })],
      ]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: { socketPath: sandbox.tmuxSocket, tmuxBin: '/nonexistent/tmux-down', homeDir: sandbox.tmpHome },
    });
    void ignoreExec;

    const unprovenCancel = await cancelUnverifiableExec.cancel(claimAlive.ref);
    expect(unprovenCancel.state).toBe('unknown');
    expect(unprovenCancel.evidence).toBe('unverified');
    expect(attemptBinding.revoked).toBe(false);

    // 原进程仍精确存活，随后发出合法迟到回报必须被正常接收！
    const lateReport = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: attemptBinding.keyFilePath,
      bindingId: attemptBinding.bindingId,
      attemptId: claimAlive.ref.attemptId,
      sessionId: attemptBinding.sessionId,
      processEpoch: attemptBinding.processEpoch,
      report: { seq: 1, state: 'succeeded', observedAt: Date.now() },
    });
    expect(lateReport).toEqual({ ok: true, status: 'accepted' });

    // 3. 无头 spawn 异步 error（如非可执行二进制格式触发 ENOEXEC）不得崩服务、不得伪造 delivered
    const badBin = join(sandbox.root, 'b', 'not-a-binary');
    writeFileSync(badBin, '\x00\x01\x02invalid-binary', { mode: 0o700 });
    const badSpawnExec = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([
        ['agy', makeAdapter(sandbox, { id: 'agy', interactive: false, badExecutable: badBin })],
      ]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });
    const badSpawnClaim = makeClaim(sandbox, {
      cli: 'agy',
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-bad-spawn', attemptId: 'att-bad-spawn' },
    });
    const badSpawnReceipt = await badSpawnExec.start(badSpawnClaim);
    expect(badSpawnReceipt.state).toBe('failed');
    expect(badSpawnReceipt.reasonCode).toBe('launch-failed');
    expect(channel.getBinding(badSpawnClaim.ref.attemptId)).toBeUndefined();
  }, 20_000);

  it('返工缺口3a：独立测试服务子进程退出并重建（零共享内存对象），原伪交互进程无需重发即可重鉴别续传后续状态、聚焦与取消', async () => {
    const sandbox = createSandbox();
    const triggerDir = join(sandbox.root, 'tr-restart');
    mkdirSync(triggerDir, { mode: 0o700 });

    const serviceUrl = new URL('../../src/workbench/service.ts', import.meta.url).href;
    const channelUrl = new URL('../../src/workbench/execution/status-channel.ts', import.meta.url).href;
    const localUrl = new URL('../../src/workbench/execution/local.ts', import.meta.url).href;

    // 独立测试服务托管脚本：由独立 OS 子进程装配真实 serveWorkbench + createStatusChannel + LocalExecutor
    const hostScript = join(sandbox.root, 'b', 'isolated-service-host.mjs');
    writeFileSync(
      hostScript,
      `
import { createInterface } from 'node:readline';
import { serveWorkbench } from ${JSON.stringify(serviceUrl)};
import { createStatusChannel } from ${JSON.stringify(channelUrl)};
import { LocalExecutor } from ${JSON.stringify(localUrl)};

const cfg = JSON.parse(process.argv[2]);
const channel = await createStatusChannel(cfg.home);
const service = await serveWorkbench(cfg.home, {}, { statusChannel: channel, closeStatusChannelOnClose: true });
const adapter = {
  id: 'claude',
  capabilities: {
    discover: true, launch: true, exactResume: true, statusChannel: true,
    waitingUser: true, focusOrigin: true, rootSafe: true, gracefulStop: true,
  },
  buildStartCommand(ctx) {
    return {
      executable: process.execPath,
      args: [cfg.fakeCliPath],
      cwd: ctx.workspaceRoot,
      env: { FAKE_MODE: 'interactive', FAKE_TRIGGER_DIR: cfg.triggerDir },
      interactive: true,
    };
  },
  buildResumeCommand(ctx) {
    return {
      executable: process.execPath,
      args: [cfg.fakeCliPath, '--resume', ctx.sessionId],
      cwd: ctx.workspaceRoot,
      interactive: true,
    };
  },
};

const executor = new LocalExecutor({
  home: cfg.home,
  adapters: new Map([['claude', adapter]]),
  workspaceRoots: new Map([['root-main', cfg.work]]),
  statusChannel: channel,
  tmux: cfg.tmuxConfig,
});
await executor.recover?.();

const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
send({ event: 'ready', pid: process.pid, socketPath: service.socketPath, statusSocketPath: channel.socketPath });

const shutdown = async () => {
  await executor.flushPersistence();
  await service.close();
  process.exit(0);
};
process.once('SIGTERM', () => { void shutdown(); });
process.once('SIGINT', () => { void shutdown(); });

const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  const req = JSON.parse(line);
  try {
    let result;
    if (req.cmd === 'start') {
      result = await executor.start(req.claim);
    } else if (req.cmd === 'binding') {
      const b = channel.getBinding(req.attemptId);
      result = b ? { bindingId: b.bindingId, keyFilePath: b.keyFilePath, sessionId: b.sessionId, processEpoch: b.processEpoch } : null;
    } else if (req.cmd === 'tmux') {
      result = executor.getTmuxBinding(req.ref) ?? null;
    } else if (req.cmd === 'observe') {
      result = await executor.observe(req.ref);
    } else if (req.cmd === 'focus') {
      result = await executor.focusAttempt(req.ref);
    } else if (req.cmd === 'cancel') {
      result = await executor.cancel(req.ref);
    }
    send({ id: req.id, ok: true, result });
  } catch (err) {
    send({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}
`.trimStart(),
      { mode: 0o600 },
    );

    const launchHost = async () => {
      const cfg = {
        home: sandbox.home,
        work: sandbox.work,
        fakeCliPath: sandbox.fakeCliPath,
        triggerDir,
        tmuxConfig: sandbox.tmuxConfig,
      };
      const child = spawn(process.execPath, ['--import', 'tsx', hostScript, JSON.stringify(cfg)], {
        env: cleanTmuxEnv(sandbox.tmpHome),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      trackHost(child);
      const rl = createInterface({ input: child.stdout! });
      const iter = rl[Symbol.asyncIterator]();
      const nextJson = async () => {
        const res = await iter.next();
        if (res.done) throw new Error('host-eof');
        return JSON.parse(res.value);
      };
      const ready = await nextJson();
      expect(ready.event).toBe('ready');
      let reqCounter = 1;
      const call = async (payload: Record<string, unknown>) => {
        const id = reqCounter++;
        child.stdin!.write(`${JSON.stringify({ id, ...payload })}\n`);
        const reply = await nextJson();
        if (!reply.ok) throw new Error(reply.error);
        return reply.result;
      };
      const stop = async () => {
        const exited = once(child, 'close');
        child.kill('SIGTERM');
        await exited;
        rl.close();
      };
      return { child, pid: ready.pid as number, call, stop };
    };

    // 1. 启动独立测试服务子进程 #1，窗口 W1 订阅并收到 seq=1 running
    const host1 = await launchHost();
    const claim = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-host-restart', attemptId: 'att-host-restart' },
    });
    const win1 = await connectWindow(sandbox.home);
    const sub1 = randomUUID();
    win1.send({ version: 1, requestId: sub1, action: 'subscribe', params: { runId: 'run-1' } });
    expect(await win1.read()).toEqual({ version: 1, requestId: sub1, ok: true });

    const receipt = await host1.call({ cmd: 'start', claim });
    expect(receipt.state).toBe('delivered');
    const bindingInfo1 = await host1.call({ cmd: 'binding', attemptId: claim.ref.attemptId });
    const tmuxInfo1 = await host1.call({ cmd: 'tmux', ref: claim.ref });
    expect(bindingInfo1).toBeTruthy();
    expect(tmuxInfo1).toBeTruthy();

    const frame1 = await win1.read();
    expect(frame1).toMatchObject({ version: 1, event: 'status', frame: { ref: claim.ref, state: 'running', seq: 1 } });

    // 2. 受控关闭独立服务子进程 #1（完全释放内存对象！）
    win1.socket.destroy();
    await host1.stop();

    // 原伪交互进程仍在专属 tmux 中精确存活
    const aliveMid = await inspectTmuxPane(tmuxInfo1, { tmuxBin: TMUX_BIN, homeDir: sandbox.tmpHome });
    expect(aliveMid.status).toBe('alive');
    expect(aliveMid.panePid).toBe(tmuxInfo1.panePid);

    // 3. 在同一私有 HOME 重建全新独立服务子进程 #2（不同 PID，零共享内存）
    const host2 = await launchHost();
    expect(host2.pid).not.toBe(host1.pid);
    try {
      const win2 = await connectWindow(sandbox.home);
      const sub2 = randomUUID();
      win2.send({ version: 1, requestId: sub2, action: 'subscribe', params: { runId: 'run-1' } });
      expect(await win2.read()).toEqual({ version: 1, requestId: sub2, ok: true });

      // 3a. 重启后同语义旧序号 seq=1 幂等去重、异语义 seq=1 冲突拒绝、错误 sessionId 拒绝，均不污染新窗口
      const dupSeq1 = await sendAttemptStatus({
        socketPath: join(sandbox.home, 'status.sock'),
        keyFilePath: bindingInfo1.keyFilePath,
        bindingId: bindingInfo1.bindingId,
        attemptId: claim.ref.attemptId,
        sessionId: bindingInfo1.sessionId,
        processEpoch: bindingInfo1.processEpoch,
        report: {
          seq: 1,
          state: 'running',
          observedAt: 1000,
          actualModelRef: 'model-fake-1',
          requiredAction: 'none',
        },
      });
      expect(dupSeq1).toEqual({ ok: true, status: 'duplicate' });

      const conflictSeq1 = await sendAttemptStatus({
        socketPath: join(sandbox.home, 'status.sock'),
        keyFilePath: bindingInfo1.keyFilePath,
        bindingId: bindingInfo1.bindingId,
        attemptId: claim.ref.attemptId,
        sessionId: bindingInfo1.sessionId,
        processEpoch: bindingInfo1.processEpoch,
        report: { seq: 1, state: 'succeeded', observedAt: 1001 },
      });
      expect(conflictSeq1).toEqual({ ok: false, error: 'rejected' });

      const wrongIdRes = await sendAttemptStatus({
        socketPath: join(sandbox.home, 'status.sock'),
        keyFilePath: bindingInfo1.keyFilePath,
        bindingId: bindingInfo1.bindingId,
        attemptId: claim.ref.attemptId,
        sessionId: 'sess-wrong',
        processEpoch: bindingInfo1.processEpoch,
        report: { seq: 2, state: 'succeeded', observedAt: 2000 },
      });
      expect(wrongIdRes).toEqual({ ok: false, error: 'rejected' });

      // 3b. 触发原伪交互进程无需重发，重新向子进程 #2 鉴权发送 seq=2 waiting-user，W2 正常收到！
      writeFileSync(join(triggerDir, 'step2'), '1', { mode: 0o600 });
      const frame2 = await win2.read();
      expect(frame2).toMatchObject({
        version: 1,
        event: 'status',
        frame: { ref: claim.ref, state: 'waiting-user', seq: 2 },
      });

      // seq=2 之后再发旧序号 seq=1，必须按 stale-sequence 忽略而不污染新窗口
      const staleAfterSeq2 = await sendAttemptStatus({
        socketPath: join(sandbox.home, 'status.sock'),
        keyFilePath: bindingInfo1.keyFilePath,
        bindingId: bindingInfo1.bindingId,
        attemptId: claim.ref.attemptId,
        sessionId: bindingInfo1.sessionId,
        processEpoch: bindingInfo1.processEpoch,
        report: { seq: 1, state: 'running', observedAt: 1000 },
      });
      expect(staleAfterSeq2).toEqual({ ok: true, status: 'ignored', reasonCode: 'stale-sequence' });

      // 3c. 子进程 #2 仍能聚焦原窗格并正常取消证实停止
      const focused2 = await host2.call({ cmd: 'focus', ref: claim.ref });
      expect(focused2.status).toBe('focused');
      expect(focused2.matched?.panePid).toBe(tmuxInfo1.panePid);

      const cancelObs2 = await host2.call({ cmd: 'cancel', ref: claim.ref });
      expect(cancelObs2.state).toBe('cancelled');
      expect(cancelObs2.evidence).toBe('stop-proven');
      expect(cancelObs2.seq).toBeGreaterThan(2);
    } finally {
      await host2.stop();
    }
  }, 25_000);

  it('返工缺口3b：冷恢复拒绝同项目两尝试错配、跨 socket/workspaceRoots 错配与损坏文件，且绝不覆写不可信文件或误发信号', async () => {
    const sandbox = createSandbox();
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);

    // 先启动一个真实存活的尝试 A，拿到合法 tmuxBinding，用来构造“尝试 B 冒用尝试 A 窗格”的错配记录
    const execOrigin = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive' })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });
    const claimA = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-a', attemptId: 'att-a' },
    });
    const receiptA = await execOrigin.start(claimA);
    expect(receiptA.state).toBe('delivered');
    const tmuxA = execOrigin.getTmuxBinding(claimA.ref)!;

    // 1. 构造同项目两个尝试之间错配的冷读文件：外层是 att-b，但内层 tmuxBinding.ref 是 att-a
    const mismatchHome = join(sandbox.root, 'mh');
    mkdirSync(mismatchHome, { mode: 0o700 });
    const claimBRef = { projectId: 'proj-1', runId: 'run-1', taskId: 'task-b', attemptId: 'att-b' };
    const mismatchPayload = JSON.stringify({
      version: 1,
      nextEpoch: 3,
      entries: [
        {
          ref: claimBRef,
          roleId: 'dev',
          phase: 'super-dev',
          ownerEpoch: 1,
          workspaceBindingId: 'root-main',
          workspaceKey: sandbox.workKey,
          sessionId: 'sess-b',
          instanceId: 'loc-b',
          processEpoch: 2,
          jumpRef: 'jmp-b',
          interactive: true,
          receipt: {
            requestId: randomUUID(),
            ref: claimBRef,
            source: 'local',
            ownerEpoch: 1,
            state: 'delivered',
            observedAt: 1000,
            instanceId: 'loc-b',
            processEpoch: 2,
            jumpRef: 'jmp-b',
          },
          tmuxBinding: tmuxA, // 错配！内层是 att-a 的窗格与实例
          lastSeq: 1,
        },
      ],
    });
    const mismatchFile = join(mismatchHome, 'local-execution-bindings.json');
    writeFileSync(mismatchFile, mismatchPayload, { mode: 0o600 });

    const mismatchExec = new LocalExecutor({
      home: mismatchHome,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive' })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });

    // 绝不能据错配记录聚焦或发信号杀死 att-a 的进程
    const focusMismatch = await mismatchExec.focusAttempt(claimBRef);
    expect(focusMismatch.status).toBe('unlocated');
    const cancelMismatch = await mismatchExec.cancel(claimBRef);
    expect(cancelMismatch.state).toBe('unknown');
    expect(cancelMismatch.evidence).toBe('unverified');
    expect(() => process.kill(tmuxA.panePid, 0)).not.toThrow();

    // 绝不能把不可信文件当首次启动空状态覆写！
    const startAfterMismatch = await mismatchExec.start(
      makeClaim(sandbox, { ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-new', attemptId: 'att-new' } }),
    );
    expect(startAfterMismatch.state).toBe('failed');
    expect(await fs.readFile(mismatchFile, 'utf8')).toBe(mismatchPayload);

    // 2. 损坏的 JSON 文件同样绝不被当空状态覆写
    const badJsonHome = join(sandbox.root, 'bj');
    mkdirSync(badJsonHome, { mode: 0o700 });
    const badJsonFile = join(badJsonHome, 'local-execution-bindings.json');
    writeFileSync(badJsonFile, '{corrupt-json', { mode: 0o600 });

    const badJsonExec = new LocalExecutor({
      home: badJsonHome,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive' })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });
    const startAfterBadJson = await badJsonExec.start(
      makeClaim(sandbox, { ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-new2', attemptId: 'att-new2' } }),
    );
    expect(startAfterBadJson.state).toBe('failed');
    expect(await fs.readFile(badJsonFile, 'utf8')).toBe('{corrupt-json');

    // 3. 合法记录但当前执行器的 workspaceRoots 缺失或 socketPath 不匹配时，同样拒绝恢复、不聚焦、不覆写磁盘
    await execOrigin.flushPersistence();
    const originFile = join(sandbox.home, 'local-execution-bindings.json');
    const originBytesBefore = await fs.readFile(originFile, 'utf8');

    const wrongSocketExec = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive' })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: { socketPath: join(sandbox.root, 'other.sock'), tmuxBin: TMUX_BIN, homeDir: sandbox.tmpHome },
    });
    expect((await wrongSocketExec.focusAttempt(claimA.ref)).status).toBe('unlocated');
    expect((await wrongSocketExec.cancel(claimA.ref)).evidence).toBe('unverified');
    expect((await wrongSocketExec.start(makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-ws-mismatch', attemptId: 'att-ws-mismatch' },
    }))).state).toBe('failed');
    expect(await fs.readFile(originFile, 'utf8')).toBe(originBytesBefore);

    const missingRootExec = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive' })]]),
      workspaceRoots: new Map(),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });
    expect((await missingRootExec.focusAttempt(claimA.ref)).status).toBe('unlocated');
    expect((await missingRootExec.observe(claimA.ref)).evidence).toBe('unverified');
    expect(await fs.readFile(originFile, 'utf8')).toBe(originBytesBefore);
  }, 20_000);

  it('返工缺口2b：可控查询失败覆盖无头、交互等待停止与冷恢复路径，真实未知后同一原持有者仍可合法迟到，且有真实协调 tmux 时可聚焦', async () => {
    const sandbox = createSandbox();
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);

    let forceUnverifiable = false;
    const controlledProbe: ProcessProbeFn = (pid, expected) => {
      if (forceUnverifiable) {
        return { status: 'unverifiable', reason: 'simulated-eperm' };
      }
      return probeProcess(pid, expected);
    };

    // 1. 先起一个受控 tmux 协调会话，供无头单元对照“有真实 tmux 句柄可聚焦”
    const coordExec = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive', interactive: true })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
      probeProcess: controlledProbe,
    });
    const coordClaim = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-coord', attemptId: 'att-coord' },
    });
    expect((await coordExec.start(coordClaim)).state).toBe('delivered');
    const coordTmux = coordExec.getTmuxBinding(coordClaim.ref)!;

    // 2. 启动无头单元并绑定真实 coordTmux
    const headlessHome = join(sandbox.root, 'hh');
    mkdirSync(headlessHome, { mode: 0o700 });
    const headlessExec = new LocalExecutor({
      home: headlessHome,
      adapters: new Map([['pi', makeAdapter(sandbox, { id: 'pi', mode: 'silent-alive', interactive: false })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
      probeProcess: controlledProbe,
      coordinatorOrigin: {
        coordinatorSessionId: 'coord-tmux-1',
        workspaceBindingId: 'root-main',
        projectId: 'proj-1',
        workspaceKey: sandbox.workKey,
        tmux: coordTmux,
      },
    });
    const headlessClaim = makeClaim(sandbox, {
      cli: 'pi',
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-hl-probe', attemptId: 'att-hl-probe' },
    });
    expect((await headlessExec.start(headlessClaim)).state).toBe('delivered');
    const hlBinding = channel.getBinding(headlessClaim.ref.attemptId)!;

    // 有真实可操作协调 tmux 句柄时，focusAttempt 经核验返回 focused + interactiveTerminal: false
    const hlFocused = await headlessExec.focusAttempt(headlessClaim.ref);
    expect(hlFocused).toMatchObject({
      status: 'focused',
      mode: 'coordinator-session',
      verifiedActive: true,
      interactiveTerminal: false,
      coordinatorSessionId: 'coord-tmux-1',
    });

    // 3. 注入暂时查询失败（unverifiable）：
    //    - 通道当场拒收但不吊销绑定、不推进序号；
    //    - observe 与 cancel 均保守返回 unknown/unverified，绝不误发信号、绝不解锁；
    //    - 冷恢复聚焦返回 unlocated/unverifiable，不谎报定位成功。
    forceUnverifiable = true;
    const blockedWhileUnknown = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: hlBinding.keyFilePath,
      bindingId: hlBinding.bindingId,
      attemptId: headlessClaim.ref.attemptId,
      sessionId: hlBinding.sessionId,
      processEpoch: hlBinding.processEpoch,
      report: { seq: 1, state: 'running', observedAt: 1000 },
    });
    expect(blockedWhileUnknown).toEqual({ ok: false, error: 'rejected' });
    expect(hlBinding.revoked).toBe(false);
    expect(hlBinding.lastSeq()).toBe(0);

    const hlObsUnknown = await headlessExec.observe(headlessClaim.ref);
    expect(hlObsUnknown.state).toBe('unknown');
    expect(hlObsUnknown.evidence).toBe('unverified');
    expect(hlObsUnknown.reasonCode).toBe('source-unavailable');

    const hlCancelUnknown = await headlessExec.cancel(headlessClaim.ref);
    expect(hlCancelUnknown.state).toBe('unknown');
    expect(hlCancelUnknown.evidence).toBe('unverified');
    expect(hlCancelUnknown.reasonCode).toBe('source-unavailable');
    expect(hlBinding.revoked).toBe(false);

    const coldCoordWhileUnknown = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map(),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
      probeProcess: controlledProbe,
    });
    const focusWhileUnknown = await coldCoordWhileUnknown.focusAttempt(coordClaim.ref);
    expect(focusWhileUnknown.status).toBe('unlocated');
    expect(focusWhileUnknown.reasonCode).toBe('unverifiable');

    // 4. 恢复正常探针后：原无头进程仍存活，合法迟到回报 seq=1 succeeded 被正常接纳，随后显式 cancel 正常证实停止！
    forceUnverifiable = false;
    expect(await headlessExec.inspectProcessPresence(headlessClaim.ref)).toBe('present');
    const lateAccepted = await sendAttemptStatus({
      socketPath: channel.socketPath,
      keyFilePath: hlBinding.keyFilePath,
      bindingId: hlBinding.bindingId,
      attemptId: headlessClaim.ref.attemptId,
      sessionId: hlBinding.sessionId,
      processEpoch: hlBinding.processEpoch,
      report: { seq: 1, state: 'succeeded', observedAt: 2000 },
    });
    expect(lateAccepted).toEqual({ ok: true, status: 'accepted' });

    const hlStopped = await headlessExec.cancel(headlessClaim.ref);
    expect(hlStopped.state).toBe('cancelled');
    expect(hlStopped.evidence).toBe('stop-proven');

    // 5. 等待停止阶段（SIGTERM 发出后轮询期间）探针失败：绝不发 SIGKILL，绝不签发 stop-proven，不吊销绑定
    let waitProbeEnabled = false;
    let probeCalls = 0;
    const failDuringWaitProbe: ProcessProbeFn = (pid, expected) => {
      if (waitProbeEnabled) {
        probeCalls++;
        // 前 3 次（inspectTmuxPane server/pane + preKill）放行，进入 waitProcessExit 轮询即失败
        if (probeCalls >= 4) {
          return { status: 'unverifiable', reason: 'simulated-wait-probe-error' };
        }
      }
      return probeProcess(pid, expected);
    };
    const waitFailHome = join(sandbox.root, 'wf');
    mkdirSync(waitFailHome, { mode: 0o700 });
    const waitFailExec = new LocalExecutor({
      home: waitFailHome,
      adapters: new Map([['codex', makeAdapter(sandbox, { id: 'codex', mode: 'ignore-term', interactive: true })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
      probeProcess: failDuringWaitProbe,
    });
    const waitFailClaim = makeClaim(sandbox, {
      cli: 'codex',
      ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-wait-fail', attemptId: 'att-wait-fail' },
    });
    expect((await waitFailExec.start(waitFailClaim)).state).toBe('delivered');
    const waitFailBinding = channel.getBinding(waitFailClaim.ref.attemptId)!;
    const waitFailTmux = waitFailExec.getTmuxBinding(waitFailClaim.ref)!;
    // 等待子进程完成启动并安装好 SIGTERM 处理器（收到 seq=1）
    await vi.waitFor(() => expect(waitFailBinding.latestEvent()?.frame.seq).toBe(1));

    probeCalls = 0;
    waitProbeEnabled = true;
    const cancelDuringWaitFail = await waitFailExec.cancel(waitFailClaim.ref);
    expect(cancelDuringWaitFail.state).toBe('unknown');
    expect(cancelDuringWaitFail.evidence).toBe('unverified');
    expect(cancelDuringWaitFail.reasonCode).toBe('source-unavailable');
    expect(waitFailBinding.revoked).toBe(false);
    // 忽略 SIGTERM 的原进程未被误发 SIGKILL，仍然精确存活
    expect(probeProcess(waitFailTmux.panePid, waitFailTmux.paneStartedAt).status).toBe('alive');
  }, 20_000);
});

function writeFakeTmuxWrapper(
  sandbox: TestSandbox,
  opts: {
    readonly corruptNewSession?: boolean;
    readonly bogusPanePid?: boolean;
    readonly failKillSession?: boolean;
    readonly failListPanes?: boolean;
  },
): string {
  const wrapperPath = join(sandbox.root, 'b', `fake-tmux-${randomUUID().slice(0, 8)}.mjs`);
  const source = `#!/usr/bin/env node
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const realTmux = ${JSON.stringify(TMUX_BIN)};
const opts = ${JSON.stringify(opts)};

const isNewSession = args.includes('new-session');
const isKillSession = args.includes('kill-session');
const isListPanes = args.includes('list-panes');

if (isKillSession && opts.failKillSession) {
  process.stderr.write('simulated kill-session failure\\n');
  process.exit(1);
}
if (isListPanes && opts.failListPanes) {
  process.stderr.write('simulated list-panes failure\\n');
  process.exit(1);
}

let out = '';
try {
  out = execFileSync(realTmux, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
} catch (err) {
  if (err && typeof err === 'object' && 'stderr' in err && err.stderr) {
    process.stderr.write(String(err.stderr));
  }
  const code = err && typeof err === 'object' && 'status' in err && typeof err.status === 'number' ? err.status : 1;
  process.exit(code);
}

if (isNewSession && opts.corruptNewSession) {
  process.stdout.write('CORRUPT_UNPARSEABLE_ROW\\n');
  process.exit(0);
}
if (isNewSession && opts.bogusPanePid) {
  const parts = out.trim().split('\\t');
  if (parts.length >= 6) {
    parts[5] = '99999999';
    process.stdout.write(parts.join('\\t') + '\\n');
    process.exit(0);
  }
}
process.stdout.write(out);
`;
  writeFileSync(wrapperPath, source, { mode: 0o700 });
  return wrapperPath;
}

describe('F1 终审修复：启动意图先落盘、崩溃恢复与不确定结果处理', () => {
  it('RED①：冷启动路径下在拉起 tmux 后、最终绑定落盘前崩溃，重启后按精确会话名重建并恰好接收原持有者迟到回报一次', async () => {
    const sandbox = createSandbox();
    const triggerDir = join(sandbox.root, 'tr-f1-1');
    mkdirSync(triggerDir, { mode: 0o700 });
    const bindingsPath = join(sandbox.home, 'local-execution-bindings.json');

    const channel1 = await createStatusChannel(sandbox.home);
    activeChannels.push(channel1);

    let launches = 0;
    const adapter = makeAdapter(sandbox, {
      mode: 'deferred-interactive',
      interactive: true,
      triggerDir,
      onBuild() { launches++; },
    });

    const origRename = fs.rename.bind(fs);
    let interceptedFinalPersist = false;
    const renameSpy = vi.spyOn(fs, 'rename').mockImplementation(async (oldPath, newPath) => {
      if (String(newPath) === bindingsPath) {
        const payload = JSON.parse(await fs.readFile(String(oldPath), 'utf8'));
        const hasFinalTmuxBinding = Array.isArray(payload.entries) &&
          payload.entries.some((e: Record<string, unknown>) => e.tmuxBinding !== undefined);
        if (hasFinalTmuxBinding) {
          interceptedFinalPersist = true;
          throw new Error('simulated-crash-before-final-persist');
        }
      }
      return origRename(oldPath, newPath);
    });

    const claim = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-f1', taskId: 'task-f1', attemptId: 'att-f1-1' },
    });

    try {
      const exec1 = new LocalExecutor({
        home: sandbox.home,
        adapters: new Map([['claude', adapter]]),
        workspaceRoots: new Map([['root-main', sandbox.work]]),
        statusChannel: channel1,
        tmux: sandbox.tmuxConfig,
      });

      await expect(exec1.start(claim)).rejects.toThrow('simulated-crash-before-final-persist');
      expect(interceptedFinalPersist).toBe(true);
      expect(launches).toBe(1);

      // 等待伪进程就绪，确认已在冷启动私有 tmux 中真实运行
      await vi.waitFor(async () => expect(await fs.readFile(join(triggerDir, 'ready'), 'utf8')).toContain('bindingId'), { timeout: 5_000 });
      const procMeta = JSON.parse(await fs.readFile(join(triggerDir, 'ready'), 'utf8')) as {
        bindingId: string;
        sessionId: string;
        processEpoch: number;
        keyFile: string;
      };

      // 磁盘上必须已有启动意图落盘（无 tmuxBinding）
      const intentOnDisk = JSON.parse(await fs.readFile(bindingsPath, 'utf8'));
      expect(intentOnDisk.entries).toHaveLength(1);
      expect(intentOnDisk.entries[0].tmuxBinding).toBeUndefined();
      expect(intentOnDisk.entries[0].tmuxSessionName).toBe(`baton-${procMeta.sessionId}`);
      expect(typeof intentOnDisk.entries[0].intentCreatedAt).toBe('number');
      expect(intentOnDisk.entries[0].receipt.state).toBe('unknown');

      // 恢复正常落盘并模拟服务重启（关旧通道但保留 0600 密钥，弃用旧 LocalExecutor 实例）
      renameSpy.mockRestore();
      await channel1.close();

      const receivedFrames: StatusFrame[] = [];
      const channel2 = await createStatusChannel(sandbox.home, {
        onFrame: frame => receivedFrames.push(frame),
      });
      activeChannels.push(channel2);

      const exec2 = new LocalExecutor({
        home: sandbox.home,
        adapters: new Map([['claude', adapter]]),
        workspaceRoots: new Map([['root-main', sandbox.work]]),
        statusChannel: channel2,
        tmux: sandbox.tmuxConfig,
      });
      await exec2.recover();
      await exec2.flushPersistence();

      // 重启后不得再次启动；且已重建 tmuxBinding 并落盘
      const replayReceipt = await exec2.start({ ...claim, fresh: false });
      expect(replayReceipt.state).toBe('delivered');
      expect(launches).toBe(1);
      expect(exec2.getTmuxBinding(claim.ref)).toBeDefined();

      const recoveredOnDisk = JSON.parse(await fs.readFile(bindingsPath, 'utf8'));
      expect(recoveredOnDisk.entries[0].tmuxBinding).toBeDefined();

      // 原持有者发迟到回报，必须被接收恰好一次
      writeFileSync(join(triggerDir, 'report'), '1');
      await vi.waitFor(async () => expect(await fs.readFile(join(triggerDir, 'report-ok'), 'utf8')).toBe('1'), { timeout: 5_000 });
      expect(receivedFrames.filter(f => f.seq === 1 && f.state === 'succeeded')).toHaveLength(1);

      // 重复发送同序号返回 duplicate，不二次交付帧
      const dupRes = await sendAttemptStatus({
        socketPath: channel2.socketPath,
        keyFilePath: procMeta.keyFile,
        bindingId: procMeta.bindingId,
        attemptId: claim.ref.attemptId,
        sessionId: procMeta.sessionId,
        processEpoch: procMeta.processEpoch,
        report: { seq: 1, state: 'succeeded', observedAt: Date.now() },
      });
      expect(dupRes).toEqual({ ok: true, status: 'duplicate' });
      expect(receivedFrames.filter(f => f.seq === 1 && f.state === 'succeeded')).toHaveLength(1);
    } finally {
      renameSpy.mockRestore();
      writeFileSync(join(triggerDir, 'finish'), '1');
    }
  }, 20_000);

  it('RED②：bindAttempt 抛错时 start 返回 failed/launch-failed，不抛异常且不拉起进程', async () => {
    const sandbox = createSandbox();
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);
    // 破坏 attempts 目录（以普通文件占位），使 bindAttempt 在写密钥目录时必然抛错
    const attemptsPath = join(sandbox.home, 'attempts');
    await fs.rm(attemptsPath, { recursive: true, force: true }).catch(() => {});
    writeFileSync(attemptsPath, 'not-a-directory', { mode: 0o600 });

    let launches = 0;
    const executor = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive', onBuild() { launches++; } })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });

    const receipt = await executor.start(makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-f1-2', taskId: 'task-bind', attemptId: 'att-bind' },
    }));
    expect(receipt.state).toBe('failed');
    expect(receipt.reasonCode).toBe('launch-failed');
    expect(launches).toBe(0);
  }, 15_000);

  it('RED③：意图落盘失败时撤销绑定并返回 failed/launch-failed，绝不建 tmux 会话或拉起进程', async () => {
    const sandbox = createSandbox();
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);
    const bindingsPath = join(sandbox.home, 'local-execution-bindings.json');

    const origRename = fs.rename.bind(fs);
    const renameSpy = vi.spyOn(fs, 'rename').mockImplementation(async (oldPath, newPath) => {
      if (String(newPath) === bindingsPath) {
        throw new Error('simulated-intent-persist-failure');
      }
      return origRename(oldPath, newPath);
    });

    let built = 0;
    const executor = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive', onBuild() { built++; } })]]),
      workspaceRoots: new Map([['root-main', sandbox.work]]),
      statusChannel: channel,
      tmux: sandbox.tmuxConfig,
    });

    const claim = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-f1-3', taskId: 'task-intent-fail', attemptId: 'att-intent-fail' },
    });

    try {
      const receipt = await executor.start(claim);
      expect(receipt.state).toBe('failed');
      expect(receipt.reasonCode).toBe('launch-failed');
      expect(channel.getBinding(claim.ref.attemptId)).toBeUndefined();
      // 未建立任何 tmux 会话（socket 尚未创建）
      await expect(fs.lstat(sandbox.tmuxSocket)).rejects.toThrow();
      expect(built).toBe(1);
    } finally {
      renameSpy.mockRestore();
    }
  }, 15_000);

  it('RED④：只有意图而会话不存在时重启保留 unknown/source-unavailable 且不恢复绑定，协调器重连显示 unknown 且不重派；headless 仅意图同理', async () => {
    const sandbox = createSandbox();
    const bindingsPath = join(sandbox.home, 'local-execution-bindings.json');

    const flow: Flow = {
      id: 'flow-f1-4',
      version: '1.0.0',
      steps: [{
        id: 'dev-step',
        phase: 'super-dev',
        roleId: 'dev',
        entry: 'auto',
        dependsOn: [],
        requiredPermissions: ['read', 'write'],
        readScopes: ['.'],
        writeScopes: ['.'],
      }],
    };
    const team: Team = {
      id: 'team-f1-4',
      version: '1.0.0',
      rulesVersion: '1.0.0',
      roles: [{
        roleId: 'dev',
        cli: 'claude',
        modelGroup: 'default-group',
        permissions: ['read', 'write'],
        rootSafe: false,
        count: 1,
      }],
    };
    const project: ProjectRef = { projectId: 'proj-1', rootBindingId: 'root-main' };
    const workspaceRoots = new Map([['root-main', sandbox.work]]);
    const plan = compileRun(flow, team, project, 'local', { runId: 'run-f1-4', workspaceRoots: { 'root-main': sandbox.work } });

    const channel1 = await createStatusChannel(sandbox.home);
    activeChannels.push(channel1);
    const store1 = new RunStore(sandbox.storeDir);
    const scheduler1 = new Scheduler(store1, { ownerEpoch: 1 });

    let launches = 0;
    const adapter = makeAdapter(sandbox, { mode: 'silent-alive', interactive: true, onBuild() { launches++; } });

    const origRename = fs.rename.bind(fs);
    const renameSpy = vi.spyOn(fs, 'rename').mockImplementation(async (oldPath, newPath) => {
      if (String(newPath) === bindingsPath) {
        const payload = JSON.parse(await fs.readFile(String(oldPath), 'utf8'));
        if (Array.isArray(payload.entries) && payload.entries.some((e: Record<string, unknown>) => e.tmuxBinding !== undefined)) {
          throw new Error('simulated-crash-before-final-persist');
        }
      }
      return origRename(oldPath, newPath);
    });

    const exec1 = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', adapter]]),
      workspaceRoots,
      statusChannel: channel1,
      tmux: sandbox.tmuxConfig,
    });
    const coord1 = createLocalCoordinator({
      home: sandbox.home,
      scheduler: scheduler1,
      executor: exec1,
      statusChannel: channel1,
      workspaceRoots,
      store: store1,
      autoDispatchReady: true,
    });

    try {
      await expect(coord1.startRun(plan, 'req-f1-4')).rejects.toThrow('simulated-crash-before-final-persist');
      expect(launches).toBe(1);
    } finally {
      renameSpy.mockRestore();
    }

    // 模拟崩溃同时该 tmux 会话已经消失
    await killTmuxServer(sandbox.tmuxConfig).catch(() => {});
    await channel1.close();

    // 重启并经协调器重连
    const channel2 = await createStatusChannel(sandbox.home);
    activeChannels.push(channel2);
    const store2 = new RunStore(sandbox.storeDir);
    const scheduler2 = new Scheduler(store2, { ownerEpoch: 2 });
    const exec2 = new LocalExecutor({
      home: sandbox.home,
      adapters: new Map([['claude', adapter]]),
      workspaceRoots,
      statusChannel: channel2,
      tmux: sandbox.tmuxConfig,
    });
    const coord2 = createLocalCoordinator({
      home: sandbox.home,
      scheduler: scheduler2,
      executor: exec2,
      statusChannel: channel2,
      workspaceRoots,
      store: store2,
      autoDispatchReady: true,
    });

    const view = await coord2.reattachRun(plan.runId, { advanceReady: true });
    const unitView = Object.values(view.tasks)[0]!;
    expect(unitView.currentAttemptState).toBe('unknown');
    expect(launches).toBe(1);

    const claim = (await scheduler2.getCurrentClaim(plan.runId, unitView.unitId))!;
    const info = await exec2.getAttemptBindingInfo(claim.ref);
    expect(info?.receipt.state).toBe('unknown');
    expect(info?.receipt.reasonCode).toBe('source-unavailable');
    expect(channel2.getBinding(claim.ref.attemptId)).toBeUndefined();

    // headless 仅意图记录重启后同样保留 unknown/source-unavailable 且不恢复通道绑定
    const hlHome = join(sandbox.root, 'hl-intent');
    mkdirSync(hlHome, { mode: 0o700 });
    const hlChannel = await createStatusChannel(hlHome);
    activeChannels.push(hlChannel);
    const hlClaim = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-hl-intent', taskId: 'task-hl', attemptId: 'att-hl-intent' },
    });
    const hlBinding = await bindAttempt(hlChannel, {
      claim: hlClaim,
      sessionId: 'sess-hlintent1',
      instanceId: 'loc-hlintent1',
      processEpoch: 1,
      jumpRef: 'jmp-hlintent1',
    });
    writeFileSync(
      join(hlHome, 'local-execution-bindings.json'),
      JSON.stringify({
        version: 1,
        nextEpoch: 2,
        entries: [{
          key: 'proj-1/run-hl-intent/task-hl/att-hl-intent',
          ref: hlClaim.ref,
          roleId: hlClaim.roleId,
          phase: hlClaim.phase,
          ownerEpoch: hlClaim.ownerEpoch,
          workspaceBindingId: hlClaim.workspaceBindingId,
          workspaceKey: hlClaim.workspaceKey,
          bindingId: hlBinding.bindingId,
          configuredModelRef: hlClaim.modelGroup,
          sessionId: 'sess-hlintent1',
          instanceId: 'loc-hlintent1',
          processEpoch: 1,
          jumpRef: 'jmp-hlintent1',
          interactive: false,
          intentCreatedAt: Date.now(),
          receipt: {
            requestId: hlClaim.requestId,
            ref: hlClaim.ref,
            source: 'local',
            ownerEpoch: hlClaim.ownerEpoch,
            state: 'unknown',
            observedAt: Date.now(),
            instanceId: 'loc-hlintent1',
            processEpoch: 1,
            jumpRef: 'jmp-hlintent1',
            reasonCode: 'source-unavailable',
          },
          lastSeq: 0,
        }],
      }),
      { mode: 0o600 },
    );
    await hlChannel.close();
    const hlChannel2 = await createStatusChannel(hlHome);
    activeChannels.push(hlChannel2);
    const hlExec2 = new LocalExecutor({
      home: hlHome,
      adapters: new Map(),
      workspaceRoots,
      statusChannel: hlChannel2,
      tmux: sandbox.tmuxConfig,
    });
    await hlExec2.recover();
    const hlInfo = await hlExec2.getAttemptBindingInfo(hlClaim.ref);
    expect(hlInfo?.receipt.state).toBe('unknown');
    expect(hlInfo?.receipt.reasonCode).toBe('source-unavailable');
    expect(hlChannel2.getBinding(hlClaim.ref.attemptId)).toBeUndefined();
  }, 20_000);

  it('RED⑤：tmux new-session 后解析失败或出生时间缺失且 kill 失败不得返回 failed，能重定位按 delivered、否则 unknown 并保留意图；kill 成功才返回 failed', async () => {
    const sandbox = createSandbox();
    const channel = await createStatusChannel(sandbox.home);
    activeChannels.push(channel);
    const workspaceRoots = new Map([['root-main', sandbox.work]]);

    // 5a: new-session 已建会话但 stdout 不可解析 + list-panes 也失败 -> 必须返回 unknown 并保留意图，绝不返回 failed
    const homeA = join(sandbox.root, 'f5a');
    mkdirSync(homeA, { mode: 0o700 });
    const execA = new LocalExecutor({
      home: homeA,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive', interactive: true })]]),
      workspaceRoots,
      statusChannel: channel,
      tmux: {
        ...sandbox.tmuxConfig,
        tmuxBin: writeFakeTmuxWrapper(sandbox, { corruptNewSession: true, failListPanes: true }),
      },
    });
    const claimA = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-f5', taskId: 'task-5a', attemptId: 'att-5a' },
    });
    const receiptA = await execA.start(claimA);
    expect(receiptA.state).toBe('unknown');
    expect(receiptA.reasonCode).toBe('source-unavailable');
    expect(await execA.start({ ...claimA, fresh: false })).toEqual(receiptA);

    // 5b: new-session 已建会话但 stdout 不可解析 + list-panes 正常 -> 立即精确重定位成功，按 delivered 处理
    const homeB = join(sandbox.root, 'f5b');
    mkdirSync(homeB, { mode: 0o700 });
    const execB = new LocalExecutor({
      home: homeB,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive', interactive: true })]]),
      workspaceRoots,
      statusChannel: channel,
      tmux: {
        ...sandbox.tmuxConfig,
        tmuxBin: writeFakeTmuxWrapper(sandbox, { corruptNewSession: true, failListPanes: false }),
      },
    });
    const claimB = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-f5', taskId: 'task-5b', attemptId: 'att-5b' },
    });
    const receiptB = await execB.start(claimB);
    expect(receiptB.state).toBe('delivered');
    expect(execB.getTmuxBinding(claimB.ref)).toBeDefined();

    // 5c: 出生时间缺失且 kill-session 失败 + list-panes 不可用 -> 不得返回 failed，必须返回 unknown 并保留意图
    const homeC = join(sandbox.root, 'f5c');
    mkdirSync(homeC, { mode: 0o700 });
    const execC = new LocalExecutor({
      home: homeC,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive', interactive: true })]]),
      workspaceRoots,
      statusChannel: channel,
      tmux: {
        ...sandbox.tmuxConfig,
        tmuxBin: writeFakeTmuxWrapper(sandbox, { bogusPanePid: true, failKillSession: true, failListPanes: true }),
      },
    });
    const claimC = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-f5', taskId: 'task-5c', attemptId: 'att-5c' },
    });
    const receiptC = await execC.start(claimC);
    expect(receiptC.state).toBe('unknown');
    expect(receiptC.reasonCode).toBe('source-unavailable');

    // 5d: 对照 — 出生时间缺失但 kill-session 确认成功 -> 确定未启动，返回 failed/launch-failed
    const homeD = join(sandbox.root, 'f5d');
    mkdirSync(homeD, { mode: 0o700 });
    const execD = new LocalExecutor({
      home: homeD,
      adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive', interactive: true })]]),
      workspaceRoots,
      statusChannel: channel,
      tmux: {
        ...sandbox.tmuxConfig,
        tmuxBin: writeFakeTmuxWrapper(sandbox, { bogusPanePid: true, failKillSession: false }),
      },
    });
    const claimD = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-f5', taskId: 'task-5d', attemptId: 'att-5d' },
    });
    const receiptD = await execD.start(claimD);
    expect(receiptD.state).toBe('failed');
    expect(receiptD.reasonCode).toBe('launch-failed');
  }, 25_000);

  it('F1 细化单测：已记录服务器 pid/出生时间不符拒收、窗格早于意图时间拒收、冷启动分支正常接受及旧格式绑定兼容', async () => {
    const sandbox = createSandbox();
    const workspaceRoots = new Map([['root-main', sandbox.work]]);

    // 1) 已记录服务器但重启后服务器 pid/出生时间变化（换了新 tmux 服务器并建同名会话）-> 保持 unknown
    const home1 = join(sandbox.root, 'f1-srv');
    mkdirSync(home1, { mode: 0o700 });
    const sock1 = join(sandbox.root, 'f1-srv.sock');
    const tmux1: TmuxControllerConfig = { socketPath: sock1, tmuxBin: TMUX_BIN, homeDir: sandbox.tmpHome };
    const ch1 = await createStatusChannel(home1);
    activeChannels.push(ch1);
    // 先起一个占位会话，确保写意图前私有 tmux 服务器已在运行
    execFileSync(TMUX_BIN, ['-S', sock1, '-f', '/dev/null', 'new-session', '-d', '-s', 'baton-anchor', '--', '/bin/sleep', '30'], {
      env: cleanTmuxEnv(sandbox.tmpHome),
    });
    const origRename = fs.rename.bind(fs);
    const bindings1 = join(home1, 'local-execution-bindings.json');
    const spy1 = vi.spyOn(fs, 'rename').mockImplementation(async (oldPath, newPath) => {
      if (String(newPath) === bindings1) {
        const payload = JSON.parse(await fs.readFile(String(oldPath), 'utf8'));
        if (Array.isArray(payload.entries) && payload.entries.some((e: Record<string, unknown>) => e.tmuxBinding !== undefined)) {
          throw new Error('crash-srv');
        }
      }
      return origRename(oldPath, newPath);
    });
    const claimSrv = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-srv', taskId: 'task-srv', attemptId: 'att-srv' },
    });
    try {
      const execSrv1 = new LocalExecutor({
        home: home1,
        adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive', interactive: true })]]),
        workspaceRoots,
        statusChannel: ch1,
        tmux: tmux1,
      });
      await expect(execSrv1.start(claimSrv)).rejects.toThrow('crash-srv');
    } finally {
      spy1.mockRestore();
    }
    const savedSrv = JSON.parse(await fs.readFile(bindings1, 'utf8'));
    const recordedSessionName: string = savedSrv.entries[0].tmuxSessionName;
    expect(savedSrv.entries[0].intentServer).toBeDefined();

    // 杀掉原服务器并用新服务器伪造同名会话
    await killTmuxServer(tmux1);
    execFileSync(TMUX_BIN, ['-S', sock1, '-f', '/dev/null', 'new-session', '-d', '-s', recordedSessionName, '--', '/bin/sleep', '30'], {
      env: cleanTmuxEnv(sandbox.tmpHome),
    });
    await ch1.close();
    const ch1b = await createStatusChannel(home1);
    activeChannels.push(ch1b);
    const execSrv2 = new LocalExecutor({
      home: home1,
      adapters: new Map(),
      workspaceRoots,
      statusChannel: ch1b,
      tmux: tmux1,
    });
    await execSrv2.recover();
    expect(execSrv2.getTmuxBinding(claimSrv.ref)).toBeUndefined();
    expect((await execSrv2.getAttemptBindingInfo(claimSrv.ref))?.receipt.state).toBe('unknown');
    expect(ch1b.getBinding(claimSrv.ref.attemptId)).toBeUndefined();
    await killTmuxServer(tmux1).catch(() => {});

    // 2) 窗格出生时间早于意图时间（intentCreatedAt 在未来 60 秒）-> 保持 unknown
    const home2 = join(sandbox.root, 'f1-early');
    mkdirSync(home2, { mode: 0o700 });
    const sock2 = join(sandbox.root, 'f1-early.sock');
    const tmux2: TmuxControllerConfig = { socketPath: sock2, tmuxBin: TMUX_BIN, homeDir: sandbox.tmpHome };
    const ch2 = await createStatusChannel(home2);
    activeChannels.push(ch2);
    const bindings2 = join(home2, 'local-execution-bindings.json');
    const spy2 = vi.spyOn(fs, 'rename').mockImplementation(async (oldPath, newPath) => {
      if (String(newPath) === bindings2) {
        const payload = JSON.parse(await fs.readFile(String(oldPath), 'utf8'));
        if (Array.isArray(payload.entries) && payload.entries.some((e: Record<string, unknown>) => e.tmuxBinding !== undefined)) {
          throw new Error('crash-early');
        }
      }
      return origRename(oldPath, newPath);
    });
    const claimEarly = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-early', taskId: 'task-early', attemptId: 'att-early' },
    });
    try {
      const execEarly1 = new LocalExecutor({
        home: home2,
        adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive', interactive: true })]]),
        workspaceRoots,
        statusChannel: ch2,
        tmux: tmux2,
        now: () => Date.now() + 60_000,
      });
      await expect(execEarly1.start(claimEarly)).rejects.toThrow('crash-early');
    } finally {
      spy2.mockRestore();
    }
    await ch2.close();
    const ch2b = await createStatusChannel(home2);
    activeChannels.push(ch2b);
    const execEarly2 = new LocalExecutor({
      home: home2,
      adapters: new Map(),
      workspaceRoots,
      statusChannel: ch2b,
      tmux: tmux2,
    });
    await execEarly2.recover();
    expect(execEarly2.getTmuxBinding(claimEarly.ref)).toBeUndefined();
    expect((await execEarly2.getAttemptBindingInfo(claimEarly.ref))?.receipt.state).toBe('unknown');
    expect(ch2b.getBinding(claimEarly.ref.attemptId)).toBeUndefined();
    await killTmuxServer(tmux2).catch(() => {});

    // 3) 冷启动分支（无既有服务器，且跨秒 intentSec < serverStartedSec <= paneStartedSec）-> 正常接受
    const home3 = join(sandbox.root, 'f1-cold');
    mkdirSync(home3, { mode: 0o700 });
    const sock3 = join(sandbox.root, 'f1-cold.sock');
    const tmux3: TmuxControllerConfig = { socketPath: sock3, tmuxBin: TMUX_BIN, homeDir: sandbox.tmpHome };
    const ch3 = await createStatusChannel(home3);
    activeChannels.push(ch3);
    const bindings3 = join(home3, 'local-execution-bindings.json');
    const spy3 = vi.spyOn(fs, 'rename').mockImplementation(async (oldPath, newPath) => {
      if (String(newPath) === bindings3) {
        const payload = JSON.parse(await fs.readFile(String(oldPath), 'utf8'));
        if (Array.isArray(payload.entries) && payload.entries.some((e: Record<string, unknown>) => e.tmuxBinding !== undefined)) {
          throw new Error('crash-cold');
        }
      }
      return origRename(oldPath, newPath);
    });
    const claimCold = makeClaim(sandbox, {
      ref: { projectId: 'proj-1', runId: 'run-cold', taskId: 'task-cold', attemptId: 'att-cold' },
    });
    try {
      const execCold1 = new LocalExecutor({
        home: home3,
        adapters: new Map([['claude', makeAdapter(sandbox, { mode: 'silent-alive', interactive: true })]]),
        workspaceRoots,
        statusChannel: ch3,
        tmux: tmux3,
        // 模拟冷启动跨秒：意图时间早于新拉起的 tmux 服务器与窗格数秒
        now: () => Date.now() - 5_000,
      });
      await expect(execCold1.start(claimCold)).rejects.toThrow('crash-cold');
    } finally {
      spy3.mockRestore();
    }
    const savedCold = JSON.parse(await fs.readFile(bindings3, 'utf8'));
    expect(savedCold.entries[0].intentServer).toBeUndefined();
    await ch3.close();
    const ch3b = await createStatusChannel(home3);
    activeChannels.push(ch3b);
    const execCold2 = new LocalExecutor({
      home: home3,
      adapters: new Map(),
      workspaceRoots,
      statusChannel: ch3b,
      tmux: tmux3,
    });
    await execCold2.recover();
    expect(execCold2.getTmuxBinding(claimCold.ref)).toBeDefined();
    expect((await execCold2.getAttemptBindingInfo(claimCold.ref))?.receipt.state).toBe('delivered');
    expect(ch3b.getBinding(claimCold.ref.attemptId)).toBeDefined();

    // 4) 兼容：不含任何新字段的旧格式绑定文件依然能正常加载恢复
    await execCold2.flushPersistence();
    const legacyPayload = JSON.parse(await fs.readFile(bindings3, 'utf8'));
    delete legacyPayload.entries[0].key;
    delete legacyPayload.entries[0].tmuxSessionName;
    delete legacyPayload.entries[0].intentCreatedAt;
    delete legacyPayload.entries[0].intentServer;
    writeFileSync(bindings3, JSON.stringify(legacyPayload), { mode: 0o600 });
    const execLegacy = new LocalExecutor({
      home: home3,
      adapters: new Map(),
      workspaceRoots,
      statusChannel: ch3b,
      tmux: tmux3,
    });
    await execLegacy.recover();
    expect(execLegacy.getTmuxBinding(claimCold.ref)).toBeDefined();
    expect((await execLegacy.getAttemptBindingInfo(claimCold.ref))?.receipt.state).toBe('delivered');
    await killTmuxServer(tmux3).catch(() => {});
  }, 25_000);
});
