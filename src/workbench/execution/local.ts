import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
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
import {
  bindAttempt,
  type AttemptBinding,
  type StatusChannel,
} from './status-channel.js';
import {
  focusOrigin,
  inspectTmuxPane,
  isSameProcessAlive,
  readProcessStartTime,
  startTmuxSession,
  type CoordinatorOrigin,
  type FocusOriginOptions,
  type FocusResult,
  type Origin,
  type ResumeDescriptor,
  type TmuxControllerConfig,
  type TmuxOriginBinding,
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

const persistedEntrySchema = z.strictObject({
  ref: persistedRefSchema,
  roleId: idSchema,
  phase: idSchema,
  ownerEpoch: positiveInt,
  workspaceBindingId: idSchema,
  workspaceKey: idSchema,
  sessionId: idSchema,
  instanceId: idSchema,
  processEpoch: positiveInt,
  jumpRef: idSchema,
  interactive: z.boolean(),
  receipt: z.unknown(),
  tmuxBinding: persistedTmuxBindingSchema.optional(),
  headlessProcess: persistedHeadlessSchema.optional(),
  lastSeq: nonNegativeInt,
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
}

interface HeadlessProcessBinding {
  readonly pid: number;
  readonly startedAt: string;
}

// 仅持久化最小不透明身份和进程绑定，绝不存储密钥、正文、提示词、日志或命令行参数。
interface PersistedAttemptBinding {
  readonly ref: Readonly<Ref>;
  readonly roleId: string;
  readonly phase: string;
  readonly ownerEpoch: number;
  readonly workspaceBindingId: string;
  readonly workspaceKey: string;
  readonly sessionId: string;
  readonly instanceId: string;
  readonly processEpoch: number;
  readonly jumpRef: string;
  readonly interactive: boolean;
  readonly receipt: Receipt;
  readonly tmuxBinding?: TmuxOriginBinding;
  readonly headlessProcess?: HeadlessProcessBinding;
  readonly lastSeq: number;
}

interface AttemptRecord {
  readonly key: string;
  readonly ref: Readonly<Ref>;
  readonly roleId: string;
  readonly phase: string;
  readonly ownerEpoch: number;
  readonly workspaceBindingId: string;
  readonly workspaceKey: string;
  readonly sessionId: string;
  readonly instanceId: string;
  readonly processEpoch: number;
  readonly jumpRef: string;
  readonly binding?: AttemptBinding;
  readonly receipt: Receipt;
  readonly interactive: boolean;
  readonly tmuxBinding?: TmuxOriginBinding;
  readonly headlessProcess?: HeadlessProcessBinding;
  readonly resumeDescriptor?: ResumeDescriptor;
  lastSeq: number;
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

function validateRegisteredCommand(
  command: RegisteredCommand,
  realWorkspaceRoot: string,
  secretHex: string,
  secretBase64: string,
): string | undefined {
  if (!isAbsolute(command.executable) || command.executable.includes('\0')) return undefined;
  if (DISALLOWED_SHELLS.has(basename(command.executable))) return undefined;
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
      if (RESERVED_ENV_KEYS.has(k) || k.startsWith('BATON_')) return undefined;
      if (v.includes(secretHex) || v.includes(secretBase64)) return undefined;
    }
  }
  return realCwd;
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitProcessExit(pid: number, startedAt: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (!isSameProcessAlive(pid, startedAt)) return true;
    await delay(POLL_INTERVAL_MS);
  }
  return !isSameProcessAlive(pid, startedAt);
}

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
  readonly #attempts = new Map<string, AttemptRecord>();
  readonly #starting = new Set<string>();
  #loadPromise?: Promise<void>;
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
    if (options.onFrame) {
      this.#statusChannel.subscribe(options.onFrame);
    }
    this.#statusChannel.subscribeEvents(event => {
      const record = this.#attempts.get(attemptKeyOf(event.frame.ref));
      if (!record) return;
      if (event.frame.seq > record.lastSeq) {
        record.lastSeq = event.frame.seq;
        void this.#persistBindings().catch(() => {});
      }
    });
  }

  async flushPersistence(): Promise<void> {
    await this.#persistQueue;
  }

  async #ensureLoaded(): Promise<void> {
    if (!this.#loadPromise) {
      this.#loadPromise = (async () => {
        try {
          await checkPrivateDirectory(this.#home);
          const raw = await readPrivateFile(this.#bindingsFilePath);
          const parsed = persistedBindingsFileSchema.safeParse(JSON.parse(raw.toString('utf8')));
          if (!parsed.success) return;
          if (parsed.data.nextEpoch > this.#nextEpoch) {
            this.#nextEpoch = parsed.data.nextEpoch;
          }
          for (const entry of parsed.data.entries) {
            const key = attemptKeyOf(entry.ref);
            if (this.#attempts.has(key)) continue;
            const receipt = parseReceipt(entry.receipt);
            this.#attempts.set(key, {
              key,
              ref: Object.freeze({ ...entry.ref }),
              roleId: entry.roleId,
              phase: entry.phase,
              ownerEpoch: entry.ownerEpoch,
              workspaceBindingId: entry.workspaceBindingId,
              workspaceKey: entry.workspaceKey,
              sessionId: entry.sessionId,
              instanceId: entry.instanceId,
              processEpoch: entry.processEpoch,
              jumpRef: entry.jumpRef,
              receipt,
              interactive: entry.interactive,
              tmuxBinding: entry.tmuxBinding,
              headlessProcess: entry.headlessProcess,
              lastSeq: entry.lastSeq,
              compromised: false,
            });
          }
        } catch {
          // 首次启动无持久化绑定文件或校验未通过时，不凭猜测恢复任何会话。
        }
      })();
    }
    await this.#loadPromise;
  }

  #persistBindings(): Promise<void> {
    const write = async () => {
      await ensurePrivateDirectory(this.#home);
      const entries: PersistedAttemptBinding[] = [];
      for (const record of this.#attempts.values()) {
        const latestSeq = Math.max(record.binding?.latestEvent()?.frame.seq ?? 0, record.lastSeq);
        entries.push({
          ref: record.ref,
          roleId: record.roleId,
          phase: record.phase,
          ownerEpoch: record.ownerEpoch,
          workspaceBindingId: record.workspaceBindingId,
          workspaceKey: record.workspaceKey,
          sessionId: record.sessionId,
          instanceId: record.instanceId,
          processEpoch: record.processEpoch,
          jumpRef: record.jumpRef,
          interactive: record.interactive,
          receipt: record.receipt,
          ...(record.tmuxBinding ? { tmuxBinding: record.tmuxBinding } : {}),
          ...(record.headlessProcess ? { headlessProcess: record.headlessProcess } : {}),
          lastSeq: latestSeq,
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

    if (claim.backend !== 'local') {
      return this.#makeReceipt(claim, 'failed', { reasonCode: 'backend-mismatch' });
    }
    if (claim.attemptState !== undefined && TERMINAL_STATES.has(claim.attemptState)) {
      return this.#makeReceipt(claim, 'failed', { reasonCode: 'invalid-claim' });
    }

    const key = attemptKeyOf(claim.ref);
    const existing = this.#attempts.get(key);
    if (!claim.fresh) {
      // 非首次派发权：绝不新起进程；有已匹配记录则幂等返回原回执，否则保守返回 unknown。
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

      const binding = await bindAttempt(this.#statusChannel, {
        claim,
        sessionId,
        instanceId,
        processEpoch,
        configuredModelRef: claim.modelGroup,
        jumpRef,
      });

      let secretHex = '';
      let secretBase64 = '';
      try {
        const keyBytes = await readPrivateFile(binding.keyFilePath);
        secretHex = keyBytes.toString('hex');
        secretBase64 = keyBytes.toString('base64');
        keyBytes.fill(0);
      } catch {
        await binding.revoke();
        return this.#makeReceipt(claim, 'failed', { reasonCode: 'launch-failed' });
      }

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
        });
      } catch {
        await binding.revoke();
        return this.#makeReceipt(claim, 'failed', { reasonCode: 'launch-failed' });
      }

      const verifiedCwd = validateRegisteredCommand(command, realWorkspaceRoot, secretHex, secretBase64);
      if (!verifiedCwd) {
        await binding.revoke();
        return this.#makeReceipt(claim, 'failed', { reasonCode: 'launch-failed' });
      }

      const childEnv: Record<string, string> = {
        PATH: SAFE_EXEC_PATH,
        HOME: this.#tmux.homeDir,
        LANG: 'C.UTF-8',
        ...(command.env ?? {}),
        BATON_STATUS_SOCKET: binding.socketPath,
        BATON_ATTEMPT_KEY_FILE: binding.keyFilePath,
        BATON_BINDING_ID: binding.bindingId,
        BATON_ATTEMPT_ID: claim.ref.attemptId,
        BATON_SESSION_ID: sessionId,
        BATON_PROCESS_EPOCH: String(processEpoch),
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

      let tmuxBinding: TmuxOriginBinding | undefined;
      let headlessProcess: HeadlessProcessBinding | undefined;

      try {
        if (command.interactive) {
          tmuxBinding = await startTmuxSession({
            config: this.#tmux,
            sessionName: `baton-${sessionId}`,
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
          });
        } else {
          const child = spawn(command.executable, [...command.args], {
            cwd: verifiedCwd,
            env: childEnv,
            detached: true,
            stdio: 'ignore',
            shell: false,
          });
          if (!child.pid) throw new Error('spawn-missing-pid');
          child.unref();
          const startedAt = readProcessStartTime(child.pid) ?? '';
          headlessProcess = { pid: child.pid, startedAt };
        }
      } catch {
        await binding.revoke();
        return this.#makeReceipt(claim, 'failed', { reasonCode: 'launch-failed' });
      }

      const receipt = this.#makeReceipt(claim, 'delivered', {
        instanceId,
        processEpoch,
        jumpRef,
      });

      this.#attempts.set(key, {
        key,
        ref: Object.freeze({ ...claim.ref }),
        roleId: claim.roleId,
        phase: claim.phase,
        ownerEpoch: claim.ownerEpoch,
        workspaceBindingId: claim.workspaceBindingId,
        workspaceKey: claim.workspaceKey,
        sessionId,
        instanceId,
        processEpoch,
        jumpRef,
        binding,
        receipt,
        interactive: command.interactive,
        tmuxBinding,
        headlessProcess,
        resumeDescriptor,
        lastSeq: 0,
        compromised: false,
      });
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
    if (record.interactive && record.tmuxBinding) {
      const inspected = await inspectTmuxPane(record.tmuxBinding, {
        tmuxBin: this.#tmux.tmuxBin,
        homeDir: this.#tmux.homeDir,
      });
      if (inspected.status === 'alive') return 'present';
      if (inspected.status === 'pane-reused' || inspected.status === 'server-replaced') {
        return 'compromised';
      }
      return 'exited';
    }
    if (record.headlessProcess) {
      return isSameProcessAlive(record.headlessProcess.pid, record.headlessProcess.startedAt)
        ? 'present'
        : 'exited';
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
      });

      if (inspected.status === 'pane-reused' || inspected.status === 'server-replaced') {
        record.compromised = true;
        await record.binding?.revoke();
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
        // 进程存在不等于执行中：未收到经鉴别结构化状态帧时，对账观测保守标 unknown + unverified，不推进序号、不释放写占用。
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

      // 进程已退出或窗格缺失且无经鉴别终结帧：绝不根据退出码猜测成功。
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

    const alive =
      record.headlessProcess !== undefined &&
      isSameProcessAlive(record.headlessProcess.pid, record.headlessProcess.startedAt);
    if (alive && latest) {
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
    if (alive) {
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

    await record.binding?.revoke();

    let targetPid: number | undefined;
    let targetStartedAt = '';
    let alreadyStopped = false;

    if (record.interactive && record.tmuxBinding) {
      const inspected = await inspectTmuxPane(record.tmuxBinding, {
        tmuxBin: this.#tmux.tmuxBin,
        homeDir: this.#tmux.homeDir,
      });
      if (inspected.status === 'pane-reused' || inspected.status === 'server-replaced') {
        record.compromised = true;
        // 窗格已被陌生进程替换，绝不向陌生进程发信号，也不签发停止证明。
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
      if (inspected.status === 'exited' || inspected.status === 'pane-missing') {
        if (!isSameProcessAlive(record.tmuxBinding.panePid, record.tmuxBinding.paneStartedAt)) {
          alreadyStopped = true;
        } else {
          targetPid = record.tmuxBinding.panePid;
          targetStartedAt = record.tmuxBinding.paneStartedAt;
        }
      } else if (inspected.status === 'alive') {
        targetPid = record.tmuxBinding.panePid;
        targetStartedAt = record.tmuxBinding.paneStartedAt;
      } else {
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
    } else if (record.headlessProcess) {
      if (!isSameProcessAlive(record.headlessProcess.pid, record.headlessProcess.startedAt)) {
        alreadyStopped = true;
      } else {
        targetPid = record.headlessProcess.pid;
        targetStartedAt = record.headlessProcess.startedAt;
      }
    }

    if (!alreadyStopped && targetPid !== undefined && targetStartedAt) {
      if (isSameProcessAlive(targetPid, targetStartedAt)) {
        try {
          process.kill(targetPid, 'SIGTERM');
        } catch {
          // 可能在竞态下刚退出，交给下方核验。
        }
      }
      let exited = await waitProcessExit(targetPid, targetStartedAt, this.#cancelTimeoutMs);
      if (!exited && isSameProcessAlive(targetPid, targetStartedAt)) {
        try {
          process.kill(targetPid, 'SIGKILL');
        } catch {
          // 忽略竞态退出
        }
        exited = await waitProcessExit(targetPid, targetStartedAt, 500);
      }
      if (!exited) {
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
          reasonCode: 'timeout',
        });
      }
      alreadyStopped = true;
    }

    if (!alreadyStopped) {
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

    const lastSeq = Math.max(record.binding?.latestEvent()?.frame.seq ?? 0, record.lastSeq);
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
      return { status: 'unlocated', reasonCode: 'pane-missing' };
    }
    return focusOrigin(origin, {
      tmuxBin: options?.tmuxBin ?? this.#tmux.tmuxBin,
      homeDir: options?.homeDir ?? this.#tmux.homeDir,
    });
  }
}
