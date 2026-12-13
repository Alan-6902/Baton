import { createHash, createHmac } from 'node:crypto';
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
import { readPrivateFile } from '../storage.js';
import {
  ArtifactRegistry,
  isOpaqueHandle,
  type AuthorizedArtifactRecord,
  type AuthorizedLocation,
} from './handoff.js';
import type { LocalExecutor } from './local.js';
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
] as const);

export type CoordinatorActionKind = (typeof COORDINATOR_ACTION_KINDS)[number];

export interface CoordinatorActionProof {
  readonly actorRef: Readonly<Ref>;
  readonly bindingId: string;
  readonly sessionId: string;
  readonly processEpoch: number;
  readonly nonce: string;
  readonly proof: string;
}

export interface SignCoordinatorActionInput {
  readonly keyFilePath: string;
  readonly bindingId: string;
  readonly actorRef: Readonly<Ref>;
  readonly sessionId: string;
  readonly processEpoch: number;
  readonly action: CoordinatorActionKind;
  readonly targetRunId: string;
  readonly targetTaskId?: string;
  readonly targetAttemptId?: string;
  readonly requestId?: string;
  readonly artifactHandle?: string;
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
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PROOF_HEX_PATTERN = /^[0-9a-f]{64}$/;
const COORD_AUTH_VERSION = 1;

let defaultLocalCoordinator: LocalCoordinator | undefined;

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

function buildCoordinatorActionPayload(params: {
  readonly action: CoordinatorActionKind;
  readonly bindingId: string;
  readonly actorRef: Readonly<Ref>;
  readonly sessionId: string;
  readonly processEpoch: number;
  readonly targetRunId: string;
  readonly targetTaskId?: string;
  readonly targetAttemptId?: string;
  readonly requestId?: string;
  readonly artifactHandle?: string;
  readonly nonce: string;
}): string {
  return [
    `baton-coord:${COORD_AUTH_VERSION}`,
    params.action,
    params.bindingId,
    params.actorRef.projectId,
    params.actorRef.runId,
    params.actorRef.taskId,
    params.actorRef.attemptId,
    params.sessionId,
    String(params.processEpoch),
    params.targetRunId,
    params.targetTaskId ?? '',
    params.targetAttemptId ?? '',
    params.requestId ?? '',
    params.artifactHandle ?? '',
    params.nonce,
  ].join(':');
}

export async function signCoordinatorAction(
  input: SignCoordinatorActionInput,
): Promise<CoordinatorActionProof> {
  if (
    !isValidRef(input.actorRef) ||
    !isValidId(input.bindingId) ||
    !isValidId(input.sessionId) ||
    !Number.isSafeInteger(input.processEpoch) ||
    input.processEpoch <= 0 ||
    !isValidId(input.targetRunId) ||
    !isValidId(input.nonce)
  ) {
    throw new CoordinatorError('invalid-request');
  }
  const key = await readPrivateFile(input.keyFilePath);
  try {
    const payload = buildCoordinatorActionPayload(input);
    const proof = createHmac('sha256', key).update(payload).digest('hex');
    return Object.freeze({
      actorRef: Object.freeze({ ...input.actorRef }),
      bindingId: input.bindingId,
      sessionId: input.sessionId,
      processEpoch: input.processEpoch,
      nonce: input.nonce,
      proof,
    });
  } finally {
    key.fill(0);
  }
}

export class LocalCoordinator {
  readonly handoff: ArtifactRegistry;
  readonly #ownsHandoff: boolean;
  readonly #scheduler: Scheduler;
  readonly #store?: RunStore;
  readonly #executor: LocalExecutor;
  readonly #statusChannel: StatusChannel;
  readonly #maxConcurrency?: number;
  readonly #autoDispatchReady: boolean;
  readonly #now: () => number;
  readonly #plans = new Map<string, RunPlan>();
  readonly #startRequests = new Map<string, StartRequestRecord>();
  readonly #runLocks = new Map<string, Promise<unknown>>();
  readonly #pendingActions = new Map<string, RequiredAction | undefined>();
  readonly #usedNonces = new Set<string>();
  readonly #inFlightEvents = new Set<Promise<void>>();
  readonly #detachChannel: () => void;
  readonly #detachArtifactProvider: () => void;
  readonly #detachService?: () => void;
  readonly #registeredAsDefault: boolean;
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
    this.#maxConcurrency = options.maxConcurrency;
    this.#autoDispatchReady = options.autoDispatchReady ?? true;
    this.#now = options.now ?? (() => Date.now());
    this.#ownsHandoff = options.handoff === undefined;
    this.handoff =
      options.handoff ??
      new ArtifactRegistry({
        workspaceRoots: options.workspaceRoots,
        registerDefaultLookup: options.registerAsDefault === true,
        persistHome: options.home,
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
    const priorReq = this.#startRequests.get(requestId);
    if (priorReq) {
      if (priorReq.runId !== plan.runId || priorReq.fingerprint !== planFp) {
        throw new CoordinatorError('request-conflict');
      }
      return this.#withRunLock(plan.runId, () => this.#scheduler.getRunView(plan.runId));
    }

    return this.#withRunLock(plan.runId, async () => {
      const recheck = this.#startRequests.get(requestId);
      if (recheck) {
        if (recheck.runId !== plan.runId || recheck.fingerprint !== planFp) {
          throw new CoordinatorError('request-conflict');
        }
        return this.#scheduler.getRunView(plan.runId);
      }

      try {
        await this.#scheduler.registerRun(plan);
      } catch (error) {
        mapScheduleError(error);
      }
      this.#plans.set(plan.runId, plan);
      this.#startRequests.set(requestId, { runId: plan.runId, fingerprint: planFp });

      if (this.#autoDispatchReady) {
        return this.#advanceLocked(plan.runId, false);
      }
      // 显式协调模式：仅自动启动无前置依赖的初始协调/入口单元，下游由已认证协调会话显式分配。
      return this.#advanceLocked(plan.runId, true);
    });
  }

  async delegateTask(request: DelegationRequest): Promise<RunView> {
    this.#assertOpen();
    if (!isValidId(request.runId) || !isValidId(request.taskId) || !isValidId(request.requestId)) {
      throw new CoordinatorError('invalid-request');
    }
    if (request.expectedBackend !== undefined && request.expectedBackend !== this.#executor.backend) {
      throw new CoordinatorError('delegation-not-allowed');
    }

    await this.#verifyControlAction({
      action: 'delegate',
      auth: request.auth,
      targetRunId: request.runId,
      targetTaskId: request.taskId,
      requestId: request.requestId,
      requireCoordinate: true,
    });

    return this.#withRunLock(request.runId, async () => {
      const view = await this.#getLocalRunView(request.runId);
      const taskView = ownTask(view, request.taskId);
      if (!taskView) {
        throw new CoordinatorError('delegation-not-allowed');
      }

      const planUnit = await this.#resolvePlanUnit(request.runId, request.taskId);
      if (request.expectedRoleId !== undefined && request.expectedRoleId !== taskView.roleId) {
        throw new CoordinatorError('delegation-not-allowed');
      }
      if (planUnit) {
        if (request.expectedCli !== undefined && request.expectedCli !== planUnit.cli) {
          throw new CoordinatorError('delegation-not-allowed');
        }
        if (
          request.requestedPermissions !== undefined &&
          request.requestedPermissions.some(perm => !planUnit.permissions.includes(perm))
        ) {
          throw new CoordinatorError('delegation-not-allowed');
        }
      } else if (request.expectedCli !== undefined || request.requestedPermissions !== undefined) {
        // 无法从不可变 RunPlan 核实 CLI 或权限时保守拒绝，绝不静默放行。
        throw new CoordinatorError('delegation-not-allowed');
      }

      if (request.artifactHandles !== undefined) {
        if (!planUnit) {
          throw new CoordinatorError('delegation-not-allowed');
        }
        for (const handle of request.artifactHandles) {
          const ok = this.handoff.isArtifactAuthorizedForUnit({
            projectId: view.project.projectId,
            runId: request.runId,
            taskId: request.taskId,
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
        const existingClaim = await this.#scheduler.getCurrentClaim(request.runId, request.taskId);
        if (!existingClaim || existingClaim.requestId !== request.requestId) {
          throw new CoordinatorError('concurrency-limit-reached');
        }
      }

      await this.#claimAndLaunchLocked(request.runId, request.taskId, request.requestId);
      return this.#scheduler.getRunView(request.runId);
    });
  }

  async approveManualStage(request: ManualApprovalRequest): Promise<RunView> {
    this.#assertOpen();
    if (!isValidId(request.runId) || !isValidId(request.taskId)) {
      throw new CoordinatorError('invalid-request');
    }

    await this.#verifyControlAction({
      action: 'approve-manual',
      auth: request.auth,
      targetRunId: request.runId,
      targetTaskId: request.taskId,
      requireCoordinate: true,
    });

    return this.#withRunLock(request.runId, async () => {
      const view = await this.#getLocalRunView(request.runId);
      const task = ownTask(view, request.taskId);
      if (!task) {
        throw new CoordinatorError('task-not-found');
      }
      if (task.currentAttemptState === 'waiting-user') {
        throw new CoordinatorError('waiting-user-blocked');
      }
      try {
        await this.#scheduler.approveManual(request.runId, request.taskId);
      } catch (error) {
        mapScheduleError(error);
      }
      if (this.#autoDispatchReady) {
        return this.#advanceLocked(request.runId, false);
      }
      return this.#scheduler.getRunView(request.runId);
    });
  }

  async registerArtifact(request: RegisterArtifactRequest): Promise<AuthorizedArtifactRecord> {
    this.#assertOpen();
    const actorClaim = await this.#verifyControlAction({
      action: 'register-artifact',
      auth: request.auth,
      targetRunId: request.auth.actorRef.runId,
      artifactHandle: request.handle,
      requireCoordinate: false,
    });
    this.handoff.authorizeAttempt(actorClaim);
    const record = this.handoff.registerArtifact({
      producerRef: actorClaim.ref,
      handle: request.handle,
      relativePath: request.relativePath,
      allowedConsumerTaskIds: request.allowedConsumerTaskIds,
    });
    await this.handoff.persist();
    return record;
  }

  resolveArtifact(ref: Ref, handle: string): AuthorizedLocation {
    this.#assertOpen();
    return this.handoff.resolveArtifact(ref, handle);
  }

  async cancelTask(request: CoordinatorCancelRequest): Promise<ReconcileResult> {
    this.#assertOpen();
    if (!isValidRef(request.ref)) {
      throw new CoordinatorError('invalid-request');
    }

    const actorClaim = await this.#verifyControlAction({
      action: 'cancel',
      auth: request.auth,
      targetRunId: request.ref.runId,
      targetTaskId: request.ref.taskId,
      targetAttemptId: request.ref.attemptId,
      requireCoordinate: true,
    });

    return this.#withRunLock(request.ref.runId, async () => {
      const view = await this.#getLocalRunView(request.ref.runId);
      const task = ownTask(view, request.ref.taskId);
      if (!task) {
        throw new CoordinatorError('task-not-found');
      }
      const currentClaim = await this.#scheduler.getCurrentClaim(request.ref.runId, request.ref.taskId);
      if (!currentClaim || currentClaim.ref.attemptId !== request.ref.attemptId) {
        throw new CoordinatorError('identity-mismatch');
      }

      const stopObservation = await this.#executor.cancel(request.ref);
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
        this.handoff.revokeAttempt(currentClaim.ref);
      }
      return result;
    });
  }

  async retryTask(request: CoordinatorRetryRequest): Promise<RunView> {
    this.#assertOpen();
    if (!isValidRef(request.ref) || !isValidId(request.requestId)) {
      throw new CoordinatorError('invalid-request');
    }

    const actorClaim = await this.#verifyControlAction({
      action: 'retry',
      auth: request.auth,
      targetRunId: request.ref.runId,
      targetTaskId: request.ref.taskId,
      targetAttemptId: request.ref.attemptId,
      requestId: request.requestId,
      requireCoordinate: true,
    });

    return this.#withRunLock(request.ref.runId, async () => {
      const view = await this.#getLocalRunView(request.ref.runId);
      const task = ownTask(view, request.ref.taskId);
      if (!task) {
        throw new CoordinatorError('task-not-found');
      }
      const currentClaim = await this.#scheduler.getCurrentClaim(request.ref.runId, request.ref.taskId);
      if (!currentClaim || currentClaim.ref.attemptId !== request.ref.attemptId) {
        throw new CoordinatorError('identity-mismatch');
      }

      const activeCount = this.#countActiveUnits(view);
      if (this.#maxConcurrency !== undefined && activeCount >= this.#maxConcurrency) {
        throw new CoordinatorError('concurrency-limit-reached');
      }

      let newClaim: Claim;
      try {
        newClaim = await this.#scheduler.retry({
          projectId: currentClaim.ref.projectId,
          runId: currentClaim.ref.runId,
          taskId: currentClaim.ref.taskId,
          previousAttemptId: currentClaim.ref.attemptId,
          requestId: request.requestId,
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
      return this.#scheduler.getRunView(request.ref.runId);
    });
  }

  async reattachRun(runId: string, options?: { readonly advanceReady?: boolean }): Promise<RunView> {
    this.#assertOpen();
    if (!isValidId(runId)) {
      throw new CoordinatorError('invalid-request');
    }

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
        this.handoff.authorizeAttempt(claim);
        if (task.state === 'running') {
          const obs = await this.#executor.observe(claim.ref);
          await this.#scheduler.reconcile(obs);
        }
      }

      if (options?.advanceReady === true) {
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
    return this.#withRunLock(runId, () => this.#advanceLocked(runId, false));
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
      if (rootOnly && plan) {
        const unit = plan.units.find(u => u.unitId === unitId);
        if (!unit || unit.dependsOn.length > 0) continue;
      }
      const reqId = autoDispatchRequestId(runId, unitId);
      try {
        await this.#claimAndLaunchLocked(runId, unitId, reqId);
        activeCount++;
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

    this.handoff.authorizeAttempt(claim);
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
    this.handoff.revokeAttempt(claim.ref);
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

  async #verifyControlAction(params: {
    readonly action: CoordinatorActionKind;
    readonly auth: CoordinatorActionProof;
    readonly targetRunId: string;
    readonly targetTaskId?: string;
    readonly targetAttemptId?: string;
    readonly requestId?: string;
    readonly artifactHandle?: string;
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
      !isValidId(auth.nonce) ||
      typeof auth.proof !== 'string' ||
      !PROOF_HEX_PATTERN.test(auth.proof)
    ) {
      throw new CoordinatorError('session-not-authenticated');
    }

    if (auth.actorRef.runId !== params.targetRunId) {
      throw new CoordinatorError('identity-mismatch');
    }

    const payload = buildCoordinatorActionPayload({
      action: params.action,
      bindingId: auth.bindingId,
      actorRef: auth.actorRef,
      sessionId: auth.sessionId,
      processEpoch: auth.processEpoch,
      targetRunId: params.targetRunId,
      targetTaskId: params.targetTaskId,
      targetAttemptId: params.targetAttemptId,
      requestId: params.requestId,
      artifactHandle: params.artifactHandle,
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

    if (params.requireCoordinate && !actorClaim.permissions.includes('coordinate')) {
      throw new CoordinatorError('permission-denied');
    }

    const nonceKey = `${auth.bindingId}\u0000${params.action}\u0000${auth.nonce}`;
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

    if (result.decision.releaseLease && this.#autoDispatchReady) {
      await this.#advanceLocked(ref.runId, false);
    }
  }
}

export function createLocalCoordinator(options: LocalCoordinatorOptions): LocalCoordinator {
  return new LocalCoordinator(options);
}

export async function startRun(
  plan: RunPlan,
  requestId: string,
  coordinator?: LocalCoordinator,
): Promise<RunView> {
  const target = coordinator ?? defaultLocalCoordinator;
  if (!target) {
    throw new CoordinatorError('coordinator-not-configured');
  }
  return target.startRun(plan, requestId);
}
