import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { parseFrame, type StatusFrame } from '../contracts.js';
import { promoteReadyTasks } from './graph.js';
import { parseObservation, reconcile as decideReconcile } from './recovery.js';
import {
  acceptResult,
  ACTIVE_OCCUPYING_FRAME_STATES,
  TERMINAL_FRAME_STATES,
} from './reports.js';
import {
  persistedRunPlanSchema,
  type RunStore,
  type RunStoreTransactionContext,
} from './run-store.js';
import {
  BACKENDS,
  PERMISSIONS,
  RUN_SNAPSHOT_VERSION,
  ScheduleError,
  type CancelRequest,
  type Claim,
  type Decision,
  type DecisionReasonCode,
  type ExecutionInstance,
  type Observation,
  type PersistedAttempt,
  type PersistedRunSnapshot,
  type PersistedTaskState,
  type ReconcileResult,
  type RetryRequest,
  type RunPlan,
  type RunTaskView,
  type RunView,
  type ScheduleErrorCode,
  type SchedulerOptions,
  type UnitScheduleState,
} from './types.js';

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const idSchema = z.string().regex(ID_PATTERN);
const positiveCounter = z.number().int().safe().positive();

const cancelRequestSchema = z.strictObject({
  ref: z.strictObject({
    projectId: idSchema,
    runId: idSchema,
    taskId: idSchema,
    attemptId: idSchema,
  }),
  backend: z.enum(BACKENDS),
  roleId: idSchema,
  phase: idSchema,
  ownerEpoch: positiveCounter,
  actorPermissions: z.array(z.enum(PERMISSIONS)),
  observation: z.unknown().optional(),
});

const retryRequestSchema = z.strictObject({
  projectId: idSchema,
  runId: idSchema,
  taskId: idSchema,
  previousAttemptId: idSchema,
  requestId: idSchema,
  backend: z.enum(BACKENDS),
  roleId: idSchema,
  phase: idSchema,
  actorPermissions: z.array(z.enum(PERMISSIONS)),
});

function mapRejectReasonToErrorCode(reasonCode: DecisionReasonCode): ScheduleErrorCode {
  switch (reasonCode) {
    case 'identity-mismatch':
      return 'identity-mismatch';
    case 'permission-denied':
      return 'permission-denied';
    case 'attempt-mismatch':
      return 'attempt-mismatch';
    case 'epoch-mismatch':
      return 'epoch-mismatch';
    case 'instance-mismatch':
      return 'instance-mismatch';
    case 'process-epoch-mismatch':
      return 'process-epoch-mismatch';
    case 'invalid-frame-state':
      return 'invalid-frame-state';
    case 'attempt-already-settled':
      return 'attempt-already-settled';
    case 'conflicting-sequence':
      return 'conflicting-sequence';
    default:
      return 'invalid-claim-request';
  }
}

function collectRetiredInstances(
  run: PersistedRunSnapshot,
  taskId: string,
  excludeAttemptId: string,
): ExecutionInstance[] {
  const retired: ExecutionInstance[] = [];
  for (const [attemptId, attempt] of Object.entries(run.attempts)) {
    if (
      attemptId !== excludeAttemptId &&
      attempt.ref.taskId === taskId &&
      TERMINAL_FRAME_STATES.has(attempt.state) &&
      attempt.executionInstanceId !== undefined &&
      attempt.processEpoch !== undefined
    ) {
      retired.push({
        instanceId: attempt.executionInstanceId,
        processEpoch: attempt.processEpoch,
      });
    }
  }
  return retired;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function ownGet<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function hasActiveAttempt(run: PersistedRunSnapshot, taskId: string): boolean {
  const taskRecord = ownGet(run.tasks, taskId);
  if (taskRecord?.currentAttemptId !== undefined) {
    const current = ownGet(run.attempts, taskRecord.currentAttemptId);
    if (current && current.ref.taskId === taskId && ACTIVE_OCCUPYING_FRAME_STATES.has(current.state)) {
      return true;
    }
  }
  for (const attempt of Object.values(run.attempts)) {
    if (attempt.ref.taskId === taskId && ACTIVE_OCCUPYING_FRAME_STATES.has(attempt.state)) {
      return true;
    }
  }
  return false;
}

function collectActiveWriteWorkspaces(
  runs: ReadonlyMap<string, PersistedRunSnapshot>,
  exclude?: { runId: string; taskId?: string },
): Set<string> {
  const occupied = new Set<string>();
  for (const run of runs.values()) {
    if (exclude && exclude.taskId === undefined && run.runId === exclude.runId) {
      continue;
    }
    for (const unit of run.plan.units) {
      if (exclude && run.runId === exclude.runId && unit.unitId === exclude.taskId) {
        continue;
      }
      if (
        unit.writeScopes.length > 0 &&
        (ownGet(run.tasks, unit.unitId)?.state === 'running' || hasActiveAttempt(run, unit.unitId))
      ) {
        occupied.add(unit.workspaceKey);
      }
    }
  }
  return occupied;
}

function extractUnitStates(run: PersistedRunSnapshot): Record<string, UnitScheduleState> {
  const states: Record<string, UnitScheduleState> = Object.create(null);
  for (const unit of run.plan.units) {
    states[unit.unitId] = hasActiveAttempt(run, unit.unitId)
      ? 'running'
      : (ownGet(run.tasks, unit.unitId)?.state ?? 'pending');
  }
  return states;
}

function buildClaimFromAttempt(
  run: PersistedRunSnapshot,
  attempt: PersistedAttempt,
  fresh: boolean,
): Claim {
  const retiredInstances = collectRetiredInstances(run, attempt.ref.taskId, attempt.ref.attemptId);
  return deepFreeze({
    ref: { ...attempt.ref },
    backend: attempt.backend,
    versions: { ...run.plan.versions },
    roleId: attempt.roleId,
    roleInstanceId: attempt.roleInstanceId,
    contextId: attempt.contextId,
    phase: attempt.phase,
    cli: attempt.cli,
    modelGroup: attempt.modelGroup,
    permissions: [...attempt.permissions],
    rootSafe: attempt.rootSafe,
    workspaceBindingId: attempt.workspaceBindingId,
    workspaceKey: attempt.workspaceKey,
    readScopes: [...attempt.readScopes],
    writeScopes: [...attempt.writeScopes],
    ownerEpoch: attempt.ownerEpoch,
    requestId: attempt.requestId,
    claimedAt: attempt.claimedAt,
    fresh,
    attemptState: attempt.state,
    lastSeq: attempt.lastSeq,
    ...(attempt.executionInstanceId !== undefined
      ? { executionInstanceId: attempt.executionInstanceId }
      : {}),
    ...(attempt.processEpoch !== undefined ? { processEpoch: attempt.processEpoch } : {}),
    ...(attempt.retriedFromAttemptId !== undefined
      ? { retriedFromAttemptId: attempt.retriedFromAttemptId }
      : {}),
    ...(retiredInstances.length > 0 ? { retiredInstances } : {}),
  });
}

function buildRunView(
  run: PersistedRunSnapshot,
  allRuns: ReadonlyMap<string, PersistedRunSnapshot>,
): RunView {
  const externalActiveWrites = collectActiveWriteWorkspaces(allRuns, { runId: run.runId });
  const manualApprovals = new Set<string>(run.manualApprovals);
  const promoted = promoteReadyTasks(run.plan, extractUnitStates(run), {
    manualApprovals,
    activeWriteWorkspaces: externalActiveWrites,
  });

  const tasks: Record<string, RunTaskView> = {};
  const ownActiveWrites = new Set<string>();

  for (const unit of run.plan.units) {
    const effectiveState = ownGet(promoted.states, unit.unitId) ?? 'pending';
    const persistedTask = ownGet(run.tasks, unit.unitId);
    const currentAttemptId = persistedTask?.currentAttemptId;
    const attempt = currentAttemptId !== undefined ? ownGet(run.attempts, currentAttemptId) : undefined;

    if (unit.writeScopes.length > 0 && effectiveState === 'running') {
      ownActiveWrites.add(unit.workspaceKey);
    }

    const taskView: RunTaskView = {
      unitId: unit.unitId,
      stepId: unit.stepId,
      phase: unit.phase,
      roleId: unit.roleId,
      roleInstanceId: unit.roleInstanceId,
      contextId: unit.contextId,
      entry: unit.entry,
      state: effectiveState,
      ready: effectiveState === 'ready',
      waitingManual: effectiveState === 'waiting-manual',
      ...(currentAttemptId !== undefined ? { currentAttemptId } : {}),
      ...(attempt !== undefined ? { currentAttemptState: attempt.state } : {}),
      ...(attempt !== undefined ? { ownerEpoch: attempt.ownerEpoch } : {}),
      ...(attempt !== undefined ? { lastSeq: attempt.lastSeq } : {}),
      ...(attempt?.lastSource !== undefined ? { lastSource: attempt.lastSource } : {}),
      ...(attempt?.lastObservedAt !== undefined ? { lastObservedAt: attempt.lastObservedAt } : {}),
      ...(attempt?.reasonCode !== undefined ? { reasonCode: attempt.reasonCode } : {}),
      ...(attempt?.configuredModelRef !== undefined
        ? { configuredModelRef: attempt.configuredModelRef }
        : {}),
      ...(attempt?.actualModelRef !== undefined ? { actualModelRef: attempt.actualModelRef } : {}),
      ...(attempt?.jumpRef !== undefined ? { jumpRef: attempt.jumpRef } : {}),
      ...(attempt?.executionInstanceId !== undefined
        ? { executionInstanceId: attempt.executionInstanceId }
        : {}),
      ...(attempt?.processEpoch !== undefined ? { processEpoch: attempt.processEpoch } : {}),
      ...(attempt?.retriedFromAttemptId !== undefined
        ? { retriedFromAttemptId: attempt.retriedFromAttemptId }
        : {}),
    };
    tasks[unit.unitId] = taskView;
  }

  return deepFreeze({
    runId: run.runId,
    project: { ...run.plan.project },
    backend: run.plan.backend,
    versions: { ...run.plan.versions },
    ownerEpoch: run.ownerEpoch,
    generation: run.generation,
    tasks,
    readyUnitIds: [...promoted.readyUnitIds],
    blockedManualUnitIds: [...promoted.blockedManualUnitIds],
    activeWriteWorkspaces: [...ownActiveWrites].sort(),
    joinTriggers: [...run.joinTriggers],
  });
}

function computeNextJoinTriggers(
  run: PersistedRunSnapshot,
  states: Readonly<Record<string, UnitScheduleState>>,
): string[] {
  const triggers = [...run.joinTriggers];
  const seen = new Set<string>(triggers);
  for (const unit of run.plan.units) {
    if (unit.dependsOn.length < 2 || seen.has(unit.unitId)) {
      continue;
    }
    const allDepsSucceeded = unit.dependsOn.every(depId => ownGet(states, depId) === 'succeeded');
    if (allDepsSucceeded) {
      seen.add(unit.unitId);
      triggers.push(unit.unitId);
    }
  }
  return triggers;
}

function commitAttemptUpdate(
  tx: RunStoreTransactionContext,
  run: PersistedRunSnapshot,
  taskId: string,
  updatedAttempt: PersistedAttempt,
  releaseLease: boolean,
): RunView {
  const nextUnitScheduleState: UnitScheduleState = releaseLease
    ? (updatedAttempt.state as 'succeeded' | 'failed' | 'cancelled')
    : 'running';

  const baseStates: Record<string, UnitScheduleState> = Object.assign(
    Object.create(null),
    extractUnitStates(run),
    { [taskId]: nextUnitScheduleState },
  );
  const manualApprovals = new Set<string>(run.manualApprovals);
  const externalActiveWrites = collectActiveWriteWorkspaces(tx.runs, { runId: run.runId });
  const promoted = promoteReadyTasks(run.plan, baseStates, {
    manualApprovals,
    activeWriteWorkspaces: externalActiveWrites,
  });

  const nextTasks: Record<string, PersistedTaskState> = {};
  for (const item of run.plan.units) {
    const prev = ownGet(run.tasks, item.unitId);
    nextTasks[item.unitId] = {
      state: ownGet(promoted.states, item.unitId) ?? 'pending',
      ...(prev?.currentAttemptId !== undefined
        ? { currentAttemptId: prev.currentAttemptId }
        : {}),
    };
  }

  const nextJoinTriggers = computeNextJoinTriggers(run, promoted.states);

  tx.putRun({
    ...run,
    tasks: nextTasks,
    attempts: {
      ...run.attempts,
      [updatedAttempt.ref.attemptId]: updatedAttempt,
    },
    joinTriggers: nextJoinTriggers,
  });
  return buildRunView(tx.runs.get(run.runId)!, tx.runs);
}

export class Scheduler {
  readonly #store: RunStore;
  readonly #ownerEpoch: number;
  readonly #now: () => number;

  constructor(store: RunStore, options?: SchedulerOptions) {
    const ownerEpoch = options?.ownerEpoch ?? 1;
    if (!Number.isSafeInteger(ownerEpoch) || ownerEpoch <= 0) {
      throw new ScheduleError('invalid-claim-request');
    }
    this.#store = store;
    this.#ownerEpoch = ownerEpoch;
    this.#now = options?.now ?? (() => Date.now());
  }

  async registerRun(plan: RunPlan): Promise<RunView> {
    const parsedPlan = persistedRunPlanSchema.safeParse(plan);
    if (!parsedPlan.success) {
      throw new ScheduleError('invalid-run-plan');
    }
    const validPlan = parsedPlan.data;

    return this.#store.transact(tx => {
      if (tx.runs.has(validPlan.runId)) {
        throw new ScheduleError('run-already-exists');
      }

      const externalActiveWrites = collectActiveWriteWorkspaces(tx.runs, { runId: validPlan.runId });
      const promoted = promoteReadyTasks(validPlan, {}, {
        activeWriteWorkspaces: externalActiveWrites,
      });

      const tasks: Record<string, PersistedTaskState> = {};
      for (const unit of validPlan.units) {
        tasks[unit.unitId] = { state: promoted.states[unit.unitId] ?? 'pending' };
      }

      const initialSnapshot: PersistedRunSnapshot = {
        version: RUN_SNAPSHOT_VERSION,
        generation: 1,
        ownerEpoch: this.#ownerEpoch,
        runId: validPlan.runId,
        plan: validPlan,
        tasks,
        attempts: {},
        requests: {},
        joinTriggers: [],
        manualApprovals: [],
      };
      tx.putRun(initialSnapshot);
      return buildRunView(tx.runs.get(validPlan.runId)!, tx.runs);
    });
  }

  async approveManual(runId: string, taskId: string): Promise<RunView> {
    if (!ID_PATTERN.test(runId) || !ID_PATTERN.test(taskId)) {
      throw new ScheduleError('invalid-claim-request');
    }

    return this.#store.transact(tx => {
      tx.assertFresh(runId);
      const run = tx.runs.get(runId);
      if (!run) throw new ScheduleError('run-not-found');
      const unit = run.plan.units.find(item => item.unitId === taskId);
      if (!unit) throw new ScheduleError('task-not-found');
      if (unit.entry !== 'manual') throw new ScheduleError('invalid-claim-request');

      if (run.manualApprovals.includes(taskId)) {
        return buildRunView(run, tx.runs);
      }

      const manualApprovals = [...run.manualApprovals, taskId];
      const externalActiveWrites = collectActiveWriteWorkspaces(tx.runs, { runId });
      const promoted = promoteReadyTasks(run.plan, extractUnitStates(run), {
        manualApprovals: new Set(manualApprovals),
        activeWriteWorkspaces: externalActiveWrites,
      });

      const nextTasks: Record<string, PersistedTaskState> = {};
      for (const item of run.plan.units) {
        const prev = ownGet(run.tasks, item.unitId);
        nextTasks[item.unitId] = {
          state: ownGet(promoted.states, item.unitId) ?? 'pending',
          ...(prev?.currentAttemptId !== undefined
            ? { currentAttemptId: prev.currentAttemptId }
            : {}),
        };
      }

      tx.putRun({
        ...run,
        tasks: nextTasks,
        manualApprovals,
      });
      return buildRunView(tx.runs.get(runId)!, tx.runs);
    });
  }

  async getRunView(runId: string): Promise<RunView> {
    if (!ID_PATTERN.test(runId)) {
      throw new ScheduleError('invalid-claim-request');
    }
    const allRunsList = await this.#store.listRuns();
    const allRuns = new Map<string, PersistedRunSnapshot>(
      allRunsList.map(snapshot => [snapshot.runId, snapshot]),
    );
    const run = allRuns.get(runId);
    if (!run) {
      throw new ScheduleError('run-not-found');
    }
    return buildRunView(run, allRuns);
  }

  async claim(runId: string, taskId: string, requestId: string): Promise<Claim> {
    if (!ID_PATTERN.test(runId) || !ID_PATTERN.test(taskId) || !ID_PATTERN.test(requestId)) {
      throw new ScheduleError('invalid-claim-request');
    }

    return this.#store.transact(tx => {
      // 1. 跨所有运行检查自有请求去重表：同请求同目标幂等复用且不交出第二次派发权，跨目标拒绝。
      for (const existingRun of tx.runs.values()) {
        const binding = ownGet(existingRun.requests, requestId);
        if (!binding) continue;
        if (existingRun.runId !== runId || binding.taskId !== taskId) {
          throw new ScheduleError('request-conflict');
        }
        const existingAttempt = ownGet(existingRun.attempts, binding.attemptId);
        if (!existingAttempt) {
          throw new ScheduleError('invalid-run-snapshot');
        }
        return buildClaimFromAttempt(existingRun, existingAttempt, false);
      }

      // 保护过期实例不基于陈旧观测写同一运行。
      tx.assertFresh(runId);

      const run = tx.runs.get(runId);
      if (!run) throw new ScheduleError('run-not-found');

      const unit = run.plan.units.find(item => item.unitId === taskId);
      if (!unit) throw new ScheduleError('task-not-found');

      const currentTaskState = ownGet(run.tasks, taskId)?.state ?? 'pending';
      if (currentTaskState === 'running' || hasActiveAttempt(run, taskId)) {
        throw new ScheduleError('task-already-claimed');
      }
      if (
        currentTaskState === 'succeeded' ||
        currentTaskState === 'failed' ||
        currentTaskState === 'cancelled'
      ) {
        throw new ScheduleError('task-not-ready');
      }

      // 2. 在单一持锁事务内实时核验必经前置、人工入口与跨运行活跃写租约（不轻信旧 ready 标记）。
      const unitStates = extractUnitStates(run);
      const manualApprovals = new Set<string>(run.manualApprovals);

      const withoutExternalWrites = promoteReadyTasks(run.plan, unitStates, { manualApprovals });
      const localState = ownGet(withoutExternalWrites.states, taskId);
      if (localState === 'waiting-manual') {
        throw new ScheduleError('manual-gate-blocked');
      }
      if (localState !== 'ready') {
        if (unit.writeScopes.length > 0) {
          const allDepsDone = unit.dependsOn.every(depId => ownGet(unitStates, depId) === 'succeeded');
          if (allDepsDone) {
            throw new ScheduleError('workspace-write-conflict');
          }
        }
        throw new ScheduleError('task-not-ready');
      }

      const externalActiveWrites = collectActiveWriteWorkspaces(tx.runs, { runId });
      const withAllWriteLeases = promoteReadyTasks(run.plan, unitStates, {
        manualApprovals,
        activeWriteWorkspaces: externalActiveWrites,
      });
      if (ownGet(withAllWriteLeases.states, taskId) !== 'ready') {
        throw new ScheduleError('workspace-write-conflict');
      }

      // 3. 构造新尝试并先经 RunStore 原子落盘，落盘成功后才返回 fresh=true 的派发权。
      const attemptId = `att-${randomUUID()}`;
      const claimedAt = this.#now();
      if (!Number.isSafeInteger(claimedAt) || claimedAt < 0) {
        throw new ScheduleError('invalid-claim-request');
      }
      const activeEpoch = Math.max(run.ownerEpoch, this.#ownerEpoch);

      const attempt: PersistedAttempt = {
        ref: {
          projectId: run.plan.project.projectId,
          runId: run.runId,
          taskId: unit.unitId,
          attemptId,
        },
        backend: run.plan.backend,
        roleId: unit.roleId,
        roleInstanceId: unit.roleInstanceId,
        contextId: unit.contextId,
        phase: unit.phase,
        cli: unit.cli,
        modelGroup: unit.modelGroup,
        permissions: [...unit.permissions],
        rootSafe: unit.rootSafe,
        workspaceBindingId: unit.workspaceBindingId,
        workspaceKey: unit.workspaceKey,
        readScopes: [...unit.readScopes],
        writeScopes: [...unit.writeScopes],
        ownerEpoch: activeEpoch,
        requestId,
        claimedAt,
        state: 'starting',
        lastSeq: 0,
      };

      const updatedStates: Record<string, UnitScheduleState> = Object.assign(
        Object.create(null),
        unitStates,
        { [taskId]: 'running' },
      );
      const promotedAfterClaim = promoteReadyTasks(run.plan, updatedStates, {
        manualApprovals,
        activeWriteWorkspaces: externalActiveWrites,
      });

      const nextTasks: Record<string, PersistedTaskState> = {};
      for (const item of run.plan.units) {
        if (item.unitId === taskId) {
          nextTasks[item.unitId] = { state: 'running', currentAttemptId: attemptId };
        } else {
          const prev = ownGet(run.tasks, item.unitId);
          nextTasks[item.unitId] = {
            state: ownGet(promotedAfterClaim.states, item.unitId) ?? 'pending',
            ...(prev?.currentAttemptId !== undefined
              ? { currentAttemptId: prev.currentAttemptId }
              : {}),
          };
        }
      }

      const nextSnapshot: PersistedRunSnapshot = {
        ...run,
        ownerEpoch: activeEpoch,
        tasks: nextTasks,
        attempts: {
          ...run.attempts,
          [attemptId]: attempt,
        },
        requests: {
          ...run.requests,
          [requestId]: { taskId, attemptId },
        },
      };

      tx.putRun(nextSnapshot);
      return buildClaimFromAttempt(tx.runs.get(runId)!, attempt, true);
    });
  }

  async settle(rawFrame: StatusFrame): Promise<RunView> {
    // 严格通过任务 1 契约校验帧结构，拒收任何正文、未知字段或非法数值。
    const frame = parseFrame(rawFrame);
    const { projectId, runId, taskId, attemptId } = frame.ref;

    return this.#store.transact(tx => {
      tx.assertFresh(runId);
      const run = tx.runs.get(runId);
      if (!run) throw new ScheduleError('run-not-found');

      const unit = run.plan.units.find(item => item.unitId === taskId);
      if (!unit) throw new ScheduleError('task-not-found');

      if (
        projectId !== run.plan.project.projectId ||
        frame.source !== run.plan.backend ||
        frame.roleId !== unit.roleId ||
        frame.phase !== unit.phase
      ) {
        throw new ScheduleError('identity-mismatch');
      }

      const attempt = ownGet(run.attempts, attemptId);
      if (!attempt || attempt.ref.taskId !== taskId) {
        throw new ScheduleError('attempt-mismatch');
      }

      const taskRecord = ownGet(run.tasks, taskId);
      if (!taskRecord || taskRecord.currentAttemptId !== attemptId) {
        throw new ScheduleError('stale-attempt');
      }

      const currentClaim = buildClaimFromAttempt(run, attempt, false);
      const decision = acceptResult(currentClaim, frame);

      if (decision.kind === 'reject') {
        throw new ScheduleError(mapRejectReasonToErrorCode(decision.reasonCode));
      }
      if (decision.kind === 'ignore') {
        return buildRunView(run, tx.runs);
      }

      const nextState = decision.nextState ?? attempt.state;
      const nextSeq = decision.advanceSeq ? frame.seq : attempt.lastSeq;
      const configuredModelRef = frame.configuredModelRef ?? attempt.configuredModelRef;
      const actualModelRef = frame.actualModelRef ?? attempt.actualModelRef;
      const jumpRef = frame.jumpRef ?? attempt.jumpRef;

      // reasonCode 只反映当前最新状态帧，状态恢复时清除旧原因码；unknown 决策绝不推进 lastSeq。
      const updatedAttempt: PersistedAttempt = {
        ref: attempt.ref,
        backend: attempt.backend,
        roleId: attempt.roleId,
        roleInstanceId: attempt.roleInstanceId,
        contextId: attempt.contextId,
        phase: attempt.phase,
        cli: attempt.cli,
        modelGroup: attempt.modelGroup,
        permissions: attempt.permissions,
        rootSafe: attempt.rootSafe,
        workspaceBindingId: attempt.workspaceBindingId,
        workspaceKey: attempt.workspaceKey,
        readScopes: attempt.readScopes,
        writeScopes: attempt.writeScopes,
        ownerEpoch: attempt.ownerEpoch,
        requestId: attempt.requestId,
        claimedAt: attempt.claimedAt,
        state: nextState,
        lastSeq: nextSeq,
        lastSource: frame.source,
        lastObservedAt: frame.observedAt,
        ...(frame.reasonCode !== undefined ? { reasonCode: frame.reasonCode } : {}),
        ...(configuredModelRef !== undefined ? { configuredModelRef } : {}),
        ...(actualModelRef !== undefined ? { actualModelRef } : {}),
        ...(jumpRef !== undefined ? { jumpRef } : {}),
        ...(attempt.executionInstanceId !== undefined
          ? { executionInstanceId: attempt.executionInstanceId }
          : {}),
        ...(attempt.processEpoch !== undefined ? { processEpoch: attempt.processEpoch } : {}),
        ...(attempt.retriedFromAttemptId !== undefined
          ? { retriedFromAttemptId: attempt.retriedFromAttemptId }
          : {}),
      };

      return commitAttemptUpdate(tx, run, taskId, updatedAttempt, decision.releaseLease);
    });
  }

  async getCurrentClaim(runId: string, taskId: string): Promise<Claim | undefined> {
    if (!ID_PATTERN.test(runId) || !ID_PATTERN.test(taskId)) {
      throw new ScheduleError('invalid-claim-request');
    }
    const run = await this.#store.readRun(runId);
    if (!run) throw new ScheduleError('run-not-found');
    const unit = run.plan.units.find(item => item.unitId === taskId);
    if (!unit) throw new ScheduleError('task-not-found');
    const attemptId = ownGet(run.tasks, taskId)?.currentAttemptId;
    if (attemptId === undefined) return undefined;
    const attempt = ownGet(run.attempts, attemptId);
    return attempt ? buildClaimFromAttempt(run, attempt, false) : undefined;
  }

  async reconcile(rawObservation: Observation): Promise<ReconcileResult> {
    const observation = parseObservation(rawObservation);
    const { runId, taskId } = observation.ref;

    return this.#store.transact(tx => {
      tx.assertFresh(runId);
      const run = tx.runs.get(runId);
      if (!run) throw new ScheduleError('run-not-found');

      const unit = run.plan.units.find(item => item.unitId === taskId);
      if (!unit) throw new ScheduleError('task-not-found');

      const taskRecord = ownGet(run.tasks, taskId);
      const currentAttempt =
        taskRecord?.currentAttemptId !== undefined
          ? ownGet(run.attempts, taskRecord.currentAttemptId)
          : undefined;
      if (!currentAttempt) {
        const decision: Decision = {
          kind: 'reject',
          reasonCode: 'attempt-mismatch',
          releaseLease: false,
          advanceSeq: false,
        };
        return deepFreeze({ decision, view: buildRunView(run, tx.runs) });
      }

      const currentClaim = buildClaimFromAttempt(run, currentAttempt, false);
      const decision = decideReconcile(currentClaim, observation);

      if (decision.kind === 'reject' || decision.kind === 'ignore') {
        return deepFreeze({ decision, view: buildRunView(run, tx.runs) });
      }

      const nextState = decision.nextState ?? currentAttempt.state;
      const nextSeq = decision.advanceSeq ? observation.seq : currentAttempt.lastSeq;
      const executionInstanceId =
        decision.boundInstance?.instanceId ?? currentAttempt.executionInstanceId;
      const processEpoch =
        decision.boundInstance?.processEpoch ?? currentAttempt.processEpoch;
      const configuredModelRef =
        observation.configuredModelRef ?? currentAttempt.configuredModelRef;
      const actualModelRef = observation.actualModelRef ?? currentAttempt.actualModelRef;
      const jumpRef = observation.jumpRef ?? currentAttempt.jumpRef;

      const updatedAttempt: PersistedAttempt = {
        ref: currentAttempt.ref,
        backend: currentAttempt.backend,
        roleId: currentAttempt.roleId,
        roleInstanceId: currentAttempt.roleInstanceId,
        contextId: currentAttempt.contextId,
        phase: currentAttempt.phase,
        cli: currentAttempt.cli,
        modelGroup: currentAttempt.modelGroup,
        permissions: currentAttempt.permissions,
        rootSafe: currentAttempt.rootSafe,
        workspaceBindingId: currentAttempt.workspaceBindingId,
        workspaceKey: currentAttempt.workspaceKey,
        readScopes: currentAttempt.readScopes,
        writeScopes: currentAttempt.writeScopes,
        ownerEpoch: currentAttempt.ownerEpoch,
        requestId: currentAttempt.requestId,
        claimedAt: currentAttempt.claimedAt,
        state: nextState,
        lastSeq: nextSeq,
        lastSource: observation.source,
        lastObservedAt: observation.observedAt,
        ...(observation.reasonCode !== undefined ? { reasonCode: observation.reasonCode } : {}),
        ...(configuredModelRef !== undefined ? { configuredModelRef } : {}),
        ...(actualModelRef !== undefined ? { actualModelRef } : {}),
        ...(jumpRef !== undefined ? { jumpRef } : {}),
        ...(executionInstanceId !== undefined ? { executionInstanceId } : {}),
        ...(processEpoch !== undefined ? { processEpoch } : {}),
        ...(currentAttempt.retriedFromAttemptId !== undefined
          ? { retriedFromAttemptId: currentAttempt.retriedFromAttemptId }
          : {}),
      };

      const view = commitAttemptUpdate(tx, run, taskId, updatedAttempt, decision.releaseLease);
      return deepFreeze({ decision, view });
    });
  }

  async cancel(rawRequest: CancelRequest): Promise<ReconcileResult> {
    const parsedReq = cancelRequestSchema.safeParse(rawRequest);
    if (!parsedReq.success) {
      throw new ScheduleError('invalid-claim-request');
    }
    const request = parsedReq.data;
    const observation =
      request.observation !== undefined ? parseObservation(request.observation) : undefined;
    const { projectId, runId, taskId, attemptId } = request.ref;

    return this.#store.transact(tx => {
      tx.assertFresh(runId);
      const run = tx.runs.get(runId);
      if (!run) throw new ScheduleError('run-not-found');

      const unit = run.plan.units.find(item => item.unitId === taskId);
      if (!unit) throw new ScheduleError('task-not-found');

      if (
        projectId !== run.plan.project.projectId ||
        request.backend !== run.plan.backend ||
        request.roleId !== unit.roleId ||
        request.phase !== unit.phase
      ) {
        return deepFreeze({
          decision: {
            kind: 'reject',
            reasonCode: 'identity-mismatch',
            releaseLease: false,
            advanceSeq: false,
          },
          view: buildRunView(run, tx.runs),
        });
      }

      if (!request.actorPermissions.includes('coordinate')) {
        return deepFreeze({
          decision: {
            kind: 'reject',
            reasonCode: 'permission-denied',
            releaseLease: false,
            advanceSeq: false,
          },
          view: buildRunView(run, tx.runs),
        });
      }

      const taskRecord = ownGet(run.tasks, taskId);
      const currentAttempt =
        taskRecord?.currentAttemptId !== undefined
          ? ownGet(run.attempts, taskRecord.currentAttemptId)
          : undefined;
      if (!currentAttempt || currentAttempt.ref.attemptId !== attemptId) {
        return deepFreeze({
          decision: {
            kind: 'reject',
            reasonCode: 'attempt-mismatch',
            releaseLease: false,
            advanceSeq: false,
          },
          view: buildRunView(run, tx.runs),
        });
      }

      if (request.ownerEpoch !== currentAttempt.ownerEpoch) {
        return deepFreeze({
          decision: {
            kind: 'reject',
            reasonCode: 'epoch-mismatch',
            releaseLease: false,
            advanceSeq: false,
          },
          view: buildRunView(run, tx.runs),
        });
      }

      if (TERMINAL_FRAME_STATES.has(currentAttempt.state)) {
        if (currentAttempt.state === 'cancelled') {
          return deepFreeze({
            decision: {
              kind: 'ignore',
              reasonCode: 'duplicate-terminal',
              releaseLease: false,
              advanceSeq: false,
            },
            view: buildRunView(run, tx.runs),
          });
        }
        return deepFreeze({
          decision: {
            kind: 'reject',
            reasonCode: 'attempt-already-settled',
            releaseLease: false,
            advanceSeq: false,
          },
          view: buildRunView(run, tx.runs),
        });
      }

      // 缺少停止观测：转为 unknown 且保留写占用、绝不推进 lastSeq。
      if (observation === undefined) {
        const decision: Decision = {
          kind: 'verify',
          reasonCode: 'stop-unproven',
          nextState: 'unknown',
          releaseLease: false,
          advanceSeq: false,
        };
        const updatedAttempt: PersistedAttempt = {
          ...currentAttempt,
          state: 'unknown',
        };
        const view = commitAttemptUpdate(tx, run, taskId, updatedAttempt, false);
        return deepFreeze({ decision, view });
      }

      const currentClaim = buildClaimFromAttempt(run, currentAttempt, false);
      const rawDecision = decideReconcile(currentClaim, observation);

      if (rawDecision.kind === 'reject') {
        return deepFreeze({ decision: rawDecision, view: buildRunView(run, tx.runs) });
      }

      if (
        rawDecision.kind === 'accept' &&
        rawDecision.reasonCode === 'cancelled-confirmed' &&
        rawDecision.nextState === 'cancelled' &&
        rawDecision.releaseLease
      ) {
        const executionInstanceId =
          rawDecision.boundInstance?.instanceId ?? currentAttempt.executionInstanceId;
        const processEpoch =
          rawDecision.boundInstance?.processEpoch ?? currentAttempt.processEpoch;
        const configuredModelRef =
          observation.configuredModelRef ?? currentAttempt.configuredModelRef;
        const actualModelRef = observation.actualModelRef ?? currentAttempt.actualModelRef;
        const jumpRef = observation.jumpRef ?? currentAttempt.jumpRef;

        const updatedAttempt: PersistedAttempt = {
          ref: currentAttempt.ref,
          backend: currentAttempt.backend,
          roleId: currentAttempt.roleId,
          roleInstanceId: currentAttempt.roleInstanceId,
          contextId: currentAttempt.contextId,
          phase: currentAttempt.phase,
          cli: currentAttempt.cli,
          modelGroup: currentAttempt.modelGroup,
          permissions: currentAttempt.permissions,
          rootSafe: currentAttempt.rootSafe,
          workspaceBindingId: currentAttempt.workspaceBindingId,
          workspaceKey: currentAttempt.workspaceKey,
          readScopes: currentAttempt.readScopes,
          writeScopes: currentAttempt.writeScopes,
          ownerEpoch: currentAttempt.ownerEpoch,
          requestId: currentAttempt.requestId,
          claimedAt: currentAttempt.claimedAt,
          state: 'cancelled',
          lastSeq: observation.seq,
          lastSource: observation.source,
          lastObservedAt: observation.observedAt,
          ...(observation.reasonCode !== undefined ? { reasonCode: observation.reasonCode } : {}),
          ...(configuredModelRef !== undefined ? { configuredModelRef } : {}),
          ...(actualModelRef !== undefined ? { actualModelRef } : {}),
          ...(jumpRef !== undefined ? { jumpRef } : {}),
          ...(executionInstanceId !== undefined ? { executionInstanceId } : {}),
          ...(processEpoch !== undefined ? { processEpoch } : {}),
          ...(currentAttempt.retriedFromAttemptId !== undefined
            ? { retriedFromAttemptId: currentAttempt.retriedFromAttemptId }
            : {}),
        };
        const view = commitAttemptUpdate(tx, run, taskId, updatedAttempt, true);
        return deepFreeze({ decision: rawDecision, view });
      }

      // 其他非受确认停止结果一律按 stop-unproven 保守转 unknown、保留写占用且不推进 lastSeq。
      const unprovenDecision: Decision = {
        kind: 'verify',
        reasonCode: 'stop-unproven',
        nextState: 'unknown',
        releaseLease: false,
        advanceSeq: false,
      };
      const updatedAttempt: PersistedAttempt = {
        ref: currentAttempt.ref,
        backend: currentAttempt.backend,
        roleId: currentAttempt.roleId,
        roleInstanceId: currentAttempt.roleInstanceId,
        contextId: currentAttempt.contextId,
        phase: currentAttempt.phase,
        cli: currentAttempt.cli,
        modelGroup: currentAttempt.modelGroup,
        permissions: currentAttempt.permissions,
        rootSafe: currentAttempt.rootSafe,
        workspaceBindingId: currentAttempt.workspaceBindingId,
        workspaceKey: currentAttempt.workspaceKey,
        readScopes: currentAttempt.readScopes,
        writeScopes: currentAttempt.writeScopes,
        ownerEpoch: currentAttempt.ownerEpoch,
        requestId: currentAttempt.requestId,
        claimedAt: currentAttempt.claimedAt,
        state: 'unknown',
        lastSeq: currentAttempt.lastSeq,
        lastSource: observation.source,
        lastObservedAt: observation.observedAt,
        ...(observation.reasonCode !== undefined ? { reasonCode: observation.reasonCode } : {}),
        ...(currentAttempt.configuredModelRef !== undefined
          ? { configuredModelRef: currentAttempt.configuredModelRef }
          : {}),
        ...(currentAttempt.actualModelRef !== undefined
          ? { actualModelRef: currentAttempt.actualModelRef }
          : {}),
        ...(currentAttempt.jumpRef !== undefined ? { jumpRef: currentAttempt.jumpRef } : {}),
        ...(currentAttempt.executionInstanceId !== undefined
          ? { executionInstanceId: currentAttempt.executionInstanceId }
          : {}),
        ...(currentAttempt.processEpoch !== undefined
          ? { processEpoch: currentAttempt.processEpoch }
          : {}),
        ...(currentAttempt.retriedFromAttemptId !== undefined
          ? { retriedFromAttemptId: currentAttempt.retriedFromAttemptId }
          : {}),
      };
      const view = commitAttemptUpdate(tx, run, taskId, updatedAttempt, false);
      return deepFreeze({ decision: unprovenDecision, view });
    });
  }

  async retry(rawRequest: RetryRequest): Promise<Claim> {
    const parsedReq = retryRequestSchema.safeParse(rawRequest);
    if (!parsedReq.success) {
      throw new ScheduleError('invalid-claim-request');
    }
    const request = parsedReq.data;
    const { projectId, runId, taskId, previousAttemptId, requestId } = request;

    return this.#store.transact(tx => {
      const run = tx.runs.get(runId);
      if (!run) throw new ScheduleError('run-not-found');

      const unit = run.plan.units.find(item => item.unitId === taskId);
      if (!unit) throw new ScheduleError('task-not-found');

      // 1. 归属与协调权限校验（先于请求去重复用，避免无权限方凭已知 requestId 读取 Claim）
      if (
        projectId !== run.plan.project.projectId ||
        request.backend !== run.plan.backend ||
        request.roleId !== unit.roleId ||
        request.phase !== unit.phase
      ) {
        throw new ScheduleError('identity-mismatch');
      }
      if (!request.actorPermissions.includes('coordinate')) {
        throw new ScheduleError('permission-denied');
      }

      // 2. 跨运行自有请求去重：严禁重放旧请求，同一次重试并发请求（含多实例）幂等复用（fresh=false）
      for (const existingRun of tx.runs.values()) {
        const binding = ownGet(existingRun.requests, requestId);
        if (!binding) continue;
        if (existingRun.runId !== runId || binding.taskId !== taskId) {
          throw new ScheduleError('request-conflict');
        }
        if (binding.attemptId === previousAttemptId) {
          throw new ScheduleError('request-conflict');
        }
        const existingAttempt = ownGet(existingRun.attempts, binding.attemptId);
        if (!existingAttempt) {
          throw new ScheduleError('invalid-run-snapshot');
        }
        if (existingAttempt.retriedFromAttemptId !== previousAttemptId) {
          throw new ScheduleError('request-conflict');
        }
        return buildClaimFromAttempt(existingRun, existingAttempt, false);
      }

      // 保护过期实例不基于陈旧观测新建重试尝试。
      tx.assertFresh(runId);

      // 3. 原尝试必须已结算为 failed 或 cancelled，且必须是该任务当前尝试（禁止从未知/运行/成功态或历史旧尝试重试）
      const previousAttempt = ownGet(run.attempts, previousAttemptId);
      if (!previousAttempt || previousAttempt.ref.taskId !== taskId) {
        throw new ScheduleError('attempt-mismatch');
      }
      const taskRecord = ownGet(run.tasks, taskId);
      if (!taskRecord || taskRecord.currentAttemptId !== previousAttemptId) {
        throw new ScheduleError('stale-attempt');
      }
      if (
        hasActiveAttempt(run, taskId) ||
        (previousAttempt.state !== 'failed' && previousAttempt.state !== 'cancelled')
      ) {
        throw new ScheduleError('retry-not-allowed');
      }

      // 4. 在同一持久化锁内复核前置依赖、人工门禁与跨运行活跃写互斥，绝不绕过任务 6 边界
      const unitStates = extractUnitStates(run);
      const retryProbeStates: Record<string, UnitScheduleState> = Object.assign(
        Object.create(null),
        unitStates,
        { [taskId]: 'pending' },
      );
      const manualApprovals = new Set<string>(run.manualApprovals);

      const withoutExternalWrites = promoteReadyTasks(run.plan, retryProbeStates, {
        manualApprovals,
      });
      const localState = ownGet(withoutExternalWrites.states, taskId);
      if (localState === 'waiting-manual') {
        throw new ScheduleError('manual-gate-blocked');
      }
      if (localState !== 'ready') {
        if (unit.writeScopes.length > 0) {
          const allDepsDone = unit.dependsOn.every(
            depId => ownGet(retryProbeStates, depId) === 'succeeded',
          );
          if (allDepsDone) {
            throw new ScheduleError('workspace-write-conflict');
          }
        }
        throw new ScheduleError('task-not-ready');
      }

      const externalActiveWrites = collectActiveWriteWorkspaces(tx.runs, { runId });
      const withAllWriteLeases = promoteReadyTasks(run.plan, retryProbeStates, {
        manualApprovals,
        activeWriteWorkspaces: externalActiveWrites,
      });
      if (ownGet(withAllWriteLeases.states, taskId) !== 'ready') {
        throw new ScheduleError('workspace-write-conflict');
      }

      // 5. 分配全新尝试 ID，保留已终结历史尝试，先原子落盘再返回 fresh=true
      let attemptId = `att-${randomUUID()}`;
      while (ownGet(run.attempts, attemptId) !== undefined) {
        attemptId = `att-${randomUUID()}`;
      }
      const claimedAt = this.#now();
      if (!Number.isSafeInteger(claimedAt) || claimedAt < 0) {
        throw new ScheduleError('invalid-claim-request');
      }
      const activeEpoch = Math.max(run.ownerEpoch, this.#ownerEpoch);

      const newAttempt: PersistedAttempt = {
        ref: {
          projectId: run.plan.project.projectId,
          runId: run.runId,
          taskId: unit.unitId,
          attemptId,
        },
        backend: run.plan.backend,
        roleId: unit.roleId,
        roleInstanceId: unit.roleInstanceId,
        contextId: unit.contextId,
        phase: unit.phase,
        cli: unit.cli,
        modelGroup: unit.modelGroup,
        permissions: [...unit.permissions],
        rootSafe: unit.rootSafe,
        workspaceBindingId: unit.workspaceBindingId,
        workspaceKey: unit.workspaceKey,
        readScopes: [...unit.readScopes],
        writeScopes: [...unit.writeScopes],
        ownerEpoch: activeEpoch,
        requestId,
        claimedAt,
        state: 'starting',
        lastSeq: 0,
        retriedFromAttemptId: previousAttemptId,
      };

      const updatedStates: Record<string, UnitScheduleState> = Object.assign(
        Object.create(null),
        retryProbeStates,
        { [taskId]: 'running' },
      );
      const promotedAfterRetry = promoteReadyTasks(run.plan, updatedStates, {
        manualApprovals,
        activeWriteWorkspaces: externalActiveWrites,
      });

      const nextTasks: Record<string, PersistedTaskState> = {};
      for (const item of run.plan.units) {
        if (item.unitId === taskId) {
          nextTasks[item.unitId] = { state: 'running', currentAttemptId: attemptId };
        } else {
          const prev = ownGet(run.tasks, item.unitId);
          nextTasks[item.unitId] = {
            state: ownGet(promotedAfterRetry.states, item.unitId) ?? 'pending',
            ...(prev?.currentAttemptId !== undefined
              ? { currentAttemptId: prev.currentAttemptId }
              : {}),
          };
        }
      }

      tx.putRun({
        ...run,
        ownerEpoch: activeEpoch,
        tasks: nextTasks,
        attempts: {
          ...run.attempts,
          [attemptId]: newAttempt,
        },
        requests: {
          ...run.requests,
          [requestId]: { taskId, attemptId },
        },
      });
      return buildClaimFromAttempt(tx.runs.get(runId)!, newAttempt, true);
    });
  }
}
