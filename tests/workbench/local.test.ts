import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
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
  type TmuxControllerConfig,
} from '../../src/workbench/execution/tmux.js';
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
const spawnedPids: number[] = [];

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
import { existsSync, readFileSync, statSync } from 'node:fs';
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
  if (mode === 'silent-exit0') {
    setTimeout(() => process.exit(0), 120);
    return;
  }
  if (mode === 'silent-alive' || mode === 'ignore-term') {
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

afterEach(async () => {
  for (const socket of openSockets) socket.destroy();
  openSockets.clear();
  while (activeServices.length > 0) {
    await activeServices.pop()!.close().catch(() => {});
  }
  while (activeChannels.length > 0) {
    await activeChannels.pop()!.close().catch(() => {});
  }
  while (spawnedPids.length > 0) {
    const pid = spawnedPids.pop()!;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // 已退出
    }
  }
  while (sandboxes.length > 0) {
    const sandbox = sandboxes.pop()!;
    await killTmuxServer(sandbox.tmuxConfig).catch(() => {});
    trashOwnedSandbox(sandbox);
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
      status: 'focused',
      mode: 'coordinator-session',
      coordinatorSessionId: 'coord-sess-1',
      workspaceBindingId: 'root-main',
      interactiveTerminal: false,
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
        stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
      });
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
});
