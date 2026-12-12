import { randomUUID } from 'node:crypto';
import { parseFrame, type StatusFrame } from '../contracts.js';
import { promoteReadyTasks } from './graph.js';
import { persistedRunPlanSchema, type RunStore } from './run-store.js';
import {
  RUN_SNAPSHOT_VERSION,
  ScheduleError,
  type Claim,
  type FrameState,
  type PersistedAttempt,
  type PersistedRunSnapshot,
  type PersistedTaskState,
  type RunPlan,
  type RunTaskView,
  type RunView,
  type SchedulerOptions,
  type UnitScheduleState,
} from './types.js';

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const TERMINAL_FRAME_STATES = new Set<FrameState>(['succeeded', 'failed', 'cancelled']);
const ACTIVE_OCCUPYING_FRAME_STATES = new Set<FrameState>([
  'starting',
  'delivered',
  'running',
  'waiting-user',
  'waiting-upstream',
  'unknown',
]);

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

      if (frame.ownerEpoch !== attempt.ownerEpoch) {
        throw new ScheduleError('epoch-mismatch');
      }

      const isTerminal = TERMINAL_FRAME_STATES.has(frame.state);
      const isOccupying = ACTIVE_OCCUPYING_FRAME_STATES.has(frame.state);
      if (!isTerminal && !isOccupying) {
        throw new ScheduleError('invalid-frame-state');
      }

      // 已终结尝试：重复相同终结状态幂等忽略；试图改写为不同状态拒绝。
      if (TERMINAL_FRAME_STATES.has(attempt.state)) {
        if (frame.state === attempt.state) {
          return buildRunView(run, tx.runs);
        }
        throw new ScheduleError('attempt-already-settled');
      }

      // 未终结尝试的序号保护：乱序旧序号不倒退状态；同序号矛盾状态拒绝。
      if (frame.seq < attempt.lastSeq) {
        return buildRunView(run, tx.runs);
      }
      if (frame.seq === attempt.lastSeq) {
        if (frame.state === attempt.state) {
          return buildRunView(run, tx.runs);
        }
        throw new ScheduleError('conflicting-sequence');
      }

      const configuredModelRef = frame.configuredModelRef ?? attempt.configuredModelRef;
      const actualModelRef = frame.actualModelRef ?? attempt.actualModelRef;
      const jumpRef = frame.jumpRef ?? attempt.jumpRef;

      // reasonCode 只反映当前最新状态帧，状态恢复时清除旧原因码。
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
        state: frame.state,
        lastSeq: frame.seq,
        lastSource: frame.source,
        lastObservedAt: frame.observedAt,
        ...(frame.reasonCode !== undefined ? { reasonCode: frame.reasonCode } : {}),
        ...(configuredModelRef !== undefined ? { configuredModelRef } : {}),
        ...(actualModelRef !== undefined ? { actualModelRef } : {}),
        ...(jumpRef !== undefined ? { jumpRef } : {}),
      };

      // 送达、等待与未知仍保持 running 占用态，绝不释放写租约；仅明确终结态释放占用并解锁下游。
      const nextUnitScheduleState: UnitScheduleState = isTerminal
        ? (frame.state as 'succeeded' | 'failed' | 'cancelled')
        : 'running';

      const baseStates: Record<string, UnitScheduleState> = Object.assign(
        Object.create(null),
        extractUnitStates(run),
        { [taskId]: nextUnitScheduleState },
      );
      const manualApprovals = new Set<string>(run.manualApprovals);
      const externalActiveWrites = collectActiveWriteWorkspaces(tx.runs, { runId });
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
          [attemptId]: updatedAttempt,
        },
        joinTriggers: nextJoinTriggers,
      });
      return buildRunView(tx.runs.get(runId)!, tx.runs);
    });
  }
}
