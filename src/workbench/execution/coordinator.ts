import { createHash, createHmac, randomInt } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import {
  parseFrame,
  type ReceiptReasonCode,
  type Ref,
} from '../contracts.js';
import { parseObservation } from '../schedule/recovery.js';
import type { RunStore } from '../schedule/run-store.js';
import type { Scheduler } from '../schedule/scheduler.js';
import {
  ScheduleError,
  type Backend,
  type Claim,
  type CliId,
  type FrameReasonCode,
  type Permission,
  type ReconcileResult,
  type RunPlan,
  type RunTaskView,
  type RunUnit,
  type RunView,
} from '../schedule/types.js';
import type { ServiceHandle } from '../service.js';
import {
  checkPrivateDirectory,
  ensurePrivateDirectory,
  readPrivateFile,
  writePrivateFileAtomic,
} from '../storage.js';
import {
  ArtifactRegistry,
  type AuthorizedArtifactRecord,
  type AuthorizedLocation,
} from './handoff.js';
import type { LocalExecutor } from './local.js';
import { OrcaExecutor } from './orca.js';
import type { AttemptStatusEvent, RequiredAction, StatusChannel } from './status-channel.js';
import type { FocusResult } from './tmux.js';

export const COORDINATOR_ERROR_CODES = Object.freeze([
  'coordinator-not-configured',
  'coordinator-closed',
  'backend-unavailable',
  'backend-mismatch',
  'capability-unavailable',
  'invalid-request',
  'request-conflict',
  'run-already-exists',
  'run-not-found',
  'task-not-found',
  'session-not-authenticated',
  'identity-mismatch',
  'permission-denied',
  'delegation-not-allowed',
  'replay-detected',
  'concurrency-limit-reached',
  'waiting-user-blocked',
  'stop-unproven',
  'retry-not-allowed',
  'invalid-concurrency',
  'store-corrupted',
] as const);

export type CoordinatorErrorCode = (typeof COORDINATOR_ERROR_CODES)[number];

export class CoordinatorError extends Error {
  readonly code: CoordinatorErrorCode;

  constructor(code: CoordinatorErrorCode) {
    super(code);
    this.name = 'CoordinatorError';
    this.code = code;
  }
}

export const COORDINATOR_ACTION_KINDS = Object.freeze([
  'delegate',
  'approve-manual',
  'cancel',
  'retry',
  'register-artifact',
  'authenticate-artifact',
] as const);

export type CoordinatorActionKind = (typeof COORDINATOR_ACTION_KINDS)[number];

export const DISPATCH_MODES = Object.freeze(['auto', 'explicit'] as const);
export type DispatchMode = (typeof DISPATCH_MODES)[number];

export interface CoordinatorActionProof {
  readonly actorRef: Readonly<Ref>;
  readonly bindingId: string;
  readonly sessionId: string;
  readonly processEpoch: number;
  readonly controlEpoch: number;
  readonly nonce: string;
  readonly proof: string;
}

export interface SignCoordinatorActionInput {
  readonly keyFilePath: string;
  readonly bindingId: string;
  readonly actorRef: Readonly<Ref>;
  readonly sessionId: string;
  readonly processEpoch: number;
  readonly controlEpoch?: number;
  readonly action: CoordinatorActionKind;
  readonly targetProjectId?: string;
  readonly targetRunId: string;
  readonly targetTaskId?: string;
  readonly targetAttemptId?: string;
  readonly requestId?: string;
  readonly artifactHandle?: string;
  readonly relativePath?: string;
  readonly allowedConsumerTaskIds?: readonly string[];
  readonly expectedRoleId?: string;
  readonly expectedCli?: CliId;
  readonly expectedBackend?: Backend;
  readonly requestedPermissions?: readonly Permission[];
  readonly artifactHandles?: readonly string[];
  readonly nonce: string;
}

export interface LocalCoordinatorOptions {
  readonly scheduler: Scheduler;
  readonly executor: LocalExecutor;
  readonly statusChannel: StatusChannel;
  readonly workspaceRoots: ReadonlyMap<string, string>;
  readonly store?: RunStore;
  readonly home?: string;
  readonly maxConcurrency?: number;
  readonly autoDispatchReady?: boolean;
  readonly handoff?: ArtifactRegistry;
  readonly handoffAuthority?: symbol;
  readonly service?: ServiceHandle;
  readonly registerAsDefault?: boolean;
  readonly now?: () => number;
}

export interface DelegationRequest {
  readonly runId: string;
  readonly taskId: string;
  readonly requestId: string;
  readonly auth: CoordinatorActionProof;
  readonly expectedRoleId?: string;
  readonly expectedCli?: CliId;
  readonly expectedBackend?: Backend;
  readonly requestedPermissions?: readonly Permission[];
  readonly artifactHandles?: readonly string[];
}

export interface ManualApprovalRequest {
  readonly runId: string;
  readonly taskId: string;
  readonly auth: CoordinatorActionProof;
}

export interface CoordinatorCancelRequest {
  readonly ref: Readonly<Ref>;
  readonly auth: CoordinatorActionProof;
}

export interface CoordinatorRetryRequest {
  readonly ref: Readonly<Ref>;
  readonly requestId: string;
  readonly auth: CoordinatorActionProof;
}

export interface RegisterArtifactRequest {
  readonly handle: string;
  readonly relativePath: string;
  readonly allowedConsumerTaskIds?: readonly string[];
  readonly auth: CoordinatorActionProof;
}

export interface PendingUserTask {
  readonly ref: Readonly<Ref>;
  readonly roleId: string;
  readonly phase: string;
  readonly requiredAction?: RequiredAction;
  readonly jumpRef?: string;
}

interface StartRequestRecord {
  readonly runId: string;
  readonly fingerprint: string;
  pending: Promise<RunView>;
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PROOF_HEX_PATTERN = /^[0-9a-f]{64}$/;
const COORD_AUTH_VERSION = 2;
const COORD_STATE_FILE_NAME = 'local-coordinator-state.json';
const COORD_STATE_SCHEMA_VERSION = 1;
const TERMINAL_ATTEMPT_STATES = new Set(['succeeded', 'failed', 'cancelled']);

const persistedCoordinatorStateSchema = z.strictObject({
  version: z.literal(COORD_STATE_SCHEMA_VERSION),
  controlEpoch: z.number().int().safe().positive(),
  runDispatchModes: z.record(z.string().regex(ID_PATTERN), z.enum(DISPATCH_MODES)),
});

let defaultLocalCoordinator: LocalCoordinator | undefined;
const INITIAL_CONTROL_EPOCH = 1;
let nextInMemoryControlEpoch = INITIAL_CONTROL_EPOCH;

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function isValidRef(ref: unknown): ref is Ref {
  if (!ref || typeof ref !== 'object') return false;
  const candidate = ref as Record<string, unknown>;
  return (
    isValidId(candidate.projectId) &&
    isValidId(candidate.runId) &&
    isValidId(candidate.taskId) &&
    isValidId(candidate.attemptId)
  );
}

function ownTask(view: RunView, taskId: string): RunTaskView | undefined {
  return Object.hasOwn(view.tasks, taskId) ? view.tasks[taskId] : undefined;
}

function attemptKey(ref: Readonly<Ref>): string {
  return `${ref.projectId}\u0000${ref.runId}\u0000${ref.taskId}\u0000${ref.attemptId}`;
}

function autoDispatchRequestId(runId: string, unitId: string): string {
  const digest = createHash('sha256').update(`${runId}\u0000${unitId}\u0000auto-1`).digest('hex').slice(0, 24);
  return `auto-${digest}`;
}

function fingerprintPlan(plan: RunPlan): string {
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex');
}

function mapReceiptReasonToFrameReason(reason?: ReceiptReasonCode): FrameReasonCode {
  if (reason === 'permission-denied') return 'permission-denied';
  if (reason === 'identity-mismatch') return 'identity-mismatch';
  if (reason === 'timeout') return 'timeout';
  return 'source-unavailable';
}

function mapScheduleError(error: unknown): never {
  if (error instanceof CoordinatorError) throw error;
  if (error instanceof ScheduleError) {
    switch (error.code) {
      case 'request-conflict':
        throw new CoordinatorError('request-conflict');
      case 'run-already-exists':
        throw new CoordinatorError('run-already-exists');
      case 'run-not-found':
        throw new CoordinatorError('run-not-found');
      case 'task-not-found':
        throw new CoordinatorError('task-not-found');
      case 'permission-denied':
        throw new CoordinatorError('permission-denied');
      case 'identity-mismatch':
        throw new CoordinatorError('identity-mismatch');
      case 'retry-not-allowed':
        throw new CoordinatorError('retry-not-allowed');
      case 'manual-gate-blocked':
      case 'task-not-ready':
      case 'task-already-claimed':
      case 'workspace-write-conflict':
        throw new CoordinatorError('delegation-not-allowed');
      default:
        throw new CoordinatorError('invalid-request');
    }
  }
  throw error;
}

function snapshotProof(proof: CoordinatorActionProof): CoordinatorActionProof {
  if (!proof || !isValidRef(proof.actorRef)) {
    throw new CoordinatorError('session-not-authenticated');
  }
  // 不能在等待运行锁、验签或读盘后，再从调用者手中取一次身份或 nonce。
  return Object.freeze({ ...proof, actorRef: Object.freeze({ ...proof.actorRef }) });
}

function buildCoordinatorActionPayload(params: {
  readonly action: CoordinatorActionKind;
  readonly controlEpoch: number;
  readonly bindingId: string;
  readonly actorRef: Readonly<Ref>;
  readonly sessionId: string;
  readonly processEpoch: number;
  readonly targetProjectId?: string;
  readonly targetRunId: string;
  readonly targetTaskId?: string;
  readonly targetAttemptId?: string;
  readonly requestId?: string;
  readonly artifactHandle?: string;
  readonly relativePath?: string;
  readonly allowedConsumerTaskIds?: readonly string[];
  readonly expectedRoleId?: string;
  readonly expectedCli?: CliId;
  readonly expectedBackend?: Backend;
  readonly requestedPermissions?: readonly Permission[];
  readonly artifactHandles?: readonly string[];
  readonly nonce: string;
}): string {
  // 使用明确版本的规范 JSON 数组编码，避免含冒号 ID 拼接碰撞，并完整绑定实际授权参数。
  return JSON.stringify([
    'baton-coord',
    COORD_AUTH_VERSION,
    params.action,
    params.controlEpoch,
    params.bindingId,
    params.actorRef.projectId,
    params.actorRef.runId,
    params.actorRef.taskId,
    params.actorRef.attemptId,
    params.sessionId,
    params.processEpoch,
    params.targetProjectId ?? null,
    params.targetRunId,
    params.targetTaskId ?? null,
    params.targetAttemptId ?? null,
    params.requestId ?? null,
    params.artifactHandle ?? null,
    params.relativePath ?? null,
    params.allowedConsumerTaskIds !== undefined ? [...params.allowedConsumerTaskIds] : null,
    params.expectedRoleId ?? null,
    params.expectedCli ?? null,
    params.expectedBackend ?? null,
    params.requestedPermissions !== undefined ? [...params.requestedPermissions] : null,
    params.artifactHandles !== undefined ? [...params.artifactHandles] : null,
    params.nonce,
  ]);
}

export async function signCoordinatorAction(
  input: SignCoordinatorActionInput,
): Promise<CoordinatorActionProof> {
  const { keyFilePath, controlEpoch = INITIAL_CONTROL_EPOCH, bindingId, sessionId, processEpoch, nonce } = input;
  const actorRef = Object.freeze({ ...input.actorRef });
  if (
    !isValidRef(actorRef) ||
    !isValidId(bindingId) ||
    !isValidId(sessionId) ||
    !Number.isSafeInteger(processEpoch) ||
    processEpoch <= 0 ||
    !Number.isSafeInteger(controlEpoch) ||
    controlEpoch <= 0 ||
    !isValidId(input.targetRunId) ||
    !isValidId(nonce)
  ) {
    throw new CoordinatorError('invalid-request');
  }
  // 在首次异步读取前固定签名载荷，返回的身份与实际签名始终来自同一份快照。
  const identity = { actorRef, bindingId, sessionId, processEpoch, controlEpoch, nonce };
  const payload = buildCoordinatorActionPayload({ ...input, ...identity });
  const key = await readPrivateFile(keyFilePath);
  try {
    const proof = createHmac('sha256', key).update(payload).digest('hex');
    return Object.freeze({ ...identity, proof });
  } finally {
    key.fill(0);
  }
}

export class LocalCoordinator {
  readonly handoff: ArtifactRegistry;
  readonly #handoffAuthority: symbol;
  readonly #ownsHandoff: boolean;
  readonly #scheduler: Scheduler;
  readonly #store?: RunStore;
  readonly #executor: LocalExecutor;
  readonly #statusChannel: StatusChannel;
  readonly #home?: string;
  readonly #stateFilePath?: string;
  readonly #maxConcurrency?: number;
  readonly #autoDispatchReady: boolean;
  readonly #now: () => number;
  readonly #plans = new Map<string, RunPlan>();
  readonly #runDispatchModes = new Map<string, DispatchMode>();
  readonly #startRequests = new Map<string, StartRequestRecord>();
  readonly #runLocks = new Map<string, Promise<unknown>>();
  readonly #pendingActions = new Map<string, RequiredAction | undefined>();
  readonly #usedNonces = new Set<string>();
  readonly #inFlightEvents = new Set<Promise<void>>();
  readonly #detachChannel: () => void;
  readonly #detachArtifactProvider: () => void;
  readonly #detachService?: () => void;
  readonly #registeredAsDefault: boolean;
  #controlEpoch = 0;
  #stateInitPromise?: Promise<void>;
  #stateCorrupted = false;
  #statePersistQueue: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(options: LocalCoordinatorOptions) {
    if (
      options.maxConcurrency !== undefined &&
      (!Number.isSafeInteger(options.maxConcurrency) || options.maxConcurrency <= 0)
    ) {
      throw new CoordinatorError('invalid-concurrency');
    }
    this.#scheduler = options.scheduler;
    this.#store = options.store;
    this.#executor = options.executor;
    this.#statusChannel = options.statusChannel;
    this.#home = options.home;
    this.#stateFilePath = options.home ? join(options.home, COORD_STATE_FILE_NAME) : undefined;
    this.#maxConcurrency = options.maxConcurrency;
    this.#autoDispatchReady = options.autoDispatchReady ?? true;
    this.#now = options.now ?? (() => Date.now());
    this.#ownsHandoff = options.handoff === undefined;
    this.#handoffAuthority = options.handoffAuthority ?? Symbol('baton-handoff-authority');
    this.handoff =
      options.handoff ??
      new ArtifactRegistry({
        workspaceRoots: options.workspaceRoots,
        persistHome: options.home,
        verifyAttemptActive: ref => this.#executor.isAttemptLiveSync(ref),
        authority: this.#handoffAuthority,
      });

    this.#detachArtifactProvider = this.#executor.registerArtifactHandleProvider(claim =>
      this.handoff.approvedHandlesFor(claim.ref),
    );
    this.#detachChannel = this.#statusChannel.subscribeEvents(event => {
      this.#enqueueEvent(event);
    });
    if (options.service) {
      this.#detachService = options.service.attachCoordinator({
        close: () => this.close(),
      });
    }
    this.#registeredAsDefault = options.registerAsDefault === true;
    if (this.#registeredAsDefault) {
      defaultLocalCoordinator = this;
    }
  }

  async getControlEpoch(): Promise<number> {
    this.#assertOpen();
    await this.#ensureStateLoaded();
    return this.#controlEpoch;
  }

  async startRun(plan: RunPlan, requestId: string): Promise<RunView> {
    this.#assertOpen();
    if (!plan || !isValidId(plan.runId) || !isValidId(requestId)) {
      throw new CoordinatorError('invalid-request');
    }
    // 绑定每运行唯一执行方：非 local 后端直接拒绝，绝不查找 Orca 或暗换本机执行。
    if (plan.backend !== this.#executor.backend) {
      throw new CoordinatorError('backend-unavailable');
    }

    this.#validatePlanCapabilities(plan);

    const planFp = fingerprintPlan(plan);
    // 在任何 await 之前同步检查并占坑 requestId，防止并发提交相同 requestId 不同 runId 双启动。
    const priorReq = this.#startRequests.get(requestId);
    if (priorReq) {
      if (priorReq.runId !== plan.runId || priorReq.fingerprint !== planFp) {
        throw new CoordinatorError('request-conflict');
      }
      await priorReq.pending;
      return this.#withRunLock(plan.runId, () => this.#scheduler.getRunView(plan.runId));
    }

    let resolvePending!: (view: RunView) => void;
    let rejectPending!: (error: unknown) => void;
    const pending = new Promise<RunView>((resolve, reject) => {
      resolvePending = resolve;
      rejectPending = reject;
    });
    // 防止在并发分支未挂载前产生 unhandled rejection。
    pending.catch(() => {});

    const record: StartRequestRecord = { runId: plan.runId, fingerprint: planFp, pending };
    this.#startRequests.set(requestId, record);

    const runPromise = (async () => {
      try {
        await this.#ensureStateLoaded();
        const view = await this.#withRunLock(plan.runId, async () => {
          try {
            await this.#scheduler.registerRun(plan);
          } catch (error) {
            mapScheduleError(error);
          }
          const mode: DispatchMode = this.#autoDispatchReady ? 'auto' : 'explicit';
          this.#plans.set(plan.runId, plan);
          this.#runDispatchModes.set(plan.runId, mode);
          await this.#persistState();

          if (mode === 'auto') {
            return this.#advanceLocked(plan.runId, false);
          }
          // 显式协调模式：仅自动启动无前置依赖的初始协调/入口单元，下游一律经 delegateTask 认证分配。
          return this.#advanceLocked(plan.runId, true);
        });
        resolvePending(view);
        return view;
      } catch (error) {
        if (this.#startRequests.get(requestId) === record) {
          this.#startRequests.delete(requestId);
        }
        rejectPending(error);
        throw error;
      }
    })();

    return runPromise;
  }

  async delegateTask(request: DelegationRequest): Promise<RunView> {
    this.#assertOpen();
    const auth = snapshotProof(request.auth);
    if (!isValidId(request.runId) || !isValidId(request.taskId) || !isValidId(request.requestId)) {
      throw new CoordinatorError('invalid-request');
    }
    // 冻结所有输入参数，确保验签载荷与后续校验/派发消费完全同一份不可变快照。
    const frozenRunId = request.runId;
    const frozenTaskId = request.taskId;
    const frozenRequestId = request.requestId;
    const frozenExpectedRoleId = request.expectedRoleId;
    const frozenExpectedCli = request.expectedCli;
    const frozenExpectedBackend = request.expectedBackend;
    const frozenRequestedPermissions =
      request.requestedPermissions !== undefined
        ? Object.freeze([...request.requestedPermissions])
        : undefined;
    const frozenArtifactHandles =
      request.artifactHandles !== undefined
        ? Object.freeze([...request.artifactHandles])
        : undefined;

    await this.#ensureStateLoaded();
    return this.#withRunLock(frozenRunId, async () => {
      const view = await this.#getLocalRunView(frozenRunId);
      await this.#verifyControlActionLocked({
        action: 'delegate',
        auth,
        expectedProjectId: view.project.projectId,
        targetProjectId: view.project.projectId,
        targetRunId: frozenRunId,
        targetTaskId: frozenTaskId,
        requestId: frozenRequestId,
        expectedRoleId: frozenExpectedRoleId,
        expectedCli: frozenExpectedCli,
        expectedBackend: frozenExpectedBackend,
        requestedPermissions: frozenRequestedPermissions,
        artifactHandles: frozenArtifactHandles,
        requireCoordinate: true,
      });

      if (frozenExpectedBackend !== undefined && frozenExpectedBackend !== this.#executor.backend) {
        throw new CoordinatorError('delegation-not-allowed');
      }

      const taskView = ownTask(view, frozenTaskId);
      if (!taskView) {
        throw new CoordinatorError('delegation-not-allowed');
      }

      const planUnit = await this.#resolvePlanUnit(frozenRunId, frozenTaskId);
      if (frozenExpectedRoleId !== undefined && frozenExpectedRoleId !== taskView.roleId) {
        throw new CoordinatorError('delegation-not-allowed');
      }
      if (planUnit) {
        if (frozenExpectedCli !== undefined && frozenExpectedCli !== planUnit.cli) {
          throw new CoordinatorError('delegation-not-allowed');
        }
        if (
          frozenRequestedPermissions !== undefined &&
          frozenRequestedPermissions.some(perm => !planUnit.permissions.includes(perm))
        ) {
          throw new CoordinatorError('delegation-not-allowed');
        }
      } else if (frozenExpectedCli !== undefined || frozenRequestedPermissions !== undefined) {
        throw new CoordinatorError('delegation-not-allowed');
      }

      if (frozenArtifactHandles !== undefined) {
        if (!planUnit) {
          throw new CoordinatorError('delegation-not-allowed');
        }
        await this.handoff.loadPersisted();
        for (const handle of frozenArtifactHandles) {
          const ok = this.handoff.isArtifactAuthorizedForUnit({
            projectId: view.project.projectId,
            runId: frozenRunId,
            taskId: frozenTaskId,
            handle,
            workspaceBindingId: planUnit.workspaceBindingId,
            workspaceKey: planUnit.workspaceKey,
            readScopes: planUnit.readScopes,
          });
          if (!ok) {
            throw new CoordinatorError('delegation-not-allowed');
          }
        }
      }

      const activeCount = this.#countActiveUnits(view);
      if (this.#maxConcurrency !== undefined && activeCount >= this.#maxConcurrency) {
        const existingClaim = await this.#scheduler.getCurrentClaim(frozenRunId, frozenTaskId);
        if (!existingClaim || existingClaim.requestId !== frozenRequestId) {
          throw new CoordinatorError('concurrency-limit-reached');
        }
      }

      await this.#claimAndLaunchLocked(frozenRunId, frozenTaskId, frozenRequestId);
      return this.#scheduler.getRunView(frozenRunId);
    });
  }

  async approveManualStage(request: ManualApprovalRequest): Promise<RunView> {
    this.#assertOpen();
    const auth = snapshotProof(request.auth);
    if (!isValidId(request.runId) || !isValidId(request.taskId)) {
      throw new CoordinatorError('invalid-request');
    }
    const frozenRunId = request.runId;
    const frozenTaskId = request.taskId;

    await this.#ensureStateLoaded();
    return this.#withRunLock(frozenRunId, async () => {
      const view = await this.#getLocalRunView(frozenRunId);
      await this.#verifyControlActionLocked({
        action: 'approve-manual',
        auth,
        expectedProjectId: view.project.projectId,
        targetProjectId: view.project.projectId,
        targetRunId: frozenRunId,
        targetTaskId: frozenTaskId,
        requireCoordinate: true,
      });

      const task = ownTask(view, frozenTaskId);
      if (!task) {
        throw new CoordinatorError('task-not-found');
      }
      if (task.currentAttemptState === 'waiting-user') {
        throw new CoordinatorError('waiting-user-blocked');
      }
      try {
        await this.#scheduler.approveManual(frozenRunId, frozenTaskId);
      } catch (error) {
        mapScheduleError(error);
      }
      if (this.#effectiveDispatchMode(frozenRunId) === 'auto') {
        return this.#advanceLocked(frozenRunId, false);
      }
      return this.#scheduler.getRunView(frozenRunId);
    });
  }

  async registerArtifact(request: RegisterArtifactRequest): Promise<AuthorizedArtifactRecord> {
    this.#assertOpen();
    const auth = snapshotProof(request.auth);
    const frozenHandle = request.handle;
    const frozenRelativePath = request.relativePath;
    const frozenConsumers =
      request.allowedConsumerTaskIds !== undefined
        ? Object.freeze([...request.allowedConsumerTaskIds])
        : undefined;
    const targetRunId = auth.actorRef.runId;

    await this.#ensureStateLoaded();
    return this.#withRunLock(targetRunId, async () => {
      const view = await this.#getLocalRunView(targetRunId);
      const actorClaim = await this.#verifyControlActionLocked({
        action: 'register-artifact',
        auth,
        expectedProjectId: view.project.projectId,
        targetProjectId: view.project.projectId,
        targetRunId,
        artifactHandle: frozenHandle,
        relativePath: frozenRelativePath,
        allowedConsumerTaskIds: frozenConsumers,
        requireCoordinate: false,
      });
      this.handoff.authorizeAttempt(actorClaim, this.#handoffAuthority);
      return this.handoff.registerAndPersistArtifact(
        {
          producerRef: actorClaim.ref,
          handle: frozenHandle,
          relativePath: frozenRelativePath,
          allowedConsumerTaskIds: frozenConsumers,
        },
        this.#handoffAuthority,
      );
    });
  }

  async authenticateArtifactRef(proof: CoordinatorActionProof): Promise<Readonly<Ref>> {
    this.#assertOpen();
    const auth = snapshotProof(proof);
    const targetRef = auth.actorRef;
    await this.#ensureStateLoaded();
    return this.#withRunLock(targetRef.runId, async () => {
      const view = await this.#getLocalRunView(targetRef.runId);
      const actorClaim = await this.#verifyControlActionLocked({
        action: 'authenticate-artifact',
        auth,
        expectedProjectId: view.project.projectId,
        targetProjectId: targetRef.projectId,
        targetRunId: targetRef.runId,
        targetTaskId: targetRef.taskId,
        targetAttemptId: targetRef.attemptId,
        requireCoordinate: false,
      });
      const bindingInfo = await this.#executor.getAttemptBindingInfo(actorClaim.ref);
      if (!bindingInfo || bindingInfo.revoked || bindingInfo.compromised) {
        this.handoff.revokeAttempt(actorClaim.ref, this.#handoffAuthority);
        throw new CoordinatorError('session-not-authenticated');
      }
      this.handoff.authorizeAttempt(actorClaim, this.#handoffAuthority);
      return this.handoff.issueAuthorizedRef(actorClaim.ref, this.#handoffAuthority);
    });
  }

  resolveArtifact(ref: Ref, handle: string): AuthorizedLocation {
    this.#assertOpen();
    return this.handoff.resolveArtifact(ref, handle);
  }

  async cancelTask(request: CoordinatorCancelRequest): Promise<ReconcileResult> {
    this.#assertOpen();
    const auth = snapshotProof(request.auth);
    if (!isValidRef(request.ref)) {
      throw new CoordinatorError('invalid-request');
    }
    const frozenRef = Object.freeze({ ...request.ref });

    await this.#ensureStateLoaded();
    return this.#withRunLock(frozenRef.runId, async () => {
      const view = await this.#getLocalRunView(frozenRef.runId);
      // 副作用前先核对可信原会话、完整项目/运行/任务/尝试与终态，绝不误停已完成会话。
      const actorClaim = await this.#verifyControlActionLocked({
        action: 'cancel',
        auth,
        expectedProjectId: view.project.projectId,
        targetProjectId: frozenRef.projectId,
        targetRunId: frozenRef.runId,
        targetTaskId: frozenRef.taskId,
        targetAttemptId: frozenRef.attemptId,
        requireCoordinate: true,
      });

      if (view.project.projectId !== frozenRef.projectId) {
        throw new CoordinatorError('identity-mismatch');
      }
      const task = ownTask(view, frozenRef.taskId);
      if (!task) {
        throw new CoordinatorError('task-not-found');
      }
      const currentClaim = await this.#scheduler.getCurrentClaim(frozenRef.runId, frozenRef.taskId);
      if (
        !currentClaim ||
        currentClaim.ref.projectId !== frozenRef.projectId ||
        currentClaim.ref.runId !== frozenRef.runId ||
        currentClaim.ref.taskId !== frozenRef.taskId ||
        currentClaim.ref.attemptId !== frozenRef.attemptId
      ) {
        throw new CoordinatorError('identity-mismatch');
      }

      if (currentClaim.attemptState !== undefined && TERMINAL_ATTEMPT_STATES.has(currentClaim.attemptState)) {
        if (currentClaim.attemptState === 'cancelled') {
          return Object.freeze({
            decision: Object.freeze({
              kind: 'ignore' as const,
              reasonCode: 'duplicate-terminal' as const,
              releaseLease: false,
              advanceSeq: false,
            }),
            view,
          });
        }
        return Object.freeze({
          decision: Object.freeze({
            kind: 'reject' as const,
            reasonCode: 'attempt-already-settled' as const,
            releaseLease: false,
            advanceSeq: false,
          }),
          view,
        });
      }

      const stopObservation = await this.#executor.cancel(frozenRef);
      let result: ReconcileResult;
      try {
        result = await this.#scheduler.cancel({
          ref: currentClaim.ref,
          backend: this.#executor.backend,
          roleId: currentClaim.roleId,
          phase: currentClaim.phase,
          ownerEpoch: currentClaim.ownerEpoch,
          actorPermissions: actorClaim.permissions,
          observation: stopObservation,
        });
      } catch (error) {
        mapScheduleError(error);
      }

      if (result.decision.kind === 'accept' && result.decision.releaseLease) {
        this.#pendingActions.delete(attemptKey(currentClaim.ref));
        this.handoff.revokeAttempt(currentClaim.ref, this.#handoffAuthority);
        if (this.#effectiveDispatchMode(frozenRef.runId) === 'auto') {
          const nextView = await this.#advanceLocked(frozenRef.runId, false);
          return Object.freeze({ decision: result.decision, view: nextView });
        }
      }
      return result;
    });
  }

  async retryTask(request: CoordinatorRetryRequest): Promise<RunView> {
    this.#assertOpen();
    const auth = snapshotProof(request.auth);
    if (!isValidRef(request.ref) || !isValidId(request.requestId)) {
      throw new CoordinatorError('invalid-request');
    }
    const frozenRef = Object.freeze({ ...request.ref });
    const frozenRequestId = request.requestId;

    await this.#ensureStateLoaded();
    return this.#withRunLock(frozenRef.runId, async () => {
      const view = await this.#getLocalRunView(frozenRef.runId);
      const actorClaim = await this.#verifyControlActionLocked({
        action: 'retry',
        auth,
        expectedProjectId: view.project.projectId,
        targetProjectId: frozenRef.projectId,
        targetRunId: frozenRef.runId,
        targetTaskId: frozenRef.taskId,
        targetAttemptId: frozenRef.attemptId,
        requestId: frozenRequestId,
        requireCoordinate: true,
      });

      if (view.project.projectId !== frozenRef.projectId) {
        throw new CoordinatorError('identity-mismatch');
      }
      const task = ownTask(view, frozenRef.taskId);
      if (!task) {
        throw new CoordinatorError('task-not-found');
      }
      const currentClaim = await this.#scheduler.getCurrentClaim(frozenRef.runId, frozenRef.taskId);
      if (
        !currentClaim ||
        currentClaim.ref.projectId !== frozenRef.projectId ||
        currentClaim.ref.runId !== frozenRef.runId ||
        currentClaim.ref.taskId !== frozenRef.taskId ||
        currentClaim.ref.attemptId !== frozenRef.attemptId
      ) {
        throw new CoordinatorError('identity-mismatch');
      }
      if (currentClaim.attemptState !== 'failed' && currentClaim.attemptState !== 'cancelled') {
        throw new CoordinatorError('retry-not-allowed');
      }

      const activeCount = this.#countActiveUnits(view);
      if (this.#maxConcurrency !== undefined && activeCount >= this.#maxConcurrency) {
        throw new CoordinatorError('concurrency-limit-reached');
      }

      let newClaim: Claim;
      try {
        newClaim = await this.#scheduler.retry({
          projectId: frozenRef.projectId,
          runId: frozenRef.runId,
          taskId: frozenRef.taskId,
          previousAttemptId: frozenRef.attemptId,
          requestId: frozenRequestId,
          backend: this.#executor.backend,
          roleId: currentClaim.roleId,
          phase: currentClaim.phase,
          actorPermissions: actorClaim.permissions,
        });
      } catch (error) {
        mapScheduleError(error);
      }

      if (newClaim.fresh) {
        await this.#launchClaimLocked(newClaim);
      }
      return this.#scheduler.getRunView(frozenRef.runId);
    });
  }

  async reattachRun(runId: string, options?: { readonly advanceReady?: boolean }): Promise<RunView> {
    this.#assertOpen();
    if (!isValidId(runId)) {
      throw new CoordinatorError('invalid-request');
    }

    await this.#ensureStateLoaded();
    return this.#withRunLock(runId, async () => {
      await this.#executor.recover();
      await this.handoff.loadPersisted();
      const view = await this.#getLocalRunView(runId);

      if (!this.#plans.has(runId) && this.#store) {
        const snapshot = await this.#store.readRun(runId);
        if (snapshot) {
          this.#plans.set(runId, snapshot.plan);
        }
      }

      for (const task of Object.values(view.tasks)) {
        if (!task.currentAttemptId) continue;
        const claim = await this.#scheduler.getCurrentClaim(runId, task.unitId);
        if (!claim) continue;

        // 绝不无条件重新授权已失败、已取消、已吊销或已替换的尝试。
        if (task.state === 'failed' || task.state === 'cancelled') {
          this.handoff.revokeAttempt(claim.ref, this.#handoffAuthority);
          continue;
        }
        const bindingBefore = await this.#executor.getAttemptBindingInfo(claim.ref);
        if (!bindingBefore || bindingBefore.revoked || bindingBefore.compromised) {
          this.handoff.revokeAttempt(claim.ref, this.#handoffAuthority);
          if (task.state === 'running') {
            const unknownObs = parseObservation({
              ref: claim.ref,
              source: this.#executor.backend,
              roleId: claim.roleId,
              phase: claim.phase,
              ownerEpoch: claim.ownerEpoch,
              state: 'unknown',
              seq: 0,
              observedAt: this.#now(),
              evidence: 'unverified',
              reasonCode: bindingBefore?.compromised ? 'identity-mismatch' : 'source-unavailable',
            });
            await this.#scheduler.reconcile(unknownObs);
          }
          continue;
        }

        if (task.state === 'running') {
          const obs = await this.#executor.observe(claim.ref);
          const rec = await this.#scheduler.reconcile(obs);
          const bindingAfter = await this.#executor.getAttemptBindingInfo(claim.ref);
          const nextTask = ownTask(rec.view, task.unitId);
          if (
            !bindingAfter ||
            bindingAfter.revoked ||
            bindingAfter.compromised ||
            nextTask?.state === 'failed' ||
            nextTask?.state === 'cancelled' ||
            (bindingAfter.receipt.state === 'unknown' && !this.#executor.isAttemptLiveSync(claim.ref))
          ) {
            this.handoff.revokeAttempt(claim.ref, this.#handoffAuthority);
            continue;
          }
          this.handoff.authorizeAttempt(claim, this.#handoffAuthority);
        } else if (task.state === 'succeeded') {
          // 仅当已完成会话仍真实存活（例如存活协调根）且未吊销未替换时保持授权；退出进程不复活。
          if (this.#executor.isAttemptLiveSync(claim.ref)) {
            this.handoff.authorizeAttempt(claim, this.#handoffAuthority);
          } else {
            this.handoff.revokeAttempt(claim.ref, this.#handoffAuthority);
          }
        }
      }

      if (options?.advanceReady === true && this.#effectiveDispatchMode(runId) === 'auto') {
        return this.#advanceLocked(runId, false);
      }
      return this.#scheduler.getRunView(runId);
    });
  }

  async advanceRun(runId: string): Promise<RunView> {
    this.#assertOpen();
    if (!isValidId(runId)) {
      throw new CoordinatorError('invalid-request');
    }
    await this.#ensureStateLoaded();
    return this.#withRunLock(runId, () => {
      const mode = this.#effectiveDispatchMode(runId);
      if (mode === undefined) return this.#getLocalRunView(runId);
      return this.#advanceLocked(runId, mode === 'explicit');
    });
  }

  async getRunView(runId: string): Promise<RunView> {
    if (!isValidId(runId)) {
      throw new CoordinatorError('invalid-request');
    }
    try {
      return await this.#scheduler.getRunView(runId);
    } catch (error) {
      mapScheduleError(error);
    }
  }

  async getPendingUserTasks(runId: string): Promise<readonly PendingUserTask[]> {
    const view = await this.getRunView(runId);
    const items: PendingUserTask[] = [];
    for (const task of Object.values(view.tasks)) {
      if (task.currentAttemptState !== 'waiting-user' || !task.currentAttemptId) continue;
      const ref: Ref = Object.freeze({
        projectId: view.project.projectId,
        runId: view.runId,
        taskId: task.unitId,
        attemptId: task.currentAttemptId,
      });
      const requiredAction = this.#pendingActions.get(attemptKey(ref));
      items.push(
        Object.freeze({
          ref,
          roleId: task.roleId,
          phase: task.phase,
          ...(requiredAction !== undefined ? { requiredAction } : {}),
          ...(task.jumpRef !== undefined ? { jumpRef: task.jumpRef } : {}),
        }),
      );
    }
    return Object.freeze(items);
  }

  async locateTaskOrigin(ref: Ref): Promise<FocusResult> {
    this.#assertOpen();
    if (!isValidRef(ref)) {
      throw new CoordinatorError('invalid-request');
    }
    const view = await this.#getLocalRunView(ref.runId);
    if (view.project.projectId !== ref.projectId) {
      throw new CoordinatorError('identity-mismatch');
    }
    return this.#executor.focusAttempt(ref);
  }

  async waitForIdle(): Promise<void> {
    while (this.#inFlightEvents.size > 0) {
      await Promise.all([...this.#inFlightEvents]);
    }
    if (this.#runLocks.size > 0) {
      await Promise.all([...this.#runLocks.values()].map(p => p.catch(() => {})));
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#detachChannel();
    this.#detachArtifactProvider();
    this.#detachService?.();
    if (this.#registeredAsDefault && defaultLocalCoordinator === this) {
      defaultLocalCoordinator = undefined;
    }
    await this.waitForIdle();
    if (this.#ownsHandoff) {
      this.handoff.close();
    }
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw new CoordinatorError('coordinator-closed');
    }
  }

  #effectiveDispatchMode(runId: string): DispatchMode | undefined {
    const persisted = this.#runDispatchModes.get(runId);
    // 当前服务的默认值只能收紧已有策略，不能替未记录的运行授权。
    if (persisted === undefined) return undefined;
    return this.#autoDispatchReady ? persisted : 'explicit';
  }

  async #ensureStateLoaded(): Promise<void> {
    if (this.#stateCorrupted) {
      throw new CoordinatorError('store-corrupted');
    }
    if (!this.#stateInitPromise) {
      this.#stateInitPromise = (async () => {
        if (!this.#home || !this.#stateFilePath) {
          this.#controlEpoch = nextInMemoryControlEpoch++;
          return;
        }
        let prevEpoch = 0;
        let raw: Buffer | undefined;
        try {
          await checkPrivateDirectory(this.#home);
          raw = await readPrivateFile(this.#stateFilePath);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException | undefined)?.code;
          if (code !== 'ENOENT') {
            this.#stateCorrupted = true;
            return;
          }
        }
        if (raw !== undefined) {
          let parsedJson: unknown;
          try {
            parsedJson = JSON.parse(raw.toString('utf8'));
          } catch {
            this.#stateCorrupted = true;
            return;
          }
          const parsed = persistedCoordinatorStateSchema.safeParse(parsedJson);
          if (!parsed.success) {
            this.#stateCorrupted = true;
            return;
          }
          prevEpoch = parsed.data.controlEpoch;
          for (const [runId, mode] of Object.entries(parsed.data.runDispatchModes)) {
            if (!this.#runDispatchModes.has(runId)) {
              this.#runDispatchModes.set(runId, mode);
            }
          }
        }
        if (prevEpoch === Number.MAX_SAFE_INTEGER) {
          this.#stateCorrupted = true;
          return;
        }
        if (raw === undefined) {
          // 仅确认空库时使用默认首代。丢失文件或无法证明首建时换代，旧运行仍须有独立策略记录。
          const empty = this.#store && (await this.#store.listRuns()).length === 0;
          this.#controlEpoch = empty ? INITIAL_CONTROL_EPOCH : randomInt(INITIAL_CONTROL_EPOCH + 1, 2 ** 48);
        } else {
          this.#controlEpoch = prevEpoch + 1;
        }
        await this.#persistState();
      })();
    }
    await this.#stateInitPromise;
    if (this.#stateCorrupted) {
      throw new CoordinatorError('store-corrupted');
    }
  }

  async #persistState(): Promise<void> {
    if (!this.#home || !this.#stateFilePath || this.#closed) return;
    if (this.#stateCorrupted) {
      throw new CoordinatorError('store-corrupted');
    }
    const home = this.#home;
    const stateFilePath = this.#stateFilePath;
    const write = async () => {
      if (this.#closed) return;
      if (this.#stateCorrupted) {
        throw new CoordinatorError('store-corrupted');
      }
      await ensurePrivateDirectory(home);
      const runDispatchModes: Record<string, DispatchMode> = {};
      for (const [runId, mode] of this.#runDispatchModes.entries()) {
        runDispatchModes[runId] = mode;
      }
      await writePrivateFileAtomic(
        stateFilePath,
        JSON.stringify({
          version: COORD_STATE_SCHEMA_VERSION,
          controlEpoch: this.#controlEpoch,
          runDispatchModes,
        }),
      );
    };
    const next = this.#statePersistQueue.catch(() => {}).then(write);
    this.#statePersistQueue = next.catch(() => {});
    await next;
  }

  #validatePlanCapabilities(plan: RunPlan): void {
    for (const unit of plan.units) {
      const caps = this.#executor.getAdapterCapabilities(unit.cli);
      if (!caps || !caps.launch || !caps.statusChannel) {
        throw new CoordinatorError('capability-unavailable');
      }
      if (unit.rootSafe && !caps.rootSafe) {
        throw new CoordinatorError('permission-denied');
      }
    }
  }

  async #getLocalRunView(runId: string): Promise<RunView> {
    let view: RunView;
    try {
      view = await this.#scheduler.getRunView(runId);
    } catch (error) {
      mapScheduleError(error);
    }
    if (view.backend !== this.#executor.backend) {
      throw new CoordinatorError('backend-mismatch');
    }
    return view;
  }

  #countActiveUnits(view: RunView): number {
    let count = 0;
    for (const task of Object.values(view.tasks)) {
      if (task.state === 'running') count++;
    }
    return count;
  }

  #withRunLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.#runLocks.get(runId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tracked = next.catch(() => {}).finally(() => {
      if (this.#runLocks.get(runId) === tracked) {
        this.#runLocks.delete(runId);
      }
    });
    this.#runLocks.set(runId, tracked);
    return next;
  }

  async #resolvePlanUnit(runId: string, taskId: string): Promise<RunUnit | undefined> {
    let plan = this.#plans.get(runId);
    if (!plan && this.#store) {
      const snapshot = await this.#store.readRun(runId);
      if (snapshot) {
        plan = snapshot.plan;
        this.#plans.set(runId, plan);
      }
    }
    return plan?.units.find(u => u.unitId === taskId);
  }

  async #advanceLocked(runId: string, rootOnly: boolean): Promise<RunView> {
    let view = await this.#getLocalRunView(runId);
    let activeCount = this.#countActiveUnits(view);
    const plan = this.#plans.get(runId);

    for (const unitId of view.readyUnitIds) {
      if (this.#maxConcurrency !== undefined && activeCount >= this.#maxConcurrency) {
        break;
      }
      const task = ownTask(view, unitId);
      // 未获人工批准的 manual 单元在 Scheduler 中处于 waiting-manual，不会进入 readyUnitIds；
      // 进入 ready 且 state === 'ready' 表示前置、人工门禁与写互斥均已满足。
      if (!task || task.state !== 'ready') continue;
      if (rootOnly) {
        const unit = plan
          ? plan.units.find(u => u.unitId === unitId)
          : await this.#resolvePlanUnit(runId, unitId);
        // 显式协调模式下无法确认无前置依赖的单元绝不自动启动。
        if (!unit || unit.dependsOn.length > 0) continue;
      }
      const reqId = autoDispatchRequestId(runId, unitId);
      try {
        await this.#claimAndLaunchLocked(runId, unitId, reqId);
        // 按最新真实运行视图重算活跃槽位：同步启动失败的单元已释放槽位，未知态则保持占用。
        view = await this.#scheduler.getRunView(runId);
        activeCount = this.#countActiveUnits(view);
      } catch (error) {
        if (
          error instanceof CoordinatorError &&
          (error.code === 'delegation-not-allowed' || error.code === 'concurrency-limit-reached')
        ) {
          continue;
        }
        throw error;
      }
    }

    view = await this.#scheduler.getRunView(runId);
    return view;
  }

  async #claimAndLaunchLocked(runId: string, unitId: string, requestId: string): Promise<void> {
    let claim: Claim;
    try {
      claim = await this.#scheduler.claim(runId, unitId, requestId);
    } catch (error) {
      mapScheduleError(error);
    }
    if (!claim.fresh) {
      return;
    }
    await this.#launchClaimLocked(claim);
  }

  async #launchClaimLocked(claim: Claim): Promise<void> {
    const caps = this.#executor.getAdapterCapabilities(claim.cli);
    if (!caps || !caps.launch || !caps.statusChannel) {
      await this.#settleUnstartedFailureLocked(claim, 'source-unavailable');
      return;
    }
    if (claim.rootSafe && !caps.rootSafe) {
      await this.#settleUnstartedFailureLocked(claim, 'permission-denied');
      return;
    }

    this.handoff.authorizeAttempt(claim, this.#handoffAuthority);
    const receipt = await this.#executor.start(claim);

    if (receipt.state === 'delivered') {
      return;
    }

    if (receipt.state === 'unknown') {
      // 启动结果未知时绝不重发或改判失败，保守记录待核实并保持占用。
      const obs = parseObservation({
        ref: claim.ref,
        source: this.#executor.backend,
        roleId: claim.roleId,
        phase: claim.phase,
        ownerEpoch: claim.ownerEpoch,
        state: 'unknown',
        seq: 0,
        observedAt: this.#now(),
        evidence: 'unverified',
        reasonCode: mapReceiptReasonToFrameReason(receipt.reasonCode),
      });
      await this.#scheduler.reconcile(obs);
      return;
    }

    // receipt.state === 'failed'：明确未启动子进程，撤销授权并结算失败释放写占用。
    this.handoff.revokeAttempt(claim.ref, this.#handoffAuthority);
    await this.#settleUnstartedFailureLocked(claim, mapReceiptReasonToFrameReason(receipt.reasonCode));
  }

  async #settleUnstartedFailureLocked(claim: Claim, reasonCode: FrameReasonCode): Promise<void> {
    const frame = parseFrame({
      ref: claim.ref,
      source: this.#executor.backend,
      roleId: claim.roleId,
      phase: claim.phase,
      state: 'failed',
      ownerEpoch: claim.ownerEpoch,
      seq: 1,
      observedAt: this.#now(),
      reasonCode,
    });
    await this.#scheduler.settle(frame);
  }

  async #verifyControlActionLocked(params: {
    readonly action: CoordinatorActionKind;
    readonly auth: CoordinatorActionProof;
    readonly expectedProjectId: string;
    readonly targetProjectId?: string;
    readonly targetRunId: string;
    readonly targetTaskId?: string;
    readonly targetAttemptId?: string;
    readonly requestId?: string;
    readonly artifactHandle?: string;
    readonly relativePath?: string;
    readonly allowedConsumerTaskIds?: readonly string[];
    readonly expectedRoleId?: string;
    readonly expectedCli?: CliId;
    readonly expectedBackend?: Backend;
    readonly requestedPermissions?: readonly Permission[];
    readonly artifactHandles?: readonly string[];
    readonly requireCoordinate: boolean;
  }): Promise<Claim> {
    const { auth } = params;
    if (
      !auth ||
      !isValidRef(auth.actorRef) ||
      !isValidId(auth.bindingId) ||
      !isValidId(auth.sessionId) ||
      !Number.isSafeInteger(auth.processEpoch) ||
      auth.processEpoch <= 0 ||
      !Number.isSafeInteger(auth.controlEpoch) ||
      auth.controlEpoch <= 0 ||
      !isValidId(auth.nonce) ||
      typeof auth.proof !== 'string' ||
      !PROOF_HEX_PATTERN.test(auth.proof)
    ) {
      throw new CoordinatorError('session-not-authenticated');
    }

    if (
      auth.actorRef.runId !== params.targetRunId ||
      auth.actorRef.projectId !== params.expectedProjectId
    ) {
      throw new CoordinatorError('identity-mismatch');
    }

    // 校验新鲜控制代次：重启前签发的旧证明代次不匹配，一律按重放拒绝。
    if (auth.controlEpoch !== this.#controlEpoch) {
      throw new CoordinatorError('replay-detected');
    }
    if (!this.#runDispatchModes.has(params.targetRunId)) {
      throw new CoordinatorError('permission-denied');
    }

    const payload = buildCoordinatorActionPayload({
      action: params.action,
      controlEpoch: auth.controlEpoch,
      bindingId: auth.bindingId,
      actorRef: auth.actorRef,
      sessionId: auth.sessionId,
      processEpoch: auth.processEpoch,
      targetProjectId: params.targetProjectId,
      targetRunId: params.targetRunId,
      targetTaskId: params.targetTaskId,
      targetAttemptId: params.targetAttemptId,
      requestId: params.requestId,
      artifactHandle: params.artifactHandle,
      relativePath: params.relativePath,
      allowedConsumerTaskIds: params.allowedConsumerTaskIds,
      expectedRoleId: params.expectedRoleId,
      expectedCli: params.expectedCli,
      expectedBackend: params.expectedBackend,
      requestedPermissions: params.requestedPermissions,
      artifactHandles: params.artifactHandles,
      nonce: auth.nonce,
    });

    const proofVerdict = await this.#executor.verifyAttemptProof({
      ref: auth.actorRef,
      bindingId: auth.bindingId,
      sessionId: auth.sessionId,
      processEpoch: auth.processEpoch,
      payload,
      proofHex: auth.proof,
    });
    if (proofVerdict === 'replaced') {
      this.handoff.revokeAttempt(auth.actorRef, this.#handoffAuthority);
      throw new CoordinatorError('identity-mismatch');
    }
    if (proofVerdict !== 'valid') {
      throw new CoordinatorError('session-not-authenticated');
    }

    let actorClaim: Claim | undefined;
    try {
      actorClaim = await this.#scheduler.getCurrentClaim(auth.actorRef.runId, auth.actorRef.taskId);
    } catch (error) {
      mapScheduleError(error);
    }
    if (
      !actorClaim ||
      actorClaim.ref.attemptId !== auth.actorRef.attemptId ||
      actorClaim.ref.projectId !== auth.actorRef.projectId
    ) {
      throw new CoordinatorError('session-not-authenticated');
    }

    // 已完成规划的原会话可以继续协调，失败或取消的尝试不再拥有控制权。
    if (actorClaim.attemptState === 'failed' || actorClaim.attemptState === 'cancelled') {
      this.handoff.revokeAttempt(actorClaim.ref, this.#handoffAuthority);
      throw new CoordinatorError('session-not-authenticated');
    }
    if (params.requireCoordinate && !actorClaim.permissions.includes('coordinate')) {
      throw new CoordinatorError('permission-denied');
    }

    const nonceKey = `${auth.controlEpoch}\u0000${auth.bindingId}\u0000${params.action}\u0000${auth.nonce}`;
    if (this.#usedNonces.has(nonceKey)) {
      throw new CoordinatorError('replay-detected');
    }
    this.#usedNonces.add(nonceKey);
    return actorClaim;
  }

  #enqueueEvent(event: AttemptStatusEvent): void {
    if (this.#closed) return;
    const task = this.#withRunLock(event.frame.ref.runId, () =>
      this.#processAttemptEventLocked(event),
    ).catch(() => {
      // 单个非法或无关状态事件不影响协调器运行
    });
    this.#inFlightEvents.add(task);
    void task.finally(() => {
      this.#inFlightEvents.delete(task);
    });
  }

  async #processAttemptEventLocked(event: AttemptStatusEvent): Promise<void> {
    if (this.#closed) return;
    if (event.frame.source !== this.#executor.backend) return;

    const { ref } = event.frame;
    let view: RunView;
    try {
      view = await this.#scheduler.getRunView(ref.runId);
    } catch {
      return;
    }
    if (view.backend !== this.#executor.backend) return;

    const currentClaim = await this.#scheduler.getCurrentClaim(ref.runId, ref.taskId);
    if (
      !currentClaim ||
      currentClaim.ref.attemptId !== ref.attemptId ||
      currentClaim.ref.projectId !== ref.projectId ||
      currentClaim.ownerEpoch !== event.frame.ownerEpoch
    ) {
      return;
    }

    const bindingInfo = await this.#executor.getAttemptBindingInfo(ref);
    if (
      !bindingInfo ||
      bindingInfo.revoked ||
      bindingInfo.compromised ||
      bindingInfo.sessionId !== event.sessionId ||
      bindingInfo.instanceId !== event.instanceId ||
      bindingInfo.processEpoch !== event.processEpoch
    ) {
      return;
    }

    const caps = this.#executor.getAdapterCapabilities(currentClaim.cli);
    if (event.frame.state === 'waiting-user' && !caps?.waitingUser) {
      return;
    }

    const evidence = event.frame.state === 'unknown' ? ('unverified' as const) : ('verified' as const);
    const observation = parseObservation({
      ref: event.frame.ref,
      source: event.frame.source,
      roleId: event.frame.roleId,
      phase: event.frame.phase,
      ownerEpoch: event.frame.ownerEpoch,
      ...(evidence === 'verified'
        ? { instance: { instanceId: event.instanceId, processEpoch: event.processEpoch } }
        : {}),
      state: event.frame.state,
      seq: evidence === 'unverified' ? 0 : event.frame.seq,
      observedAt: event.frame.observedAt,
      evidence,
      ...(event.frame.reasonCode !== undefined ? { reasonCode: event.frame.reasonCode } : {}),
      ...(event.frame.configuredModelRef !== undefined
        ? { configuredModelRef: event.frame.configuredModelRef }
        : {}),
      ...(event.frame.actualModelRef !== undefined
        ? { actualModelRef: event.frame.actualModelRef }
        : {}),
      ...(event.frame.jumpRef !== undefined ? { jumpRef: event.frame.jumpRef } : {}),
    });

    const result = await this.#scheduler.reconcile(observation);
    if (result.decision.kind !== 'accept') {
      return;
    }

    const key = attemptKey(ref);
    if (event.frame.state === 'waiting-user') {
      this.#pendingActions.set(key, event.requiredAction);
    } else {
      this.#pendingActions.delete(key);
    }

    // 失败或取消的旧尝试立即撤销产物解析能力，不得继续解析。
    if (event.frame.state === 'failed' || event.frame.state === 'cancelled') {
      this.handoff.revokeAttempt(ref, this.#handoffAuthority);
    }

    if (result.decision.releaseLease) {
      // 进程恢复后可能先收到原会话回报，再收到窗口重新关联请求。
      await this.#ensureStateLoaded();
      if (this.#effectiveDispatchMode(ref.runId) === 'auto') {
        await this.handoff.loadPersisted();
        await this.#advanceLocked(ref.runId, false);
      }
    }
  }
}

export function createLocalCoordinator(options: LocalCoordinatorOptions): LocalCoordinator {
  return new LocalCoordinator(options);
}

export async function startRun(
  plan: RunPlan,
  requestId: string,
  coordinator?: LocalCoordinator | OrcaExecutor,
): Promise<RunView> {
  if (plan.backend === 'orca') {
    if (!(coordinator instanceof OrcaExecutor)) throw new CoordinatorError('backend-unavailable');
    return coordinator.startRun(plan, requestId);
  }
  if (plan.backend !== 'local' || coordinator instanceof OrcaExecutor) {
    throw new CoordinatorError('backend-unavailable');
  }
  const target = coordinator ?? defaultLocalCoordinator;
  if (!target) throw new CoordinatorError('coordinator-not-configured');
  return target.startRun(plan, requestId);
}
