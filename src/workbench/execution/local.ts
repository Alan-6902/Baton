import { type ChildProcess, spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { accessSync, constants as fsConstants, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import { z } from 'zod';
import {
  parseReceipt,
  type Receipt,
  type ReceiptReasonCode,
  type Ref,
  type StatusFrame,
} from '../contracts.js';
import { parseObservation } from '../schedule/recovery.js';
import type { Backend, Claim, CliId, Observation } from '../schedule/types.js';
import {
  checkPrivateDirectory,
  ensurePrivateDirectory,
  readPrivateFile,
  writePrivateFileAtomic,
} from '../storage.js';
import { isOpaqueHandle } from './handoff.js';
import {
  bindAttempt,
  restoreAttemptBinding,
  type AttemptBinding,
  type AttemptIdentityVerdict,
  type StatusChannel,
} from './status-channel.js';
import {
  focusOrigin,
  inspectTmuxPane,
  probeProcess,
  probeTmuxServerIdentity,
  readProcessStartTime,
  relocateTmuxSessionByName,
  startTmuxSession,
  TmuxLaunchError,
  type CoordinatorOrigin,
  type FocusOriginOptions,
  type FocusResult,
  type Origin,
  type ProcessProbeFn,
  type ResumeDescriptor,
  type TmuxControllerConfig,
  type TmuxOriginBinding,
  type TmuxServerIdentity,
} from './tmux.js';

const WORKSPACE_HASH_LENGTH = 16;
const SAFE_EXEC_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';
const DEFAULT_CANCEL_TIMEOUT_MS = 1500;
const POLL_INTERVAL_MS = 40;
const BINDINGS_FILE_NAME = 'local-execution-bindings.json';
const BINDINGS_SCHEMA_VERSION = 1;
const TERMINAL_STATES = new Set(['succeeded', 'failed', 'cancelled']);
const DISALLOWED_SHELLS = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'csh', 'tcsh', 'fish', 'osascript',
]);
const RESERVED_ENV_KEYS = new Set(['TMUX', 'TMUX_PANE', 'TMUX_TMPDIR']);
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const idSchema = z.string().regex(ID_PATTERN);
const positiveInt = z.number().int().safe().positive();
const nonNegativeInt = z.number().int().safe().nonnegative();

const persistedRefSchema = z.strictObject({
  projectId: idSchema,
  runId: idSchema,
  taskId: idSchema,
  attemptId: idSchema,
});

const persistedTmuxBindingSchema = z.strictObject({
  socketPath: z.string().min(1),
  serverPid: positiveInt,
  serverStartedAt: z.string(),
  sessionId: z.string().min(1),
  sessionName: idSchema,
  windowId: z.string().min(1),
  paneId: z.string().min(1),
  panePid: positiveInt,
  paneStartedAt: z.string(),
  projectId: idSchema,
  workspaceKey: idSchema,
  ref: persistedRefSchema,
  ownerEpoch: positiveInt,
  instanceId: idSchema,
  processEpoch: positiveInt,
  jumpRef: idSchema.optional(),
});

const persistedHeadlessSchema = z.strictObject({
  pid: positiveInt,
  startedAt: z.string(),
});

const persistedServerIdentitySchema = z.strictObject({
  pid: positiveInt,
  startedAt: z.string().min(1),
});

const persistedEntrySchema = z.strictObject({
  key: z.string().min(1).optional(),
  ref: persistedRefSchema,
  roleId: idSchema,
  phase: idSchema,
  ownerEpoch: positiveInt,
  workspaceBindingId: idSchema,
  workspaceKey: idSchema,
  bindingId: idSchema.optional(),
  configuredModelRef: idSchema.optional(),
  sessionId: idSchema,
  instanceId: idSchema,
  processEpoch: positiveInt,
  jumpRef: idSchema,
  interactive: z.boolean(),
  tmuxSessionName: idSchema.optional(),
  intentCreatedAt: nonNegativeInt.optional(),
  intentServer: persistedServerIdentitySchema.optional(),
  receipt: z.unknown(),
  tmuxBinding: persistedTmuxBindingSchema.optional(),
  headlessProcess: persistedHeadlessSchema.optional(),
  lastSeq: nonNegativeInt,
  lastSignature: z.string().max(256).optional(),
  terminalState: z.enum(['succeeded', 'failed']).optional(),
  revoked: z.boolean().optional(),
});

const persistedBindingsFileSchema = z.strictObject({
  version: z.literal(BINDINGS_SCHEMA_VERSION),
  nextEpoch: positiveInt,
  entries: z.array(persistedEntrySchema),
});

export type ProcessPresence = 'present' | 'exited' | 'compromised' | 'missing';

export interface Executor {
  readonly backend: Backend;
  start(claim: Claim): Promise<Receipt>;
  observe(ref: Ref): Promise<Observation>;
  cancel(ref: Ref): Promise<Observation>;
}

export interface CliCapabilities {
  readonly discover: boolean;
  readonly launch: boolean;
  readonly exactResume: boolean;
  readonly statusChannel: boolean;
  readonly waitingUser: boolean;
  readonly focusOrigin: boolean;
  readonly rootSafe: boolean;
  readonly gracefulStop: boolean;
}

export interface CliLaunchContext {
  readonly ref: Readonly<Ref>;
  readonly roleId: string;
  readonly phase: string;
  readonly workspaceRoot: string;
  readonly sessionId: string;
  readonly modelGroup: string;
  readonly rootSafe: boolean;
  readonly statusSocketPath: string;
  readonly attemptKeyFilePath: string;
  readonly bindingId: string;
  readonly processEpoch: number;
  readonly roleInstanceId?: string;
  readonly contextId?: string;
  readonly workspaceBindingId?: string;
  readonly approvedArtifacts?: readonly string[];
}

export interface CliResumeContext {
  readonly ref: Readonly<Ref>;
  readonly workspaceRoot: string;
  readonly sessionId: string;
}

export interface RegisteredCommand {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly interactive: boolean;
}

export interface CliAdapter {
  readonly id: CliId;
  readonly capabilities: Readonly<CliCapabilities>;
  buildStartCommand(ctx: CliLaunchContext): RegisteredCommand;
  buildResumeCommand?(ctx: CliResumeContext): RegisteredCommand;
}

export interface LocalLaunchPreparation {
  readonly claim: Readonly<Claim>;
  readonly workspaceRoot: string;
  readonly sessionId: string;
  readonly instanceId: string;
  readonly processEpoch: number;
}

export interface LocalLaunchPreparationResult {
  readonly approvedArtifacts?: readonly string[];
}

export interface LocalAttemptBindingInfo {
  readonly ref: Readonly<Ref>;
  readonly roleId: string;
  readonly phase: string;
  readonly ownerEpoch: number;
  readonly workspaceBindingId: string;
  readonly workspaceKey: string;
  readonly bindingId?: string;
  readonly sessionId: string;
  readonly instanceId: string;
  readonly processEpoch: number;
  readonly jumpRef: string;
  readonly receipt: Readonly<Receipt>;
  readonly revoked: boolean;
  readonly compromised: boolean;
}

export interface LocalExecutorOptions {
  readonly home: string;
  readonly adapters: ReadonlyMap<CliId, CliAdapter>;
  readonly workspaceRoots: ReadonlyMap<string, string>;
  readonly statusChannel: StatusChannel;
  readonly tmux: TmuxControllerConfig;
  readonly onFrame?: (frame: StatusFrame) => void;
  readonly coordinatorOrigin?: CoordinatorOrigin;
  readonly now?: () => number;
  readonly cancelTimeoutMs?: number;
  readonly probeProcess?: ProcessProbeFn;
  readonly readProcessStartTime?: (pid: number) => string | undefined;
  readonly execPath?: string;
  readonly requireStatusChannel?: boolean;
  readonly prepareLaunch?: (
    info: LocalLaunchPreparation,
  ) => void | LocalLaunchPreparationResult | Promise<void | LocalLaunchPreparationResult>;
  readonly onChildSpawned?: (info: { readonly child: ChildProcess; readonly ref: Readonly<Ref> }) => void;
}

interface HeadlessProcessBinding {
  readonly pid: number;
  readonly startedAt: string;
}

// 仅持久化最小不透明身份和进程绑定，绝不存储密钥、正文、提示词、日志或命令行参数。
// 仅持久化最小不透明身份和进程绑定，绝不存储密钥、正文、提示词、日志或命令行参数。
interface PersistedAttemptBinding {
  readonly key?: string;
  readonly ref: Readonly<Ref>;
  readonly roleId: string;
  readonly phase: string;
  readonly ownerEpoch: number;
  readonly workspaceBindingId: string;
  readonly workspaceKey: string;
  readonly bindingId?: string;
  readonly configuredModelRef?: string;
  readonly sessionId: string;
  readonly instanceId: string;
  readonly processEpoch: number;
  readonly jumpRef: string;
  readonly interactive: boolean;
  readonly tmuxSessionName?: string;
  readonly intentCreatedAt?: number;
  readonly intentServer?: TmuxServerIdentity;
  readonly receipt: Receipt;
  readonly tmuxBinding?: TmuxOriginBinding;
  readonly headlessProcess?: HeadlessProcessBinding;
  readonly lastSeq: number;
  readonly lastSignature?: string;
  readonly terminalState?: 'succeeded' | 'failed';
  readonly revoked?: boolean;
}

interface AttemptRecord {
  readonly key: string;
  readonly ref: Readonly<Ref>;
  readonly roleId: string;
  readonly phase: string;
  readonly ownerEpoch: number;
  readonly workspaceBindingId: string;
  readonly workspaceKey: string;
  readonly bindingId?: string;
  readonly configuredModelRef?: string;
  readonly sessionId: string;
  readonly instanceId: string;
  readonly processEpoch: number;
  readonly jumpRef: string;
  binding?: AttemptBinding;
  receipt: Receipt;
  readonly interactive: boolean;
  readonly tmuxSessionName?: string;
  readonly intentCreatedAt?: number;
  readonly intentServer?: TmuxServerIdentity;
  tmuxBinding?: TmuxOriginBinding;
  headlessProcess?: HeadlessProcessBinding;
  // 只在内存中保留本次启动的子进程句柄，未确认启动时间的 PID 不落盘、不用于发信号。
  pendingChild?: ChildProcess;
  readonly resumeDescriptor?: ResumeDescriptor;
  lastSeq: number;
  lastSignature?: string;
  terminalState?: 'succeeded' | 'failed';
  revoked: boolean;
  compromised: boolean;
  cancelledObservation?: Observation;
}

function attemptKeyOf(ref: Ref): string {
  return `${ref.projectId}/${ref.runId}/${ref.taskId}/${ref.attemptId}`;
}

function workspaceKeyForRealRoot(realRoot: string): string {
  const digest = createHash('sha256')
    .update(realRoot)
    .digest('hex')
    .slice(0, WORKSPACE_HASH_LENGTH);
  return `ws-${digest}`;
}

function isWithinRoot(realRoot: string, candidatePath: string): boolean {
  const rel = relative(realRoot, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function verifyWorkspaceRoot(
  workspaceRoots: ReadonlyMap<string, string>,
  bindingId: string,
  expectedKey: string,
): string | undefined {
  const raw = workspaceRoots.get(bindingId);
  if (!raw || !isAbsolute(raw) || raw.includes('\0')) return undefined;
  try {
    const real = realpathSync(raw);
    if (!statSync(real).isDirectory()) return undefined;
    if (workspaceKeyForRealRoot(real) !== expectedKey) return undefined;
    return real;
  } catch {
    return undefined;
  }
}

function sanitizeExecPath(raw?: string): string {
  const source = raw ?? SAFE_EXEC_PATH;
  const cleaned = source
    .split(':')
    .map(entry => entry.trim())
    .filter(
      entry =>
        entry.length > 0 &&
        isAbsolute(entry) &&
        !entry.includes('\0') &&
        !entry.toLowerCase().includes('orca'),
    );
  return cleaned.length > 0 ? cleaned.join(':') : '/usr/bin:/bin';
}

function isDisallowedOrcaExecutable(executablePath: string): boolean {
  const lower = executablePath.toLowerCase();
  if (basename(lower) === 'orca' || lower.includes('/orca.app/')) return true;
  try {
    const resolved = realpathSync(executablePath).toLowerCase();
    if (basename(resolved) === 'orca' || resolved.includes('/orca.app/')) return true;
  } catch {
    // 非法或不可解析路径将在后续 X_OK 校验中拒绝
  }
  return false;
}

function validateRegisteredCommand(
  command: RegisteredCommand,
  realWorkspaceRoot: string,
  secretHex: string,
  secretBase64: string,
): string | undefined {
  if (!isAbsolute(command.executable) || command.executable.includes('\0')) return undefined;
  if (DISALLOWED_SHELLS.has(basename(command.executable))) return undefined;
  if (isDisallowedOrcaExecutable(command.executable)) return undefined;
  try {
    accessSync(command.executable, fsConstants.X_OK);
  } catch {
    return undefined;
  }

  let realCwd: string;
  try {
    if (!isAbsolute(command.cwd) || command.cwd.includes('\0')) return undefined;
    realCwd = realpathSync(command.cwd);
    if (!statSync(realCwd).isDirectory() || !isWithinRoot(realWorkspaceRoot, realCwd)) {
      return undefined;
    }
  } catch {
    return undefined;
  }

  for (const arg of command.args) {
    if (arg.includes('\0')) return undefined;
    if (arg.includes(secretHex) || arg.includes(secretBase64)) return undefined;
  }
  if (command.env) {
    for (const [k, v] of Object.entries(command.env)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || v.includes('\0')) return undefined;
      if (
        RESERVED_ENV_KEYS.has(k) ||
        k.startsWith('BATON_') ||
        k.toUpperCase().startsWith('ORCA_')
      ) {
        return undefined;
      }
      if (v.includes(secretHex) || v.includes(secretBase64)) return undefined;
    }
  }
  return realCwd;
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

type StopWaitOutcome = 'stopped' | 'timeout' | 'replaced' | 'unverifiable';

async function waitProcessExit(
  pid: number,
  startedAt: string,
  timeoutMs: number,
  probe: ProcessProbeFn,
): Promise<StopWaitOutcome> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const res = probe(pid, startedAt);
    if (res.status === 'exited') return 'stopped';
    if (res.status === 'replaced') return 'replaced';
    if (res.status === 'unverifiable') return 'unverifiable';
    if (Date.now() >= deadline) return 'timeout';
    await delay(POLL_INTERVAL_MS);
  }
}

function sameRef(a: Ref, b: Ref): boolean {
  return (
    a.projectId === b.projectId &&
    a.runId === b.runId &&
    a.taskId === b.taskId &&
    a.attemptId === b.attemptId
  );
}

type LiveTarget = Pick<AttemptRecord, 'interactive' | 'tmuxBinding' | 'headlessProcess' | 'pendingChild'>;

export class LocalExecutor implements Executor {
  readonly backend = 'local' as const;
  readonly #home: string;
  readonly #bindingsFilePath: string;
  readonly #adapters: ReadonlyMap<CliId, CliAdapter>;
  readonly #workspaceRoots: ReadonlyMap<string, string>;
  readonly #statusChannel: StatusChannel;
  readonly #tmux: TmuxControllerConfig;
  readonly #coordinatorOrigin?: CoordinatorOrigin;
  readonly #now: () => number;
  readonly #cancelTimeoutMs: number;
  readonly #probeProcess: ProcessProbeFn;
  readonly #customReadProcessStartTime?: (pid: number) => string | undefined;
  readonly #execPath: string;
  readonly #requireStatusChannel: boolean;
  readonly #prepareLaunch?: LocalExecutorOptions['prepareLaunch'];
  readonly #onChildSpawned?: LocalExecutorOptions['onChildSpawned'];
  readonly #artifactProviders = new Set<(claim: Readonly<Claim>) => readonly string[]>();
  readonly #attempts = new Map<string, AttemptRecord>();
  readonly #starting = new Set<string>();
  #loadPromise?: Promise<void>;
  #persistenceCorrupted = false;
  #persistQueue: Promise<void> = Promise.resolve();
  #nextEpoch = 1;

  constructor(options: LocalExecutorOptions) {
    this.#home = options.home;
    this.#bindingsFilePath = join(options.home, BINDINGS_FILE_NAME);
    this.#adapters = options.adapters;
    this.#workspaceRoots = options.workspaceRoots;
    this.#statusChannel = options.statusChannel;
    this.#tmux = options.tmux;
    this.#coordinatorOrigin = options.coordinatorOrigin;
    this.#now = options.now ?? (() => Date.now());
    this.#cancelTimeoutMs = options.cancelTimeoutMs ?? DEFAULT_CANCEL_TIMEOUT_MS;
    this.#probeProcess = options.probeProcess ?? probeProcess;
    this.#customReadProcessStartTime = options.readProcessStartTime;
    this.#execPath = sanitizeExecPath(options.execPath);
    this.#requireStatusChannel = options.requireStatusChannel === true;
    this.#prepareLaunch = options.prepareLaunch;
    this.#onChildSpawned = options.onChildSpawned;
    if (options.onFrame) {
      this.#statusChannel.subscribe(options.onFrame);
    }
    this.#statusChannel.subscribeEvents(event => {
      const record = this.#attempts.get(attemptKeyOf(event.frame.ref));
      if (!record) return;
      let changed = false;
      if (event.frame.seq > record.lastSeq) {
        record.lastSeq = event.frame.seq;
        changed = true;
      }
      const sig = record.binding?.lastSignature();
      if (sig !== undefined && sig !== record.lastSignature) {
        record.lastSignature = sig;
        changed = true;
      }
      const term = record.binding?.terminalState();
      if (term !== undefined && term !== record.terminalState) {
        record.terminalState = term;
        changed = true;
      }
      if (changed) {
        void this.#persistBindings().catch(() => {});
      }
    });
  }

  async recover(): Promise<void> {
    await this.#ensureLoaded();
  }

  async flushPersistence(): Promise<void> {
    await this.#persistQueue;
  }

  #readStartTime(pid: number): string | undefined {
    return this.#customReadProcessStartTime
      ? this.#customReadProcessStartTime(pid)
      : readProcessStartTime(pid);
  }

  #confirmPendingChild(target: LiveTarget): void {
    const child = target.pendingChild;
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    const startedAt = this.#readStartTime(child.pid);
    if (!startedAt) return;
    target.headlessProcess = { pid: child.pid, startedAt };
    target.pendingChild = undefined;
    void this.#persistBindings().catch(() => {});
  }

  async #verifyLiveTarget(target: LiveTarget): Promise<AttemptIdentityVerdict> {
    if (target.interactive && target.tmuxBinding) {
      const inspected = await inspectTmuxPane(target.tmuxBinding, {
        tmuxBin: this.#tmux.tmuxBin,
        homeDir: this.#tmux.homeDir,
        probeProcess: this.#probeProcess,
      });
      if (inspected.status === 'alive') return 'valid';
      if (inspected.status === 'pane-reused' || inspected.status === 'server-replaced') {
        return 'replaced';
      }
      return 'unverifiable';
    }
    this.#confirmPendingChild(target);
    if (!target.interactive && target.headlessProcess) {
      const probe = this.#probeProcess(target.headlessProcess.pid, target.headlessProcess.startedAt);
      if (probe.status === 'alive') return 'valid';
      if (probe.status === 'replaced') return 'replaced';
      return 'unverifiable';
    }
    return 'unverifiable';
  }

  #validatePersistedEntry(
    entry: z.infer<typeof persistedEntrySchema>,
    seenKeys: Set<string>,
    seenBindings: Set<string>,
    seenSessions: Set<string>,
    seenInstances: Set<string>,
    seenPanes: Set<string>,
  ): { ok: true; receipt: Receipt } | { ok: false } {
    let receipt: Receipt;
    try {
      receipt = parseReceipt(entry.receipt);
    } catch {
      return { ok: false };
    }

    // 外层 Ref / 实例 / 代次 / 跳转句柄 必须与 receipt 逐项严格一致。
    if (
      receipt.source !== 'local' ||
      receipt.ownerEpoch !== entry.ownerEpoch ||
      !sameRef(receipt.ref, entry.ref) ||
      receipt.instanceId !== entry.instanceId ||
      receipt.processEpoch !== entry.processEpoch ||
      receipt.jumpRef !== entry.jumpRef
    ) {
      return { ok: false };
    }

    // 核验当前 workspaceRoots 真实包含该绑定且真实根 workspaceKey 一致。
    if (!verifyWorkspaceRoot(this.#workspaceRoots, entry.workspaceBindingId, entry.workspaceKey)) {
      return { ok: false };
    }

    const key = attemptKeyOf(entry.ref);
    if (entry.key !== undefined && entry.key !== key) {
      return { ok: false };
    }
    if (seenKeys.has(key) || seenSessions.has(entry.sessionId) || seenInstances.has(entry.instanceId)) {
      return { ok: false };
    }
    if (entry.bindingId !== undefined && seenBindings.has(entry.bindingId)) {
      return { ok: false };
    }

    if (entry.interactive) {
      const tb = entry.tmuxBinding;
      if (entry.headlessProcess !== undefined) return { ok: false };
      if (entry.tmuxSessionName !== undefined && entry.tmuxSessionName !== `baton-${entry.sessionId}`) {
        return { ok: false };
      }
      if (entry.intentServer !== undefined && !entry.intentServer.startedAt.trim()) {
        return { ok: false };
      }
      if (!tb) {
        // 只有启动意图的交互记录：须具备明确会话名、意图时间与未知回执。
        const unresolved = receipt.state === 'unknown' && receipt.reasonCode === 'source-unavailable';
        if (
          !unresolved ||
          !entry.bindingId ||
          entry.tmuxSessionName !== `baton-${entry.sessionId}` ||
          entry.intentCreatedAt === undefined ||
          entry.lastSeq !== 0 ||
          entry.lastSignature !== undefined ||
          entry.terminalState !== undefined
        ) {
          return { ok: false };
        }
      } else {
        if (
          tb.socketPath !== this.#tmux.socketPath ||
          tb.projectId !== entry.ref.projectId ||
          tb.workspaceKey !== entry.workspaceKey ||
          !sameRef(tb.ref, entry.ref) ||
          tb.ownerEpoch !== entry.ownerEpoch ||
          tb.instanceId !== entry.instanceId ||
          tb.processEpoch !== entry.processEpoch ||
          tb.jumpRef !== entry.jumpRef ||
          (entry.tmuxSessionName !== undefined && tb.sessionName !== entry.tmuxSessionName) ||
          !tb.serverStartedAt.trim() ||
          !tb.paneStartedAt.trim()
        ) {
          return { ok: false };
        }
        const paneKey = JSON.stringify([
          tb.socketPath, tb.serverPid, tb.serverStartedAt, tb.sessionId, tb.windowId, tb.paneId,
        ]);
        if (seenPanes.has(paneKey)) return { ok: false };
        seenPanes.add(paneKey);
      }
    } else {
      const hp = entry.headlessProcess;
      if (
        entry.tmuxBinding !== undefined ||
        entry.tmuxSessionName !== undefined ||
        entry.intentServer !== undefined ||
        (hp && !hp.startedAt.trim())
      ) {
        return { ok: false };
      }
      // 无头进程仅意图或启动后暂时无法取证时，仅允许恢复原始的防重发记录。
      if (!hp) {
        const unresolved = receipt.state === 'unknown' && receipt.reasonCode === 'source-unavailable';
        if (!unresolved || !entry.bindingId || entry.lastSeq !== 0 ||
            entry.lastSignature !== undefined || entry.terminalState !== undefined) return { ok: false };
      }
    }

    seenKeys.add(key);
    seenSessions.add(entry.sessionId);
    seenInstances.add(entry.instanceId);
    if (entry.bindingId !== undefined) seenBindings.add(entry.bindingId);
    return { ok: true, receipt };
  }

  async #ensureLoaded(): Promise<void> {
    if (!this.#loadPromise) {
      this.#loadPromise = (async () => {
        let raw: Buffer;
        try {
          await checkPrivateDirectory(this.#home);
          raw = await readPrivateFile(this.#bindingsFilePath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
            return;
          }
          // 目录或文件权限不安全、软链或读取故障时，标记为不可信且绝不覆写。
          this.#persistenceCorrupted = true;
          return;
        }

        let json: unknown;
        try {
          json = JSON.parse(raw.toString('utf8'));
        } catch {
          this.#persistenceCorrupted = true;
          return;
        }

        const parsed = persistedBindingsFileSchema.safeParse(json);
        if (!parsed.success) {
          this.#persistenceCorrupted = true;
          return;
        }

        const seenKeys = new Set<string>();
        const seenBindings = new Set<string>();
        const seenSessions = new Set<string>();
        const seenInstances = new Set<string>();
        const seenPanes = new Set<string>();
        const validated: Array<{ entry: z.infer<typeof persistedEntrySchema>; receipt: Receipt }> = [];

        for (const entry of parsed.data.entries) {
          const check = this.#validatePersistedEntry(
            entry,
            seenKeys,
            seenBindings,
            seenSessions,
            seenInstances,
            seenPanes,
          );
          if (!check.ok) {
            // 发现任意一条错配、跨尝试污染或缺失出生时间的不可信记录，整份拒绝且绝不覆写磁盘文件。
            this.#persistenceCorrupted = true;
            return;
          }
          validated.push({ entry, receipt: check.receipt });
        }

        if (parsed.data.nextEpoch > this.#nextEpoch) {
          this.#nextEpoch = parsed.data.nextEpoch;
        }

        let needsPersistRecovered = false;
        for (const { entry, receipt } of validated) {
          const key = attemptKeyOf(entry.ref);
          if (this.#attempts.has(key)) continue;

          const record: AttemptRecord = {
            key,
            ref: Object.freeze({ ...entry.ref }),
            roleId: entry.roleId,
            phase: entry.phase,
            ownerEpoch: entry.ownerEpoch,
            workspaceBindingId: entry.workspaceBindingId,
            workspaceKey: entry.workspaceKey,
            bindingId: entry.bindingId,
            configuredModelRef: entry.configuredModelRef,
            sessionId: entry.sessionId,
            instanceId: entry.instanceId,
            processEpoch: entry.processEpoch,
            jumpRef: entry.jumpRef,
            receipt,
            interactive: entry.interactive,
            tmuxSessionName: entry.tmuxSessionName,
            intentCreatedAt: entry.intentCreatedAt,
            intentServer: entry.intentServer,
            tmuxBinding: entry.tmuxBinding,
            headlessProcess: entry.headlessProcess,
            lastSeq: entry.lastSeq,
            lastSignature: entry.lastSignature,
            terminalState: entry.terminalState,
            revoked: entry.revoked ?? false,
            compromised: false,
          };

          // 只有启动意图的交互记录：按精确会话名与服务器/窗格出生时间尝试重定位并补全。
          if (
            record.interactive &&
            !record.tmuxBinding &&
            !record.revoked &&
            record.bindingId &&
            record.tmuxSessionName &&
            record.intentCreatedAt !== undefined
          ) {
            const relocated = await relocateTmuxSessionByName({
              config: this.#tmux,
              sessionName: record.tmuxSessionName,
              intentCreatedAt: record.intentCreatedAt,
              expectedServer: record.intentServer,
              projectId: record.ref.projectId,
              workspaceKey: record.workspaceKey,
              ref: record.ref,
              ownerEpoch: record.ownerEpoch,
              instanceId: record.instanceId,
              processEpoch: record.processEpoch,
              jumpRef: record.jumpRef,
              probeProcess: this.#probeProcess,
              readProcessStartTime: pid => this.#readStartTime(pid),
            });
            if (relocated) {
              const paneKey = JSON.stringify([
                relocated.socketPath,
                relocated.serverPid,
                relocated.serverStartedAt,
                relocated.sessionId,
                relocated.windowId,
                relocated.paneId,
              ]);
              if (!seenPanes.has(paneKey)) {
                const verifyRelocated = await this.#verifyLiveTarget({
                  interactive: true,
                  tmuxBinding: relocated,
                });
                if (verifyRelocated === 'valid') {
                  seenPanes.add(paneKey);
                  record.tmuxBinding = relocated;
                  record.receipt = parseReceipt({
                    requestId: record.receipt.requestId,
                    ref: record.ref,
                    source: 'local',
                    ownerEpoch: record.ownerEpoch,
                    state: 'delivered',
                    observedAt: this.#now(),
                    instanceId: record.instanceId,
                    processEpoch: record.processEpoch,
                    jumpRef: record.jumpRef,
                  });
                  needsPersistRecovered = true;
                }
              }
            }
          }

          // 若未吊销且具备 bindingId 与可信进程绑定，则在核验未被替换后尝试从 0600 凭据文件恢复状态通道鉴权。
          if (!record.revoked && record.bindingId && (record.tmuxBinding || record.headlessProcess)) {
            const initialVerdict = await this.#verifyLiveTarget(record);
            if (initialVerdict === 'replaced') {
              record.compromised = true;
              record.revoked = true;
            } else {
              const existingHandle = this.#statusChannel.getBinding(record.ref.attemptId);
              if (existingHandle && existingHandle.bindingId === record.bindingId) {
                record.binding = existingHandle;
              } else {
                try {
                  const restored = await restoreAttemptBinding(this.#statusChannel, {
                    bindingId: record.bindingId,
                    ref: record.ref,
                    roleId: record.roleId,
                    phase: record.phase,
                    ownerEpoch: record.ownerEpoch,
                    sessionId: record.sessionId,
                    instanceId: record.instanceId,
                    processEpoch: record.processEpoch,
                    configuredModelRef: record.configuredModelRef,
                    jumpRef: record.jumpRef,
                    lastSeq: record.lastSeq,
                    lastSignature: record.lastSignature,
                    terminalState: record.terminalState,
                    verifyIdentity: async () => {
                      const verdict = await this.#verifyLiveTarget(record);
                      if (verdict === 'replaced') {
                        record.compromised = true;
                        record.revoked = true;
                      }
                      return verdict;
                    },
                  });
                  record.binding = restored;
                } catch {
                  // 凭据文件已缺失或被清零时不复活通道绑定，保留记录供只读核验/取消判断。
                }
              }
            }
          }

          this.#attempts.set(key, record);
        }

        if (needsPersistRecovered) {
          await this.#persistBindings().catch(() => {});
        }
      })();
    }
    await this.#loadPromise;
  }

  #persistBindings(): Promise<void> {
    if (this.#persistenceCorrupted) {
      return Promise.resolve();
    }
    const write = async () => {
      if (this.#persistenceCorrupted) return;
      await ensurePrivateDirectory(this.#home);
      const entries: PersistedAttemptBinding[] = [];
      for (const record of this.#attempts.values()) {
        const latestSeq = Math.max(
          record.binding?.lastSeq() ?? 0,
          record.binding?.latestEvent()?.frame.seq ?? 0,
          record.lastSeq,
        );
        const lastSignature = record.binding?.lastSignature() ?? record.lastSignature;
        const terminalState = record.binding?.terminalState() ?? record.terminalState;
        const revoked = record.revoked || Boolean(record.binding?.revoked);
        entries.push({
          key: record.key,
          ref: record.ref,
          roleId: record.roleId,
          phase: record.phase,
          ownerEpoch: record.ownerEpoch,
          workspaceBindingId: record.workspaceBindingId,
          workspaceKey: record.workspaceKey,
          ...(record.bindingId !== undefined ? { bindingId: record.bindingId } : {}),
          ...(record.configuredModelRef !== undefined ? { configuredModelRef: record.configuredModelRef } : {}),
          sessionId: record.sessionId,
          instanceId: record.instanceId,
          processEpoch: record.processEpoch,
          jumpRef: record.jumpRef,
          interactive: record.interactive,
          ...(record.tmuxSessionName !== undefined ? { tmuxSessionName: record.tmuxSessionName } : {}),
          ...(record.intentCreatedAt !== undefined ? { intentCreatedAt: record.intentCreatedAt } : {}),
          ...(record.intentServer !== undefined ? { intentServer: record.intentServer } : {}),
          receipt: record.receipt,
          ...(record.tmuxBinding ? { tmuxBinding: record.tmuxBinding } : {}),
          ...(record.headlessProcess ? { headlessProcess: record.headlessProcess } : {}),
          lastSeq: latestSeq,
          ...(lastSignature !== undefined ? { lastSignature } : {}),
          ...(terminalState !== undefined ? { terminalState } : {}),
          ...(revoked ? { revoked: true } : {}),
        });
      }
      await writePrivateFileAtomic(
        this.#bindingsFilePath,
        JSON.stringify({
          version: BINDINGS_SCHEMA_VERSION,
          nextEpoch: this.#nextEpoch,
          entries,
        }),
      );
    };
    this.#persistQueue = this.#persistQueue.catch(() => {}).then(write);
    return this.#persistQueue;
  }

  #makeReceipt(
    claim: Claim,
    state: Receipt['state'],
    extras: {
      reasonCode?: ReceiptReasonCode;
      instanceId?: string;
      processEpoch?: number;
      jumpRef?: string;
    } = {},
  ): Receipt {
    return parseReceipt({
      requestId: claim.requestId,
      ref: claim.ref,
      source: 'local',
      ownerEpoch: claim.ownerEpoch,
      state,
      observedAt: this.#now(),
      ...(extras.instanceId !== undefined && extras.processEpoch !== undefined
        ? { instanceId: extras.instanceId, processEpoch: extras.processEpoch }
        : {}),
      ...(extras.jumpRef !== undefined ? { jumpRef: extras.jumpRef } : {}),
      ...(extras.reasonCode !== undefined ? { reasonCode: extras.reasonCode } : {}),
    });
  }

  async start(claim: Claim): Promise<Receipt> {
    await this.#ensureLoaded();

    if (this.#persistenceCorrupted) {
      // 持久化绑定文件不可信或已损坏时，绝不当作首次启动空状态覆写。
      return this.#makeReceipt(claim, 'failed', { reasonCode: 'launch-failed' });
    }
    if (claim.backend !== 'local') {
      return this.#makeReceipt(claim, 'failed', { reasonCode: 'backend-mismatch' });
    }
    if (claim.attemptState !== undefined && TERMINAL_STATES.has(claim.attemptState)) {
      return this.#makeReceipt(claim, 'failed', { reasonCode: 'invalid-claim' });
    }

    const key = attemptKeyOf(claim.ref);
    const existing = this.#attempts.get(key);
    if (!claim.fresh || existing?.receipt.state === 'unknown') {
      // 重放或已有启动待核实：复用匹配的回执，不能把不确定的启动改判为失败。
      if (existing && existing.ownerEpoch === claim.ownerEpoch) {
        return existing.receipt;
      }
      return this.#makeReceipt(claim, 'unknown', { reasonCode: 'already-started' });
    }

    if (existing || this.#starting.has(key)) {
      return this.#makeReceipt(claim, 'failed', { reasonCode: 'already-started' });
    }
    this.#starting.add(key);

    try {
      const adapter = this.#adapters.get(claim.cli);
      if (!adapter || !adapter.capabilities.launch) {
        return this.#makeReceipt(claim, 'failed', { reasonCode: 'adapter-unavailable' });
      }
      if (this.#requireStatusChannel && !adapter.capabilities.statusChannel) {
        return this.#makeReceipt(claim, 'failed', { reasonCode: 'adapter-unavailable' });
      }
      if (claim.rootSafe && !adapter.capabilities.rootSafe) {
        return this.#makeReceipt(claim, 'failed', { reasonCode: 'permission-denied' });
      }

      const realWorkspaceRoot = verifyWorkspaceRoot(
        this.#workspaceRoots,
        claim.workspaceBindingId,
        claim.workspaceKey,
      );
      if (!realWorkspaceRoot) {
        return this.#makeReceipt(claim, 'failed', { reasonCode: 'identity-mismatch' });
      }

      const sessionId = `sess-${randomBytes(6).toString('hex')}`;
      const instanceId = `loc-${randomBytes(6).toString('hex')}`;
      const processEpoch = this.#nextEpoch++;
      const jumpRef = `jmp-${randomBytes(6).toString('hex')}`;

      // 启动期与状态通道接收端通过 launchGate 同步衔接：进程一启动即可上报，一旦窗格/进程更换当场拦截。
      let resolveLaunch!: (target: LiveTarget | undefined) => void;
      const launchGate = new Promise<LiveTarget | undefined>(resolve => {
        resolveLaunch = resolve;
      });
      let launchSettled = false;
      const settleLaunch = (target: LiveTarget | undefined) => {
        if (launchSettled) return;
        launchSettled = true;
        resolveLaunch(target);
      };

      let binding: AttemptBinding;
      try {
        binding = await bindAttempt(this.#statusChannel, {
          claim,
          sessionId,
          instanceId,
          processEpoch,
          configuredModelRef: claim.modelGroup,
          jumpRef,
          verifyIdentity: async () => {
            const target = await launchGate;
            if (!target) return 'replaced';
            return this.#verifyLiveTarget(target);
          },
        });
      } catch {
        settleLaunch(undefined);
        return this.#makeReceipt(claim, 'failed', { reasonCode: 'launch-failed' });
      }

      let secretHex = '';
      let secretBase64 = '';
      try {
        const keyBytes = await readPrivateFile(binding.keyFilePath);
        secretHex = keyBytes.toString('hex');
        secretBase64 = keyBytes.toString('base64');
        keyBytes.fill(0);
      } catch {
        settleLaunch(undefined);
        await binding.revoke();
        return this.#makeReceipt(claim, 'failed', { reasonCode: 'launch-failed' });
      }

      const approvedSet = new Set<string>();
      try {
        const prep = await this.#prepareLaunch?.({
          claim,
          workspaceRoot: realWorkspaceRoot,
          sessionId,
          instanceId,
          processEpoch,
        });
        if (prep?.approvedArtifacts) {
          for (const handle of prep.approvedArtifacts) {
            if (!isOpaqueHandle(handle)) throw new Error('invalid-artifact-handle');
            approvedSet.add(handle);
          }
        }
        for (const provider of this.#artifactProviders) {
          for (const handle of provider(claim)) {
            if (!isOpaqueHandle(handle)) throw new Error('invalid-artifact-handle');
            approvedSet.add(handle);
          }
        }
      } catch {
        settleLaunch(undefined);
        await binding.revoke();
        return this.#makeReceipt(claim, 'failed', { reasonCode: 'launch-failed' });
      }
      const approvedArtifacts = Object.freeze([...approvedSet].sort());

      let command: RegisteredCommand;
      try {
        command = adapter.buildStartCommand({
          ref: claim.ref,
          roleId: claim.roleId,
          phase: claim.phase,
          workspaceRoot: realWorkspaceRoot,
          sessionId,
          modelGroup: claim.modelGroup,
          rootSafe: claim.rootSafe,
          statusSocketPath: binding.socketPath,
          attemptKeyFilePath: binding.keyFilePath,
          bindingId: binding.bindingId,
          processEpoch,
          roleInstanceId: claim.roleInstanceId,
          contextId: claim.contextId,
          workspaceBindingId: claim.workspaceBindingId,
          approvedArtifacts,
        });
      } catch {
        settleLaunch(undefined);
        await binding.revoke();
        return this.#makeReceipt(claim, 'failed', { reasonCode: 'launch-failed' });
      }

      const verifiedCwd = validateRegisteredCommand(command, realWorkspaceRoot, secretHex, secretBase64);
      if (!verifiedCwd) {
        settleLaunch(undefined);
        await binding.revoke();
        return this.#makeReceipt(claim, 'failed', { reasonCode: 'launch-failed' });
      }

      const childEnv: Record<string, string> = {
        PATH: this.#execPath,
        HOME: this.#tmux.homeDir,
        LANG: 'C.UTF-8',
        ...(command.env ?? {}),
        BATON_STATUS_SOCKET: binding.socketPath,
        BATON_ATTEMPT_KEY_FILE: binding.keyFilePath,
        BATON_BINDING_ID: binding.bindingId,
        BATON_PROJECT_ID: claim.ref.projectId,
        BATON_RUN_ID: claim.ref.runId,
        BATON_TASK_ID: claim.ref.taskId,
        BATON_ATTEMPT_ID: claim.ref.attemptId,
        BATON_ROLE_ID: claim.roleId,
        BATON_ROLE_INSTANCE_ID: claim.roleInstanceId,
        BATON_CONTEXT_ID: claim.contextId,
        BATON_WORKSPACE_BINDING_ID: claim.workspaceBindingId,
        BATON_SESSION_ID: sessionId,
        BATON_PROCESS_EPOCH: String(processEpoch),
        ...(approvedArtifacts.length > 0 ? { BATON_ARTIFACT_HANDLES: approvedArtifacts.join(',') } : {}),
      };

      let resumeDescriptor: ResumeDescriptor | undefined;
      if (adapter.capabilities.exactResume && adapter.buildResumeCommand) {
        try {
          const resumeCmd = adapter.buildResumeCommand({
            ref: claim.ref,
            workspaceRoot: realWorkspaceRoot,
            sessionId,
          });
          resumeDescriptor = {
            sessionId,
            executable: resumeCmd.executable,
            argv: Object.freeze([...resumeCmd.args]),
            workspaceBindingId: claim.workspaceBindingId,
          };
        } catch {
          resumeDescriptor = undefined;
        }
      }

      // 拉起任何进程之前，先把启动意图原子落盘（含可选既有私有 tmux 服务器身份）。
      const tmuxSessionName = command.interactive ? `baton-${sessionId}` : undefined;
      const intentServer = command.interactive
        ? await probeTmuxServerIdentity(this.#tmux, pid => this.#readStartTime(pid))
        : undefined;
      const intentCreatedAt = this.#now();
      const intentReceipt = this.#makeReceipt(claim, 'unknown', {
        reasonCode: 'source-unavailable',
        instanceId,
        processEpoch,
        jumpRef,
      });

      const record: AttemptRecord = {
        key,
        ref: Object.freeze({ ...claim.ref }),
        roleId: claim.roleId,
        phase: claim.phase,
        ownerEpoch: claim.ownerEpoch,
        workspaceBindingId: claim.workspaceBindingId,
        workspaceKey: claim.workspaceKey,
        bindingId: binding.bindingId,
        configuredModelRef: claim.modelGroup,
        sessionId,
        instanceId,
        processEpoch,
        jumpRef,
        binding,
        receipt: intentReceipt,
        interactive: command.interactive,
        tmuxSessionName,
        intentCreatedAt,
        intentServer,
        resumeDescriptor,
        lastSeq: 0,
        revoked: false,
        compromised: false,
      };
      this.#attempts.set(key, record);
      try {
        await this.#persistBindings();
      } catch {
        this.#attempts.delete(key);
        settleLaunch(undefined);
        await binding.revoke().catch(() => {});
        return this.#makeReceipt(claim, 'failed', { reasonCode: 'launch-failed' });
      }

      let tmuxBinding: TmuxOriginBinding | undefined;
      let spawnedChild: ChildProcess | undefined;

      try {
        if (command.interactive) {
          tmuxBinding = await startTmuxSession({
            config: this.#tmux,
            sessionName: tmuxSessionName!,
            cwd: verifiedCwd,
            executable: command.executable,
            args: command.args,
            env: childEnv,
            projectId: claim.ref.projectId,
            workspaceKey: claim.workspaceKey,
            ref: claim.ref,
            ownerEpoch: claim.ownerEpoch,
            instanceId,
            processEpoch,
            jumpRef,
            readProcessStartTime: pid => this.#readStartTime(pid),
          });
        } else {
          // 必须监听 spawn 与异步 error 事件，防止 ENOEXEC/ENOENT 崩掉服务或伪造已送达。
          spawnedChild = await new Promise<ChildProcess>((resolve, reject) => {
            const child = spawn(command.executable, [...command.args], {
              cwd: verifiedCwd,
              env: childEnv,
              detached: true,
              stdio: 'ignore',
              shell: false,
            });
            child.once('error', reject);
            child.once('spawn', () => {
              try {
                this.#onChildSpawned?.({ child, ref: Object.freeze({ ...claim.ref }) });
              } catch {
                // 生命周期观测回调异常不影响执行器本身
              }
              child.unref();
              resolve(child);
            });
          });
        }
      } catch (error) {
        // 已执行 new-session 后的不确定结果：绝不返回 failed，立即按精确会话名重定位。
        if (command.interactive && error instanceof TmuxLaunchError && error.uncertain) {
          const relocated = await relocateTmuxSessionByName({
            config: this.#tmux,
            sessionName: tmuxSessionName!,
            intentCreatedAt,
            expectedServer: intentServer,
            projectId: claim.ref.projectId,
            workspaceKey: claim.workspaceKey,
            ref: claim.ref,
            ownerEpoch: claim.ownerEpoch,
            instanceId,
            processEpoch,
            jumpRef,
            probeProcess: this.#probeProcess,
            readProcessStartTime: pid => this.#readStartTime(pid),
          });
          if (relocated && (await this.#verifyLiveTarget({ interactive: true, tmuxBinding: relocated })) === 'valid') {
            tmuxBinding = relocated;
          } else {
            // 重定位失败：保留意图记录并返回 unknown/source-unavailable，维持占用不重派。
            binding.setIdentityVerifier(async () => {
              const verdict = await this.#verifyLiveTarget(record);
              if (verdict === 'replaced') {
                record.compromised = true;
                record.revoked = true;
                void this.#persistBindings().catch(() => {});
              }
              return verdict;
            });
            settleLaunch(record);
            return record.receipt;
          }
        } else {
          // 确定未启动（new-session 之前、spawn error 或 kill-session 确认成功）：撤销意图与绑定并返回 failed。
          this.#attempts.delete(key);
          settleLaunch(undefined);
          await binding.revoke().catch(() => {});
          await this.#persistBindings().catch(() => {});
          return this.#makeReceipt(claim, 'failed', { reasonCode: 'launch-failed' });
        }
      }

      // spawn 已成功时，即使系统暂时无法返回出生时间，也不能允许重派。
      const pid = spawnedChild?.pid;
      const startedAt = pid ? this.#readStartTime(pid) : undefined;
      const headlessProcess = pid && startedAt ? { pid, startedAt } : undefined;
      const pendingChild = headlessProcess ? undefined : spawnedChild;
      const receipt = this.#makeReceipt(claim, pendingChild ? 'unknown' : 'delivered', {
        reasonCode: pendingChild ? 'source-unavailable' : undefined,
        instanceId,
        processEpoch,
        jumpRef,
      });

      record.receipt = receipt;
      record.tmuxBinding = tmuxBinding;
      record.headlessProcess = headlessProcess;
      record.pendingChild = pendingChild;

      pendingChild?.once('exit', () => {
        if (!record.pendingChild) return;
        record.pendingChild = undefined;
        void binding.revoke().catch(() => {});
      });
      binding.setIdentityVerifier(async () => {
        const verdict = await this.#verifyLiveTarget(record);
        if (verdict === 'replaced') {
          record.compromised = true;
          record.revoked = true;
          void this.#persistBindings().catch(() => {});
        }
        return verdict;
      });
      settleLaunch(record);
      await this.#persistBindings();

      return receipt;
    } finally {
      this.#starting.delete(key);
    }
  }

  async inspectProcessPresence(ref: Ref): Promise<ProcessPresence> {
    await this.#ensureLoaded();
    const record = this.#attempts.get(attemptKeyOf(ref));
    if (!record) return 'missing';
    this.#confirmPendingChild(record);
    if (record.interactive && record.tmuxBinding) {
      const inspected = await inspectTmuxPane(record.tmuxBinding, {
        tmuxBin: this.#tmux.tmuxBin,
        homeDir: this.#tmux.homeDir,
        probeProcess: this.#probeProcess,
      });
      if (inspected.status === 'alive') return 'present';
      if (inspected.status === 'pane-reused' || inspected.status === 'server-replaced') {
        return 'compromised';
      }
      if (inspected.status === 'exited') return 'exited';
      return 'missing';
    }
    if (record.headlessProcess) {
      const probe = this.#probeProcess(record.headlessProcess.pid, record.headlessProcess.startedAt);
      if (probe.status === 'alive') return 'present';
      if (probe.status === 'replaced') return 'compromised';
      if (probe.status === 'exited') return 'exited';
      return 'missing';
    }
    return 'missing';
  }

  async observe(ref: Ref): Promise<Observation> {
    await this.#ensureLoaded();
    const record = this.#attempts.get(attemptKeyOf(ref));
    if (!record) {
      return parseObservation({
        ref,
        source: 'local',
        roleId: 'unknown',
        phase: 'unknown',
        ownerEpoch: 1,
        state: 'unknown',
        seq: 0,
        observedAt: this.#now(),
        evidence: 'unverified',
        reasonCode: 'source-unavailable',
      });
    }

    if (record.cancelledObservation) {
      return record.cancelledObservation;
    }
    this.#confirmPendingChild(record);

    const latest = record.binding?.latestEvent();
    if (latest && latest.frame.seq > record.lastSeq) {
      record.lastSeq = latest.frame.seq;
    }
    const isTerminalVerified =
      latest !== undefined &&
      (latest.frame.state === 'succeeded' || latest.frame.state === 'failed');

    if (record.interactive && record.tmuxBinding) {
      const inspected = await inspectTmuxPane(record.tmuxBinding, {
        tmuxBin: this.#tmux.tmuxBin,
        homeDir: this.#tmux.homeDir,
        probeProcess: this.#probeProcess,
      });

      if (inspected.status === 'pane-reused' || inspected.status === 'server-replaced') {
        record.compromised = true;
        record.revoked = true;
        await record.binding?.revoke();
        await this.#persistBindings();
        return parseObservation({
          ref: record.ref,
          source: 'local',
          roleId: record.roleId,
          phase: record.phase,
          ownerEpoch: record.ownerEpoch,
          state: 'unknown',
          seq: 0,
          observedAt: this.#now(),
          evidence: 'unverified',
          reasonCode: 'identity-mismatch',
        });
      }

      if (isTerminalVerified) {
        return parseObservation({
          ref: record.ref,
          source: 'local',
          roleId: record.roleId,
          phase: record.phase,
          ownerEpoch: record.ownerEpoch,
          instance: { instanceId: record.instanceId, processEpoch: record.processEpoch },
          state: latest.frame.state,
          seq: latest.frame.seq,
          observedAt: latest.frame.observedAt,
          evidence: 'verified',
          ...(latest.frame.configuredModelRef ? { configuredModelRef: latest.frame.configuredModelRef } : {}),
          ...(latest.frame.actualModelRef ? { actualModelRef: latest.frame.actualModelRef } : {}),
          ...(latest.frame.jumpRef ? { jumpRef: latest.frame.jumpRef } : {}),
          ...(latest.frame.reasonCode ? { reasonCode: latest.frame.reasonCode } : {}),
        });
      }

      if (inspected.status === 'alive') {
        if (latest) {
          return parseObservation({
            ref: record.ref,
            source: 'local',
            roleId: record.roleId,
            phase: record.phase,
            ownerEpoch: record.ownerEpoch,
            instance: { instanceId: record.instanceId, processEpoch: record.processEpoch },
            state: latest.frame.state,
            seq: latest.frame.seq,
            observedAt: latest.frame.observedAt,
            evidence: 'verified',
            ...(latest.frame.configuredModelRef ? { configuredModelRef: latest.frame.configuredModelRef } : {}),
            ...(latest.frame.actualModelRef ? { actualModelRef: latest.frame.actualModelRef } : {}),
            ...(latest.frame.jumpRef ? { jumpRef: latest.frame.jumpRef } : {}),
            ...(latest.frame.reasonCode ? { reasonCode: latest.frame.reasonCode } : {}),
          });
        }
        // 进程存在不等于执行中：未收到经鉴别结构化状态帧时，对账观测保守标 unknown + unverified。
        return parseObservation({
          ref: record.ref,
          source: 'local',
          roleId: record.roleId,
          phase: record.phase,
          ownerEpoch: record.ownerEpoch,
          state: 'unknown',
          seq: 0,
          observedAt: this.#now(),
          evidence: 'unverified',
        });
      }

      // 进程已退出、窗格缺失或无法核实且无经鉴别终结帧：绝不根据退出码猜测成功。
      return parseObservation({
        ref: record.ref,
        source: 'local',
        roleId: record.roleId,
        phase: record.phase,
        ownerEpoch: record.ownerEpoch,
        state: 'unknown',
        seq: 0,
        observedAt: this.#now(),
        evidence: 'unverified',
        reasonCode: 'source-unavailable',
      });
    }

    // 无头进程核验路径
    const headlessProbe = record.headlessProcess
      ? this.#probeProcess(record.headlessProcess.pid, record.headlessProcess.startedAt)
      : { status: 'unverifiable' as const };

    if (headlessProbe.status === 'replaced') {
      record.compromised = true;
      record.revoked = true;
      await record.binding?.revoke();
      await this.#persistBindings();
      return parseObservation({
        ref: record.ref,
        source: 'local',
        roleId: record.roleId,
        phase: record.phase,
        ownerEpoch: record.ownerEpoch,
        state: 'unknown',
        seq: 0,
        observedAt: this.#now(),
        evidence: 'unverified',
        reasonCode: 'identity-mismatch',
      });
    }

    if (isTerminalVerified) {
      return parseObservation({
        ref: record.ref,
        source: 'local',
        roleId: record.roleId,
        phase: record.phase,
        ownerEpoch: record.ownerEpoch,
        instance: { instanceId: record.instanceId, processEpoch: record.processEpoch },
        state: latest.frame.state,
        seq: latest.frame.seq,
        observedAt: latest.frame.observedAt,
        evidence: 'verified',
        ...(latest.frame.actualModelRef ? { actualModelRef: latest.frame.actualModelRef } : {}),
      });
    }

    if (headlessProbe.status === 'alive' && latest) {
      return parseObservation({
        ref: record.ref,
        source: 'local',
        roleId: record.roleId,
        phase: record.phase,
        ownerEpoch: record.ownerEpoch,
        instance: { instanceId: record.instanceId, processEpoch: record.processEpoch },
        state: latest.frame.state,
        seq: latest.frame.seq,
        observedAt: latest.frame.observedAt,
        evidence: 'verified',
        ...(latest.frame.actualModelRef ? { actualModelRef: latest.frame.actualModelRef } : {}),
      });
    }
    if (headlessProbe.status === 'alive') {
      return parseObservation({
        ref: record.ref,
        source: 'local',
        roleId: record.roleId,
        phase: record.phase,
        ownerEpoch: record.ownerEpoch,
        state: 'unknown',
        seq: 0,
        observedAt: this.#now(),
        evidence: 'unverified',
      });
    }
    return parseObservation({
      ref: record.ref,
      source: 'local',
      roleId: record.roleId,
      phase: record.phase,
      ownerEpoch: record.ownerEpoch,
      state: 'unknown',
      seq: 0,
      observedAt: this.#now(),
      evidence: 'unverified',
      reasonCode: 'source-unavailable',
    });
  }

  async cancel(ref: Ref): Promise<Observation> {
    await this.#ensureLoaded();
    const record = this.#attempts.get(attemptKeyOf(ref));
    if (!record) {
      return parseObservation({
        ref,
        source: 'local',
        roleId: 'unknown',
        phase: 'unknown',
        ownerEpoch: 1,
        state: 'unknown',
        seq: 0,
        observedAt: this.#now(),
        evidence: 'unverified',
        reasonCode: 'source-unavailable',
      });
    }

    if (record.cancelledObservation) {
      return record.cancelledObservation;
    }
    this.#confirmPendingChild(record);

    const unverifiedObs = (reasonCode: 'identity-mismatch' | 'source-unavailable' | 'timeout') =>
      parseObservation({
        ref: record.ref,
        source: 'local',
        roleId: record.roleId,
        phase: record.phase,
        ownerEpoch: record.ownerEpoch,
        state: 'unknown',
        seq: 0,
        observedAt: this.#now(),
        evidence: 'unverified',
        reasonCode,
      });

    // 严禁在核验前提前 revoke：仅当确认身份替换或确认原进程已停止时才吊销绑定，
    // 未知/查询失败/超时情况下保留原持有者合法迟到回报通道。
    let targetPid: number | undefined;
    let targetStartedAt = '';
    let stopConfirmed = false;

    if (record.interactive && record.tmuxBinding) {
      const inspected = await inspectTmuxPane(record.tmuxBinding, {
        tmuxBin: this.#tmux.tmuxBin,
        homeDir: this.#tmux.homeDir,
        probeProcess: this.#probeProcess,
      });
      if (inspected.status === 'pane-reused' || inspected.status === 'server-replaced') {
        record.compromised = true;
        record.revoked = true;
        await record.binding?.revoke();
        await this.#persistBindings();
        return unverifiedObs('identity-mismatch');
      }
      if (inspected.status === 'exited') {
        // inspectTmuxPane 已在出生时间完整前提下经 probeProcess 确证 exited。
        stopConfirmed = true;
      } else if (inspected.status === 'pane-missing') {
        const probe = this.#probeProcess(record.tmuxBinding.panePid, record.tmuxBinding.paneStartedAt);
        if (probe.status === 'exited') {
          stopConfirmed = true;
        } else if (probe.status === 'alive') {
          targetPid = record.tmuxBinding.panePid;
          targetStartedAt = record.tmuxBinding.paneStartedAt;
        } else if (probe.status === 'replaced') {
          record.compromised = true;
          record.revoked = true;
          await record.binding?.revoke();
          await this.#persistBindings();
          return unverifiedObs('identity-mismatch');
        } else {
          return unverifiedObs('source-unavailable');
        }
      } else if (inspected.status === 'alive') {
        targetPid = record.tmuxBinding.panePid;
        targetStartedAt = record.tmuxBinding.paneStartedAt;
      } else {
        // unverifiable / socket-unavailable / tmux-missing：绝不发信号、绝不吊销原通道、绝不解锁。
        return unverifiedObs('source-unavailable');
      }
    } else if (record.headlessProcess) {
      const probe = this.#probeProcess(record.headlessProcess.pid, record.headlessProcess.startedAt);
      if (probe.status === 'exited') {
        stopConfirmed = true;
      } else if (probe.status === 'alive') {
        targetPid = record.headlessProcess.pid;
        targetStartedAt = record.headlessProcess.startedAt;
      } else if (probe.status === 'replaced') {
        record.compromised = true;
        record.revoked = true;
        await record.binding?.revoke();
        await this.#persistBindings();
        return unverifiedObs('identity-mismatch');
      } else {
        return unverifiedObs('source-unavailable');
      }
    } else {
      return unverifiedObs('source-unavailable');
    }

    if (!stopConfirmed && targetPid !== undefined && targetStartedAt) {
      const preKill = this.#probeProcess(targetPid, targetStartedAt);
      if (preKill.status === 'exited') {
        stopConfirmed = true;
      } else if (preKill.status === 'replaced') {
        record.compromised = true;
        record.revoked = true;
        await record.binding?.revoke();
        await this.#persistBindings();
        return unverifiedObs('identity-mismatch');
      } else if (preKill.status !== 'alive') {
        return unverifiedObs('source-unavailable');
      } else {
        try {
          process.kill(targetPid, 'SIGTERM');
        } catch (error) {
          if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ESRCH') {
            return unverifiedObs('source-unavailable');
          }
        }
        let outcome = await waitProcessExit(
          targetPid,
          targetStartedAt,
          this.#cancelTimeoutMs,
          this.#probeProcess,
        );
        if (outcome === 'timeout') {
          const recheck = this.#probeProcess(targetPid, targetStartedAt);
          if (recheck.status === 'alive') {
            try {
              process.kill(targetPid, 'SIGKILL');
            } catch (error) {
              if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ESRCH') {
                return unverifiedObs('source-unavailable');
              }
            }
            outcome = await waitProcessExit(targetPid, targetStartedAt, 500, this.#probeProcess);
          } else if (recheck.status === 'exited') {
            outcome = 'stopped';
          } else if (recheck.status === 'replaced') {
            outcome = 'replaced';
          } else {
            outcome = 'unverifiable';
          }
        }

        if (outcome === 'stopped') {
          stopConfirmed = true;
        } else if (outcome === 'replaced') {
          record.compromised = true;
          record.revoked = true;
          await record.binding?.revoke();
          await this.#persistBindings();
          return unverifiedObs('identity-mismatch');
        } else if (outcome === 'unverifiable') {
          return unverifiedObs('source-unavailable');
        } else {
          return unverifiedObs('timeout');
        }
      }
    }

    if (!stopConfirmed) {
      return unverifiedObs('source-unavailable');
    }

    record.revoked = true;
    await record.binding?.revoke();

    const lastSeq = Math.max(
      record.binding?.lastSeq() ?? 0,
      record.binding?.latestEvent()?.frame.seq ?? 0,
      record.lastSeq,
    );
    const nextSeq = Math.max(lastSeq + 1, 1);
    record.lastSeq = nextSeq;
    const obs = parseObservation({
      ref: record.ref,
      source: 'local',
      roleId: record.roleId,
      phase: record.phase,
      ownerEpoch: record.ownerEpoch,
      instance: { instanceId: record.instanceId, processEpoch: record.processEpoch },
      state: 'cancelled',
      seq: nextSeq,
      observedAt: this.#now(),
      evidence: 'stop-proven',
      jumpRef: record.jumpRef,
    });
    record.cancelledObservation = obs;
    await this.#persistBindings();
    return obs;
  }

  getTmuxBinding(ref: Ref): TmuxOriginBinding | undefined {
    return this.#attempts.get(attemptKeyOf(ref))?.tmuxBinding;
  }

  async resolveOrigin(ref: Ref): Promise<Origin | undefined> {
    await this.#ensureLoaded();
    const record = this.#attempts.get(attemptKeyOf(ref));
    if (!record) return undefined;
    if (record.interactive && record.tmuxBinding) {
      return {
        kind: 'tmux',
        expectedProjectId: record.ref.projectId,
        expectedWorkspaceKey: record.workspaceKey,
        candidates: [record.tmuxBinding],
        ...(record.resumeDescriptor ? { resumeOnExit: record.resumeDescriptor } : {}),
      };
    }
    return {
      kind: 'headless',
      ref: record.ref,
      expectedProjectId: record.ref.projectId,
      expectedWorkspaceKey: record.workspaceKey,
      ...(this.#coordinatorOrigin ? { coordinator: this.#coordinatorOrigin } : {}),
    };
  }

  async focusAttempt(ref: Ref, options?: FocusOriginOptions): Promise<FocusResult> {
    const origin = await this.resolveOrigin(ref);
    if (!origin) {
      return {
        status: 'unlocated',
        reasonCode: this.#persistenceCorrupted ? 'unverifiable' : 'pane-missing',
      };
    }
    return focusOrigin(origin, {
      tmuxBin: options?.tmuxBin ?? this.#tmux.tmuxBin,
      homeDir: options?.homeDir ?? this.#tmux.homeDir,
      probeProcess: options?.probeProcess ?? this.#probeProcess,
    });
  }

  getAdapterCapabilities(cli: CliId): Readonly<CliCapabilities> | undefined {
    return this.#adapters.get(cli)?.capabilities;
  }

  registerArtifactHandleProvider(provider: (claim: Readonly<Claim>) => readonly string[]): () => void {
    this.#artifactProviders.add(provider);
    return () => {
      this.#artifactProviders.delete(provider);
    };
  }

  async getAttemptBindingInfo(ref: Ref): Promise<LocalAttemptBindingInfo | undefined> {
    await this.#ensureLoaded();
    const record = this.#attempts.get(attemptKeyOf(ref));
    if (!record) return undefined;
    return Object.freeze({
      ref: record.ref,
      roleId: record.roleId,
      phase: record.phase,
      ownerEpoch: record.ownerEpoch,
      workspaceBindingId: record.workspaceBindingId,
      workspaceKey: record.workspaceKey,
      ...(record.bindingId !== undefined ? { bindingId: record.bindingId } : {}),
      sessionId: record.sessionId,
      instanceId: record.instanceId,
      processEpoch: record.processEpoch,
      jumpRef: record.jumpRef,
      receipt: record.receipt,
      revoked: record.revoked || Boolean(record.binding?.revoked),
      compromised: record.compromised,
    });
  }

  async verifyAttemptProof(input: {
    readonly ref: Readonly<Ref>;
    readonly bindingId: string;
    readonly sessionId: string;
    readonly processEpoch: number;
    readonly payload: string;
    readonly proofHex: string;
  }): Promise<'valid' | 'unauthenticated' | 'replaced'> {
    await this.#ensureLoaded();
    if (this.#persistenceCorrupted) return 'unauthenticated';
    if (!/^[0-9a-f]{64}$/.test(input.proofHex)) return 'unauthenticated';

    const record = this.#attempts.get(attemptKeyOf(input.ref));
    if (!record || record.revoked || record.compromised || !record.binding || record.binding.revoked) {
      return 'unauthenticated';
    }
    if (
      record.bindingId !== input.bindingId ||
      record.sessionId !== input.sessionId ||
      record.processEpoch !== input.processEpoch
    ) {
      return 'unauthenticated';
    }

    const liveVerdict = await this.#verifyLiveTarget(record);
    if (liveVerdict === 'replaced') {
      record.compromised = true;
      record.revoked = true;
      await record.binding.revoke();
      await this.#persistBindings();
      return 'replaced';
    }
    if (liveVerdict !== 'valid') {
      return 'unauthenticated';
    }

    let key: Buffer;
    try {
      key = await readPrivateFile(record.binding.keyFilePath);
    } catch {
      return 'unauthenticated';
    }
    try {
      const expected = createHmac('sha256', key).update(input.payload).digest();
      const provided = Buffer.from(input.proofHex, 'hex');
      if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
        return 'unauthenticated';
      }
      return 'valid';
    } finally {
      key.fill(0);
    }
  }

  isAttemptLiveSync(ref: Ref): boolean {
    if (this.#persistenceCorrupted) return false;
    const record = this.#attempts.get(attemptKeyOf(ref));
    if (!record || record.revoked || record.compromised || !record.binding || record.binding.revoked) {
      return false;
    }
    if (record.interactive && record.tmuxBinding) {
      const probe = this.#probeProcess(record.tmuxBinding.panePid, record.tmuxBinding.paneStartedAt);
      if (probe.status === 'replaced') {
        record.compromised = true;
        record.revoked = true;
        void record.binding.revoke().catch(() => {});
        void this.#persistBindings().catch(() => {});
        return false;
      }
      return probe.status === 'alive';
    }
    this.#confirmPendingChild(record);
    if (!record.interactive && record.headlessProcess) {
      const probe = this.#probeProcess(record.headlessProcess.pid, record.headlessProcess.startedAt);
      if (probe.status === 'replaced') {
        record.compromised = true;
        record.revoked = true;
        void record.binding.revoke().catch(() => {});
        void this.#persistBindings().catch(() => {});
        return false;
      }
      return probe.status === 'alive';
    }
    if (!record.interactive && record.pendingChild) {
      return record.pendingChild.exitCode === null && record.pendingChild.signalCode === null;
    }
    return false;
  }
}
