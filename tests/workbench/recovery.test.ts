import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectRef, StatusFrame } from '../../src/workbench/contracts.js';
import { compileRun } from '../../src/workbench/schedule/graph.js';
import { reconcile } from '../../src/workbench/schedule/recovery.js';
import { acceptResult } from '../../src/workbench/schedule/reports.js';
import { RunStore } from '../../src/workbench/schedule/run-store.js';
import { Scheduler } from '../../src/workbench/schedule/scheduler.js';
import {
  DECISION_KINDS,
  ScheduleError,
  type Backend,
  type CancelRequest,
  type Claim,
  type ExecutionInstance,
  type Flow,
  type Observation,
  type RetryRequest,
  type RunPlan,
  type Team,
} from '../../src/workbench/schedule/types.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeProjectRepo(prefix = 'bt-rec-repo-'): string {
  const dir = makeTempDir(prefix);
  mkdirSync(join(dir, '.git'));
  return dir;
}

function makeStoreDir(prefix = 'bt-rec-store-'): string {
  return join(makeTempDir(prefix), 'state');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createBaseProject(rootBindingId = 'root-main'): ProjectRef {
  return { projectId: 'project-recovery', rootBindingId };
}

function createDualReviewFlow(options?: { manualTest?: boolean }): Flow {
  return {
    id: 'synthetic-recovery-flow',
    version: '1.0.0',
    steps: [
      {
        id: 'dev',
        phase: 'implement',
        roleId: 'dev',
        dependsOn: [],
        requiredPermissions: ['read', 'write', 'execute'],
        maxPermissions: ['read', 'write', 'execute'],
        readScopes: ['src', 'tests'],
        writeScopes: ['src', 'tests'],
      },
      {
        id: 'spec-review',
        phase: 'review',
        roleId: 'spec-review',
        dependsOn: ['dev'],
        requiredPermissions: ['read'],
        maxPermissions: ['read'],
        readScopes: ['src', 'docs'],
        writeScopes: [],
      },
      {
        id: 'quality-review',
        phase: 'review',
        roleId: 'quality-review',
        dependsOn: ['dev'],
        requiredPermissions: ['read'],
        maxPermissions: ['read'],
        readScopes: ['src', 'tests'],
        writeScopes: [],
      },
      {
        id: 'test',
        phase: 'verify',
        roleId: 'test',
        dependsOn: ['spec-review', 'quality-review'],
        ...(options?.manualTest ? { entry: 'manual' as const } : {}),
        requiredPermissions: ['read', 'execute'],
        maxPermissions: ['read', 'execute'],
        readScopes: ['src', 'tests'],
        writeScopes: [],
      },
    ],
    parallelGroups: [{ id: 'dual-review', stepIds: ['spec-review', 'quality-review'] }],
    ...(options?.manualTest ? { manualEntries: ['test'] } : {}),
  };
}

function createDualReviewTeam(): Team {
  return {
    id: 'team-recovery',
    version: '1.0.0',
    rulesVersion: 'rules-2026-12',
    roles: [
      {
        roleId: 'dev',
        cli: 'claude',
        modelGroup: 'mg-code',
        count: 1,
        permissions: ['read', 'write', 'execute'],
      },
      {
        roleId: 'spec-review',
        cli: 'claude',
        modelGroup: 'mg-review',
        count: 1,
        permissions: ['read'],
        maxPermissions: ['read'],
      },
      {
        roleId: 'quality-review',
        cli: 'codex',
        modelGroup: 'mg-review',
        count: 1,
        permissions: ['read'],
        maxPermissions: ['read'],
      },
      {
        roleId: 'test',
        cli: 'pi',
        modelGroup: 'mg-verify',
        count: 1,
        permissions: ['read', 'execute'],
      },
    ],
    parallelRoles: [['spec-review', 'quality-review']],
  };
}

function compileSyntheticRun(params: {
  runId: string;
  repoPath: string;
  rootBindingId?: string;
  backend?: Backend;
  manualTest?: boolean;
}): RunPlan {
  const bindingId = params.rootBindingId ?? 'root-main';
  return compileRun(
    createDualReviewFlow({ manualTest: params.manualTest }),
    createDualReviewTeam(),
    createBaseProject(bindingId),
    params.backend ?? 'local',
    {
      runId: params.runId,
      workspaceRoots: { [bindingId]: params.repoPath },
    },
  );
}

/**
 * 隔离测试夹具：真实记录获准派发（claim.fresh === true）触发的启动次数与执行实例；
 * 仅存在于 tests/，绝不侵入生产代码。
 */
class SyntheticDispatchHarness {
  readonly launchesByTask = new Map<string, Array<{ attemptId: string; instance: ExecutionInstance }>>();
  readonly launchesByAttempt = new Map<string, number>();
  readonly instancesByAttempt = new Map<string, ExecutionInstance>();
  readonly #nextProcessEpochByInstance = new Map<string, number>();
  #seq = 0;

  dispatchIfFresh(claim: Claim, instanceIdOverride?: string): ExecutionInstance | undefined {
    if (!claim.fresh) {
      return undefined;
    }
    this.#seq += 1;
    const instanceId = instanceIdOverride ?? `inst-${claim.backend}-${this.#seq}`;
    const processEpoch = (this.#nextProcessEpochByInstance.get(instanceId) ?? 0) + 1;
    this.#nextProcessEpochByInstance.set(instanceId, processEpoch);
    const instance: ExecutionInstance = { instanceId, processEpoch };

    const taskKey = `${claim.ref.runId}:${claim.ref.taskId}`;
    const list = this.launchesByTask.get(taskKey) ?? [];
    list.push({ attemptId: claim.ref.attemptId, instance });
    this.launchesByTask.set(taskKey, list);
    this.launchesByAttempt.set(
      claim.ref.attemptId,
      (this.launchesByAttempt.get(claim.ref.attemptId) ?? 0) + 1,
    );
    this.instancesByAttempt.set(claim.ref.attemptId, instance);
    return instance;
  }

  attemptLaunchCount(attemptId: string): number {
    return this.launchesByAttempt.get(attemptId) ?? 0;
  }

  taskLaunchCount(runId: string, taskId: string): number {
    return (this.launchesByTask.get(`${runId}:${taskId}`) ?? []).length;
  }
}

function frameForClaim(
  claim: Claim,
  overrides: Partial<StatusFrame> & { state: StatusFrame['state']; seq: number },
): StatusFrame {
  return {
    ref: claim.ref,
    source: claim.backend,
    roleId: claim.roleId,
    phase: claim.phase,
    ownerEpoch: claim.ownerEpoch,
    observedAt: 1_800_000_000_000 + overrides.seq * 1000,
    ...overrides,
  };
}

function observationForClaim(
  claim: Claim,
  overrides: Partial<Observation> & {
    state: Observation['state'];
    seq: number;
    evidence: Observation['evidence'];
  },
): Observation {
  return {
    ref: claim.ref,
    source: claim.backend,
    roleId: claim.roleId,
    phase: claim.phase,
    ownerEpoch: claim.ownerEpoch,
    observedAt: 1_800_000_000_000 + overrides.seq * 1000,
    ...overrides,
  };
}

async function expectScheduleError(
  fn: () => Promise<unknown>,
  code: string,
  forbiddenSecret?: string,
): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ScheduleError);
  expect((caught as ScheduleError).code).toBe(code);
  expect((caught as Error).message).toBe(code);
  if (forbiddenSecret) {
    expect((caught as Error).message).not.toContain(forbiddenSecret);
  }
}

function readAllPersistedSnapshotText(storeDir: string): string {
  const runsDir = join(storeDir, 'runs');
  const files = readdirSync(runsDir).filter(name => name.endsWith('.json'));
  return files.map(name => readFileSync(join(runsDir, name), 'utf8')).join('\n');
}

async function startRecoveryCase() {
  const repoPath = makeProjectRepo('bt-verify-repo-');
  const storeDir = makeStoreDir('bt-verify-store-');
  const scheduler = new Scheduler(new RunStore(storeDir));
  const runId = 'run-verify';
  await scheduler.registerRun(compileSyntheticRun({ runId, repoPath }));
  const claim = await scheduler.claim(runId, 'dev', 'req-verify');
  const instance = { instanceId: 'inst-live', processEpoch: 2 };
  const cancel: CancelRequest = {
    ref: claim.ref,
    backend: claim.backend,
    roleId: claim.roleId,
    phase: claim.phase,
    ownerEpoch: claim.ownerEpoch,
    actorPermissions: ['coordinate'],
  };
  const trusted = { jumpRef: 'jump-live', actualModelRef: 'model-live', configuredModelRef: 'group-live' };
  const running = observationForClaim(claim, {
    state: 'running', seq: 3, evidence: 'verified', instance, ...trusted,
  });
  return { scheduler, runId, storeDir, repoPath, claim, instance, cancel, trusted, running };
}

describe('lostReceipt：待核实与取消边界', () => {
  it.each(['settle', 'reconcile'] as const)('%s 待核实时不引入或覆盖定位和模型，冷启动后仍接受迟到结果', async entry => {
    const { scheduler, runId, storeDir, claim, trusted, running } = await startRecoveryCase();
    const unknown = frameForClaim(claim, {
      state: 'unknown', seq: 90, reasonCode: 'timeout',
      jumpRef: 'untrusted-jump', actualModelRef: 'untrusted-model', configuredModelRef: 'untrusted-group',
    });
    const verify = async () => entry === 'settle'
      ? scheduler.settle(unknown)
      : (await scheduler.reconcile({ ...unknown, state: 'succeeded', evidence: 'unverified' })).view;

    const empty = await verify();
    expect(empty.tasks.dev!.jumpRef).toBeUndefined();
    expect(empty.tasks.dev!.actualModelRef).toBeUndefined();
    expect(empty.tasks.dev!.configuredModelRef).toBeUndefined();
    await scheduler.reconcile(running);
    const pending = await verify();
    expect(pending.tasks.dev).toMatchObject({
      ...trusted, lastSeq: 3, lastObservedAt: running.observedAt, currentAttemptState: 'unknown', reasonCode: 'timeout',
    });
    expect(pending.activeWriteWorkspaces).toHaveLength(1);
    expect(readAllPersistedSnapshotText(storeDir)).not.toContain('untrusted-');
    const cold = new Scheduler(new RunStore(storeDir));
    expect((await cold.getRunView(runId)).tasks.dev).toMatchObject(trusted);
    const late = await cold.settle(frameForClaim(claim, { state: 'succeeded', seq: 4 }));
    expect(late.tasks.dev!.state).toBe('succeeded');
  });

  it.each(['settle', 'reconcile', 'cancel'] as const)('%s 重复的无证据消息不反复提交相同快照', async entry => {
    const { scheduler, storeDir, claim, cancel, running } = await startRecoveryCase();
    await scheduler.reconcile(running);
    const unknown = frameForClaim(claim, { state: 'unknown', seq: 80 });
    const verify = async () => {
      if (entry === 'settle') return scheduler.settle(unknown);
      if (entry === 'cancel') return (await scheduler.cancel(cancel)).view;
      return (await scheduler.reconcile({ ...unknown, evidence: 'unverified' })).view;
    };
    const first = await verify();
    expect(first.tasks.dev!.currentAttemptState).toBe('unknown');
    const bytes = readAllPersistedSnapshotText(storeDir);
    expect((await verify()).generation).toBe(first.generation);
    expect(readAllPersistedSnapshotText(storeDir)).toBe(bytes);
  });

  it.each(['stale-sequence', 'duplicate-sequence'] as const)('取消入口保持 %s 的忽略决定，不倒写运行状态', async reasonCode => {
    const { scheduler, storeDir, claim, instance, cancel, running } = await startRecoveryCase();
    const before = await scheduler.reconcile(running);
    const bytes = readAllPersistedSnapshotText(storeDir);
    const observation = reasonCode === 'stale-sequence'
      ? observationForClaim(claim, { state: 'cancelled', seq: 2, evidence: 'stop-proven', instance })
      : running;
    const result = await scheduler.cancel({ ...cancel, observation });
    expect(result.decision).toMatchObject({ kind: 'ignore', reasonCode, releaseLease: false, advanceSeq: false });
    expect(result.view).toStrictEqual(before.view);
    expect(readAllPersistedSnapshotText(storeDir)).toBe(bytes);
  });

  it('显式取消待核实经冷启动后，普通取消帧不能解锁或触发重试，停止证明只结算原尝试', async () => {
    const { scheduler, runId, storeDir, repoPath, claim, instance, cancel, running } = await startRecoveryCase();
    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-peer', repoPath }));
    await scheduler.reconcile(running);
    await scheduler.cancel(cancel);
    const cold = new Scheduler(new RunStore(storeDir));
    const frame = frameForClaim(claim, { state: 'cancelled', seq: 70 });
    const current = await cold.getCurrentClaim(runId, 'dev');
    expect(acceptResult(current!, frame)).toMatchObject({
      kind: 'verify', reasonCode: 'stop-unproven', releaseLease: false, advanceSeq: false,
    });
    const held = await cold.settle(frame);
    expect(held.tasks.dev).toMatchObject({ state: 'running', currentAttemptState: 'unknown', lastSeq: 3 });
    await expectScheduleError(() => cold.claim('run-peer', 'dev', 'req-peer'), 'workspace-write-conflict');
    const retry = {
      projectId: claim.ref.projectId, runId, taskId: 'dev', previousAttemptId: claim.ref.attemptId,
      requestId: 'req-retry', backend: claim.backend, roleId: claim.roleId, phase: claim.phase,
      actorPermissions: cancel.actorPermissions,
    };
    await expectScheduleError(() => cold.retry(retry), 'retry-not-allowed');
    const stopped = observationForClaim(claim, { state: 'cancelled', seq: 4, evidence: 'stop-proven', instance });
    const confirmed = await cold.reconcile(stopped);
    expect(confirmed.view.tasks.dev!.state).toBe('cancelled');
    expect(confirmed.view.activeWriteWorkspaces).toHaveLength(0);
    expect((await cold.reconcile(stopped)).view.generation).toBe(confirmed.view.generation);
    const fresh = await cold.retry(retry);
    expect(fresh.ref.attemptId).not.toBe(claim.ref.attemptId);
    const done = await cold.settle(frameForClaim(fresh, { state: 'cancelled', seq: 1 }));
    expect(done.tasks.dev!.state).toBe('cancelled');
  });

  it.each(['succeeded', 'failed'] as const)('无停止证明的取消不能被中途进度清除，且仍接收迟到的 %s', async state => {
    const { scheduler, runId, storeDir, claim, instance, cancel, running } = await startRecoveryCase();
    await scheduler.reconcile(running);
    const pending = await scheduler.cancel({
      ...cancel,
      observation: observationForClaim(claim, { state: 'cancelled', seq: 50, evidence: 'verified', instance }),
    });
    expect(pending.decision.kind).toBe('verify');
    await scheduler.settle(frameForClaim(claim, { state: 'running', seq: 4 }));
    await scheduler.reconcile({ ...running, seq: 5 });
    const cold = new Scheduler(new RunStore(storeDir));
    const held = await cold.settle(frameForClaim(claim, { state: 'cancelled', seq: 60 }));
    expect(held.activeWriteWorkspaces).toHaveLength(1);
    expect(held.tasks.dev!.lastSeq).toBe(5);
    const late = await cold.settle(frameForClaim(claim, { state, seq: 6 }));
    expect(late.tasks.dev!.state).toBe(state);
    expect(late.tasks['spec-review']!.ready).toBe(state === 'succeeded');
    expect((await cold.getRunView(runId)).activeWriteWorkspaces).toHaveLength(0);
  });
});

describe('lostReceipt', () => {
  it('RF1 四个崩溃窗口（认领前、认领后、启动后丢回执、结算后）重启恢复后同一尝试总启动 <= 1，合法迟到结果恰好接纳一次', async () => {
    // 窗口 1：认领前崩溃 — 持久化无认领记录，冷重启后才首次认领并启动恰好 1 次
    {
      const repo = makeProjectRepo('bt-rf1-w1-');
      const storeDir = makeStoreDir('bt-rf1-w1-store-');
      const harness = new SyntheticDispatchHarness();

      const beforeCrash = new Scheduler(new RunStore(storeDir), { ownerEpoch: 1 });
      await beforeCrash.registerRun(compileSyntheticRun({ runId: 'run-rf1-w1', repoPath: repo }));
      // 模拟在调用 claim 落盘之前服务崩溃
      expect(harness.taskLaunchCount('run-rf1-w1', 'dev')).toBe(0);

      const afterCrash = new Scheduler(new RunStore(storeDir), { ownerEpoch: 2 });
      expect(await afterCrash.getCurrentClaim('run-rf1-w1', 'dev')).toBeUndefined();

      const claim = await afterCrash.claim('run-rf1-w1', 'dev', 'req-w1-dev');
      expect(claim.fresh).toBe(true);
      const instance = harness.dispatchIfFresh(claim);
      expect(instance).toBeDefined();
      expect(harness.attemptLaunchCount(claim.ref.attemptId)).toBe(1);

      const settled = await afterCrash.settle(frameForClaim(claim, { state: 'succeeded', seq: 1 }));
      expect(settled.tasks['dev']!.state).toBe('succeeded');
      expect(settled.tasks['spec-review']!.ready).toBe(true);
      expect(harness.taskLaunchCount('run-rf1-w1', 'dev')).toBe(1);
    }

    // 窗口 2：认领持久化后、启动前崩溃 — 冷重启无证据只能转未知并保留写占用，禁止重发或换后端，启动次数 0 <= 1
    {
      const repo = makeProjectRepo('bt-rf1-w2-');
      const storeDir = makeStoreDir('bt-rf1-w2-store-');
      const harness = new SyntheticDispatchHarness();

      const beforeCrash = new Scheduler(new RunStore(storeDir), { ownerEpoch: 1 });
      await beforeCrash.registerRun(compileSyntheticRun({ runId: 'run-rf1-w2', repoPath: repo, backend: 'local' }));
      await beforeCrash.registerRun(compileSyntheticRun({ runId: 'run-rf1-w2-peer', repoPath: repo, backend: 'local' }));

      const persistedClaim = await beforeCrash.claim('run-rf1-w2', 'dev', 'req-w2-dev');
      expect(persistedClaim.fresh).toBe(true);
      // 模拟认领落盘后、调用执行器启动前立刻崩溃（launchCount 仍为 0）
      expect(harness.attemptLaunchCount(persistedClaim.ref.attemptId)).toBe(0);

      const afterCrash = new Scheduler(new RunStore(storeDir), { ownerEpoch: 2 });
      const replayed = await afterCrash.claim('run-rf1-w2', 'dev', 'req-w2-dev');
      expect(replayed.ref.attemptId).toBe(persistedClaim.ref.attemptId);
      expect(replayed.fresh).toBe(false);
      expect(harness.dispatchIfFresh(replayed)).toBeUndefined();

      // 重启后查不到任何运行实例：证据不足必须返回 verify 并转 unknown、保锁、不推序号
      const noEvidenceObs = observationForClaim(replayed, {
        state: 'unknown',
        seq: 0,
        evidence: 'unverified',
        reasonCode: 'source-unavailable',
      });
      const rec = await afterCrash.reconcile(noEvidenceObs);
      expect(rec.decision.kind).toBe('verify');
      expect(rec.decision.reasonCode).toBe('evidence-missing');
      expect(rec.decision.releaseLease).toBe(false);
      expect(rec.decision.advanceSeq).toBe(false);
      expect(rec.view.tasks['dev']!.state).toBe('running');
      expect(rec.view.tasks['dev']!.currentAttemptState).toBe('unknown');
      expect(rec.view.tasks['dev']!.lastSeq).toBe(0);
      expect(rec.view.activeWriteWorkspaces).toHaveLength(1);

      // 禁止另起写任务、禁止未结算重试、禁止暗换后端（orca 观测必须被拒）
      await expectScheduleError(
        () => afterCrash.claim('run-rf1-w2-peer', 'dev', 'req-w2-peer'),
        'workspace-write-conflict',
      );
      await expectScheduleError(
        () =>
          afterCrash.retry({
            projectId: replayed.ref.projectId,
            runId: 'run-rf1-w2',
            taskId: 'dev',
            previousAttemptId: replayed.ref.attemptId,
            requestId: 'req-w2-retry-illegal',
            backend: 'local',
            roleId: 'dev',
            phase: 'implement',
            actorPermissions: ['coordinate'],
          }),
        'retry-not-allowed',
      );
      const wrongBackendRec = await afterCrash.reconcile(
        observationForClaim(replayed, {
          source: 'orca',
          state: 'running',
          seq: 1,
          evidence: 'verified',
          instance: { instanceId: 'inst-orca-hijack', processEpoch: 1 },
        }),
      );
      expect(wrongBackendRec.decision.kind).toBe('reject');
      expect(wrongBackendRec.decision.reasonCode).toBe('identity-mismatch');
      expect(harness.taskLaunchCount('run-rf1-w2', 'dev')).toBe(0);
    }

    // 窗口 3：启动副作用已产生但回执丢失崩溃 — 总启动恰好 1 次，无证据观察不推序号，冷重启后对账有效，原持有者迟到结果恰好结算 1 次
    {
      const repo = makeProjectRepo('bt-rf1-w3-');
      const storeDir = makeStoreDir('bt-rf1-w3-store-');
      const harness = new SyntheticDispatchHarness();

      const beforeCrash = new Scheduler(new RunStore(storeDir), { ownerEpoch: 1 });
      await beforeCrash.registerRun(compileSyntheticRun({ runId: 'run-rf1-w3', repoPath: repo, backend: 'local' }));
      await beforeCrash.registerRun(compileSyntheticRun({ runId: 'run-rf1-w3-peer', repoPath: repo, backend: 'local' }));

      const firstClaim = await beforeCrash.claim('run-rf1-w3', 'dev', 'req-w3-dev');
      expect(firstClaim.fresh).toBe(true);
      const liveInstance = harness.dispatchIfFresh(firstClaim, 'inst-live-dev')!;
      expect(liveInstance).toStrictEqual({ instanceId: 'inst-live-dev', processEpoch: 1 });
      expect(harness.attemptLaunchCount(firstClaim.ref.attemptId)).toBe(1);
      // 模拟启动副作用已发生，但未收到任何回执前服务立刻崩溃！

      // 冷重启 1：新服务进程 ownerEpoch=2 接管，重放请求不二次启动
      const restarted1 = new Scheduler(new RunStore(storeDir), { ownerEpoch: 2 });
      const replayed = await restarted1.claim('run-rf1-w3', 'dev', 'req-w3-dev');
      expect(replayed.ref.attemptId).toBe(firstClaim.ref.attemptId);
      expect(replayed.fresh).toBe(false);
      expect(replayed.ownerEpoch).toBe(1);
      expect(harness.dispatchIfFresh(replayed)).toBeUndefined();
      expect(harness.attemptLaunchCount(firstClaim.ref.attemptId)).toBe(1);

      // 重启初期观测源暂时无证据且携带高 seq=50：必须转 unknown 保锁且绝不推进 lastSeq！
      const missingRec = await restarted1.reconcile(
        observationForClaim(replayed, {
          state: 'unknown',
          seq: 50,
          evidence: 'unverified',
          reasonCode: 'timeout',
        }),
      );
      expect(missingRec.decision.kind).toBe('verify');
      expect(missingRec.decision.advanceSeq).toBe(false);
      expect(missingRec.view.tasks['dev']!.currentAttemptState).toBe('unknown');
      expect(missingRec.view.tasks['dev']!.lastSeq).toBe(0);
      await expectScheduleError(
        () => restarted1.claim('run-rf1-w3-peer', 'dev', 'req-w3-peer-blocked'),
        'workspace-write-conflict',
      );

      // 随后执行实例受确认观测到达（seq=1 < 刚才无证据的 50）：因无证据未推序号，正常接纳并持久化绑定实例
      const runningRec = await restarted1.reconcile(
        observationForClaim(replayed, {
          state: 'running',
          seq: 1,
          evidence: 'verified',
          instance: liveInstance,
        }),
      );
      expect(runningRec.decision.kind).toBe('accept');
      expect(runningRec.decision.boundInstance).toStrictEqual(liveInstance);
      expect(runningRec.view.tasks['dev']!.currentAttemptState).toBe('running');
      expect(runningRec.view.tasks['dev']!.lastSeq).toBe(1);
      expect(runningRec.view.tasks['dev']!.executionInstanceId).toBe('inst-live-dev');
      expect(runningRec.view.tasks['dev']!.processEpoch).toBe(1);

      // 冷重启 2：确认对账绑定在冷重启后依然有效，且不同实例/旧进程冒充观测被拒
      const restarted2 = new Scheduler(new RunStore(storeDir), { ownerEpoch: 3 });
      const viewAfterCold2 = await restarted2.getRunView('run-rf1-w3');
      expect(viewAfterCold2.tasks['dev']!.executionInstanceId).toBe('inst-live-dev');
      expect(viewAfterCold2.tasks['dev']!.processEpoch).toBe(1);
      expect(viewAfterCold2.tasks['dev']!.lastSeq).toBe(1);

      const spoofedInstance = await restarted2.reconcile(
        observationForClaim(replayed, {
          state: 'succeeded',
          seq: 2,
          evidence: 'verified',
          instance: { instanceId: 'inst-other-pane', processEpoch: 1 },
        }),
      );
      expect(spoofedInstance.decision.kind).toBe('reject');
      expect(spoofedInstance.decision.reasonCode).toBe('instance-mismatch');
      expect(spoofedInstance.view.tasks['dev']!.state).toBe('running');

      // 原持有者（ownerEpoch=1）的合法迟到成功回报到达：精确结算一次，释放写占用
      const genBeforeSettle = (await restarted2.getRunView('run-rf1-w3')).generation;
      const settledView = await restarted2.settle(frameForClaim(firstClaim, { state: 'succeeded', seq: 2 }));
      expect(settledView.generation).toBe(genBeforeSettle + 1);
      expect(settledView.tasks['dev']!.state).toBe('succeeded');
      expect(settledView.tasks['dev']!.currentAttemptState).toBe('succeeded');
      expect(settledView.activeWriteWorkspaces).toStrictEqual([]);
      expect(settledView.readyUnitIds).toStrictEqual(['spec-review', 'quality-review']);

      // 重复投递迟到成功帧与旧序号帧、无证据观测：全部幂等忽略，不递增 generation、不倒写
      const dupFrameView = await restarted2.settle(frameForClaim(firstClaim, { state: 'succeeded', seq: 2 }));
      expect(dupFrameView.generation).toBe(settledView.generation);
      const staleSeqObs = await restarted2.reconcile(
        observationForClaim(replayed, {
          state: 'running',
          seq: 1,
          evidence: 'verified',
          instance: liveInstance,
        }),
      );
      expect(staleSeqObs.decision.kind).toBe('reject');
      expect(staleSeqObs.decision.reasonCode).toBe('attempt-already-settled');
      expect(staleSeqObs.view.generation).toBe(settledView.generation);

      // 另一运行此时获得写锁；整个窗口 3 原尝试总启动次数严格为 1
      const peerClaim = await restarted2.claim('run-rf1-w3-peer', 'dev', 'req-w3-peer-unlocked');
      expect(peerClaim.fresh).toBe(true);
      expect(harness.attemptLaunchCount(firstClaim.ref.attemptId)).toBe(1);
      expect(harness.taskLaunchCount('run-rf1-w3', 'dev')).toBe(1);
    }

    // 窗口 3 补充：经 settle 写入高序号 unknown 状态帧后，不得推进 lastSeq 挡住原持有者合法迟到 seq=1 结果
    {
      const repo = makeProjectRepo('bt-rf1-w3b-');
      const storeDir = makeStoreDir('bt-rf1-w3b-store-');
      const harness = new SyntheticDispatchHarness();

      const sched1 = new Scheduler(new RunStore(storeDir), { ownerEpoch: 1 });
      await sched1.registerRun(compileSyntheticRun({ runId: 'run-rf1-w3b', repoPath: repo }));
      const claim = await sched1.claim('run-rf1-w3b', 'dev', 'req-w3b-dev');
      harness.dispatchIfFresh(claim, 'inst-w3b');

      const sched2 = new Scheduler(new RunStore(storeDir), { ownerEpoch: 2 });
      const unknownView = await sched2.settle(
        frameForClaim(claim, { state: 'unknown', seq: 99, reasonCode: 'timeout' }),
      );
      expect(unknownView.tasks['dev']!.currentAttemptState).toBe('unknown');
      expect(unknownView.tasks['dev']!.lastSeq).toBe(0);

      const lateSuccess = await sched2.settle(frameForClaim(claim, { state: 'succeeded', seq: 1 }));
      expect(lateSuccess.tasks['dev']!.state).toBe('succeeded');
      expect(lateSuccess.tasks['dev']!.lastSeq).toBe(1);
      expect(harness.attemptLaunchCount(claim.ref.attemptId)).toBe(1);
    }

    // 窗口 4：成功结算后崩溃 — 冷重启不重复启动、不倒写、重复回报幂等忽略、不可再重试
    {
      const repo = makeProjectRepo('bt-rf1-w4-');
      const storeDir = makeStoreDir('bt-rf1-w4-store-');
      const harness = new SyntheticDispatchHarness();

      const beforeCrash = new Scheduler(new RunStore(storeDir), { ownerEpoch: 1 });
      await beforeCrash.registerRun(compileSyntheticRun({ runId: 'run-rf1-w4', repoPath: repo }));
      const claim = await beforeCrash.claim('run-rf1-w4', 'dev', 'req-w4-dev');
      const instance = harness.dispatchIfFresh(claim, 'inst-w4')!;
      const settled = await beforeCrash.settle(frameForClaim(claim, { state: 'succeeded', seq: 1 }));
      expect(settled.tasks['dev']!.state).toBe('succeeded');
      // 模拟成功结算落盘后立刻崩溃

      const afterCrash = new Scheduler(new RunStore(storeDir), { ownerEpoch: 2 });
      const replayed = await afterCrash.claim('run-rf1-w4', 'dev', 'req-w4-dev');
      expect(replayed.fresh).toBe(false);
      expect(harness.dispatchIfFresh(replayed)).toBeUndefined();

      const dupSettle = await afterCrash.settle(frameForClaim(claim, { state: 'succeeded', seq: 1 }));
      expect(dupSettle.generation).toBe(settled.generation);

      const dupObs = await afterCrash.reconcile(
        observationForClaim(replayed, {
          state: 'succeeded',
          seq: 1,
          evidence: 'verified',
          instance,
        }),
      );
      expect(dupObs.decision.kind).toBe('ignore');
      expect(dupObs.decision.reasonCode).toBe('duplicate-terminal');
      expect(dupObs.view.generation).toBe(settled.generation);

      const unverifiedAfterDone = await afterCrash.reconcile(
        observationForClaim(replayed, {
          state: 'unknown',
          seq: 0,
          evidence: 'unverified',
          reasonCode: 'source-unavailable',
        }),
      );
      expect(unverifiedAfterDone.decision.kind).toBe('ignore');
      expect(unverifiedAfterDone.view.tasks['dev']!.state).toBe('succeeded');

      await expectScheduleError(
        () => afterCrash.settle(frameForClaim(claim, { state: 'failed', seq: 2 })),
        'attempt-already-settled',
      );
      await expectScheduleError(
        () => afterCrash.claim('run-rf1-w4', 'dev', 'req-w4-new'),
        'task-not-ready',
      );
      await expectScheduleError(
        () =>
          afterCrash.retry({
            projectId: claim.ref.projectId,
            runId: 'run-rf1-w4',
            taskId: 'dev',
            previousAttemptId: claim.ref.attemptId,
            requestId: 'req-w4-retry-done',
            backend: 'local',
            roleId: 'dev',
            phase: 'implement',
            actorPermissions: ['coordinate'],
          }),
        'retry-not-allowed',
      );
      expect(harness.attemptLaunchCount(claim.ref.attemptId)).toBe(1);
    }
  });

  it('reconcile 与 acceptResult 严格核对身份、来源、运行代次、执行实例、进程代次与序号，区分快照代次与进程代次', async () => {
    const repo = makeProjectRepo('bt-rec-matrix-');
    const storeDir = makeStoreDir('bt-rec-matrix-store-');
    const scheduler = new Scheduler(new RunStore(storeDir), { ownerEpoch: 2 });
    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-matrix', repoPath: repo, backend: 'local' }));
    const rawClaim = await scheduler.claim('run-matrix', 'dev', 'req-matrix-dev');

    // 先推进到已绑定实例 (inst-m-1, processEpoch=4) 且 lastSeq=3
    const boundClaim: Claim = {
      ...rawClaim,
      attemptState: 'running',
      lastSeq: 3,
      executionInstanceId: 'inst-m-1',
      processEpoch: 4,
    };

    const allowedKinds = new Set<string>(DECISION_KINDS);

    // 1. 合法受确认推进：匹配全部身份、运行代次、实例与进程代次、序号递增 → accept
    const okObs = reconcile(
      boundClaim,
      observationForClaim(boundClaim, {
        state: 'succeeded',
        seq: 4,
        evidence: 'verified',
        instance: { instanceId: 'inst-m-1', processEpoch: 4 },
      }),
    );
    expect(allowedKinds.has(okObs.kind)).toBe(true);
    expect(okObs.kind).toBe('accept');
    expect(okObs.nextState).toBe('succeeded');
    expect(okObs.releaseLease).toBe(true);
    expect(okObs.advanceSeq).toBe(true);

    // 2. 区分运行代次 ownerEpoch=2、进程代次 processEpoch=4 与任意快照代次（如 7）：混淆任一均 reject
    const wrongOwnerEpoch = reconcile(
      boundClaim,
      observationForClaim(boundClaim, {
        ownerEpoch: 4, // 拿进程代次冒充运行代次
        state: 'running',
        seq: 4,
        evidence: 'verified',
        instance: { instanceId: 'inst-m-1', processEpoch: 4 },
      }),
    );
    expect(wrongOwnerEpoch.kind).toBe('reject');
    expect(wrongOwnerEpoch.reasonCode).toBe('epoch-mismatch');

    const staleProcessEpoch = reconcile(
      boundClaim,
      observationForClaim(boundClaim, {
        state: 'succeeded',
        seq: 4,
        evidence: 'verified',
        instance: { instanceId: 'inst-m-1', processEpoch: 3 }, // 旧进程代次
      }),
    );
    expect(staleProcessEpoch.kind).toBe('reject');
    expect(staleProcessEpoch.reasonCode).toBe('process-epoch-mismatch');

    const wrongInstance = reconcile(
      boundClaim,
      observationForClaim(boundClaim, {
        state: 'succeeded',
        seq: 4,
        evidence: 'verified',
        instance: { instanceId: 'inst-m-2', processEpoch: 4 },
      }),
    );
    expect(wrongInstance.kind).toBe('reject');
    expect(wrongInstance.reasonCode).toBe('instance-mismatch');

    // 3. 来源/项目/角色/阶段/尝试不匹配均 reject
    expect(
      reconcile(
        boundClaim,
        observationForClaim(boundClaim, {
          source: 'orca',
          state: 'running',
          seq: 4,
          evidence: 'verified',
          instance: { instanceId: 'inst-m-1', processEpoch: 4 },
        }),
      ).reasonCode,
    ).toBe('identity-mismatch');
    expect(
      reconcile(
        boundClaim,
        observationForClaim(boundClaim, {
          ref: { ...boundClaim.ref, attemptId: 'att-stale-old' },
          state: 'running',
          seq: 4,
          evidence: 'verified',
          instance: { instanceId: 'inst-m-1', processEpoch: 4 },
        }),
      ).reasonCode,
    ).toBe('attempt-mismatch');

    // 4. 仅凭更新的时间戳或缺少受确认执行实例自称 succeeded/cancelled：绝不 accept，返回 verify 且不推序号不释放锁
    const claimWithoutInstance = reconcile(
      rawClaim,
      observationForClaim(rawClaim, {
        state: 'succeeded',
        seq: 10,
        observedAt: 9_999_999_999_999,
        evidence: 'verified',
      }),
    );
    expect(claimWithoutInstance.kind).toBe('verify');
    expect(claimWithoutInstance.reasonCode).toBe('evidence-missing');
    expect(claimWithoutInstance.releaseLease).toBe(false);
    expect(claimWithoutInstance.advanceSeq).toBe(false);

    const unverifiedSuccess = reconcile(
      boundClaim,
      observationForClaim(boundClaim, {
        state: 'succeeded',
        seq: 10,
        observedAt: 9_999_999_999_999,
        evidence: 'unverified',
      }),
    );
    expect(unverifiedSuccess.kind).toBe('verify');
    expect(unverifiedSuccess.releaseLease).toBe(false);
    expect(unverifiedSuccess.advanceSeq).toBe(false);

    // 5. acceptResult 四类受限决策覆盖（accept / ignore / verify / reject）
    const dAccept = acceptResult(boundClaim, frameForClaim(boundClaim, { state: 'succeeded', seq: 4 }));
    expect(dAccept.kind).toBe('accept');
    expect(dAccept.releaseLease).toBe(true);
    expect(dAccept.advanceSeq).toBe(true);

    const dIgnoreStale = acceptResult(boundClaim, frameForClaim(boundClaim, { state: 'delivered', seq: 2 }));
    expect(dIgnoreStale.kind).toBe('ignore');
    expect(dIgnoreStale.reasonCode).toBe('stale-sequence');

    const dVerifyUnknown = acceptResult(
      boundClaim,
      frameForClaim(boundClaim, { state: 'unknown', seq: 5, reasonCode: 'timeout' }),
    );
    expect(dVerifyUnknown.kind).toBe('verify');
    expect(dVerifyUnknown.nextState).toBe('unknown');
    expect(dVerifyUnknown.releaseLease).toBe(false);
    expect(dVerifyUnknown.advanceSeq).toBe(false);

    const dRejectConflictSeq = acceptResult(boundClaim, frameForClaim(boundClaim, { state: 'failed', seq: 3 }));
    expect(dRejectConflictSeq.kind).toBe('reject');
    expect(dRejectConflictSeq.reasonCode).toBe('conflicting-sequence');

    const dRejectInvalidState = acceptResult(boundClaim, frameForClaim(boundClaim, { state: 'present', seq: 4 }));
    expect(dRejectInvalidState.kind).toBe('reject');
    expect(dRejectInvalidState.reasonCode).toBe('invalid-frame-state');

    const settledClaim: Claim = { ...boundClaim, attemptState: 'succeeded', lastSeq: 4 };
    const dDupTerminal = acceptResult(settledClaim, frameForClaim(settledClaim, { state: 'succeeded', seq: 4 }));
    expect(dDupTerminal.kind).toBe('ignore');
    expect(dDupTerminal.reasonCode).toBe('duplicate-terminal');

    const dMutateTerminal = acceptResult(settledClaim, frameForClaim(settledClaim, { state: 'failed', seq: 5 }));
    expect(dMutateTerminal.kind).toBe('reject');
    expect(dMutateTerminal.reasonCode).toBe('attempt-already-settled');
  });

  it('显式取消必须证明停止：无停止证据、自称取消、错实例/旧进程或无协调权限均保留写占用，仅受确认停止释放锁', async () => {
    const repo = makeProjectRepo('bt-cancel-repo-');
    const storeDir = makeStoreDir('bt-cancel-store-');
    const scheduler = new Scheduler(new RunStore(storeDir), { ownerEpoch: 1 });

    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-cancel-1', repoPath: repo }));
    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-cancel-peer', repoPath: repo }));

    const claim = await scheduler.claim('run-cancel-1', 'dev', 'req-cancel-dev');
    const instance: ExecutionInstance = { instanceId: 'inst-cancel-1', processEpoch: 2 };
    const bound = await scheduler.reconcile(
      observationForClaim(claim, { state: 'running', seq: 1, evidence: 'verified', instance }),
    );
    expect(bound.decision.kind).toBe('accept');

    const baseCancel: CancelRequest = {
      ref: claim.ref,
      backend: 'local',
      roleId: claim.roleId,
      phase: claim.phase,
      ownerEpoch: claim.ownerEpoch,
      actorPermissions: ['coordinate'],
    };

    // 1. 缺停止观测 → verify(stop-unproven)，转 unknown 且保留写占用、不推 lastSeq
    const noObsCancel = await scheduler.cancel(baseCancel);
    expect(noObsCancel.decision.kind).toBe('verify');
    expect(noObsCancel.decision.reasonCode).toBe('stop-unproven');
    expect(noObsCancel.decision.releaseLease).toBe(false);
    expect(noObsCancel.view.tasks['dev']!.state).toBe('running');
    expect(noObsCancel.view.tasks['dev']!.currentAttemptState).toBe('unknown');
    expect(noObsCancel.view.tasks['dev']!.lastSeq).toBe(1);
    await expectScheduleError(
      () => scheduler.claim('run-cancel-peer', 'dev', 'req-peer-1'),
      'workspace-write-conflict',
    );

    // 2. 普通 verified（非 stop-proven）或 unverified 自称 cancelled → 仍为 verify(stop-unproven)，绝不释放写占用
    const selfClaimedCancel = await scheduler.cancel({
      ...baseCancel,
      observation: observationForClaim(claim, {
        state: 'cancelled',
        seq: 20,
        evidence: 'verified',
        instance,
      }),
    });
    expect(selfClaimedCancel.decision.kind).toBe('verify');
    expect(selfClaimedCancel.decision.reasonCode).toBe('stop-unproven');
    expect(selfClaimedCancel.view.tasks['dev']!.state).toBe('running');
    expect(selfClaimedCancel.view.tasks['dev']!.lastSeq).toBe(1);

    const stopWithoutInstance = await scheduler.cancel({
      ...baseCancel,
      observation: observationForClaim(claim, {
        state: 'cancelled',
        seq: 20,
        evidence: 'stop-proven',
      }),
    });
    expect(stopWithoutInstance.decision.kind).toBe('verify');
    expect(stopWithoutInstance.decision.reasonCode).toBe('stop-unproven');
    expect(stopWithoutInstance.view.tasks['dev']!.state).toBe('running');

    // 3. 缺少 coordinate 权限 / 错进程代次 / 错实例 / 错来源 → reject，写占用纹丝不动
    const noPermCancel = await scheduler.cancel({
      ...baseCancel,
      actorPermissions: ['read', 'write'],
      observation: observationForClaim(claim, {
        state: 'cancelled',
        seq: 2,
        evidence: 'stop-proven',
        instance,
      }),
    });
    expect(noPermCancel.decision.kind).toBe('reject');
    expect(noPermCancel.decision.reasonCode).toBe('permission-denied');
    expect(noPermCancel.view.tasks['dev']!.state).toBe('running');

    const oldProcessCancel = await scheduler.cancel({
      ...baseCancel,
      observation: observationForClaim(claim, {
        state: 'cancelled',
        seq: 2,
        evidence: 'stop-proven',
        instance: { instanceId: 'inst-cancel-1', processEpoch: 1 },
      }),
    });
    expect(oldProcessCancel.decision.kind).toBe('reject');
    expect(oldProcessCancel.decision.reasonCode).toBe('process-epoch-mismatch');
    expect(oldProcessCancel.view.tasks['dev']!.state).toBe('running');

    // 无停止证明期间仍禁止重试
    await expectScheduleError(
      () =>
        scheduler.retry({
          projectId: claim.ref.projectId,
          runId: 'run-cancel-1',
          taskId: 'dev',
          previousAttemptId: claim.ref.attemptId,
          requestId: 'req-retry-before-stop',
          backend: 'local',
          roleId: 'dev',
          phase: 'implement',
          actorPermissions: ['coordinate'],
        }),
      'retry-not-allowed',
    );

    // 4. 具备 coordinate 权限 + 完整匹配的 stop-proven 停止证明 → accept(cancelled-confirmed)，释放写占用，下游仍不可推进
    const confirmedCancel = await scheduler.cancel({
      ...baseCancel,
      observation: observationForClaim(claim, {
        state: 'cancelled',
        seq: 2,
        evidence: 'stop-proven',
        instance,
      }),
    });
    expect(confirmedCancel.decision.kind).toBe('accept');
    expect(confirmedCancel.decision.reasonCode).toBe('cancelled-confirmed');
    expect(confirmedCancel.decision.releaseLease).toBe(true);
    expect(confirmedCancel.view.tasks['dev']!.state).toBe('cancelled');
    expect(confirmedCancel.view.tasks['dev']!.currentAttemptState).toBe('cancelled');
    expect(confirmedCancel.view.tasks['spec-review']!.ready).toBe(false);
    expect(confirmedCancel.view.activeWriteWorkspaces).toStrictEqual([]);

    // 冷启动后确认取消状态持久有效，且同物理根另一运行现已解锁；释放后原运行也可对已取消尝试显式重试生成新 ID
    const coldScheduler = new Scheduler(new RunStore(storeDir), { ownerEpoch: 2 });
    const coldView = await coldScheduler.getRunView('run-cancel-1');
    expect(coldView.tasks['dev']!.state).toBe('cancelled');
    const peerClaim = await coldScheduler.claim('run-cancel-peer', 'dev', 'req-peer-unlocked');
    expect(peerClaim.fresh).toBe(true);
    await coldScheduler.settle(frameForClaim(peerClaim, { state: 'succeeded', seq: 1 }));

    const retriedAfterCancel = await coldScheduler.retry({
      projectId: claim.ref.projectId,
      runId: 'run-cancel-1',
      taskId: 'dev',
      previousAttemptId: claim.ref.attemptId,
      requestId: 'req-retry-after-cancel',
      backend: 'local',
      roleId: 'dev',
      phase: 'implement',
      actorPermissions: ['coordinate'],
    });
    expect(retriedAfterCancel.fresh).toBe(true);
    expect(retriedAfterCancel.ref.attemptId).not.toBe(claim.ref.attemptId);
    expect(retriedAfterCancel.retriedFromAttemptId).toBe(claim.ref.attemptId);
  });

  it('显式重试须原尝试已结算、权限归属匹配、生成新 ID、禁重放旧请求且守住去重/互斥/人工门禁，旧尝试与旧进程不可改当前任务', async () => {
    const repo = makeProjectRepo('bt-retry-repo-');
    const aliasDir = makeTempDir('bt-retry-alias-');
    const repoLink = join(aliasDir, 'repo-alias');
    symlinkSync(repo, repoLink);
    const storeDir = makeStoreDir('bt-retry-store-');
    const scheduler = new Scheduler(new RunStore(storeDir), { ownerEpoch: 1 });

    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-retry-1', repoPath: repo, manualTest: true }));
    await scheduler.registerRun(
      compileSyntheticRun({ runId: 'run-retry-2', repoPath: repoLink, rootBindingId: 'root-alias' }),
    );

    const firstClaim = await scheduler.claim('run-retry-1', 'dev', 'req-retry-orig');
    const oldInstance: ExecutionInstance = { instanceId: 'inst-dev-old', processEpoch: 1 };
    await scheduler.reconcile(
      observationForClaim(firstClaim, { state: 'running', seq: 1, evidence: 'verified', instance: oldInstance }),
    );

    const makeRetryReq = (overrides?: Partial<RetryRequest>): RetryRequest => ({
      projectId: firstClaim.ref.projectId,
      runId: 'run-retry-1',
      taskId: 'dev',
      previousAttemptId: firstClaim.ref.attemptId,
      requestId: 'req-retry-new-1',
      backend: 'local',
      roleId: 'dev',
      phase: 'implement',
      actorPermissions: ['coordinate'],
      ...overrides,
    });

    // 1. 原尝试仍在运行：严禁重试
    await expectScheduleError(() => scheduler.retry(makeRetryReq()), 'retry-not-allowed');

    // 结算为 failed（失败绝不能伪装为成功，下游 spec-review.ready === false）
    const failedView = await scheduler.settle(
      frameForClaim(firstClaim, { state: 'failed', seq: 2, reasonCode: 'timeout' }),
    );
    expect(failedView.tasks['dev']!.state).toBe('failed');
    expect(failedView.tasks['spec-review']!.ready).toBe(false);

    // 2. 权限不足、归属不匹配、重放旧 requestId 均拒绝
    await expectScheduleError(
      () => scheduler.retry(makeRetryReq({ actorPermissions: ['read', 'write', 'execute'] })),
      'permission-denied',
    );
    await expectScheduleError(
      () => scheduler.retry(makeRetryReq({ backend: 'orca' })),
      'identity-mismatch',
    );
    await expectScheduleError(
      () => scheduler.retry(makeRetryReq({ requestId: 'req-retry-orig' })),
      'request-conflict',
    );

    // 3. 跨运行写互斥不绕开：run-retry-2 在间隙占领同一物理根软链别名后，run-retry-1 重试被 workspace-write-conflict 挡住
    const peerClaim = await scheduler.claim('run-retry-2', 'dev', 'req-peer-hold');
    await expectScheduleError(() => scheduler.retry(makeRetryReq()), 'workspace-write-conflict');
    await scheduler.settle(frameForClaim(peerClaim, { state: 'succeeded', seq: 1 }));

    // 4. 同目录双 RunStore 实例预读后并发两次显式重试（同 requestId）：生成唯一全新 attemptId、恰有 1 次 fresh=true，保留旧尝试历史
    const restarted = new Scheduler(new RunStore(storeDir), { ownerEpoch: 2 });
    const restartedPeerInst = new Scheduler(new RunStore(storeDir), { ownerEpoch: 2 });
    await restarted.getRunView('run-retry-1');
    await restartedPeerInst.getRunView('run-retry-1');
    const [retryA, retryB] = await Promise.all([
      restarted.retry(makeRetryReq({ requestId: 'req-retry-concurrent' })),
      restartedPeerInst.retry(makeRetryReq({ requestId: 'req-retry-concurrent' })),
    ]);
    expect(retryA.ref.attemptId).toBe(retryB.ref.attemptId);
    expect(retryA.ref.attemptId).not.toBe(firstClaim.ref.attemptId);
    expect([retryA.fresh, retryB.fresh].filter(Boolean)).toHaveLength(1);
    expect(retryA.ownerEpoch).toBe(2);
    expect(retryA.retriedFromAttemptId).toBe(firstClaim.ref.attemptId);

    // 5. 旧尝试的迟到帧/观测，以及已替换旧进程 (inst-dev-old, processEpoch=1) 冒充新 attemptId 的观测均被拒
    await expectScheduleError(
      () => restarted.settle(frameForClaim(firstClaim, { state: 'succeeded', seq: 3 })),
      'stale-attempt',
    );
    const oldAttemptObs = await restarted.reconcile(
      observationForClaim(firstClaim, {
        state: 'succeeded',
        seq: 3,
        evidence: 'verified',
        instance: oldInstance,
      }),
    );
    expect(oldAttemptObs.decision.kind).toBe('reject');
    expect(oldAttemptObs.decision.reasonCode).toBe('attempt-mismatch');

    const retiredProcessOnNewAttempt = await restarted.reconcile(
      observationForClaim(retryA, {
        state: 'succeeded',
        seq: 1,
        evidence: 'verified',
        instance: oldInstance,
      }),
    );
    expect(retiredProcessOnNewAttempt.decision.kind).toBe('reject');
    expect(retiredProcessOnNewAttempt.decision.reasonCode).toBe('process-epoch-mismatch');
    expect(retiredProcessOnNewAttempt.view.tasks['dev']!.state).toBe('running');

    // 新尝试使用新进程代次正常完成，再推进双审并验证人工门禁不可被重试绕开
    const newInstance: ExecutionInstance = { instanceId: 'inst-dev-old', processEpoch: 2 };
    const newRunning = await restarted.reconcile(
      observationForClaim(retryA, { state: 'running', seq: 1, evidence: 'verified', instance: newInstance }),
    );
    expect(newRunning.decision.kind).toBe('accept');
    await restarted.settle(frameForClaim(retryA, { state: 'succeeded', seq: 2 }));

    const spec = await restarted.claim('run-retry-1', 'spec-review', 'req-r-spec');
    const quality = await restarted.claim('run-retry-1', 'quality-review', 'req-r-quality');
    await restarted.settle(frameForClaim(spec, { state: 'succeeded', seq: 1 }));
    await restarted.settle(frameForClaim(quality, { state: 'succeeded', seq: 1 }));

    // 手动入口 test：批准后失败、若失去人工批准标记则重试仍被 manual-gate-blocked 拦住
    await restarted.approveManual('run-retry-1', 'test');
    const testClaim1 = await restarted.claim('run-retry-1', 'test', 'req-r-test-1');
    await restarted.settle(frameForClaim(testClaim1, { state: 'failed', seq: 1 }));

    // 模拟快照中手动确认不再有效（无人工批准标记）时，显式重试不得绕开人工门禁
    const storeForGate = new RunStore(storeDir);
    await storeForGate.transact(tx => {
      const snap = tx.runs.get('run-retry-1')!;
      tx.putRun({ ...snap, manualApprovals: [] });
    });
    const gateCheckedScheduler = new Scheduler(new RunStore(storeDir), { ownerEpoch: 2 });
    await expectScheduleError(
      () =>
        gateCheckedScheduler.retry({
          projectId: testClaim1.ref.projectId,
          runId: 'run-retry-1',
          taskId: 'test',
          previousAttemptId: testClaim1.ref.attemptId,
          requestId: 'req-r-test-retry-no-manual',
          backend: 'local',
          roleId: 'test',
          phase: 'verify',
          actorPermissions: ['coordinate'],
        }),
      'manual-gate-blocked',
    );
  });

  it('双审迟到回报只汇合一次、失败/未知不伪装完成、损坏快照拒收且不覆盖、无消息或报告正文持久化', async () => {
    const repo = makeProjectRepo('bt-rec-safe-');
    const storeDir = makeStoreDir('bt-rec-safe-store-');
    const scheduler = new Scheduler(new RunStore(storeDir), { ownerEpoch: 1 });
    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-join-rec', repoPath: repo }));

    const dev = await scheduler.claim('run-join-rec', 'dev', 'req-j-dev');
    await scheduler.settle(frameForClaim(dev, { state: 'succeeded', seq: 1 }));
    const [spec, quality] = await Promise.all([
      scheduler.claim('run-join-rec', 'spec-review', 'req-j-spec'),
      scheduler.claim('run-join-rec', 'quality-review', 'req-j-quality'),
    ]);

    // 1. spec 成功，quality 重启后无证据处于 unknown → test.ready === false，不触发汇合
    await scheduler.settle(frameForClaim(spec, { state: 'succeeded', seq: 1 }));
    const restarted = new Scheduler(new RunStore(storeDir), { ownerEpoch: 2 });
    const qualityUnknown = await restarted.reconcile(
      observationForClaim(quality, {
        state: 'unknown',
        seq: 0,
        evidence: 'unverified',
        reasonCode: 'timeout',
      }),
    );
    expect(qualityUnknown.decision.kind).toBe('verify');
    expect(qualityUnknown.view.tasks['test']!.ready).toBe(false);
    expect(qualityUnknown.view.joinTriggers).toStrictEqual([]);

    // 2. 夹带私密报告/消息正文或显示名的输入全部拒收，错误与决策绝不回显私密标记
    const secretReport = 'PRIVATE_REPORT_BODY_7741';
    const secretMessage = 'PRIVATE_MESSAGE_TEXT_8852';

    const pollutedObsDecision = reconcile(
      quality,
      {
        ...observationForClaim(quality, {
          state: 'succeeded',
          seq: 1,
          evidence: 'verified',
          instance: { instanceId: 'inst-q-1', processEpoch: 1 },
        }),
        summary: secretReport,
        displayName: secretMessage,
      } as unknown as Observation,
    );
    expect(pollutedObsDecision.kind).toBe('reject');
    expect(pollutedObsDecision.reasonCode).toBe('invalid-input');
    expect(JSON.stringify(pollutedObsDecision)).not.toContain(secretReport);
    expect(JSON.stringify(pollutedObsDecision)).not.toContain(secretMessage);

    await expectScheduleError(
      () =>
        restarted.reconcile({
          ...observationForClaim(quality, {
            state: 'succeeded',
            seq: 1,
            evidence: 'verified',
            instance: { instanceId: 'inst-q-1', processEpoch: 1 },
          }),
          reportBody: secretReport,
        } as unknown as Observation),
      'invalid-observation',
      secretReport,
    );

    const pollutedFrameDecision = acceptResult(
      quality,
      {
        ...frameForClaim(quality, { state: 'succeeded', seq: 1 }),
        subject: secretMessage,
        reports: [{ summary: secretReport }],
      } as unknown as StatusFrame,
    );
    expect(pollutedFrameDecision.kind).toBe('reject');
    expect(pollutedFrameDecision.reasonCode).toBe('invalid-input');
    expect(JSON.stringify(pollutedFrameDecision)).not.toContain(secretReport);
    expect(JSON.stringify(pollutedFrameDecision)).not.toContain(secretMessage);

    await expectScheduleError(
      () =>
        restarted.cancel({
          ref: quality.ref,
          backend: 'local',
          roleId: quality.roleId,
          phase: quality.phase,
          ownerEpoch: quality.ownerEpoch,
          actorPermissions: ['coordinate'],
          message: secretMessage,
        } as unknown as CancelRequest),
      'invalid-claim-request',
      secretMessage,
    );
    await expectScheduleError(
      () =>
        restarted.retry({
          projectId: quality.ref.projectId,
          runId: 'run-join-rec',
          taskId: 'quality-review',
          previousAttemptId: quality.ref.attemptId,
          requestId: 'req-polluted-retry',
          backend: 'local',
          roleId: quality.roleId,
          phase: quality.phase,
          actorPermissions: ['coordinate'],
          subject: secretReport,
        } as unknown as RetryRequest),
      'invalid-claim-request',
      secretReport,
    );

    // 3. quality 合法迟到成功回报到达：恰好触发一次汇合；重放迟到成功帧不二次汇合
    const joined = await restarted.settle(frameForClaim(quality, { state: 'succeeded', seq: 1 }));
    expect(joined.tasks['test']!.ready).toBe(true);
    expect(joined.joinTriggers).toStrictEqual(['test']);
    const joinedDup = await restarted.settle(frameForClaim(quality, { state: 'succeeded', seq: 1 }));
    expect(joinedDup.generation).toBe(joined.generation);
    expect(joinedDup.joinTriggers).toStrictEqual(['test']);

    // 4. 扫描全部持久化快照原文：无正文、无私密标记、无本机绝对路径、无原始 Observation 整体落盘
    const persistedText = readAllPersistedSnapshotText(storeDir);
    expect(persistedText).not.toContain(secretReport);
    expect(persistedText).not.toContain(secretMessage);
    expect(persistedText).not.toContain(repo);
    expect(persistedText).not.toContain('"subject"');
    expect(persistedText).not.toContain('"reports"');
    expect(persistedText).not.toContain('"summary"');
    expect(persistedText).not.toContain('"transcript"');
    expect(persistedText).not.toContain('"displayName"');
    expect(persistedText).not.toContain('"evidence"');

    // 5. 损坏快照拒收且绝不被覆盖（半绑定 executionInstanceId 缺 processEpoch + 非法 retriedFromAttemptId 自指）
    const runFile = join(storeDir, 'runs', 'run-join-rec.json');
    const diskObj = JSON.parse(readFileSync(runFile, 'utf8')) as Record<string, unknown>;
    const { checksum: _origChecksum, ...origPayload } = diskObj;
    const origAttempts = origPayload['attempts'] as Record<string, Record<string, unknown>>;

    // 5a. 半绑定：只有 executionInstanceId 没有 processEpoch
    const halfBoundPayload = {
      ...origPayload,
      attempts: {
        ...origAttempts,
        [quality.ref.attemptId]: {
          ...origAttempts[quality.ref.attemptId],
          executionInstanceId: 'inst-half-bound',
        },
      },
    };
    const halfBoundRaw = JSON.stringify({
      ...halfBoundPayload,
      checksum: createHash('sha256').update(JSON.stringify(halfBoundPayload)).digest('hex'),
    });
    writeFileSync(runFile, halfBoundRaw, { mode: 0o600 });

    const coldCorrupt1 = new Scheduler(new RunStore(storeDir), { ownerEpoch: 3 });
    await expectScheduleError(() => coldCorrupt1.getRunView('run-join-rec'), 'invalid-run-snapshot');
    await expectScheduleError(
      () =>
        coldCorrupt1.reconcile(
          observationForClaim(quality, {
            state: 'succeeded',
            seq: 2,
            evidence: 'verified',
            instance: { instanceId: 'inst-q-1', processEpoch: 1 },
          }),
        ),
      'invalid-run-snapshot',
    );
    expect(readFileSync(runFile, 'utf8')).toBe(halfBoundRaw);

    // 5b. 非法 retriedFromAttemptId 自指
    const selfRetryPayload = {
      ...origPayload,
      attempts: {
        ...origAttempts,
        [quality.ref.attemptId]: {
          ...origAttempts[quality.ref.attemptId],
          retriedFromAttemptId: quality.ref.attemptId,
        },
      },
    };
    const selfRetryRaw = JSON.stringify({
      ...selfRetryPayload,
      checksum: createHash('sha256').update(JSON.stringify(selfRetryPayload)).digest('hex'),
    });
    writeFileSync(runFile, selfRetryRaw, { mode: 0o600 });

    const coldCorrupt2 = new Scheduler(new RunStore(storeDir), { ownerEpoch: 3 });
    await expectScheduleError(() => coldCorrupt2.getRunView('run-join-rec'), 'invalid-run-snapshot');
    expect(readFileSync(runFile, 'utf8')).toBe(selfRetryRaw);

    // 5c. 物理损坏 JSON 同样拒绝且绝不覆盖原文件
    const brokenJson = '{"version":1,"broken":';
    writeFileSync(runFile, brokenJson, { mode: 0o600 });
    const coldCorrupt3 = new Scheduler(new RunStore(storeDir), { ownerEpoch: 3 });
    await expectScheduleError(() => coldCorrupt3.getRunView('run-join-rec'), 'invalid-run-snapshot');
    await expectScheduleError(
      () => coldCorrupt3.settle(frameForClaim(quality, { state: 'succeeded', seq: 2 })),
      'invalid-run-snapshot',
    );
    expect(readFileSync(runFile, 'utf8')).toBe(brokenJson);
  });
});
