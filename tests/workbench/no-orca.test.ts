import { createHash, createHmac, randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fs,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectRef, Ref, StatusFrame } from '../../src/workbench/contracts.js';
import { adapterFor } from '../../src/workbench/execution/capabilities.js';
import type { SessionHost, SessionTarget } from '../../src/workbench/execution/claude.js';
import {
  CoordinatorError,
  createLocalCoordinator,
  LocalCoordinator,
  startRun,
  type CoordinatorActionKind,
  type CoordinatorActionProof,
} from '../../src/workbench/execution/coordinator.js';
import { HandoffError, resolveArtifact } from '../../src/workbench/execution/handoff.js';
import {
  LocalExecutor,
  type CliAdapter,
  type CliCapabilities,
  type CliLaunchContext,
  type CliResumeContext,
} from '../../src/workbench/execution/local.js';
import {
  createStatusChannel,
  type StatusChannel,
} from '../../src/workbench/execution/status-channel.js';
import type { ProcessProbeFn } from '../../src/workbench/execution/tmux.js';
import { compileRun } from '../../src/workbench/schedule/graph.js';
import { RunStore } from '../../src/workbench/schedule/run-store.js';
import { Scheduler } from '../../src/workbench/schedule/scheduler.js';
import type { CliId, Flow, RunPlan, Team } from '../../src/workbench/schedule/types.js';
import { serveWorkbench, type ServiceHandle } from '../../src/workbench/service.js';

const CLI_VERSIONS: Readonly<Record<CliId, string>> = Object.freeze({
  claude: '2.1.346',
  codex: '0.174.0',
  pi: '1.7.0',
  agy: '1.5.30',
});

interface LaunchAudit {
  readonly attemptId: string;
  readonly projectId: string;
  readonly runId: string;
  readonly taskId: string;
  readonly roleId: string;
  readonly roleInstanceId: string;
  readonly contextId: string;
  readonly workspaceBindingId: string;
  readonly sessionId: string;
  readonly bindingId: string;
  readonly processEpoch: number;
  readonly approvedArtifacts: readonly string[];
  readonly pathEnv: string;
  readonly envKeys: readonly string[];
  readonly argv: readonly string[];
  readonly pid: number;
}

interface IsolationSandbox {
  readonly root: string;
  readonly home: string;
  readonly storeDir: string;
  readonly work: string;
  readonly outside: string;
  readonly binDir: string;
  readonly decoyOrcaPath: string;
  readonly orcaSentinelLog: string;
  readonly launchDir: string;
  readonly cmdDir: string;
  readonly proofDir: string;
  readonly workerScript: string;
  readonly fakeCliBins: Record<CliId, string>;
  readonly workspaceRoots: Map<string, string>;
  readonly workspaceRootsRecord: Record<string, string>;
  readonly project: ProjectRef;
  readonly originalPath: string | undefined;
  readonly spawnedPids: Set<number>;
}

const sandboxes: IsolationSandbox[] = [];
const activeCoordinators: LocalCoordinator[] = [];
const activeServices: ServiceHandle[] = [];
const activeChannels: StatusChannel[] = [];
const activeSockets: Socket[] = [];

function writeWorkerScript(scriptPath: string): void {
  const source = `
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

const sock = process.env.BATON_STATUS_SOCKET || '';
const keyFile = process.env.BATON_ATTEMPT_KEY_FILE || '';
const bindingId = process.env.BATON_BINDING_ID || '';
const projectId = process.env.BATON_PROJECT_ID || '';
const runId = process.env.BATON_RUN_ID || '';
const taskId = process.env.BATON_TASK_ID || '';
const attemptId = process.env.BATON_ATTEMPT_ID || '';
const roleId = process.env.BATON_ROLE_ID || '';
const roleInstanceId = process.env.BATON_ROLE_INSTANCE_ID || '';
const contextId = process.env.BATON_CONTEXT_ID || '';
const workspaceBindingId = process.env.BATON_WORKSPACE_BINDING_ID || '';
const sessionId = process.env.BATON_SESSION_ID || '';
const processEpoch = Number(process.env.BATON_PROCESS_EPOCH || '0');
const approvedArtifacts = (process.env.BATON_ARTIFACT_HANDLES || '').split(',').filter(Boolean);
const launchDir = process.env.TEST_LAUNCH_DIR || '';
const cmdDir = process.env.TEST_CMD_DIR || '';
const proofDir = process.env.TEST_PROOF_DIR || '';

mkdirSync(launchDir, { recursive: true });
mkdirSync(cmdDir, { recursive: true });
mkdirSync(proofDir, { recursive: true });

writeFileSync(
  join(launchDir, attemptId + '.json'),
  JSON.stringify({
    attemptId,
    projectId,
    runId,
    taskId,
    roleId,
    roleInstanceId,
    contextId,
    workspaceBindingId,
    sessionId,
    bindingId,
    processEpoch,
    approvedArtifacts,
    pathEnv: process.env.PATH || '',
    envKeys: Object.keys(process.env).sort(),
    argv: process.argv.slice(2),
    pid: process.pid,
  }),
  { mode: 0o600 },
);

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
    const authRes = await nextLine();
    if (!authRes.ok) throw new Error('auth-rejected');
    client.write(JSON.stringify({ version: 1, action: 'report', ...report }) + '\\n');
    const repRes = await nextLine();
    return repRes;
  } finally {
    key.fill(0);
    rl.close();
    client.destroy();
  }
}

function signAction(cmd) {
  const info = statSync(keyFile);
  if ((info.mode & 0o777) !== 0o600) throw new Error('bad-key-mode');
  const key = readFileSync(keyFile);
  try {
    const payload = [
      'baton-coord:1',
      cmd.action,
      bindingId,
      projectId,
      runId,
      taskId,
      attemptId,
      sessionId,
      String(processEpoch),
      cmd.targetRunId,
      cmd.targetTaskId || '',
      cmd.targetAttemptId || '',
      cmd.requestId || '',
      cmd.artifactHandle || '',
      cmd.nonce,
    ].join(':');
    const proof = createHmac('sha256', key).update(payload).digest('hex');
    const out = join(proofDir, cmd.outFile);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(
      out,
      JSON.stringify({
        actorRef: { projectId, runId, taskId, attemptId },
        bindingId,
        sessionId,
        processEpoch,
        nonce: cmd.nonce,
        proof,
      }),
      { mode: 0o600 },
    );
  } finally {
    key.fill(0);
  }
}

const cmdFile = join(cmdDir, attemptId + '.ndjson');
let processed = 0;

process.on('SIGTERM', () => process.exit(0));

async function poll() {
  if (existsSync(cmdFile)) {
    const lines = readFileSync(cmdFile, 'utf8').split('\\n').filter(Boolean);
    while (processed < lines.length) {
      const cmd = JSON.parse(lines[processed++]);
      if (cmd.op === 'report') {
        const res = await sendReport({
          seq: cmd.seq,
          state: cmd.state,
          observedAt: Date.now(),
          ...(cmd.reasonCode ? { reasonCode: cmd.reasonCode } : {}),
          ...(cmd.requiredAction ? { requiredAction: cmd.requiredAction } : {}),
          ...(cmd.artifactHandle ? { artifactHandle: cmd.artifactHandle } : {}),
        }).catch(err => ({ ok: false, error: String(err) }));
        if (cmd.ackFile) {
          writeFileSync(join(proofDir, cmd.ackFile), JSON.stringify(res), { mode: 0o600 });
        }
      } else if (cmd.op === 'sign_action') {
        signAction(cmd);
      } else if (cmd.op === 'exit') {
        process.exit(cmd.code ?? 0);
      }
    }
  }
  setTimeout(poll, 15);
}

poll();
`;
  writeFileSync(scriptPath, source, { mode: 0o700 });
}

function createSandbox(): IsolationSandbox {
  const root = realpathSync(mkdtempSync('/tmp/b11-'));
  chmodSync(root, 0o700);
  const home = join(root, 'home');
  const storeDir = join(root, 'store');
  const work = join(root, 'work');
  const outside = join(root, 'outside');
  const binDir = join(root, 'no-orca-bin');
  const decoyDir = join(root, 'decoy-orca-bin');
  const launchDir = join(root, 'launches');
  const cmdDir = join(root, 'cmds');
  const proofDir = join(root, 'proofs');

  for (const dir of [home, storeDir, work, outside, binDir, decoyDir, launchDir, cmdDir, proofDir]) {
    mkdirSync(dir, { mode: 0o700 });
  }
  mkdirSync(join(work, '.git'), { mode: 0o700 });
  mkdirSync(join(work, 'src'), { mode: 0o700 });
  mkdirSync(join(work, 'artifacts'), { mode: 0o700 });
  mkdirSync(join(work, 'private'), { mode: 0o700 });

  const workerScript = join(root, 'worker.mjs');
  writeWorkerScript(workerScript);

  const orcaSentinelLog = join(root, 'orca-sentinel.log');
  const decoyOrcaPath = join(decoyDir, 'orca');
  writeFileSync(
    decoyOrcaPath,
    `#!${process.execPath}\nimport { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(orcaSentinelLog)}, 'ORCA_CALLED\\n');\nprocess.exit(99);\n`,
    { mode: 0o700 },
  );

  // 为四种 CLI 创建满足 NativeSession 路径校验的隔离占位可执行文件，绝不接触真实宿主 CLI。
  const fakeCliBins = {} as Record<CliId, string>;
  for (const id of ['claude', 'codex', 'pi', 'agy'] as const) {
    const binPath = join(binDir, id);
    writeFileSync(binPath, `#!${process.execPath}\nprocess.exit(0);\n`, { mode: 0o700 });
    fakeCliBins[id] = binPath;
  }

  const originalPath = process.env.PATH;
  // 在当前测试进程中移除真实 Orca 路径，仅保留隔离目录与标准系统目录（不含 /Applications/Orca.app）。
  process.env.PATH = `${binDir}:/usr/bin:/bin`;

  const workspaceRoots = new Map<string, string>([['ws-main', work]]);
  const workspaceRootsRecord: Record<string, string> = { 'ws-main': work };
  const project: ProjectRef = { projectId: 'proj-baton', rootBindingId: 'ws-main' };
  const sandbox: IsolationSandbox = {
    root,
    home,
    storeDir,
    work,
    outside,
    binDir,
    decoyOrcaPath,
    orcaSentinelLog,
    launchDir,
    cmdDir,
    proofDir,
    workerScript,
    fakeCliBins,
    workspaceRoots,
    workspaceRootsRecord,
    project,
    originalPath,
    spawnedPids: new Set(),
  };
  sandboxes.push(sandbox);
  return sandbox;
}

function buildFourStageFlow(options?: { readonly devEntry?: 'auto' | 'manual'; readonly joinEntry?: 'auto' | 'manual' }): Flow {
  return {
    id: 'local-team-flow',
    version: '1.0.0',
    steps: [
      {
        id: 'plan',
        phase: 'plan',
        roleId: 'lead',
        dependsOn: [],
        entry: 'auto',
        requiredPermissions: ['read', 'coordinate'],
        maxPermissions: ['read', 'coordinate'],
        requiresRootSafe: true,
        readScopes: ['.'],
        writeScopes: [],
      },
      {
        id: 'dev',
        phase: 'dev',
        roleId: 'developer',
        dependsOn: ['plan'],
        entry: options?.devEntry ?? 'auto',
        requiredPermissions: ['read', 'write'],
        maxPermissions: ['read', 'write'],
        readScopes: ['src', 'artifacts'],
        writeScopes: ['src', 'artifacts'],
      },
      {
        id: 'review-spec',
        phase: 'review',
        roleId: 'reviewer-spec',
        dependsOn: ['dev'],
        entry: 'auto',
        requiredPermissions: ['read'],
        maxPermissions: ['read'],
        readScopes: ['src', 'artifacts'],
        writeScopes: [],
      },
      {
        id: 'review-quality',
        phase: 'review',
        roleId: 'reviewer-quality',
        dependsOn: ['dev'],
        entry: 'auto',
        requiredPermissions: ['read'],
        maxPermissions: ['read'],
        readScopes: ['src', 'artifacts'],
        writeScopes: [],
      },
      {
        id: 'join',
        phase: 'join',
        roleId: 'lead',
        dependsOn: ['review-spec', 'review-quality'],
        entry: options?.joinEntry ?? 'auto',
        requiredPermissions: ['read', 'coordinate'],
        maxPermissions: ['read', 'coordinate'],
        requiresRootSafe: true,
        readScopes: ['src', 'artifacts'],
        writeScopes: [],
      },
    ],
    parallelGroups: [
      {
        id: 'dual-review',
        stepIds: ['review-spec', 'review-quality'],
      },
    ],
  };
}

function buildFourCliTeam(overrides?: { readonly leadCli?: CliId }): Team {
  return {
    id: 'local-four-cli-team',
    version: '1.0.0',
    rulesVersion: '1.0.0',
    roles: [
      {
        roleId: 'lead',
        cli: overrides?.leadCli ?? 'claude',
        modelGroup: 'grp-lead',
        count: 1,
        permissions: ['read', 'coordinate'],
        maxPermissions: ['read', 'coordinate'],
        rootSafe: true,
      },
      {
        roleId: 'developer',
        cli: 'codex',
        modelGroup: 'grp-dev',
        count: 1,
        permissions: ['read', 'write'],
        maxPermissions: ['read', 'write'],
      },
      {
        roleId: 'reviewer-spec',
        cli: 'pi',
        modelGroup: 'grp-spec',
        count: 1,
        permissions: ['read'],
        maxPermissions: ['read'],
      },
      {
        roleId: 'reviewer-quality',
        cli: 'agy',
        modelGroup: 'grp-quality',
        count: 1,
        permissions: ['read'],
        maxPermissions: ['read'],
      },
    ],
    parallelRoles: [['reviewer-spec', 'reviewer-quality']],
  };
}

function buildIsolatedAdapters(
  sandbox: IsolationSandbox,
  sessionRegistry: Map<string, SessionTarget>,
  options?: {
    readonly capabilityOverrides?: Partial<Record<CliId, Partial<CliCapabilities>>>;
    readonly onStartCommand?: (ctx: CliLaunchContext) => void;
    readonly customAdapter?: Partial<Record<CliId, CliAdapter>>;
  },
): Map<CliId, CliAdapter> {
  const map = new Map<CliId, CliAdapter>();
  for (const id of ['claude', 'codex', 'pi', 'agy'] as const) {
    if (options?.customAdapter?.[id]) {
      map.set(id, options.customAdapter[id]!);
      continue;
    }
    const baseCaps: CliCapabilities = {
      discover: true,
      launch: true,
      exactResume: true,
      statusChannel: true,
      waitingUser: true,
      focusOrigin: true,
      rootSafe: id === 'claude',
      gracefulStop: true,
      ...(options?.capabilityOverrides?.[id] ?? {}),
    };
    const host: SessionHost = {
      executable: sandbox.fakeCliBins[id],
      version: CLI_VERSIONS[id],
      capabilitiesFor: (cli, ver) => (cli === id && ver === CLI_VERSIONS[id] ? baseCaps : undefined),
      lookup: (ctx: CliResumeContext) => sessionRegistry.get(ctx.sessionId),
    };
    const { Session } = adapterFor(id);
    const nativeSession = new Session(host);
    const adapter: CliAdapter = {
      id,
      capabilities: nativeSession.capabilities,
      buildStartCommand(ctx) {
        options?.onStartCommand?.(ctx);
        // 复用真实 Task 9/10 NativeSession 参数与根角色校验，仅执行本测试隔离 worker 脚本。
        const verified = nativeSession.buildStartCommand(ctx);
        return {
          executable: process.execPath,
          args: [sandbox.workerScript, ...verified.args],
          cwd: verified.cwd,
          env: {
            TEST_LAUNCH_DIR: sandbox.launchDir,
            TEST_CMD_DIR: sandbox.cmdDir,
            TEST_PROOF_DIR: sandbox.proofDir,
          },
          interactive: false,
        };
      },
      buildResumeCommand(ctx) {
        return nativeSession.buildResumeCommand(ctx);
      },
    };
    map.set(id, adapter);
  }
  return map;
}

async function waitForFile<T>(filePath: string, timeoutMs = 4000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filePath)) {
      const raw = readFileSync(filePath, 'utf8').trim();
      if (raw.length > 0) {
        try {
          return JSON.parse(raw) as T;
        } catch {
          // 文件仍在写入中，下一轮重试
        }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error(`timeout waiting for ${filePath}`);
}

async function waitForLaunch(sandbox: IsolationSandbox, attemptId: string): Promise<LaunchAudit> {
  const audit = await waitForFile<LaunchAudit>(join(sandbox.launchDir, `${attemptId}.json`));
  sandbox.spawnedPids.add(audit.pid);
  return audit;
}

function sendWorkerCommand(sandbox: IsolationSandbox, attemptId: string, cmd: Record<string, unknown>): void {
  const file = join(sandbox.cmdDir, `${attemptId}.ndjson`);
  const prev = existsSync(file) ? readFileSync(file, 'utf8') : '';
  writeFileSync(file, `${prev}${JSON.stringify(cmd)}\n`, { mode: 0o600 });
}

async function workerReport(
  sandbox: IsolationSandbox,
  attemptId: string,
  report: {
    readonly seq: number;
    readonly state: StatusFrame['state'];
    readonly reasonCode?: StatusFrame['reasonCode'];
    readonly requiredAction?: string;
    readonly artifactHandle?: string;
  },
): Promise<{ ok: boolean; status?: string }> {
  const ackFile = `ack-${attemptId}-${report.seq}-${randomUUID().slice(0, 6)}.json`;
  sendWorkerCommand(sandbox, attemptId, { op: 'report', ...report, ackFile });
  return waitForFile<{ ok: boolean; status?: string }>(join(sandbox.proofDir, ackFile));
}

async function workerSignAction(
  sandbox: IsolationSandbox,
  attemptId: string,
  params: {
    readonly action: CoordinatorActionKind;
    readonly targetRunId: string;
    readonly targetTaskId?: string;
    readonly targetAttemptId?: string;
    readonly requestId?: string;
    readonly artifactHandle?: string;
    readonly nonce?: string;
  },
): Promise<CoordinatorActionProof> {
  const nonce = params.nonce ?? `n-${randomUUID().slice(0, 12)}`;
  const outFile = `proof-${attemptId}-${nonce}.json`;
  sendWorkerCommand(sandbox, attemptId, {
    op: 'sign_action',
    action: params.action,
    targetRunId: params.targetRunId,
    targetTaskId: params.targetTaskId ?? '',
    targetAttemptId: params.targetAttemptId ?? '',
    requestId: params.requestId ?? '',
    artifactHandle: params.artifactHandle ?? '',
    nonce,
    outFile,
  });
  return waitForFile<CoordinatorActionProof>(join(sandbox.proofDir, outFile));
}

async function setupLocalStack(
  sandbox: IsolationSandbox,
  options?: {
    readonly maxConcurrency?: number;
    readonly autoDispatchReady?: boolean;
    readonly capabilityOverrides?: Partial<Record<CliId, Partial<CliCapabilities>>>;
    readonly probeProcess?: ProcessProbeFn;
    readonly onStartCommand?: (ctx: CliLaunchContext) => void;
    readonly customAdapter?: Partial<Record<CliId, CliAdapter>>;
    readonly registerAsDefault?: boolean;
    readonly withService?: boolean;
  },
) {
  const sessionRegistry = new Map<string, SessionTarget>();
  const store = new RunStore(sandbox.storeDir);
  const scheduler = new Scheduler(store);
  const statusChannel = await createStatusChannel(sandbox.home);
  activeChannels.push(statusChannel);

  const adapters = buildIsolatedAdapters(sandbox, sessionRegistry, {
    capabilityOverrides: options?.capabilityOverrides,
    onStartCommand: options?.onStartCommand,
    customAdapter: options?.customAdapter,
  });

  const executor = new LocalExecutor({
    home: sandbox.home,
    adapters,
    workspaceRoots: sandbox.workspaceRoots,
    statusChannel,
    tmux: { homeDir: sandbox.home, socketPath: join(sandbox.home, 'unused-tmux.sock') },
    probeProcess: options?.probeProcess,
    execPath: `${sandbox.binDir}:/usr/bin:/bin`,
    requireStatusChannel: true,
    prepareLaunch: ({ claim, workspaceRoot, sessionId }) => {
      sessionRegistry.set(sessionId, {
        cli: claim.cli,
        ref: claim.ref,
        workspaceRoot,
        workspaceBindingId: claim.workspaceBindingId,
        sessionId,
        nativeId: randomUUID(),
        rootSafe: claim.rootSafe,
      });
    },
  });

  let service: ServiceHandle | undefined;
  if (options?.withService) {
    service = await serveWorkbench(sandbox.home, {}, { statusChannel });
    activeServices.push(service);
  }

  const coordinator = createLocalCoordinator({
    scheduler,
    store,
    home: sandbox.home,
    executor,
    statusChannel,
    workspaceRoots: sandbox.workspaceRoots,
    maxConcurrency: options?.maxConcurrency,
    autoDispatchReady: options?.autoDispatchReady,
    service,
    registerAsDefault: options?.registerAsDefault,
  });
  activeCoordinators.push(coordinator);

  return { store, scheduler, statusChannel, executor, coordinator, service, sessionRegistry };
}

async function connectWorkbenchSubscriber(
  home: string,
  socketPath: string,
  runId: string,
): Promise<{ readonly frames: StatusFrame[]; close(): void }> {
  const key = readFileSync(join(home, 'workbench.key'));
  const sock = connect(socketPath);
  activeSockets.push(sock);
  const rl = createInterface({ input: sock });
  const frames: StatusFrame[] = [];
  const it = rl[Symbol.asyncIterator]();

  const hello = JSON.parse((await it.next()).value as string) as { challenge: string };
  const proof = createHmac('sha256', key)
    .update(`baton:1:${hello.challenge}`)
    .digest('hex');
  sock.write(`${JSON.stringify({ version: 1, action: 'hello', proof })}\n`);
  const authRes = JSON.parse((await it.next()).value as string) as { ok: boolean };
  expect(authRes.ok).toBe(true);

  sock.write(
    `${JSON.stringify({ version: 1, requestId: randomUUID(), action: 'subscribe', params: { runId } })}\n`,
  );
  const subRes = JSON.parse((await it.next()).value as string) as { ok: boolean };
  expect(subRes.ok).toBe(true);

  void (async () => {
    try {
      for await (const line of { [Symbol.asyncIterator]: () => it }) {
        const msg = JSON.parse(line) as { event?: string; frame?: StatusFrame };
        if (msg.event === 'status' && msg.frame) {
          frames.push(msg.frame);
        }
      }
    } catch {
      // 客户端主动关闭
    }
  })();

  return {
    frames,
    close() {
      rl.close();
      sock.destroy();
    },
  };
}

afterEach(async () => {
  for (const sock of activeSockets.splice(0)) {
    sock.destroy();
  }
  for (const coord of activeCoordinators.splice(0).reverse()) {
    await coord.close().catch(() => {});
  }
  for (const svc of activeServices.splice(0).reverse()) {
    await svc.close().catch(() => {});
  }
  for (const ch of activeChannels.splice(0).reverse()) {
    await ch.close({ revokeActiveBindings: true }).catch(() => {});
  }
  for (const sandbox of sandboxes.splice(0)) {
    if (sandbox.originalPath !== undefined) {
      process.env.PATH = sandbox.originalPath;
    }
    for (const pid of sandbox.spawnedPids) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // 已退出
      }
    }
    await new Promise(resolve => setTimeout(resolve, 40));
    if (existsSync(sandbox.root)) {
      await fs
        .rename(sandbox.root, join(homedir(), '.Trash', `${basename(sandbox.root)}-${randomUUID().slice(0, 8)}`))
        .catch(() => {});
    }
  }
});

describe('localTeam', () => {
  it('无 Orca 环境下跑通主会话、开发、人工待办阻塞下游、双审独立与唯一一次汇合', async () => {
    const sandbox = createSandbox();
    const secretBody = `SECRET_BODY_DO_NOT_LEAK_${randomUUID()}`;
    writeFileSync(join(sandbox.work, 'artifacts', 'plan-summary.md'), secretBody, { mode: 0o600 });
    writeFileSync(join(sandbox.work, 'src', 'feature.ts'), `export const mark = "${secretBody}";\n`, { mode: 0o600 });

    const { coordinator, service } = await setupLocalStack(sandbox, {
      registerAsDefault: true,
      withService: true,
      maxConcurrency: 2,
    });
    expect(typeof service?.attachCoordinator).toBe('function');

    const flow = buildFourStageFlow();
    const team = buildFourCliTeam();
    const plan = compileRun(flow, team, sandbox.project, 'local', {
      runId: 'run-no-orca-1',
      workspaceRoots: sandbox.workspaceRootsRecord,
    });

    const sub = await connectWorkbenchSubscriber(sandbox.home, service!.socketPath, plan.runId);

    // 1. 顶层 startRun 幂等启动（同时发两次并发请求，只允许启动一次主会话）
    const [v1, v2] = await Promise.all([
      startRun(plan, 'req-start-1'),
      startRun(plan, 'req-start-1'),
    ]);
    expect(v1.tasks.plan.state).toBe('running');
    expect(v2.tasks.plan.currentAttemptId).toBe(v1.tasks.plan.currentAttemptId);
    expect(v1.tasks.dev.ready).toBe(false);

    const planAttemptId = v1.tasks.plan.currentAttemptId!;
    const planAudit = await waitForLaunch(sandbox, planAttemptId);
    expect(planAudit.pathEnv.toLowerCase()).not.toContain('orca');
    expect(planAudit.envKeys.some(k => k.toUpperCase().startsWith('ORCA_'))).toBe(false);
    expect(existsSync(sandbox.orcaSentinelLog)).toBe(false);

    // 2. 主会话（已认证原会话）登记授权产物句柄并完成规划，仅传不透明句柄给开发
    const regProof = await workerSignAction(sandbox, planAttemptId, {
      action: 'register-artifact',
      targetRunId: plan.runId,
      artifactHandle: 'art-plan-1',
    });
    await coordinator.registerArtifact({
      handle: 'art-plan-1',
      relativePath: 'artifacts/plan-summary.md',
      allowedConsumerTaskIds: ['dev', 'review-spec', 'review-quality', 'join'],
      auth: regProof,
    });

    expect((await workerReport(sandbox, planAttemptId, { seq: 1, state: 'succeeded', artifactHandle: 'art-plan-1' })).ok).toBe(true);
    await coordinator.waitForIdle();

    const afterPlan = await coordinator.getRunView(plan.runId);
    expect(afterPlan.tasks.plan.state).toBe('succeeded');
    expect(afterPlan.tasks.dev.state).toBe('running');
    const devAttemptId = afterPlan.tasks.dev.currentAttemptId!;
    const devAudit = await waitForLaunch(sandbox, devAttemptId);
    expect(devAudit.approvedArtifacts).toContain('art-plan-1');
    expect(JSON.stringify(devAudit)).not.toContain(secretBody);
    expect(JSON.stringify(devAudit)).not.toContain('plan-summary.md');

    // 开发单元按授权引用解析产物位置，绝不读正文
    const devRef: Ref = { projectId: plan.project.projectId, runId: plan.runId, taskId: 'dev', attemptId: devAttemptId };
    const located = resolveArtifact(devRef, 'art-plan-1');
    expect(located.handle).toBe('art-plan-1');
    expect(located.relativePath).toBe('artifacts/plan-summary.md');
    expect(located.resolvedPath).toBe(join(sandbox.work, 'artifacts', 'plan-summary.md'));
    expect(JSON.stringify(located)).not.toContain(secretBody);

    // 3. 开发进入 waiting-user（人工待办）：下游两个独立复核绝不能启动
    expect((await workerReport(sandbox, devAttemptId, { seq: 1, state: 'waiting-user', requiredAction: 'answer-user' })).ok).toBe(true);
    await coordinator.waitForIdle();

    const whileWaiting = await coordinator.getRunView(plan.runId);
    expect(whileWaiting.tasks.dev.currentAttemptState).toBe('waiting-user');
    expect(whileWaiting.tasks['review-spec'].ready).toBe(false);
    expect(whileWaiting.tasks['review-spec'].currentAttemptId).toBeUndefined();
    expect(whileWaiting.tasks['review-quality'].ready).toBe(false);
    expect(whileWaiting.tasks['review-quality'].currentAttemptId).toBeUndefined();

    const pending = await coordinator.getPendingUserTasks(plan.runId);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.ref).toEqual(devRef);
    expect(pending[0]?.requiredAction).toBe('answer-user');

    // 即使主动推进或尝试提前派发，在原会话完成答复前下游绝不放行
    await coordinator.advanceRun(plan.runId);
    const stillWaiting = await coordinator.getRunView(plan.runId);
    expect(stillWaiting.tasks['review-spec'].currentAttemptId).toBeUndefined();
    expect(stillWaiting.tasks['review-quality'].currentAttemptId).toBeUndefined();

    // 4. 只有 dev 原会话自身完成答复并上报 succeeded 后，双审才并行启动
    expect((await workerReport(sandbox, devAttemptId, { seq: 2, state: 'running' })).ok).toBe(true);
    await coordinator.waitForIdle();
    expect((await coordinator.getRunView(plan.runId)).tasks['review-spec'].currentAttemptId).toBeUndefined();

    expect((await workerReport(sandbox, devAttemptId, { seq: 3, state: 'succeeded' })).ok).toBe(true);
    await coordinator.waitForIdle();

    const afterDev = await coordinator.getRunView(plan.runId);
    expect(afterDev.tasks.dev.state).toBe('succeeded');
    expect(afterDev.tasks['review-spec'].state).toBe('running');
    expect(afterDev.tasks['review-quality'].state).toBe('running');
    expect(afterDev.tasks.join.ready).toBe(false);
    expect(afterDev.tasks.join.currentAttemptId).toBeUndefined();

    const specAttemptId = afterDev.tasks['review-spec'].currentAttemptId!;
    const qualityAttemptId = afterDev.tasks['review-quality'].currentAttemptId!;
    expect(specAttemptId).not.toBe(qualityAttemptId);

    const [specAudit, qualityAudit] = await Promise.all([
      waitForLaunch(sandbox, specAttemptId),
      waitForLaunch(sandbox, qualityAttemptId),
    ]);
    expect(specAudit.contextId).not.toBe(qualityAudit.contextId);
    expect(specAudit.sessionId).not.toBe(qualityAudit.sessionId);
    expect(specAudit.bindingId).not.toBe(qualityAudit.bindingId);

    // 5. 一名复核进入 waiting-user、另一名已完成时，汇合节点绝不启动
    expect((await workerReport(sandbox, specAttemptId, { seq: 1, state: 'waiting-user', requiredAction: 'answer-user' })).ok).toBe(true);
    expect((await workerReport(sandbox, qualityAttemptId, { seq: 1, state: 'succeeded' })).ok).toBe(true);
    await coordinator.waitForIdle();

    const halfDone = await coordinator.getRunView(plan.runId);
    expect(halfDone.tasks['review-quality'].state).toBe('succeeded');
    expect(halfDone.tasks['review-spec'].currentAttemptState).toBe('waiting-user');
    expect(halfDone.tasks.join.ready).toBe(false);
    expect(halfDone.tasks.join.currentAttemptId).toBeUndefined();
    expect(halfDone.joinTriggers).toEqual([]);

    // 6. spec 原会话完成答复并成功，唯一一次汇合启动并完成
    expect((await workerReport(sandbox, specAttemptId, { seq: 2, state: 'succeeded' })).ok).toBe(true);
    await coordinator.waitForIdle();

    const joinRunning = await coordinator.getRunView(plan.runId);
    expect(joinRunning.joinTriggers).toHaveLength(1);
    expect(joinRunning.tasks.join.state).toBe('running');
    const joinAttemptId = joinRunning.tasks.join.currentAttemptId!;
    await waitForLaunch(sandbox, joinAttemptId);

    expect((await workerReport(sandbox, joinAttemptId, { seq: 1, state: 'succeeded' })).ok).toBe(true);
    await coordinator.waitForIdle();

    const finished = await coordinator.getRunView(plan.runId);
    expect(finished.tasks.join.state).toBe('succeeded');
    expect(finished.joinTriggers).toHaveLength(1);

    // 验证全链路无 Orca 调用且无任何正文泄露到看板帧、存储快照或绑定文件
    expect(existsSync(sandbox.orcaSentinelLog)).toBe(false);
    expect(sub.frames.length).toBeGreaterThan(0);
    expect(JSON.stringify(sub.frames)).not.toContain(secretBody);
    const persistedRun = readFileSync(join(sandbox.storeDir, 'runs', `${plan.runId}.json`), 'utf8');
    expect(persistedRun).not.toContain(secretBody);
    const bindingsRaw = readFileSync(join(sandbox.home, 'local-execution-bindings.json'), 'utf8');
    expect(bindingsRaw).not.toContain(secretBody);
    sub.close();
  });

  it('严格拒绝 backend=orca、注册 orca 可执行文件及 ORCA_* 环境变量，不暗换本机执行', async () => {
    const sandbox = createSandbox();
    const { coordinator } = await setupLocalStack(sandbox);

    const orcaPlan = compileRun(buildFourStageFlow(), buildFourCliTeam(), sandbox.project, 'orca', {
      runId: 'run-orca-rejected',
      workspaceRoots: sandbox.workspaceRootsRecord,
    });
    await expect(coordinator.startRun(orcaPlan, 'req-orca-1')).rejects.toMatchObject({
      name: 'CoordinatorError',
      code: 'backend-unavailable',
    });
    expect(existsSync(sandbox.orcaSentinelLog)).toBe(false);

    // 即使试图在 LocalExecutor 适配器中把可执行文件指向 orca 或注入 ORCA_* 变量，也必须被硬拦截
    const sandbox2 = createSandbox();
    const orcaInjectedAdapter: CliAdapter = {
      id: 'codex',
      capabilities: {
        discover: true,
        launch: true,
        exactResume: false,
        statusChannel: true,
        waitingUser: true,
        focusOrigin: false,
        rootSafe: false,
        gracefulStop: true,
      },
      buildStartCommand: ctx => ({
        executable: sandbox2.decoyOrcaPath,
        args: ['--version'],
        cwd: ctx.workspaceRoot,
        env: { ORCA_DISPATCH_ID: 'forged' },
        interactive: false,
      }),
    };
    const badStack = await setupLocalStack(sandbox2, {
      customAdapter: { codex: orcaInjectedAdapter },
    });
    const localPlan = compileRun(
      {
        id: 'single-dev',
        version: '1.0.0',
        steps: [
          {
            id: 'dev',
            phase: 'dev',
            roleId: 'developer',
            dependsOn: [],
            entry: 'auto',
            requiredPermissions: ['read'],
            readScopes: ['.'],
            writeScopes: [],
          },
        ],
      },
      {
        id: 't1',
        version: '1.0.0',
        roles: [{ roleId: 'developer', cli: 'codex', modelGroup: 'g', count: 1, permissions: ['read'] }],
      },
      sandbox2.project,
      'local',
      { runId: 'run-forbid-orca-cmd', workspaceRoots: sandbox2.workspaceRootsRecord },
    );

    const view = await badStack.coordinator.startRun(localPlan, 'req-forbid-orca');
    expect(view.tasks.dev.state).toBe('failed');
    expect(existsSync(sandbox2.orcaSentinelLog)).toBe(false);
  });

  it('强制校验四种 CLI 能力矩阵：拒绝非 rootSafe CLI 担任根角色与缺 statusChannel 能力', async () => {
    const sandbox = createSandbox();
    const { coordinator } = await setupLocalStack(sandbox);

    const badRootPlan = compileRun(
      buildFourStageFlow(),
      buildFourCliTeam({ leadCli: 'codex' }),
      sandbox.project,
      'local',
      { runId: 'run-codex-root', workspaceRoots: sandbox.workspaceRootsRecord },
    );
    await expect(coordinator.startRun(badRootPlan, 'req-bad-root')).rejects.toMatchObject({
      name: 'CoordinatorError',
      code: 'permission-denied',
    });

    const sandbox2 = createSandbox();
    const noStatusStack = await setupLocalStack(sandbox2, {
      capabilityOverrides: { pi: { statusChannel: false } },
    });
    const normalPlan = compileRun(buildFourStageFlow(), buildFourCliTeam(), sandbox2.project, 'local', {
      runId: 'run-no-status-cap',
      workspaceRoots: sandbox2.workspaceRootsRecord,
    });
    await expect(noStatusStack.coordinator.startRun(normalPlan, 'req-no-status')).rejects.toMatchObject({
      name: 'CoordinatorError',
      code: 'capability-unavailable',
    });
  });

  it('产物定位仅对已授权根与句柄有效，拒绝原始路径、跨运行、越权范围与软链逃逸且不读正文', async () => {
    const sandbox = createSandbox();
    const secretOutside = `OUTSIDE_SECRET_${randomUUID()}`;
    const secretPrivate = `PRIVATE_SECRET_${randomUUID()}`;
    writeFileSync(join(sandbox.outside, 'leak.txt'), secretOutside, { mode: 0o600 });
    writeFileSync(join(sandbox.work, 'private', 'secret.txt'), secretPrivate, { mode: 0o600 });
    writeFileSync(join(sandbox.work, 'artifacts', 'ok.txt'), 'ok-content', { mode: 0o600 });
    symlinkSync(join(sandbox.outside, 'leak.txt'), join(sandbox.work, 'artifacts', 'escape-outside.txt'));
    symlinkSync(join(sandbox.work, 'private', 'secret.txt'), join(sandbox.work, 'artifacts', 'escape-scope.txt'));
    symlinkSync(join(sandbox.outside, 'nonexistent-outside.txt'), join(sandbox.work, 'artifacts', 'dangling-outside.txt'));

    const { coordinator } = await setupLocalStack(sandbox, { registerAsDefault: true });
    const plan = compileRun(buildFourStageFlow(), buildFourCliTeam(), sandbox.project, 'local', {
      runId: 'run-handoff-sec',
      workspaceRoots: sandbox.workspaceRootsRecord,
    });
    const view = await coordinator.startRun(plan, 'req-handoff-1');
    const planAttemptId = view.tasks.plan.currentAttemptId!;
    await waitForLaunch(sandbox, planAttemptId);

    const signReg = (handle: string) =>
      workerSignAction(sandbox, planAttemptId, {
        action: 'register-artifact',
        targetRunId: plan.runId,
        artifactHandle: handle,
      });

    // 软链逃逸出根、悬空外链、目录穿越在登记阶段即被拒绝
    await expect(
      coordinator.registerArtifact({
        handle: 'art-escape-out',
        relativePath: 'artifacts/escape-outside.txt',
        auth: await signReg('art-escape-out'),
      }),
    ).rejects.toMatchObject({ name: 'HandoffError', code: 'symlink-escape' });

    await expect(
      coordinator.registerArtifact({
        handle: 'art-dangling-out',
        relativePath: 'artifacts/dangling-outside.txt',
        auth: await signReg('art-dangling-out'),
      }),
    ).rejects.toMatchObject({ name: 'HandoffError', code: 'symlink-escape' });

    await expect(
      coordinator.registerArtifact({
        handle: 'art-traversal',
        relativePath: '../outside/leak.txt',
        auth: await signReg('art-traversal'),
      }),
    ).rejects.toMatchObject({ name: 'HandoffError', code: 'invalid-scope' });

    // 登记合法句柄 + 指向 private 的软链（plan 有 '.' 读范围但无 private 写范围；再测 TOCTOU 替换成软链）
    await coordinator.registerArtifact({
      handle: 'art-ok',
      relativePath: 'artifacts/ok.txt',
      allowedConsumerTaskIds: ['dev'],
      auth: await signReg('art-ok'),
    });

    await workerReport(sandbox, planAttemptId, { seq: 1, state: 'succeeded' });
    await coordinator.waitForIdle();
    const afterPlan = await coordinator.getRunView(plan.runId);
    const devAttemptId = afterPlan.tasks.dev.currentAttemptId!;
    await waitForLaunch(sandbox, devAttemptId);

    const devRef: Ref = { projectId: plan.project.projectId, runId: plan.runId, taskId: 'dev', attemptId: devAttemptId };
    const loc = resolveArtifact(devRef, 'art-ok');
    expect(loc.resolvedPath).toBe(join(sandbox.work, 'artifacts', 'ok.txt'));

    // 拒绝以路径充当句柄、未知句柄、跨运行/跨尝试 Ref
    expect(() => resolveArtifact(devRef, 'artifacts/ok.txt')).toThrowError(HandoffError);
    expect(() => resolveArtifact(devRef, '../outside/leak.txt')).toThrowError(HandoffError);
    expect(() => resolveArtifact({ ...devRef, runId: 'other-run' }, 'art-ok')).toThrowError(HandoffError);
    expect(() => resolveArtifact({ ...devRef, attemptId: 'att-forged' }, 'art-ok')).toThrowError(HandoffError);

    // TOCTOU 防护：登记合法文件后，将目标替换为指向工作区外的软链，resolveArtifact 解析时当场拦截
    await fs.unlink(join(sandbox.work, 'artifacts', 'ok.txt'));
    symlinkSync(join(sandbox.outside, 'leak.txt'), join(sandbox.work, 'artifacts', 'ok.txt'));
    try {
      resolveArtifact(devRef, 'art-ok');
      expect.unreachable('should reject TOCTOU symlink escape');
    } catch (err) {
      expect(err).toBeInstanceOf(HandoffError);
      expect((err as HandoffError).code).toBe('symlink-escape');
      expect((err as Error).message).not.toContain(sandbox.outside);
      expect((err as Error).message).not.toContain(secretOutside);
    }

    // TOCTOU 防护：替换为工作区内但越出 dev readScopes（['src', 'artifacts']）的软链同样拒绝
    await fs.unlink(join(sandbox.work, 'artifacts', 'ok.txt'));
    symlinkSync(join(sandbox.work, 'private', 'secret.txt'), join(sandbox.work, 'artifacts', 'ok.txt'));
    try {
      resolveArtifact(devRef, 'art-ok');
      expect.unreachable('should reject scope escape symlink');
    } catch (err) {
      expect(err).toBeInstanceOf(HandoffError);
      expect((err as HandoffError).code).toBe('scope-denied');
      expect((err as Error).message).not.toContain(secretPrivate);
    }
  });

  it('拒绝未认证自报权限、非协调角色越权、非法转派、重放 nonce 及已退出协调会话', async () => {
    const sandbox = createSandbox();
    const { coordinator } = await setupLocalStack(sandbox, { autoDispatchReady: false });

    const plan = compileRun(
      buildFourStageFlow({ devEntry: 'manual' }),
      buildFourCliTeam(),
      sandbox.project,
      'local',
      { runId: 'run-auth-guard', workspaceRoots: sandbox.workspaceRootsRecord },
    );

    const started = await coordinator.startRun(plan, 'req-auth-1');
    const planAttemptId = started.tasks.plan.currentAttemptId!;
    const planAudit = await waitForLaunch(sandbox, planAttemptId);
    const planRef: Ref = { projectId: plan.project.projectId, runId: plan.runId, taskId: 'plan', attemptId: planAttemptId };

    // 1. 仅凭真实 Ref + 真实 sessionId + 伪造 proof（自报身份）一律拒绝
    const forgedAuth: CoordinatorActionProof = {
      actorRef: planRef,
      bindingId: planAudit.bindingId,
      sessionId: planAudit.sessionId,
      processEpoch: planAudit.processEpoch,
      nonce: 'n-forged-1',
      proof: '0'.repeat(64),
    };
    await expect(
      coordinator.approveManualStage({ runId: plan.runId, taskId: 'dev', auth: forgedAuth }),
    ).rejects.toMatchObject({ name: 'CoordinatorError', code: 'session-not-authenticated' });

    // 2. 真实已认证协调会话先完成 plan、批准 dev 手动入口，再测试非法转派
    await workerReport(sandbox, planAttemptId, { seq: 1, state: 'succeeded' });
    await coordinator.waitForIdle();

    const approveProof = await workerSignAction(sandbox, planAttemptId, {
      action: 'approve-manual',
      targetRunId: plan.runId,
      targetTaskId: 'dev',
      nonce: 'n-approve-dev',
    });
    await coordinator.approveManualStage({ runId: plan.runId, taskId: 'dev', auth: approveProof });

    // 重放同一 nonce 必须拒绝
    await expect(
      coordinator.approveManualStage({ runId: plan.runId, taskId: 'dev', auth: approveProof }),
    ).rejects.toMatchObject({ name: 'CoordinatorError', code: 'replay-detected' });

    // 非法转派：试图把 dev 转派给错误角色、错误 CLI、跨去 orca 或申请超出 RunPlan 的权限
    await expect(
      coordinator.delegateTask({
        runId: plan.runId,
        taskId: 'dev',
        requestId: 'req-del-bad-role',
        expectedRoleId: 'reviewer-spec',
        auth: await workerSignAction(sandbox, planAttemptId, {
          action: 'delegate',
          targetRunId: plan.runId,
          targetTaskId: 'dev',
          requestId: 'req-del-bad-role',
        }),
      }),
    ).rejects.toMatchObject({ name: 'CoordinatorError', code: 'delegation-not-allowed' });

    await expect(
      coordinator.delegateTask({
        runId: plan.runId,
        taskId: 'dev',
        requestId: 'req-del-bad-backend',
        expectedBackend: 'orca',
        auth: await workerSignAction(sandbox, planAttemptId, {
          action: 'delegate',
          targetRunId: plan.runId,
          targetTaskId: 'dev',
          requestId: 'req-del-bad-backend',
        }),
      }),
    ).rejects.toMatchObject({ name: 'CoordinatorError', code: 'delegation-not-allowed' });

    await expect(
      coordinator.delegateTask({
        runId: plan.runId,
        taskId: 'dev',
        requestId: 'req-del-bad-perm',
        requestedPermissions: ['read', 'write', 'coordinate'],
        auth: await workerSignAction(sandbox, planAttemptId, {
          action: 'delegate',
          targetRunId: plan.runId,
          targetTaskId: 'dev',
          requestId: 'req-del-bad-perm',
        }),
      }),
    ).rejects.toMatchObject({ name: 'CoordinatorError', code: 'delegation-not-allowed' });

    // 3. 合法转派 dev 启动后，非协调角色（developer）即使出示自己的真私钥签名，也无权分配下游或取消任务
    const delegated = await coordinator.delegateTask({
      runId: plan.runId,
      taskId: 'dev',
      requestId: 'req-del-dev-ok',
      expectedRoleId: 'developer',
      expectedCli: 'codex',
      expectedBackend: 'local',
      auth: await workerSignAction(sandbox, planAttemptId, {
        action: 'delegate',
        targetRunId: plan.runId,
        targetTaskId: 'dev',
        requestId: 'req-del-dev-ok',
      }),
    });
    const devAttemptId = delegated.tasks.dev.currentAttemptId!;
    await waitForLaunch(sandbox, devAttemptId);

    const devDelegateProof = await workerSignAction(sandbox, devAttemptId, {
      action: 'delegate',
      targetRunId: plan.runId,
      targetTaskId: 'review-spec',
      requestId: 'req-dev-hijack',
    });
    await expect(
      coordinator.delegateTask({
        runId: plan.runId,
        taskId: 'review-spec',
        requestId: 'req-dev-hijack',
        auth: devDelegateProof,
      }),
    ).rejects.toMatchObject({ name: 'CoordinatorError', code: 'permission-denied' });

    // 4. 原协调会话退出后，哪怕手持先前签好的有效证明也必须被实时活体核验拒绝
    const preExitProof = await workerSignAction(sandbox, planAttemptId, {
      action: 'cancel',
      targetRunId: plan.runId,
      targetTaskId: 'dev',
      targetAttemptId: devAttemptId,
    });
    sendWorkerCommand(sandbox, planAttemptId, { op: 'exit', code: 0 });
    await new Promise(resolve => setTimeout(resolve, 120));

    await expect(
      coordinator.cancelTask({
        ref: { projectId: plan.project.projectId, runId: plan.runId, taskId: 'dev', attemptId: devAttemptId },
        auth: preExitProof,
      }),
    ).rejects.toMatchObject({ name: 'CoordinatorError', code: 'session-not-authenticated' });
  });

  it('严格执行并发上限，双审同时就绪时按上限分批启动', async () => {
    const sandbox = createSandbox();
    const { coordinator } = await setupLocalStack(sandbox, { maxConcurrency: 1 });
    const plan = compileRun(buildFourStageFlow(), buildFourCliTeam(), sandbox.project, 'local', {
      runId: 'run-conc-1',
      workspaceRoots: sandbox.workspaceRootsRecord,
    });

    const v0 = await coordinator.startRun(plan, 'req-conc-start');
    const planAttempt = v0.tasks.plan.currentAttemptId!;
    await waitForLaunch(sandbox, planAttempt);
    await workerReport(sandbox, planAttempt, { seq: 1, state: 'succeeded' });
    await coordinator.waitForIdle();

    const v1 = await coordinator.getRunView(plan.runId);
    const devAttempt = v1.tasks.dev.currentAttemptId!;
    await waitForLaunch(sandbox, devAttempt);
    await workerReport(sandbox, devAttempt, { seq: 1, state: 'succeeded' });
    await coordinator.waitForIdle();

    // 两个复核逻辑上都就绪，但 maxConcurrency=1 时只能有 1 个在运行，另一个保持 ready 未启动
    const v2 = await coordinator.getRunView(plan.runId);
    const reviewTasks = [v2.tasks['review-spec'], v2.tasks['review-quality']];
    const runningReviews = reviewTasks.filter(t => t.state === 'running');
    const readyReviews = reviewTasks.filter(t => t.state === 'ready');
    expect(runningReviews).toHaveLength(1);
    expect(readyReviews).toHaveLength(1);

    const firstAttempt = runningReviews[0]!.currentAttemptId!;
    await waitForLaunch(sandbox, firstAttempt);
    await workerReport(sandbox, firstAttempt, { seq: 1, state: 'succeeded' });
    await coordinator.waitForIdle();

    const v3 = await coordinator.getRunView(plan.runId);
    const secondTask = v3.tasks[readyReviews[0]!.unitId]!;
    expect(secondTask.state).toBe('running');
    const secondAttempt = secondTask.currentAttemptId!;
    await waitForLaunch(sandbox, secondAttempt);
    await workerReport(sandbox, secondAttempt, { seq: 1, state: 'succeeded' });
    await coordinator.waitForIdle();

    const v4 = await coordinator.getRunView(plan.runId);
    expect(v4.joinTriggers).toHaveLength(1);
    expect(v4.tasks.join.state).toBe('running');
  });

  it('支持取消确认（无停止证明保锁、有证明才解锁）与失败后显式重试并拦截旧尝试迟到回报', async () => {
    const sandbox = createSandbox();
    let hideDevStopProof = false;
    let devPid = -1;

    const { coordinator } = await setupLocalStack(sandbox, {
      maxConcurrency: 2,
      probeProcess: (pid, startedAt) => {
        if (hideDevStopProof && pid === devPid) {
          return { status: 'unverifiable' };
        }
        try {
          process.kill(pid, 0);
          return { status: 'alive', currentStartedAt: startedAt };
        } catch {
          return { status: 'exited' };
        }
      },
    });

    const plan = compileRun(buildFourStageFlow(), buildFourCliTeam(), sandbox.project, 'local', {
      runId: 'run-cancel-retry',
      workspaceRoots: sandbox.workspaceRootsRecord,
    });
    const v0 = await coordinator.startRun(plan, 'req-cr-start');
    const planAttemptId = v0.tasks.plan.currentAttemptId!;
    await waitForLaunch(sandbox, planAttemptId);
    await workerReport(sandbox, planAttemptId, { seq: 1, state: 'succeeded' });
    await coordinator.waitForIdle();

    const v1 = await coordinator.getRunView(plan.runId);
    const devAttempt1 = v1.tasks.dev.currentAttemptId!;
    const devAudit1 = await waitForLaunch(sandbox, devAttempt1);
    devPid = devAudit1.pid;
    const devRef1: Ref = { projectId: plan.project.projectId, runId: plan.runId, taskId: 'dev', attemptId: devAttempt1 };

    // 1. 无法证明停止时：cancel 返回 verify(stop-unproven)，保持占用，且未知态禁止重试，普通 cancelled 帧不能解锁
    hideDevStopProof = true;
    const unprovenRes = await coordinator.cancelTask({
      ref: devRef1,
      auth: await workerSignAction(sandbox, planAttemptId, {
        action: 'cancel',
        targetRunId: plan.runId,
        targetTaskId: 'dev',
        targetAttemptId: devAttempt1,
      }),
    });
    expect(unprovenRes.decision.kind).toBe('verify');
    expect(unprovenRes.decision.reasonCode).toBe('stop-unproven');
    expect(unprovenRes.view.tasks.dev.currentAttemptState).toBe('unknown');

    // 普通通道 cancelled 帧在 cancelPending 期间不得解锁
    await workerReport(sandbox, devAttempt1, { seq: 1, state: 'cancelled' });
    await coordinator.waitForIdle();
    expect((await coordinator.getRunView(plan.runId)).tasks.dev.state).toBe('running');

    // 未知态严禁重试
    await expect(
      coordinator.retryTask({
        ref: devRef1,
        requestId: 'req-retry-while-unknown',
        auth: await workerSignAction(sandbox, planAttemptId, {
          action: 'retry',
          targetRunId: plan.runId,
          targetTaskId: 'dev',
          targetAttemptId: devAttempt1,
          requestId: 'req-retry-while-unknown',
        }),
      }),
    ).rejects.toMatchObject({ name: 'CoordinatorError', code: 'retry-not-allowed' });

    // 2. 恢复可核验探针后显式取消获 stop-proven，确认解锁；再显式重试生成新尝试
    hideDevStopProof = false;
    const provenRes = await coordinator.cancelTask({
      ref: devRef1,
      auth: await workerSignAction(sandbox, planAttemptId, {
        action: 'cancel',
        targetRunId: plan.runId,
        targetTaskId: 'dev',
        targetAttemptId: devAttempt1,
      }),
    });
    expect(provenRes.decision.kind).toBe('accept');
    expect(provenRes.decision.reasonCode).toBe('cancelled-confirmed');
    expect(provenRes.view.tasks.dev.state).toBe('cancelled');

    const retried = await coordinator.retryTask({
      ref: devRef1,
      requestId: 'req-retry-after-cancel',
      auth: await workerSignAction(sandbox, planAttemptId, {
        action: 'retry',
        targetRunId: plan.runId,
        targetTaskId: 'dev',
        targetAttemptId: devAttempt1,
        requestId: 'req-retry-after-cancel',
      }),
    });
    const devAttempt2 = retried.tasks.dev.currentAttemptId!;
    expect(devAttempt2).not.toBe(devAttempt1);
    await waitForLaunch(sandbox, devAttempt2);

    // 3. dev 第 2 次尝试明确失败后，绝不自动重试；仅显式重试才会启动第 3 次尝试，且第 2 次迟到回报被拦截
    await workerReport(sandbox, devAttempt2, { seq: 1, state: 'failed' });
    await coordinator.waitForIdle();
    const failedView = await coordinator.getRunView(plan.runId);
    expect(failedView.tasks.dev.state).toBe('failed');
    expect(failedView.tasks.dev.currentAttemptId).toBe(devAttempt2);
    expect(failedView.tasks['review-spec'].currentAttemptId).toBeUndefined();

    const devRef2: Ref = { projectId: plan.project.projectId, runId: plan.runId, taskId: 'dev', attemptId: devAttempt2 };
    const retried2 = await coordinator.retryTask({
      ref: devRef2,
      requestId: 'req-retry-after-fail',
      auth: await workerSignAction(sandbox, planAttemptId, {
        action: 'retry',
        targetRunId: plan.runId,
        targetTaskId: 'dev',
        targetAttemptId: devAttempt2,
        requestId: 'req-retry-after-fail',
      }),
    });
    const devAttempt3 = retried2.tasks.dev.currentAttemptId!;
    expect(devAttempt3).not.toBe(devAttempt2);
    await waitForLaunch(sandbox, devAttempt3);

    // 试图从旧的 devAttempt2 发迟到 succeeded 回报必须被拦截，不得污染 devAttempt3
    const staleAck = await workerReport(sandbox, devAttempt2, { seq: 2, state: 'succeeded' });
    expect(staleAck.ok).toBe(false);
    await coordinator.waitForIdle();
    const afterStale = await coordinator.getRunView(plan.runId);
    expect(afterStale.tasks.dev.currentAttemptId).toBe(devAttempt3);
    expect(afterStale.tasks.dev.state).toBe('running');
  });

  it('窗口断线和服务重启后可安全重新附着，不重复启动并继续接收原会话回报完成汇合', async () => {
    const sandbox = createSandbox();
    const stack1 = await setupLocalStack(sandbox, { withService: true, maxConcurrency: 2 });
    const plan = compileRun(buildFourStageFlow(), buildFourCliTeam(), sandbox.project, 'local', {
      runId: 'run-reattach-1',
      workspaceRoots: sandbox.workspaceRootsRecord,
    });

    const sub1 = await connectWorkbenchSubscriber(sandbox.home, stack1.service!.socketPath, plan.runId);
    const v0 = await stack1.coordinator.startRun(plan, 'req-reattach-start');
    const planAttempt = v0.tasks.plan.currentAttemptId!;
    await waitForLaunch(sandbox, planAttempt);
    await workerReport(sandbox, planAttempt, { seq: 1, state: 'succeeded' });
    await stack1.coordinator.waitForIdle();

    const v1 = await stack1.coordinator.getRunView(plan.runId);
    const devAttempt = v1.tasks.dev.currentAttemptId!;
    await waitForLaunch(sandbox, devAttempt);
    await workerReport(sandbox, devAttempt, { seq: 1, state: 'waiting-user', requiredAction: 'answer-user' });
    await stack1.coordinator.waitForIdle();

    // 1. 窗口订阅断开不停止任务
    sub1.close();
    await new Promise(resolve => setTimeout(resolve, 30));
    expect((await stack1.coordinator.getRunView(plan.runId)).tasks.dev.currentAttemptState).toBe('waiting-user');

    // 2. 独立服务、协调器与状态通道受控关闭（保留活跃尝试 0600 凭据与在途进程），再重建并 reattachRun
    await stack1.coordinator.close();
    await stack1.service!.close();
    await stack1.statusChannel.close(); // 默认保留活跃尝试 0600 凭据

    let startsAfterReattach = 0;
    const stack2 = await setupLocalStack(sandbox, {
      withService: true,
      maxConcurrency: 2,
      onStartCommand: () => {
        startsAfterReattach++;
      },
    });

    const reattached = await stack2.coordinator.reattachRun(plan.runId);
    expect(reattached.tasks.dev.currentAttemptId).toBe(devAttempt);
    expect(reattached.tasks.dev.state).toBe('running');
    expect(startsAfterReattach).toBe(0);

    // 3. 原 dev 会话（未重启）在独立服务重建后完成答复并汇报 succeeded，新协调器照常接收并驱动双审 + 汇合
    const afterReattachAck = await workerReport(sandbox, devAttempt, { seq: 2, state: 'succeeded' });
    expect(afterReattachAck.ok).toBe(true);
    await stack2.coordinator.waitForIdle();

    const v2 = await stack2.coordinator.getRunView(plan.runId);
    expect(v2.tasks.dev.state).toBe('succeeded');
    expect(v2.tasks['review-spec'].state).toBe('running');
    expect(v2.tasks['review-quality'].state).toBe('running');
    expect(startsAfterReattach).toBe(2);

    const specAttempt = v2.tasks['review-spec'].currentAttemptId!;
    const qualityAttempt = v2.tasks['review-quality'].currentAttemptId!;
    await Promise.all([waitForLaunch(sandbox, specAttempt), waitForLaunch(sandbox, qualityAttempt)]);

    // 两个独立复核几乎同时并发回报成功，汇合仍只启动一次
    await Promise.all([
      workerReport(sandbox, specAttempt, { seq: 1, state: 'succeeded' }),
      workerReport(sandbox, qualityAttempt, { seq: 1, state: 'succeeded' }),
    ]);
    await stack2.coordinator.waitForIdle();

    const v3 = await stack2.coordinator.getRunView(plan.runId);
    expect(v3.joinTriggers).toHaveLength(1);
    expect(v3.tasks.join.state).toBe('running');
    expect(startsAfterReattach).toBe(3);

    const joinAttempt = v3.tasks.join.currentAttemptId!;
    await waitForLaunch(sandbox, joinAttempt);
    await workerReport(sandbox, joinAttempt, { seq: 1, state: 'succeeded' });
    await stack2.coordinator.waitForIdle();

    expect((await stack2.coordinator.getRunView(plan.runId)).tasks.join.state).toBe('succeeded');
    expect(existsSync(sandbox.orcaSentinelLog)).toBe(false);
  });

  it('waiting-user 期间拒绝协调会话提前放行/跳过、替换进程伪造答复及未知/越界产物句柄与原型保留字', async () => {
    const sandbox = createSandbox();
    writeFileSync(join(sandbox.work, 'artifacts', 'design.md'), 'DESIGN_BODY_SECRET', { mode: 0o600 });
    writeFileSync(join(sandbox.work, 'private', 'internal.md'), 'PRIVATE_BODY_SECRET', { mode: 0o600 });

    let replacedDevPid = -1;
    const stack = await setupLocalStack(sandbox, {
      maxConcurrency: 2,
      probeProcess: (pid, startedAt) => {
        if (pid === replacedDevPid) {
          return { status: 'replaced', currentStartedAt: 'Fri Jan  1 00:00:00 2099' };
        }
        try {
          process.kill(pid, 0);
          return { status: 'alive', currentStartedAt: startedAt };
        } catch {
          return { status: 'exited' };
        }
      },
    });

    const plan = compileRun(
      buildFourStageFlow({ devEntry: 'manual' }),
      buildFourCliTeam(),
      sandbox.project,
      'local',
      { runId: 'run-waiting-guard', workspaceRoots: sandbox.workspaceRootsRecord },
    );
    const v0 = await stack.coordinator.startRun(plan, 'req-wg-start');
    const planAttemptId = v0.tasks.plan.currentAttemptId!;
    await waitForLaunch(sandbox, planAttemptId);

    // 登记一个合法产物句柄和一个仅限 private 目录（不在 dev readScopes 内）的产物句柄
    await stack.coordinator.registerArtifact({
      handle: 'art-design',
      relativePath: 'artifacts/design.md',
      allowedConsumerTaskIds: ['dev', 'review-spec', 'review-quality'],
      auth: await workerSignAction(sandbox, planAttemptId, {
        action: 'register-artifact',
        targetRunId: plan.runId,
        artifactHandle: 'art-design',
      }),
    });
    await stack.coordinator.registerArtifact({
      handle: 'art-private',
      relativePath: 'private/internal.md',
      allowedConsumerTaskIds: ['dev'],
      auth: await workerSignAction(sandbox, planAttemptId, {
        action: 'register-artifact',
        targetRunId: plan.runId,
        artifactHandle: 'art-private',
      }),
    });

    await workerReport(sandbox, planAttemptId, { seq: 1, state: 'succeeded' });
    await stack.coordinator.waitForIdle();

    // 拒绝原型保留字 taskId
    await expect(
      stack.coordinator.delegateTask({
        runId: plan.runId,
        taskId: 'constructor',
        requestId: 'req-proto-task',
        auth: await workerSignAction(sandbox, planAttemptId, {
          action: 'delegate',
          targetRunId: plan.runId,
          targetTaskId: 'constructor',
          requestId: 'req-proto-task',
        }),
      }),
    ).rejects.toMatchObject({ name: 'CoordinatorError', code: 'delegation-not-allowed' });

    // 批准 dev 手动门禁但不自动派发？此处 autoDispatchReady 默认为 true，批准前先测带未登记/越界句柄的 delegateTask
    await expect(
      stack.coordinator.delegateTask({
        runId: plan.runId,
        taskId: 'dev',
        requestId: 'req-bad-art-1',
        artifactHandles: ['art-unregistered'],
        auth: await workerSignAction(sandbox, planAttemptId, {
          action: 'delegate',
          targetRunId: plan.runId,
          targetTaskId: 'dev',
          requestId: 'req-bad-art-1',
        }),
      }),
    ).rejects.toMatchObject({ name: 'CoordinatorError', code: 'delegation-not-allowed' });

    await expect(
      stack.coordinator.delegateTask({
        runId: plan.runId,
        taskId: 'dev',
        requestId: 'req-bad-art-2',
        artifactHandles: ['art-private'],
        auth: await workerSignAction(sandbox, planAttemptId, {
          action: 'delegate',
          targetRunId: plan.runId,
          targetTaskId: 'dev',
          requestId: 'req-bad-art-2',
        }),
      }),
    ).rejects.toMatchObject({ name: 'CoordinatorError', code: 'delegation-not-allowed' });

    // 批准手动入口启动 dev，随后进入 waiting-user
    await stack.coordinator.approveManualStage({
      runId: plan.runId,
      taskId: 'dev',
      auth: await workerSignAction(sandbox, planAttemptId, {
        action: 'approve-manual',
        targetRunId: plan.runId,
        targetTaskId: 'dev',
      }),
    });
    const afterApprove = await stack.coordinator.getRunView(plan.runId);
    const devAttemptId = afterApprove.tasks.dev.currentAttemptId!;
    const devAudit = await waitForLaunch(sandbox, devAttemptId);
    expect(devAudit.approvedArtifacts).toEqual(['art-design']);
    expect(devAudit.approvedArtifacts).not.toContain('art-private');

    await workerReport(sandbox, devAttemptId, { seq: 1, state: 'waiting-user', requiredAction: 'answer-user' });
    await stack.coordinator.waitForIdle();

    // 1. 协调会话不得用 approveManualStage 跳过 waiting-user
    await expect(
      stack.coordinator.approveManualStage({
        runId: plan.runId,
        taskId: 'dev',
        auth: await workerSignAction(sandbox, planAttemptId, {
          action: 'approve-manual',
          targetRunId: plan.runId,
          targetTaskId: 'dev',
        }),
      }),
    ).rejects.toMatchObject({ name: 'CoordinatorError', code: 'waiting-user-blocked' });

    // 2. 协调会话不得提前 delegate 下游 review-spec
    await expect(
      stack.coordinator.delegateTask({
        runId: plan.runId,
        taskId: 'review-spec',
        requestId: 'req-premature-spec',
        auth: await workerSignAction(sandbox, planAttemptId, {
          action: 'delegate',
          targetRunId: plan.runId,
          targetTaskId: 'review-spec',
          requestId: 'req-premature-spec',
        }),
      }),
    ).rejects.toMatchObject({ name: 'CoordinatorError', code: 'delegation-not-allowed' });

    // 3. 协调会话不得用 retry 抛弃 waiting-user 原尝试
    const devRef: Ref = { projectId: plan.project.projectId, runId: plan.runId, taskId: 'dev', attemptId: devAttemptId };
    await expect(
      stack.coordinator.retryTask({
        ref: devRef,
        requestId: 'req-retry-waiting',
        auth: await workerSignAction(sandbox, planAttemptId, {
          action: 'retry',
          targetRunId: plan.runId,
          targetTaskId: 'dev',
          targetAttemptId: devAttemptId,
          requestId: 'req-retry-waiting',
        }),
      }),
    ).rejects.toMatchObject({ name: 'CoordinatorError', code: 'retry-not-allowed' });

    // 4. 模拟 dev 进程被替换后，即使持有原 0600 私钥回报 succeeded，也必须被当场拦截且不放行下游
    replacedDevPid = devAudit.pid;
    const forgedComplete = await workerReport(sandbox, devAttemptId, { seq: 2, state: 'succeeded' });
    expect(forgedComplete.ok).toBe(false);
    await stack.coordinator.waitForIdle();
    const afterReplaced = await stack.coordinator.getRunView(plan.runId);
    expect(afterReplaced.tasks['review-spec'].currentAttemptId).toBeUndefined();
    expect(afterReplaced.tasks['review-quality'].currentAttemptId).toBeUndefined();
  });

  it('服务重启重新附着后保留重启前已批准产物句柄并继续执行实时软链防逃逸校验', async () => {
    const sandbox = createSandbox();
    writeFileSync(join(sandbox.work, 'artifacts', 'shared.md'), 'SHARED_SECRET_CONTENT', { mode: 0o600 });
    writeFileSync(join(sandbox.outside, 'stolen.md'), 'STOLEN_OUTSIDE', { mode: 0o600 });

    const stack1 = await setupLocalStack(sandbox, { maxConcurrency: 2 });
    const plan = compileRun(buildFourStageFlow(), buildFourCliTeam(), sandbox.project, 'local', {
      runId: 'run-reattach-handoff',
      workspaceRoots: sandbox.workspaceRootsRecord,
    });
    const v0 = await stack1.coordinator.startRun(plan, 'req-rh-start');
    const planAttemptId = v0.tasks.plan.currentAttemptId!;
    await waitForLaunch(sandbox, planAttemptId);

    await stack1.coordinator.registerArtifact({
      handle: 'art-shared',
      relativePath: 'artifacts/shared.md',
      allowedConsumerTaskIds: ['dev', 'review-spec', 'review-quality'],
      auth: await workerSignAction(sandbox, planAttemptId, {
        action: 'register-artifact',
        targetRunId: plan.runId,
        artifactHandle: 'art-shared',
      }),
    });
    await workerReport(sandbox, planAttemptId, { seq: 1, state: 'succeeded' });
    await stack1.coordinator.waitForIdle();

    const devAttemptId = (await stack1.coordinator.getRunView(plan.runId)).tasks.dev.currentAttemptId!;
    await waitForLaunch(sandbox, devAttemptId);

    // 模拟独立服务与协调器重启
    await stack1.coordinator.close();
    await stack1.statusChannel.close();

    const stack2 = await setupLocalStack(sandbox, { maxConcurrency: 2 });
    await stack2.coordinator.reattachRun(plan.runId);

    const devRef: Ref = { projectId: plan.project.projectId, runId: plan.runId, taskId: 'dev', attemptId: devAttemptId };
    const loc = stack2.coordinator.resolveArtifact(devRef, 'art-shared');
    expect(loc.resolvedPath).toBe(join(sandbox.work, 'artifacts', 'shared.md'));
    expect(JSON.stringify(loc)).not.toContain('SHARED_SECRET_CONTENT');

    // 重启后 dev 完成，新启动的 review-spec 仍应收到不透明句柄 art-shared
    await workerReport(sandbox, devAttemptId, { seq: 1, state: 'succeeded' });
    await stack2.coordinator.waitForIdle();
    const specAttemptId = (await stack2.coordinator.getRunView(plan.runId)).tasks['review-spec'].currentAttemptId!;
    const specAudit = await waitForLaunch(sandbox, specAttemptId);
    expect(specAudit.approvedArtifacts).toContain('art-shared');

    // 重启后替换成根外软链，resolveArtifact 仍实时拦截
    await fs.unlink(join(sandbox.work, 'artifacts', 'shared.md'));
    symlinkSync(join(sandbox.outside, 'stolen.md'), join(sandbox.work, 'artifacts', 'shared.md'));
    const specRef: Ref = {
      projectId: plan.project.projectId,
      runId: plan.runId,
      taskId: 'review-spec',
      attemptId: specAttemptId,
    };
    expect(() => stack2.coordinator.resolveArtifact(specRef, 'art-shared')).toThrowError(HandoffError);
  });
});
