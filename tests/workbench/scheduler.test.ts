import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectRef, StatusFrame } from '../../src/workbench/contracts.js';
import { compileRun } from '../../src/workbench/schedule/graph.js';
import { RunStore } from '../../src/workbench/schedule/run-store.js';
import { Scheduler } from '../../src/workbench/schedule/scheduler.js';
import {
  ScheduleError,
  type Backend,
  type Flow,
  type RunPlan,
  type Team,
} from '../../src/workbench/schedule/types.js';

const tempDirs: string[] = [];
const restoreModes: Array<{ path: string; mode: number }> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeProjectRepo(prefix = 'bt-sched-repo-', worktreeFile = false): string {
  const dir = makeTempDir(prefix);
  if (worktreeFile) {
    writeFileSync(join(dir, '.git'), 'gitdir: /synthetic/gitdir\n');
  } else {
    mkdirSync(join(dir, '.git'));
  }
  return dir;
}

function makeStoreDir(): string {
  const parent = makeTempDir('bt-sched-store-');
  return join(parent, 'state');
}

afterEach(() => {
  while (restoreModes.length > 0) {
    const entry = restoreModes.pop()!;
    try {
      chmodSync(entry.path, entry.mode);
    } catch {
      // 目录可能已被清理
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function createBaseProject(rootBindingId = 'root-main'): ProjectRef {
  return { projectId: 'project-alpha', rootBindingId };
}

function createDualReviewFlow(options?: { manualTest?: boolean; withIndependentBranch?: boolean }): Flow {
  const devStep: Flow['steps'][number] = {
    id: 'dev',
    phase: 'implement',
    roleId: 'dev',
    dependsOn: [],
    requiredPermissions: ['read', 'write', 'execute'],
    maxPermissions: ['read', 'write', 'execute'],
    readScopes: ['src', 'tests'],
    writeScopes: ['src', 'tests'],
  };
  const specStep: Flow['steps'][number] = {
    id: 'spec-review',
    phase: 'review',
    roleId: 'spec-review',
    dependsOn: ['dev'],
    requiredPermissions: ['read'],
    maxPermissions: ['read'],
    readScopes: ['src', 'docs'],
    writeScopes: [],
  };
  const qualityStep: Flow['steps'][number] = {
    id: 'quality-review',
    phase: 'review',
    roleId: 'quality-review',
    dependsOn: ['dev'],
    requiredPermissions: ['read'],
    maxPermissions: ['read'],
    readScopes: ['src', 'tests'],
    writeScopes: [],
  };
  const followupStep: Flow['steps'][number] = {
    id: 'spec-followup',
    phase: 'review',
    roleId: 'spec-review',
    dependsOn: ['spec-review'],
    requiredPermissions: ['read'],
    maxPermissions: ['read'],
    readScopes: ['docs'],
    writeScopes: [],
  };
  const testStep: Flow['steps'][number] = {
    id: 'test',
    phase: 'verify',
    roleId: 'test',
    dependsOn: ['spec-review', 'quality-review'],
    ...(options?.manualTest ? { entry: 'manual' as const } : {}),
    requiredPermissions: ['read', 'execute'],
    maxPermissions: ['read', 'execute'],
    readScopes: ['src', 'tests'],
    writeScopes: [],
  };

  const steps = options?.withIndependentBranch
    ? [devStep, specStep, qualityStep, followupStep, testStep]
    : [devStep, specStep, qualityStep, testStep];

  return {
    id: 'synthetic-dual-review',
    version: '1.0.0',
    steps,
    parallelGroups: [{ id: 'dual-review', stepIds: ['spec-review', 'quality-review'] }],
    ...(options?.manualTest ? { manualEntries: ['test'] } : {}),
  };
}

function createDualReviewTeam(): Team {
  return {
    id: 'team-alpha',
    version: '2.1.0',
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
  withIndependentBranch?: boolean;
}): RunPlan {
  const bindingId = params.rootBindingId ?? 'root-main';
  return compileRun(
    createDualReviewFlow({
      manualTest: params.manualTest,
      withIndependentBranch: params.withIndependentBranch,
    }),
    createDualReviewTeam(),
    createBaseProject(bindingId),
    params.backend ?? 'local',
    {
      runId: params.runId,
      workspaceRoots: { [bindingId]: params.repoPath },
    },
  );
}

function frameForClaim(
  claim: {
    ref: { projectId: string; runId: string; taskId: string; attemptId: string };
    backend: Backend;
    roleId: string;
    phase: string;
    ownerEpoch: number;
  },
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

async function expectScheduleError(fn: () => Promise<unknown>, code: string, forbiddenSecret?: string): Promise<void> {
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

describe('oneClaim', () => {
  it('同一请求并发点击与重放复用同一次尝试，且恰好只有一次获得有效派发权', async () => {
    const repo = makeProjectRepo('bt-one-claim-');
    const storeDir = makeStoreDir();
    const store = new RunStore(storeDir);
    const scheduler = new Scheduler(store, { ownerEpoch: 1, now: () => 1_800_000_000_123 });
    const plan = compileSyntheticRun({ runId: 'run-one-1', repoPath: repo });
    await scheduler.registerRun(plan);

    const claims = await Promise.all([
      scheduler.claim('run-one-1', 'dev', 'req-click-1'),
      scheduler.claim('run-one-1', 'dev', 'req-click-1'),
      scheduler.claim('run-one-1', 'dev', 'req-click-1'),
      scheduler.claim('run-one-1', 'dev', 'req-click-1'),
      scheduler.claim('run-one-1', 'dev', 'req-click-1'),
    ]);

    const attemptIds = new Set(claims.map(c => c.ref.attemptId));
    expect(attemptIds.size).toBe(1);
    const attemptId = claims[0]!.ref.attemptId;
    expect(attemptId).toMatch(/^att-[A-Za-z0-9_-]+$/);

    const freshCount = claims.filter(c => c.fresh).length;
    expect(freshCount).toBe(1);

    const first = claims.find(c => c.fresh)!;
    expect(first.ref).toStrictEqual({
      projectId: 'project-alpha',
      runId: 'run-one-1',
      taskId: 'dev',
      attemptId,
    });
    expect(first.backend).toBe('local');
    expect(first.versions).toStrictEqual(plan.versions);
    expect(first.roleId).toBe('dev');
    expect(first.roleInstanceId).toBe('dev-1');
    expect(first.ownerEpoch).toBe(1);
    expect(first.requestId).toBe('req-click-1');
    expect(first.claimedAt).toBe(1_800_000_000_123);
    expect(JSON.stringify(first)).not.toContain(repo);

    // 后续顺序重放与结算后重放均复用同一尝试且 fresh=false
    const replay = await scheduler.claim('run-one-1', 'dev', 'req-click-1');
    expect(replay.ref.attemptId).toBe(attemptId);
    expect(replay.fresh).toBe(false);

    await scheduler.settle(frameForClaim(first, { state: 'succeeded', seq: 1 }));
    const replayAfterSettled = await scheduler.claim('run-one-1', 'dev', 'req-click-1');
    expect(replayAfterSettled.ref.attemptId).toBe(attemptId);
    expect(replayAfterSettled.fresh).toBe(false);
  });

  it('不同请求并发争抢同一任务绝不双领，且同一请求不得认到别的运行或任务', async () => {
    const repoA = makeProjectRepo('bt-race-a-');
    const repoB = makeProjectRepo('bt-race-b-');
    const store = new RunStore(makeStoreDir());
    const scheduler = new Scheduler(store);
    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-race-1', repoPath: repoA }));
    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-race-2', repoPath: repoB }));

    const settled = await Promise.allSettled([
      scheduler.claim('run-race-1', 'dev', 'req-racer-1'),
      scheduler.claim('run-race-1', 'dev', 'req-racer-2'),
      scheduler.claim('run-race-1', 'dev', 'req-racer-3'),
      scheduler.claim('run-race-1', 'dev', 'req-racer-4'),
    ]);

    const winners = settled.filter(r => r.status === 'fulfilled');
    const losers = settled.filter(r => r.status === 'rejected');
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(3);

    const winnerClaim = (winners[0] as PromiseFulfilledResult<Awaited<ReturnType<Scheduler['claim']>>>).value;
    expect(winnerClaim.fresh).toBe(true);
    for (const loser of losers) {
      const err = (loser as PromiseRejectedResult).reason;
      expect(err).toBeInstanceOf(ScheduleError);
      expect((err as ScheduleError).code).toBe('task-already-claimed');
    }

    // 复用已绑定 (run-race-1, dev) 的 requestId 去认领另一任务或另一运行必须拒绝
    await expectScheduleError(
      () => scheduler.claim('run-race-1', 'spec-review', winnerClaim.requestId),
      'request-conflict',
    );
    await expectScheduleError(
      () => scheduler.claim('run-race-2', 'dev', winnerClaim.requestId),
      'request-conflict',
    );
  });

  it('认领返回前已原子落盘且权限受限；落盘失败不得交出派发权也不留下脏状态', async () => {
    const repo = makeProjectRepo('bt-persist-');
    const storeDir = makeStoreDir();
    const store = new RunStore(storeDir);
    const scheduler = new Scheduler(store, { ownerEpoch: 2 });
    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-persist-1', repoPath: repo }));

    // 1. 制造真实写失败：将 runs 目录设为只读 0o500（无法创建临时原子文件）
    const runsDir = join(storeDir, 'runs');
    chmodSync(runsDir, 0o500);
    restoreModes.push({ path: runsDir, mode: 0o700 });

    let failed = false;
    try {
      await scheduler.claim('run-persist-1', 'dev', 'req-will-fail');
    } catch (error) {
      failed = true;
      expect(error).toBeInstanceOf(ScheduleError);
      expect(['store-write-failed', 'unsafe-store']).toContain((error as ScheduleError).code);
    }
    expect(failed).toBe(true);

    // 恢复权限后确认未留下脏认领或脏 requestId 绑定，任务仍可正常认领
    chmodSync(runsDir, 0o700);
    const viewAfterFail = await scheduler.getRunView('run-persist-1');
    expect(viewAfterFail.tasks['dev']!.state).toBe('ready');
    expect(viewAfterFail.tasks['dev']!.currentAttemptId).toBeUndefined();
    expect(viewAfterFail.activeWriteWorkspaces).toStrictEqual([]);

    // 2. 正常认领后，核验受限权限原子文件与重启冷读回
    const claim = await scheduler.claim('run-persist-1', 'dev', 'req-will-fail');
    expect(claim.fresh).toBe(true);

    const runFile = join(runsDir, 'run-persist-1.json');
    expect(existsSync(runFile)).toBe(true);
    expect(statSync(storeDir).mode & 0o777).toBe(0o700);
    expect(statSync(runsDir).mode & 0o777).toBe(0o700);
    expect(statSync(runFile).mode & 0o777).toBe(0o600);

    const rawText = readFileSync(runFile, 'utf8');
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    expect(parsed['version']).toBe(1);
    expect(parsed['generation']).toBe(2);
    expect(typeof parsed['checksum']).toBe('string');
    expect(rawText).not.toContain(repo);
    expect(rawText).not.toContain('subject');
    expect(rawText).not.toContain('reports');
    expect(rawText).not.toContain('prompt');

    // 新建 RunStore 模拟服务重启，能够读回并幂等复用同尝试
    const restartedScheduler = new Scheduler(new RunStore(storeDir), { ownerEpoch: 2 });
    const replayed = await restartedScheduler.claim('run-persist-1', 'dev', 'req-will-fail');
    expect(replayed.ref.attemptId).toBe(claim.ref.attemptId);
    expect(replayed.fresh).toBe(false);
    const restartedView = await restartedScheduler.getRunView('run-persist-1');
    expect(restartedView.tasks['dev']!.state).toBe('running');
    expect(restartedView.tasks['dev']!.currentAttemptId).toBe(claim.ref.attemptId);
  });

  it('双审并行派发：一名审查员完成另一名失败或待答时 next.ready === false，独立分支可推进，双成功只触发一次汇合', async () => {
    const repo = makeProjectRepo('bt-dual-join-');
    const store = new RunStore(makeStoreDir());
    const scheduler = new Scheduler(store);
    await scheduler.registerRun(
      compileSyntheticRun({ runId: 'run-dual-join', repoPath: repo, withIndependentBranch: true }),
    );

    const devClaim = await scheduler.claim('run-dual-join', 'dev', 'req-dev');
    const afterDev = await scheduler.settle(frameForClaim(devClaim, { state: 'succeeded', seq: 1 }));
    expect(afterDev.readyUnitIds).toStrictEqual(['spec-review', 'quality-review']);
    expect(afterDev.tasks['test']!.ready).toBe(false);

    // 并发认领两个非冲突审查员
    const [specClaim, qualityClaim] = await Promise.all([
      scheduler.claim('run-dual-join', 'spec-review', 'req-spec'),
      scheduler.claim('run-dual-join', 'quality-review', 'req-quality'),
    ]);
    expect(specClaim.fresh).toBe(true);
    expect(qualityClaim.fresh).toBe(true);
    expect(specClaim.ref.attemptId).not.toBe(qualityClaim.ref.attemptId);
    expect(specClaim.contextId).not.toBe(qualityClaim.contextId);

    // 场景 1：spec-review 成功，quality-review 处于 waiting-user（待答）→ next.ready === false，独立分支 spec-followup 可推进
    await scheduler.settle(frameForClaim(specClaim, { state: 'succeeded', seq: 1 }));
    const waitingView = await scheduler.settle(frameForClaim(qualityClaim, { state: 'waiting-user', seq: 1 }));
    const nextWhileWaiting = waitingView.tasks['test']!;
    expect(nextWhileWaiting.ready).toBe(false);
    expect(waitingView.tasks['quality-review']!.currentAttemptState).toBe('waiting-user');
    expect(waitingView.tasks['spec-followup']!.ready).toBe(true);
    expect(waitingView.joinTriggers).toStrictEqual([]);

    // 独立分支 spec-followup 不受 quality-review 等待阻断，可正常认领并完成
    const followupClaim = await scheduler.claim('run-dual-join', 'spec-followup', 'req-followup');
    expect(followupClaim.fresh).toBe(true);
    const afterFollowup = await scheduler.settle(frameForClaim(followupClaim, { state: 'succeeded', seq: 1 }));
    expect(afterFollowup.tasks['test']!.ready).toBe(false);

    // 尝试在 quality-review 未成功时抢先认领 test 必须失败
    await expectScheduleError(
      () => scheduler.claim('run-dual-join', 'test', 'req-test-too-early'),
      'task-not-ready',
    );

    // 场景 2：quality-review 结算 succeeded → 双成功汇合，next.ready === true 且仅触发一次汇合
    const joinedView = await scheduler.settle(frameForClaim(qualityClaim, { state: 'succeeded', seq: 2 }));
    expect(joinedView.tasks['test']!.ready).toBe(true);
    expect(joinedView.joinTriggers).toStrictEqual(['test']);

    // 重复投递 quality-review 的成功帧：幂等，不重复触发汇合
    const duplicateJoinView = await scheduler.settle(frameForClaim(qualityClaim, { state: 'succeeded', seq: 2 }));
    expect(duplicateJoinView.tasks['test']!.ready).toBe(true);
    expect(duplicateJoinView.joinTriggers).toStrictEqual(['test']);

    // 场景 3：另一运行里一名审查员成功、另一名失败 → next.ready === false 且独立分支仍可推进
    const repoFail = makeProjectRepo('bt-dual-fail-');
    await scheduler.registerRun(
      compileSyntheticRun({ runId: 'run-dual-fail', repoPath: repoFail, withIndependentBranch: true }),
    );
    const dev2 = await scheduler.claim('run-dual-fail', 'dev', 'req-dev-2');
    await scheduler.settle(frameForClaim(dev2, { state: 'succeeded', seq: 1 }));
    const spec2 = await scheduler.claim('run-dual-fail', 'spec-review', 'req-spec-2');
    const quality2 = await scheduler.claim('run-dual-fail', 'quality-review', 'req-quality-2');
    await scheduler.settle(frameForClaim(spec2, { state: 'succeeded', seq: 1 }));
    const failedPeerView = await scheduler.settle(
      frameForClaim(quality2, { state: 'failed', seq: 1, reasonCode: 'timeout' }),
    );
    expect(failedPeerView.tasks['test']!.ready).toBe(false);
    expect(failedPeerView.joinTriggers).toStrictEqual([]);
    expect(failedPeerView.tasks['spec-followup']!.ready).toBe(true);
    await expectScheduleError(() => scheduler.claim('run-dual-fail', 'test', 'req-test-fail'), 'task-not-ready');
  });

  it('跨运行同物理根（含不同别名软链）写互斥在派发前生效；送达、等待、未知均不释放写占用，终结后释放', async () => {
    const repoA = makeProjectRepo('bt-xrun-a-');
    const repoB = makeProjectRepo('bt-xrun-b-');
    const aliasDir = makeTempDir('bt-xrun-alias-');
    const repoALink = join(aliasDir, 'repo-a-alias');
    symlinkSync(repoA, repoALink);

    const storeDir = makeStoreDir();
    const store = new RunStore(storeDir);
    const scheduler = new Scheduler(store);

    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-x-1', repoPath: repoA, rootBindingId: 'root-main' }));
    await scheduler.registerRun(
      compileSyntheticRun({ runId: 'run-x-2', repoPath: repoALink, rootBindingId: 'root-alias' }),
    );
    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-x-3', repoPath: repoB, rootBindingId: 'root-other' }));

    // run-x-1 认领写任务 dev（占用 repoA 写租约）
    const claim1 = await scheduler.claim('run-x-1', 'dev', 'req-x-1');
    expect(claim1.fresh).toBe(true);

    // 写不同物理根的 run-x-3 不受阻，可同时认领
    const claim3 = await scheduler.claim('run-x-3', 'dev', 'req-x-3');
    expect(claim3.fresh).toBe(true);

    // 写同一物理根软链别名的 run-x-2 立即被挡
    await expectScheduleError(
      () => scheduler.claim('run-x-2', 'dev', 'req-x-2-try1'),
      'workspace-write-conflict',
    );

    // 送达、运行中、等用户、等上游、未知均不得释放写占用
    for (const [idx, nonTerminal] of (
      ['delivered', 'running', 'waiting-user', 'waiting-upstream', 'unknown'] as const
    ).entries()) {
      const view = await scheduler.settle(frameForClaim(claim1, { state: nonTerminal, seq: idx + 1 }));
      expect(view.tasks['dev']!.state).toBe('running');
      expect(view.tasks['dev']!.currentAttemptState).toBe(nonTerminal);
      expect(view.tasks['spec-review']!.ready).toBe(false);
      await expectScheduleError(
        () => scheduler.claim('run-x-2', 'dev', `req-x-2-state-${idx}`),
        'workspace-write-conflict',
      );
    }

    // 模拟重启：新建 RunStore 从未终结快照保守重建跨运行写租约，仍挡住 run-x-2
    const restarted = new Scheduler(new RunStore(storeDir));
    await expectScheduleError(
      () => restarted.claim('run-x-2', 'dev', 'req-x-2-after-restart'),
      'workspace-write-conflict',
    );

    // 仅在 run-x-1 确认为 cancelled / failed / succeeded 后，同一串行事务释放写租约，run-x-2 才可认领
    await restarted.settle(frameForClaim(claim1, { state: 'cancelled', seq: 6 }));
    const claim2 = await restarted.claim('run-x-2', 'dev', 'req-x-2-unlocked');
    expect(claim2.fresh).toBe(true);
    expect(claim2.workspaceKey).toBe(claim1.workspaceKey);
  });

  it('人工门禁在持久化认领边界内拦截，且不轻信旧 ready 标记', async () => {
    const repo = makeProjectRepo('bt-manual-sched-');
    const storeDir = makeStoreDir();
    const store = new RunStore(storeDir);
    const scheduler = new Scheduler(store);
    await scheduler.registerRun(
      compileSyntheticRun({ runId: 'run-manual-sched', repoPath: repo, manualTest: true }),
    );

    const dev = await scheduler.claim('run-manual-sched', 'dev', 'req-m-dev');
    await scheduler.settle(frameForClaim(dev, { state: 'succeeded', seq: 1 }));
    const spec = await scheduler.claim('run-manual-sched', 'spec-review', 'req-m-spec');
    const quality = await scheduler.claim('run-manual-sched', 'quality-review', 'req-m-quality');
    await scheduler.settle(frameForClaim(spec, { state: 'succeeded', seq: 1 }));
    const afterDual = await scheduler.settle(frameForClaim(quality, { state: 'succeeded', seq: 1 }));

    expect(afterDual.tasks['test']!.ready).toBe(false);
    expect(afterDual.tasks['test']!.waitingManual).toBe(true);
    expect(afterDual.blockedManualUnitIds).toStrictEqual(['test']);

    await expectScheduleError(
      () => scheduler.claim('run-manual-sched', 'test', 'req-m-test-blocked'),
      'manual-gate-blocked',
    );

    // 通过 RunStore.transact 故意写入一个旧的 state='ready'，校验 claim 仍按 promoteReadyTasks 复核并拦截
    await store.transact(tx => {
      const current = tx.runs.get('run-manual-sched')!;
      tx.putRun({
        ...current,
        tasks: {
          ...current.tasks,
          test: { state: 'ready' },
        },
      });
    });

    const viewAfterStaleReady = await scheduler.getRunView('run-manual-sched');
    expect(viewAfterStaleReady.tasks['test']!.ready).toBe(false);
    expect(viewAfterStaleReady.tasks['test']!.waitingManual).toBe(true);
    await expectScheduleError(
      () => scheduler.claim('run-manual-sched', 'test', 'req-m-test-stale-ready'),
      'manual-gate-blocked',
    );

    // 显式记录人工确认后（合成调用，不代表真实批准流程）允许认领
    const approvedView = await scheduler.approveManual('run-manual-sched', 'test');
    expect(approvedView.tasks['test']!.ready).toBe(true);
    const testClaim = await scheduler.claim('run-manual-sched', 'test', 'req-m-test-ok');
    expect(testClaim.fresh).toBe(true);
  });

  it('仅接收鉴别后的可信状态：拒绝正文、错误来源/身份/代次/尝试、已终结篡改与损坏快照', async () => {
    const repo = makeProjectRepo('bt-auth-settle-');
    const storeDir = makeStoreDir();
    const store = new RunStore(storeDir);
    const scheduler = new Scheduler(store, { ownerEpoch: 3 });
    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-auth-1', repoPath: repo, backend: 'local' }));
    const dev = await scheduler.claim('run-auth-1', 'dev', 'req-auth-dev');

    // 1. 夹带 subject / reports / diagnostic 的帧必须由 parseFrame 拒收且不回显私密文本
    const secret = 'PRIVATE_TICKET_SUBJECT_9911';
    for (const badExtra of [{ subject: secret }, { reports: [{ body: secret }] }, { diagnostic: secret }]) {
      let caught: unknown;
      try {
        await scheduler.settle({ ...frameForClaim(dev, { state: 'running', seq: 1 }), ...badExtra } as StatusFrame);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toBe('invalid-status-frame');
      expect((caught as Error).message).not.toContain(secret);
    }

    // 2. 来源不匹配（local 运行拒绝 orca 与 verified-external 自称状态）、项目/角色/阶段不匹配
    await expectScheduleError(
      () => scheduler.settle(frameForClaim(dev, { state: 'running', seq: 1, source: 'orca' })),
      'identity-mismatch',
    );
    await expectScheduleError(
      () => scheduler.settle(frameForClaim(dev, { state: 'running', seq: 1, source: 'verified-external' })),
      'identity-mismatch',
    );
    await expectScheduleError(
      () => scheduler.settle(frameForClaim(dev, { state: 'running', seq: 1, roleId: 'spec-review' })),
      'identity-mismatch',
    );
    await expectScheduleError(
      () => scheduler.settle(frameForClaim(dev, { state: 'running', seq: 1, phase: 'review' })),
      'identity-mismatch',
    );

    // 3. 错误尝试 ID、错误代次、非执行态
    await expectScheduleError(
      () =>
        scheduler.settle(
          frameForClaim(dev, {
            state: 'running',
            seq: 1,
            ref: { ...dev.ref, attemptId: 'att-forged' },
          }),
        ),
      'attempt-mismatch',
    );
    await expectScheduleError(
      () => scheduler.settle(frameForClaim(dev, { state: 'running', seq: 1, ownerEpoch: 2 })),
      'epoch-mismatch',
    );
    await expectScheduleError(
      () => scheduler.settle(frameForClaim(dev, { state: 'present', seq: 1 })),
      'invalid-frame-state',
    );

    // 4. 乱序旧序号不倒退状态；同序号矛盾状态拒绝；终结后拒绝改写为不同终结态
    await scheduler.settle(frameForClaim(dev, { state: 'running', seq: 2 }));
    const afterOldSeq = await scheduler.settle(frameForClaim(dev, { state: 'delivered', seq: 1 }));
    expect(afterOldSeq.tasks['dev']!.currentAttemptState).toBe('running');
    expect(afterOldSeq.tasks['dev']!.lastSeq).toBe(2);

    await expectScheduleError(
      () => scheduler.settle(frameForClaim(dev, { state: 'failed', seq: 2 })),
      'conflicting-sequence',
    );

    await scheduler.settle(frameForClaim(dev, { state: 'succeeded', seq: 3 }));
    await expectScheduleError(
      () => scheduler.settle(frameForClaim(dev, { state: 'failed', seq: 4 })),
      'attempt-already-settled',
    );

    // 5. 损坏快照拒绝读取且绝不被新写入静默覆盖
    const runFile = join(storeDir, 'runs', 'run-auth-1.json');
    const tampered = readFileSync(runFile, 'utf8').replace('"generation":4', '"generation":99');
    writeFileSync(runFile, tampered, { mode: 0o600 });

    const coldScheduler = new Scheduler(new RunStore(storeDir), { ownerEpoch: 3 });
    await expectScheduleError(() => coldScheduler.getRunView('run-auth-1'), 'invalid-run-snapshot');
    expect(readFileSync(runFile, 'utf8')).toBe(tampered);
  });

  it('只读不建目录、并发跨运行争抢与并发双审结算线性化、状态恢复清除旧原因码、未提交临时文件与代次冲突受控', async () => {
    // 1. 只读查询不存在的存储目录不得创建目录
    const untouchedDir = makeStoreDir();
    const coldOnly = new Scheduler(new RunStore(untouchedDir));
    await expectScheduleError(() => coldOnly.getRunView('run-missing'), 'run-not-found');
    expect(existsSync(untouchedDir)).toBe(false);

    // 2. 并发跨运行争抢同一物理根（含软链别名）：恰好一个成功、一个报 workspace-write-conflict
    const repo = makeProjectRepo('bt-conc-xrun-');
    const aliasDir = makeTempDir('bt-conc-alias-');
    const repoLink = join(aliasDir, 'repo-link');
    symlinkSync(repo, repoLink);

    const storeDir = makeStoreDir();
    const store = new RunStore(storeDir);
    const scheduler = new Scheduler(store);
    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-c-1', repoPath: repo, rootBindingId: 'root-a' }));
    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-c-2', repoPath: repoLink, rootBindingId: 'root-b' }));

    const raceResults = await Promise.allSettled([
      scheduler.claim('run-c-1', 'dev', 'req-c-1'),
      scheduler.claim('run-c-2', 'dev', 'req-c-2'),
    ]);
    const won = raceResults.filter(r => r.status === 'fulfilled');
    const blocked = raceResults.filter(r => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(blocked).toHaveLength(1);
    expect((blocked[0] as PromiseRejectedResult).reason).toBeInstanceOf(ScheduleError);
    expect(((blocked[0] as PromiseRejectedResult).reason as ScheduleError).code).toBe('workspace-write-conflict');

    const winnerClaim = (won[0] as PromiseFulfilledResult<Awaited<ReturnType<Scheduler['claim']>>>).value;
    const winnerRunId = winnerClaim.ref.runId;

    // 3. 尝试先报 unknown(timeout) 再恢复 running 时，清除旧 reasonCode
    const afterUnknown = await scheduler.settle(
      frameForClaim(winnerClaim, { state: 'unknown', seq: 1, reasonCode: 'timeout' }),
    );
    expect(afterUnknown.tasks['dev']!.reasonCode).toBe('timeout');
    const afterRecover = await scheduler.settle(frameForClaim(winnerClaim, { state: 'running', seq: 2 }));
    expect(afterRecover.tasks['dev']!.currentAttemptState).toBe('running');
    expect(afterRecover.tasks['dev']!.reasonCode).toBeUndefined();

    // 4. 并发双审结算线性可序列化：两个 settle 返回视图中恰好一个看到汇合触发、generation 严格递增
    await scheduler.settle(frameForClaim(winnerClaim, { state: 'succeeded', seq: 3 }));
    const [specClaim, qualityClaim] = await Promise.all([
      scheduler.claim(winnerRunId, 'spec-review', 'req-c-spec'),
      scheduler.claim(winnerRunId, 'quality-review', 'req-c-quality'),
    ]);
    const [viewA, viewB] = await Promise.all([
      scheduler.settle(frameForClaim(specClaim, { state: 'succeeded', seq: 1 })),
      scheduler.settle(frameForClaim(qualityClaim, { state: 'succeeded', seq: 1 })),
    ]);
    const sortedViews = [viewA, viewB].sort((a, b) => a.generation - b.generation);
    expect(sortedViews[1]!.generation).toBe(sortedViews[0]!.generation + 1);
    expect(sortedViews[0]!.tasks['test']!.ready).toBe(false);
    expect(sortedViews[0]!.joinTriggers).toStrictEqual([]);
    expect(sortedViews[1]!.tasks['test']!.ready).toBe(true);
    expect(sortedViews[1]!.joinTriggers).toStrictEqual(['test']);

    // 5. 未提交临时文件不影响冷启动读回；跨实例旧代次写冲突被拒绝不覆盖
    const runsDir = join(storeDir, 'runs');
    writeFileSync(join(runsDir, '.uncommitted-crash.tmp'), '{broken-json', { mode: 0o600 });
    const storeInstanceA = new RunStore(storeDir);
    const storeInstanceB = new RunStore(storeDir);
    const schedA = new Scheduler(storeInstanceA);
    const schedB = new Scheduler(storeInstanceB);

    // 先让 B 加载缓存旧代次，再由 A 推进代次落盘，随后 B 写入必须以 snapshot-conflict 失败
    const beforeGen = (await schedB.getRunView(winnerRunId)).generation;
    const testClaimA = await schedA.claim(winnerRunId, 'test', 'req-inst-a');
    expect(testClaimA.fresh).toBe(true);
    expect((await schedA.getRunView(winnerRunId)).generation).toBe(beforeGen + 1);
    await expectScheduleError(
      () => schedB.claim(winnerRunId, 'test', 'req-inst-b'),
      'snapshot-conflict',
    );
  });

  it('同进程同存储目录的两个 RunStore 实例共享跨运行写互斥与全局请求去重，写不同根不退化', async () => {
    const repoShared = makeProjectRepo('bt-dual-inst-shared-');
    const repoOther = makeProjectRepo('bt-dual-inst-other-');
    const aliasDir = makeTempDir('bt-dual-inst-alias-');
    const repoSharedLink = join(aliasDir, 'shared-link');
    symlinkSync(repoShared, repoSharedLink);

    const storeDir = makeStoreDir();
    const store1 = new RunStore(storeDir);
    const store2 = new RunStore(storeDir);
    const sched1 = new Scheduler(store1);
    const sched2 = new Scheduler(store2);

    await sched1.registerRun(compileSyntheticRun({ runId: 'run-di-a', repoPath: repoShared, rootBindingId: 'root-a' }));
    await sched1.registerRun(
      compileSyntheticRun({ runId: 'run-di-b', repoPath: repoSharedLink, rootBindingId: 'root-b' }),
    );
    await sched1.registerRun(compileSyntheticRun({ runId: 'run-di-c', repoPath: repoOther, rootBindingId: 'root-c' }));

    // 1. 两个实例均先预读所有运行快照，第一实例认领 A 后，第二实例认领同物理根 B 不得拿到 fresh=true
    await sched1.getRunView('run-di-a');
    await sched1.getRunView('run-di-b');
    await sched2.getRunView('run-di-a');
    await sched2.getRunView('run-di-b');
    await sched2.getRunView('run-di-c');

    const claimA = await sched1.claim('run-di-a', 'dev', 'req-di-a');
    expect(claimA.fresh).toBe(true);
    await expectScheduleError(
      () => sched2.claim('run-di-b', 'dev', 'req-di-b'),
      'workspace-write-conflict',
    );

    // 2. 写不同物理根 C 的原有行为不退化
    const claimC = await sched2.claim('run-di-c', 'dev', 'req-di-c');
    expect(claimC.fresh).toBe(true);

    // 3. 末端为软链的 storeDir 必须被受限目录校验拒绝（unsafe-store）；
    //    而经父目录软链或等价路径变体指向同一真实 0700 存储目录的实例共享进程锁与最新占用
    const storeAliasDir = makeTempDir('bt-store-link-');
    const storeDirLink = join(storeAliasDir, 'state-link');
    symlinkSync(storeDir, storeDirLink);
    await expectScheduleError(
      () => new Scheduler(new RunStore(storeDirLink)).claim('run-di-b', 'dev', 'req-di-b-symlink-leaf'),
      'unsafe-store',
    );

    const parentLink = join(storeAliasDir, 'parent-link');
    symlinkSync(join(storeDir, '..'), parentLink);
    const viaParentLinkStoreDir = join(parentLink, 'state');
    const schedParentAlias = new Scheduler(new RunStore(viaParentLinkStoreDir));
    await expectScheduleError(
      () => schedParentAlias.claim('run-di-b', 'dev', 'req-di-b-parent-alias'),
      'workspace-write-conflict',
    );

    // 4. 两个实例并发竞争同一任务（不同请求绝不双领；相同请求只给一次 fresh）
    const repoRace = makeProjectRepo('bt-dual-inst-race-');
    const raceStoreDir = makeStoreDir();
    const raceSeed = new Scheduler(new RunStore(raceStoreDir));
    await raceSeed.registerRun(compileSyntheticRun({ runId: 'run-di-race1', repoPath: repoRace }));
    await raceSeed.registerRun(
      compileSyntheticRun({ runId: 'run-di-race1b', repoPath: makeProjectRepo('bt-dual-inst-race1b-') }),
    );
    await raceSeed.registerRun(
      compileSyntheticRun({ runId: 'run-di-race2', repoPath: makeProjectRepo('bt-dual-inst-race2-') }),
    );
    await raceSeed.registerRun(
      compileSyntheticRun({ runId: 'run-di-race3', repoPath: makeProjectRepo('bt-dual-inst-race3-') }),
    );

    const racerA = new Scheduler(new RunStore(raceStoreDir));
    const racerB = new Scheduler(new RunStore(raceStoreDir));
    const sameTaskDiffReq = await Promise.allSettled([
      racerA.claim('run-di-race1', 'dev', 'req-dual-racer-1'),
      racerB.claim('run-di-race1', 'dev', 'req-dual-racer-2'),
    ]);
    expect(sameTaskDiffReq.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(sameTaskDiffReq.filter(r => r.status === 'rejected')).toHaveLength(1);

    const sameTaskSameReq = await Promise.all([
      new Scheduler(new RunStore(raceStoreDir)).claim('run-di-race1b', 'dev', 'req-dual-same'),
      new Scheduler(new RunStore(raceStoreDir)).claim('run-di-race1b', 'dev', 'req-dual-same'),
    ]);
    expect(sameTaskSameReq[0]!.ref.attemptId).toBe(sameTaskSameReq[1]!.ref.attemptId);
    expect(sameTaskSameReq.filter(c => c.fresh)).toHaveLength(1);

    // 5. 两个实例并发以相同 requestId 跨不同物理根运行认领，只能一个成功、另一个报 request-conflict
    const crossRunSameReq = await Promise.allSettled([
      new Scheduler(new RunStore(raceStoreDir)).claim('run-di-race2', 'dev', 'req-cross-same'),
      new Scheduler(new RunStore(raceStoreDir)).claim('run-di-race3', 'dev', 'req-cross-same'),
    ]);
    const crossWins = crossRunSameReq.filter(r => r.status === 'fulfilled');
    const crossFails = crossRunSameReq.filter(r => r.status === 'rejected');
    expect(crossWins).toHaveLength(1);
    expect(crossFails).toHaveLength(1);
    expect((crossFails[0] as PromiseRejectedResult).reason).toBeInstanceOf(ScheduleError);
    expect(((crossFails[0] as PromiseRejectedResult).reason as ScheduleError).code).toBe('request-conflict');

    // 6. 写入已落盘但事务返回失败后，缓存绝不对其他运行给出虚假无占用结论
    const partialRepo = makeProjectRepo('bt-partial-repo-');
    const partialStoreDir = makeStoreDir();
    const partialStore = new RunStore(partialStoreDir);
    const partialSched = new Scheduler(partialStore);
    await partialSched.registerRun(compileSyntheticRun({ runId: 'run-p-1', repoPath: partialRepo }));
    await partialSched.registerRun(
      compileSyntheticRun({ runId: 'run-p-2', repoPath: makeProjectRepo('bt-partial-other-') }),
    );
    await partialSched.registerRun(compileSyntheticRun({ runId: 'run-p-3', repoPath: partialRepo }));

    // 在事务回调内改变 run-p-2 权限，使提交阶段按字典序先真实落盘 run-p-1（写入活动占用），再写 run-p-2 时触发失败
    const runP2File = join(partialStoreDir, 'runs', 'run-p-2.json');
    restoreModes.push({ path: runP2File, mode: 0o600 });

    await expectScheduleError(
      () =>
        partialStore.transact(tx => {
          const run1 = tx.runs.get('run-p-1')!;
          const devUnit = run1.plan.units.find(u => u.unitId === 'dev')!;
          const attId = 'att-partial-1';
          tx.putRun({
            ...run1,
            tasks: { ...run1.tasks, dev: { state: 'running', currentAttemptId: attId } },
            attempts: {
              ...run1.attempts,
              [attId]: {
                ref: { projectId: run1.plan.project.projectId, runId: 'run-p-1', taskId: 'dev', attemptId: attId },
                backend: run1.plan.backend,
                roleId: devUnit.roleId,
                roleInstanceId: devUnit.roleInstanceId,
                contextId: devUnit.contextId,
                phase: devUnit.phase,
                cli: devUnit.cli,
                modelGroup: devUnit.modelGroup,
                permissions: [...devUnit.permissions],
                rootSafe: devUnit.rootSafe,
                workspaceBindingId: devUnit.workspaceBindingId,
                workspaceKey: devUnit.workspaceKey,
                readScopes: [...devUnit.readScopes],
                writeScopes: [...devUnit.writeScopes],
                ownerEpoch: 1,
                requestId: 'req-partial-1',
                claimedAt: 1_800_000_000_000,
                state: 'starting',
                lastSeq: 0,
              },
            },
            requests: { ...run1.requests, 'req-partial-1': { taskId: 'dev', attemptId: attId } },
          });
          tx.putRun({ ...tx.runs.get('run-p-2')! });
          chmodSync(runP2File, 0o644);
        }),
      'unsafe-store',
    );

    // 确认 run-p-1 确实已落盘（generation 递增至 2）；恢复 run-p-2 权限后，原实例与新实例都必须看到真实写占用
    const persistedRunP1 = JSON.parse(readFileSync(join(partialStoreDir, 'runs', 'run-p-1.json'), 'utf8')) as {
      generation: number;
    };
    expect(persistedRunP1.generation).toBe(2);
    chmodSync(runP2File, 0o600);
    await expectScheduleError(
      () => partialSched.claim('run-p-3', 'dev', 'req-partial-3'),
      'workspace-write-conflict',
    );
    await expectScheduleError(
      () => new Scheduler(new RunStore(partialStoreDir)).claim('run-p-3', 'dev', 'req-partial-3-b'),
      'workspace-write-conflict',
    );
  });

  it('活动尝试与任务状态矛盾时拒绝二次认领与释放写占用，并校验尝试归属与孤儿活动尝试', async () => {
    const repo = makeProjectRepo('bt-inconsistent-');
    const storeDir = makeStoreDir();
    const store = new RunStore(storeDir);
    const scheduler = new Scheduler(store);
    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-inc-1', repoPath: repo }));
    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-inc-2', repoPath: repo }));

    const firstClaim = await scheduler.claim('run-inc-1', 'dev', 'req-inc-first');
    expect(firstClaim.fresh).toBe(true);

    // 1. 与旧 ready 人工门禁相同 transact 手法：任务有活动尝试时强行标为 ready（保留 currentAttemptId 和活动 attempt）
    await expectScheduleError(
      () =>
        store.transact(tx => {
          const current = tx.runs.get('run-inc-1')!;
          tx.putRun({
            ...current,
            tasks: {
              ...current.tasks,
              dev: { state: 'ready', currentAttemptId: firstClaim.ref.attemptId },
            },
          });
        }),
      'invalid-run-snapshot',
    );

    // 2. 删去 currentAttemptId 但遗留活动 attempt 同样拒绝
    await expectScheduleError(
      () =>
        store.transact(tx => {
          const current = tx.runs.get('run-inc-1')!;
          tx.putRun({
            ...current,
            tasks: {
              ...current.tasks,
              dev: { state: 'ready' },
            },
          });
        }),
      'invalid-run-snapshot',
    );

    // 3. 将其他任务的 currentAttemptId 指向属于 dev 的尝试同样拒绝
    await expectScheduleError(
      () =>
        store.transact(tx => {
          const current = tx.runs.get('run-inc-1')!;
          tx.putRun({
            ...current,
            tasks: {
              ...current.tasks,
              'spec-review': { state: 'running', currentAttemptId: firstClaim.ref.attemptId },
            },
          });
        }),
      'invalid-run-snapshot',
    );

    // 拒绝矛盾写入后，原有活动认领仍生效：不得出现第二个 fresh，且另一运行无法拿到同写占用
    await expectScheduleError(
      () => scheduler.claim('run-inc-1', 'dev', 'req-inc-second'),
      'task-already-claimed',
    );
    await expectScheduleError(
      () => scheduler.claim('run-inc-2', 'dev', 'req-inc-other-run'),
      'workspace-write-conflict',
    );

    // 4. 磁盘上直接构造带合法 checksum 的矛盾快照（tasks.dev.state='ready' 但保留活动 attempt），冷读回必须拒绝
    const runFile = join(storeDir, 'runs', 'run-inc-1.json');
    const diskObj = JSON.parse(readFileSync(runFile, 'utf8')) as Record<string, unknown>;
    const { checksum: _oldChecksum, ...payload } = diskObj;
    const tamperedPayload = {
      ...payload,
      tasks: {
        ...(payload['tasks'] as Record<string, unknown>),
        dev: { state: 'ready', currentAttemptId: firstClaim.ref.attemptId },
      },
    };
    const forgedChecksum = createHash('sha256').update(JSON.stringify(tamperedPayload)).digest('hex');
    writeFileSync(runFile, JSON.stringify({ ...tamperedPayload, checksum: forgedChecksum }), { mode: 0o600 });

    const coldScheduler = new Scheduler(new RunStore(storeDir));
    await expectScheduleError(
      () => coldScheduler.claim('run-inc-1', 'dev', 'req-inc-after-tamper'),
      'invalid-run-snapshot',
    );
    await expectScheduleError(
      () => coldScheduler.claim('run-inc-2', 'dev', 'req-inc-other-after-tamper'),
      'invalid-run-snapshot',
    );
  });

  it('请求 ID 与 Object.prototype 继承属性重名（constructor、toString、valueOf）时正常认领、重放并拒跨目标复用', async () => {
    const repo = makeProjectRepo('bt-proto-req-');
    const storeDir = makeStoreDir();
    const scheduler = new Scheduler(new RunStore(storeDir));
    await scheduler.registerRun(compileSyntheticRun({ runId: 'run-proto-1', repoPath: repo }));
    await scheduler.registerRun(
      compileSyntheticRun({ runId: 'run-proto-2', repoPath: makeProjectRepo('bt-proto-req2-') }),
    );

    // 首次认领：constructor 不得误判为 request-conflict
    const first = await scheduler.claim('run-proto-1', 'dev', 'constructor');
    expect(first.fresh).toBe(true);
    expect(first.requestId).toBe('constructor');

    // 同目标重放：复用同一尝试且 fresh=false
    const replay = await scheduler.claim('run-proto-1', 'dev', 'constructor');
    expect(replay.ref.attemptId).toBe(first.ref.attemptId);
    expect(replay.fresh).toBe(false);

    // 跨任务、跨运行复用 constructor 必须抛 request-conflict
    await expectScheduleError(
      () => scheduler.claim('run-proto-1', 'spec-review', 'constructor'),
      'request-conflict',
    );
    await expectScheduleError(
      () => scheduler.claim('run-proto-2', 'dev', 'constructor'),
      'request-conflict',
    );

    // 推进至双审后，验证 toString 与 valueOf 同样正常认领并在冷启动后幂等重放
    await scheduler.settle(frameForClaim(first, { state: 'succeeded', seq: 1 }));
    const specClaim = await scheduler.claim('run-proto-1', 'spec-review', 'toString');
    const qualityClaim = await scheduler.claim('run-proto-1', 'quality-review', 'valueOf');
    expect(specClaim.fresh).toBe(true);
    expect(qualityClaim.fresh).toBe(true);

    const restarted = new Scheduler(new RunStore(storeDir));
    const specReplay = await restarted.claim('run-proto-1', 'spec-review', 'toString');
    expect(specReplay.ref.attemptId).toBe(specClaim.ref.attemptId);
    expect(specReplay.fresh).toBe(false);
    await expectScheduleError(
      () => restarted.claim('run-proto-1', 'quality-review', 'toString'),
      'request-conflict',
    );
  });
});
