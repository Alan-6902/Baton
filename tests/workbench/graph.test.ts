import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectRef } from '../../src/workbench/contracts.js';
import { compileRun, promoteReadyTasks } from '../../src/workbench/schedule/graph.js';
import {
  ScheduleCompileError,
  type Backend,
  type CompileRunOptions,
  type Flow,
  type Team,
} from '../../src/workbench/schedule/types.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeProjectRepo(prefix = 'bt-graph-repo-', worktreeFile = false): string {
  const dir = makeTempDir(prefix);
  if (worktreeFile) {
    writeFileSync(join(dir, '.git'), 'gitdir: /synthetic/gitdir\n');
  } else {
    mkdirSync(join(dir, '.git'));
  }
  return dir;
}

function createCompileOptions(
  runId?: string,
  extraRoots?: Readonly<Record<string, string>>,
): CompileRunOptions {
  const workspaceRoots: Record<string, string> = {
    'root-main': makeProjectRepo('bt-root-main-'),
    ...extraRoots,
  };
  return runId !== undefined ? { runId, workspaceRoots } : { workspaceRoots };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

// 合成夹具：只使用中性阶段名（dev、spec-review、quality-review、test），不含任何真实流程资产。
function createBaseProject(): ProjectRef {
  return { projectId: 'project-alpha', rootBindingId: 'root-main' };
}

function createDualReviewFlow(): Flow {
  return {
    id: 'synthetic-dual-review',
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
        requiredPermissions: ['read', 'execute'],
        maxPermissions: ['read', 'execute'],
        readScopes: ['src', 'tests'],
        writeScopes: [],
      },
    ],
    parallelGroups: [
      { id: 'dual-review', stepIds: ['spec-review', 'quality-review'] },
    ],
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

function expectCompileError(fn: () => unknown, code: string, forbiddenSecret?: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ScheduleCompileError);
  expect((caught as ScheduleCompileError).code).toBe(code);
  expect((caught as Error).message).toBe(code);
  if (forbiddenSecret) {
    expect((caught as Error).message).not.toContain(forbiddenSecret);
  }
}

describe('dualReview', () => {
  it.each<Backend>(['local', 'orca'])('在 %s 后端编译双审并分配两个独立上下文，非冲突双审同时就绪', backend => {
    const options = createCompileOptions('run-dual-1');
    const plan = compileRun(
      createDualReviewFlow(),
      createDualReviewTeam(),
      createBaseProject(),
      backend,
      options,
    );

    expect(plan.runId).toBe('run-dual-1');
    expect(plan.backend).toBe(backend);
    expect(plan.project).toStrictEqual({ projectId: 'project-alpha', rootBindingId: 'root-main' });
    expect(plan.versions).toStrictEqual({
      planSchemaVersion: 1,
      flowId: 'synthetic-dual-review',
      flowVersion: '1.0.0',
      teamId: 'team-alpha',
      teamVersion: '2.1.0',
      rulesVersion: 'rules-2026-12',
    });

    const specReview = plan.units.find(unit => unit.unitId === 'spec-review');
    const qualityReview = plan.units.find(unit => unit.unitId === 'quality-review');
    expect(specReview).toBeDefined();
    expect(qualityReview).toBeDefined();
    expect(specReview!.contextId).not.toBe(qualityReview!.contextId);
    expect(specReview!.roleInstanceId).not.toBe(qualityReview!.roleInstanceId);
    expect(specReview!.readScopes).toStrictEqual(['docs', 'src']);
    expect(specReview!.writeScopes).toStrictEqual([]);
    expect(qualityReview!.readScopes).toStrictEqual(['src', 'tests']);
    expect(qualityReview!.writeScopes).toStrictEqual([]);
    expect(JSON.stringify(plan)).not.toContain(options.workspaceRoots!['root-main']!);

    const initial = promoteReadyTasks(plan, {});
    expect(initial.readyUnitIds).toStrictEqual(['dev']);

    const afterDev = promoteReadyTasks(plan, { dev: 'succeeded' });
    expect(afterDev.readyUnitIds).toStrictEqual(['spec-review', 'quality-review']);
    expect(afterDev.states['test']).toBe('pending');
  });

  it('所有必经前置成功才汇合放行；一名审查员失败或运行中不放行下游，但不阻断其他独立分支', () => {
    const flow = createDualReviewFlow();
    const [devStep, specStep, qualityStep, testStep] = flow.steps;
    const withIndependentBranch: Flow = {
      ...flow,
      steps: [
        devStep!,
        specStep!,
        qualityStep!,
        {
          id: 'spec-followup',
          phase: 'review',
          roleId: 'spec-review',
          dependsOn: ['spec-review'],
          requiredPermissions: ['read'],
          maxPermissions: ['read'],
          readScopes: ['docs'],
          writeScopes: [],
        },
        testStep!,
      ],
    };

    const plan = compileRun(
      withIndependentBranch,
      createDualReviewTeam(),
      createBaseProject(),
      'local',
      createCompileOptions('run-join-1'),
    );

    const oneRunning = promoteReadyTasks(plan, {
      dev: 'succeeded',
      'spec-review': 'succeeded',
      'quality-review': 'running',
    });
    expect(oneRunning.readyUnitIds).toStrictEqual(['spec-followup']);
    expect(oneRunning.states['test']).toBe('pending');

    const oneFailed = promoteReadyTasks(plan, {
      dev: 'succeeded',
      'spec-review': 'succeeded',
      'quality-review': 'failed',
    });
    expect(oneFailed.readyUnitIds).toStrictEqual(['spec-followup']);
    expect(oneFailed.states['test']).toBe('pending');

    const branchDoneButPeerFailed = promoteReadyTasks(plan, {
      dev: 'succeeded',
      'spec-review': 'succeeded',
      'spec-followup': 'succeeded',
      'quality-review': 'failed',
    });
    expect(branchDoneButPeerFailed.readyUnitIds).toStrictEqual([]);
    expect(branchDoneButPeerFailed.states['test']).toBe('pending');

    const bothSucceeded = promoteReadyTasks(plan, {
      dev: 'succeeded',
      'spec-review': 'succeeded',
      'quality-review': 'succeeded',
      'spec-followup': 'succeeded',
    });
    expect(bothSucceeded.readyUnitIds).toStrictEqual(['test']);
  });

  it('只展开内置流程允许的并行段：流程未允许或团队未允许并行时均保持串行', () => {
    const noFlowParallel: Flow = {
      ...createDualReviewFlow(),
      parallelGroups: [],
    };
    const serializedByFlow = compileRun(
      noFlowParallel,
      createDualReviewTeam(),
      createBaseProject(),
      'local',
      createCompileOptions('run-serial-flow'),
    );
    const qualityUnit = serializedByFlow.units.find(u => u.unitId === 'quality-review')!;
    expect(qualityUnit.serializedAfter).toContainEqual({
      afterUnitId: 'spec-review',
      reason: 'flow-parallel-not-allowed',
    });
    expect(promoteReadyTasks(serializedByFlow, { dev: 'succeeded' }).readyUnitIds).toStrictEqual(['spec-review']);
    expect(
      promoteReadyTasks(serializedByFlow, { dev: 'succeeded', 'spec-review': 'succeeded' }).readyUnitIds,
    ).toStrictEqual(['quality-review']);

    const noTeamParallel: Team = {
      ...createDualReviewTeam(),
      parallelRoles: [],
    };
    const serializedByTeam = compileRun(
      createDualReviewFlow(),
      noTeamParallel,
      createBaseProject(),
      'local',
      createCompileOptions('run-serial-team'),
    );
    expect(serializedByTeam.units.find(u => u.unitId === 'quality-review')!.serializedAfter).toContainEqual({
      afterUnitId: 'spec-review',
      reason: 'team-parallel-not-allowed',
    });
    expect(promoteReadyTasks(serializedByTeam, { dev: 'succeeded' }).readyUnitIds).toStrictEqual(['spec-review']);
  });

  it('多个单元写同一工作区时强制串行；写不同真实工作区才允许并行', () => {
    const repoA = makeProjectRepo('bt-repo-a-');
    const repoB = makeProjectRepo('bt-repo-b-', true);

    const parallelWritersFlow: Flow = {
      id: 'writers-flow',
      version: '1.0.0',
      steps: [
        {
          id: 'dev-a',
          phase: 'implement',
          roleId: 'dev-a',
          dependsOn: [],
          requiredPermissions: ['read', 'write'],
          readScopes: ['src'],
          writeScopes: ['src/a'],
          workspaceBindingId: 'root-main',
        },
        {
          id: 'dev-b',
          phase: 'implement',
          roleId: 'dev-b',
          dependsOn: [],
          requiredPermissions: ['read', 'write'],
          readScopes: ['src'],
          writeScopes: ['src/b'],
          workspaceBindingId: 'root-main',
        },
      ],
      parallelGroups: [{ id: 'writers', stepIds: ['dev-a', 'dev-b'] }],
    };

    const writersTeam: Team = {
      id: 'team-writers',
      version: '1.0.0',
      roles: [
        { roleId: 'dev-a', cli: 'claude', modelGroup: 'mg-code', count: 1, permissions: ['read', 'write'] },
        { roleId: 'dev-b', cli: 'codex', modelGroup: 'mg-code', count: 1, permissions: ['read', 'write'] },
      ],
      parallelRoles: [['dev-a', 'dev-b']],
    };

    const sameWorkspacePlan = compileRun(parallelWritersFlow, writersTeam, createBaseProject(), 'local', {
      runId: 'run-same-ws',
      workspaceRoots: { 'root-main': repoA },
    });
    expect(sameWorkspacePlan.units.find(u => u.unitId === 'dev-b')!.serializedAfter).toContainEqual({
      afterUnitId: 'dev-a',
      reason: 'workspace-write-conflict',
    });
    expect(promoteReadyTasks(sameWorkspacePlan, {}).readyUnitIds).toStrictEqual(['dev-a']);
    expect(promoteReadyTasks(sameWorkspacePlan, { 'dev-a': 'running' }).readyUnitIds).toStrictEqual([]);
    expect(promoteReadyTasks(sameWorkspacePlan, { 'dev-a': 'succeeded' }).readyUnitIds).toStrictEqual(['dev-b']);

    // 活跃写租约占用同一工作区时，promoteReadyTasks 同样不放行
    const blockedByActiveLease = promoteReadyTasks(sameWorkspacePlan, {}, {
      activeWriteWorkspaces: new Set([sameWorkspacePlan.units[0]!.workspaceKey]),
    });
    expect(blockedByActiveLease.readyUnitIds).toStrictEqual([]);

    // 两个独立真实工作区（含 linked worktree 风格的 .git 文件）允许同时写并行
    const splitWorkspaceFlow: Flow = {
      ...parallelWritersFlow,
      steps: [
        parallelWritersFlow.steps[0]!,
        { ...parallelWritersFlow.steps[1]!, workspaceBindingId: 'root-wt-b' },
      ],
    };
    const splitPlan = compileRun(splitWorkspaceFlow, writersTeam, createBaseProject(), 'local', {
      runId: 'run-split-ws',
      workspaceRoots: { 'root-main': repoA, 'root-wt-b': repoB },
    });
    expect(promoteReadyTasks(splitPlan, {}).readyUnitIds).toStrictEqual(['dev-a', 'dev-b']);

    // 两个不同绑定 ID 通过软链指向同一真实目录时，仍识别为同一真实工作区并串行，且 RunPlan 不含物理路径
    const aliasParent = makeTempDir('bt-alias-');
    const symlinkToRepoA = join(aliasParent, 'repo-a-link');
    symlinkSync(repoA, symlinkToRepoA);

    const aliasedPlan = compileRun(splitWorkspaceFlow, writersTeam, createBaseProject(), 'local', {
      runId: 'run-alias-ws',
      workspaceRoots: { 'root-main': repoA, 'root-wt-b': symlinkToRepoA },
    });
    expect(aliasedPlan.units.find(u => u.unitId === 'dev-b')!.serializedAfter).toContainEqual({
      afterUnitId: 'dev-a',
      reason: 'workspace-write-conflict',
    });
    expect(promoteReadyTasks(aliasedPlan, {}).readyUnitIds).toStrictEqual(['dev-a']);
    expect(JSON.stringify(aliasedPlan)).not.toContain(repoA);
    expect(JSON.stringify(aliasedPlan)).not.toContain(symlinkToRepoA);
  });

  it('手动入口不可自动推进，前置全绿后仍停在人工门禁等待显式确认', () => {
    const base = createDualReviewFlow();
    const manualFlow: Flow = {
      ...base,
      steps: base.steps.map(step => (step.id === 'test' ? { ...step, entry: 'manual' as const } : step)),
      manualEntries: ['test'],
    };

    const plan = compileRun(
      manualFlow,
      createDualReviewTeam(),
      createBaseProject(),
      'local',
      createCompileOptions('run-manual-1'),
    );

    const readyCheck = promoteReadyTasks(plan, {
      dev: 'succeeded',
      'spec-review': 'succeeded',
      'quality-review': 'succeeded',
    });
    expect(readyCheck.readyUnitIds).toStrictEqual([]);
    expect(readyCheck.blockedManualUnitIds).toStrictEqual(['test']);
    expect(readyCheck.states['test']).toBe('waiting-manual');

    // 仅在提供显式人工确认句柄后放行（合成测试输入，不代表真实批准凭据）
    const approved = promoteReadyTasks(
      plan,
      { dev: 'succeeded', 'spec-review': 'succeeded', 'quality-review': 'succeeded' },
      { manualApprovals: new Set(['test']) },
    );
    expect(approved.readyUnitIds).toStrictEqual(['test']);
    expect(approved.blockedManualUnitIds).toStrictEqual([]);

    // 即使提前给了人工确认，前置未完成也不放行
    const premature = promoteReadyTasks(
      plan,
      { dev: 'succeeded', 'spec-review': 'succeeded', 'quality-review': 'running' },
      { manualApprovals: new Set(['test']) },
    );
    expect(premature.readyUnitIds).toStrictEqual([]);
    expect(premature.states['test']).toBe('pending');
  });

  it('修改原模板和输入对象不影响已编译运行，且 RunPlan 自身深度不可变', () => {
    const flow = createDualReviewFlow() as {
      id: string;
      version: string;
      steps: Array<{
        id: string;
        phase: string;
        roleId: string;
        dependsOn: string[];
        requiredPermissions: string[];
        maxPermissions?: string[];
        readScopes: string[];
        writeScopes: string[];
      }>;
      parallelGroups: Array<{ id: string; stepIds: string[] }>;
    };
    const team = createDualReviewTeam() as {
      id: string;
      version: string;
      rulesVersion: string;
      roles: Array<{
        roleId: string;
        cli: 'claude' | 'codex' | 'pi' | 'agy';
        modelGroup: string;
        count: number;
        permissions: string[];
        maxPermissions?: string[];
      }>;
      parallelRoles: Array<[string, string]>;
    };
    const project = createBaseProject();
    const repo = makeProjectRepo('bt-immutable-');
    const workspaceRoots: Record<string, string> = { 'root-main': repo };

    const plan = compileRun(flow as Flow, team as Team, project, 'local', {
      runId: 'run-immutable',
      workspaceRoots,
    });
    const snapshotBefore = JSON.stringify(plan);

    // 篡改所有原模板输入与工作区映射
    flow.version = '9.9.9';
    flow.steps[0]!.writeScopes.push('extra');
    flow.steps[1]!.dependsOn.push('test');
    flow.parallelGroups.length = 0;
    team.version = '9.9.9';
    team.rulesVersion = 'rules-mutated';
    team.roles[1]!.modelGroup = 'mg-mutated';
    team.roles[1]!.permissions.push('write');
    team.parallelRoles.length = 0;
    project.rootBindingId = 'root-mutated';
    workspaceRoots['root-main'] = '/mutated/path';

    expect(JSON.stringify(plan)).toBe(snapshotBefore);
    expect(JSON.stringify(plan)).not.toContain(repo);
    expect(plan.versions.flowVersion).toBe('1.0.0');
    expect(plan.versions.teamVersion).toBe('2.1.0');
    expect(plan.project.rootBindingId).toBe('root-main');
    expect(() => {
      (plan as { backend: string }).backend = 'orca';
    }).toThrow(TypeError);
    expect(() => {
      (plan.units[0]!.writeScopes as string[]).push('hack');
    }).toThrow(TypeError);
  });

  it('同一步骤多实例在允许并行段时展开多个独立上下文，缺人时编译失败', () => {
    const multiInstanceFlow: Flow = {
      id: 'multi-review',
      version: '1.0.0',
      steps: [
        {
          id: 'review',
          phase: 'review',
          roleId: 'reviewer',
          dependsOn: [],
          requiredPermissions: ['read'],
          maxPermissions: ['read'],
          instances: 2,
          readScopes: ['src'],
          writeScopes: [],
        },
      ],
      parallelGroups: [{ id: 'review-pair', stepIds: ['review'] }],
    };

    const enoughTeam: Team = {
      id: 'team-two-reviewers',
      version: '1.0.0',
      roles: [
        {
          roleId: 'reviewer',
          cli: 'claude',
          modelGroup: 'mg-review',
          count: 2,
          instanceIds: ['rev-a', 'rev-b'],
          permissions: ['read'],
          maxPermissions: ['read'],
        },
      ],
      parallelRoles: [['reviewer', 'reviewer']],
    };

    const plan = compileRun(
      multiInstanceFlow,
      enoughTeam,
      createBaseProject(),
      'local',
      createCompileOptions('run-multi-1'),
    );
    expect(plan.units.map(u => u.unitId)).toStrictEqual(['review-1', 'review-2']);
    expect(plan.units[0]!.contextId).not.toBe(plan.units[1]!.contextId);
    expect(plan.units.map(u => u.roleInstanceId)).toStrictEqual(['rev-a', 'rev-b']);
    expect(promoteReadyTasks(plan, {}).readyUnitIds).toStrictEqual(['review-1', 'review-2']);

    const oneReviewerTeam: Team = {
      ...enoughTeam,
      roles: [{ ...enoughTeam.roles[0]!, count: 1, instanceIds: ['rev-a'] }],
    };
    expectCompileError(
      () => compileRun(multiInstanceFlow, oneReviewerTeam, createBaseProject(), 'local', createCompileOptions()),
      'insufficient-members',
    );
  });

  it('缺人：缺失角色、人数为 0、并行段共用单人角色均失败', () => {
    const missingRoleTeam: Team = {
      ...createDualReviewTeam(),
      roles: createDualReviewTeam().roles.filter(r => r.roleId !== 'quality-review'),
      parallelRoles: [],
    };
    expectCompileError(
      () => compileRun(createDualReviewFlow(), missingRoleTeam, createBaseProject(), 'local', createCompileOptions()),
      'missing-role',
    );

    const zeroCountTeam: Team = {
      ...createDualReviewTeam(),
      roles: createDualReviewTeam().roles.map(r => (r.roleId === 'spec-review' ? { ...r, count: 0 } : r)),
    };
    expectCompileError(
      () => compileRun(createDualReviewFlow(), zeroCountTeam, createBaseProject(), 'local', createCompileOptions()),
      'insufficient-members',
    );

    // 两个并行双审步骤共用同一角色名 reviewer，但团队仅配 1 人
    const sharedRoleFlow: Flow = {
      ...createDualReviewFlow(),
      steps: createDualReviewFlow().steps.map(s =>
        s.id === 'spec-review' || s.id === 'quality-review' ? { ...s, roleId: 'reviewer' } : s,
      ),
    };
    const sharedRoleShortTeam: Team = {
      id: 'team-short',
      version: '1.0.0',
      roles: [
        { roleId: 'dev', cli: 'claude', modelGroup: 'mg-code', count: 1, permissions: ['read', 'write', 'execute'] },
        { roleId: 'reviewer', cli: 'claude', modelGroup: 'mg-review', count: 1, permissions: ['read'], maxPermissions: ['read'] },
        { roleId: 'test', cli: 'pi', modelGroup: 'mg-verify', count: 1, permissions: ['read', 'execute'] },
      ],
      parallelRoles: [['reviewer', 'reviewer']],
    };
    expectCompileError(
      () => compileRun(sharedRoleFlow, sharedRoleShortTeam, createBaseProject(), 'local', createCompileOptions()),
      'insufficient-members',
    );
  });

  it('循环依赖：自环、二元环与三元环均以 dependency-cycle 拒绝', () => {
    const selfLoop: Flow = {
      id: 'self-loop',
      version: '1.0.0',
      steps: [
        {
          id: 'dev',
          phase: 'implement',
          roleId: 'dev',
          dependsOn: ['dev'],
          requiredPermissions: ['read'],
          readScopes: ['src'],
          writeScopes: [],
        },
      ],
    };
    expectCompileError(
      () => compileRun(selfLoop, createDualReviewTeam(), createBaseProject(), 'local', createCompileOptions()),
      'dependency-cycle',
    );

    const twoCycle: Flow = {
      id: 'two-cycle',
      version: '1.0.0',
      steps: [
        {
          id: 'spec-review',
          phase: 'review',
          roleId: 'spec-review',
          dependsOn: ['quality-review'],
          requiredPermissions: ['read'],
          readScopes: ['src'],
          writeScopes: [],
        },
        {
          id: 'quality-review',
          phase: 'review',
          roleId: 'quality-review',
          dependsOn: ['spec-review'],
          requiredPermissions: ['read'],
          readScopes: ['src'],
          writeScopes: [],
        },
      ],
    };
    expectCompileError(
      () => compileRun(twoCycle, createDualReviewTeam(), createBaseProject(), 'local', createCompileOptions()),
      'dependency-cycle',
    );

    const threeCycle: Flow = {
      id: 'three-cycle',
      version: '1.0.0',
      steps: [
        {
          id: 'dev',
          phase: 'implement',
          roleId: 'dev',
          dependsOn: ['test'],
          requiredPermissions: ['read'],
          readScopes: ['src'],
          writeScopes: [],
        },
        {
          id: 'spec-review',
          phase: 'review',
          roleId: 'spec-review',
          dependsOn: ['dev'],
          requiredPermissions: ['read'],
          readScopes: ['src'],
          writeScopes: [],
        },
        {
          id: 'test',
          phase: 'verify',
          roleId: 'test',
          dependsOn: ['spec-review'],
          requiredPermissions: ['read'],
          readScopes: ['src'],
          writeScopes: [],
        },
      ],
    };
    expectCompileError(
      () => compileRun(threeCycle, createDualReviewTeam(), createBaseProject(), 'local', createCompileOptions()),
      'dependency-cycle',
    );
  });

  it('重复实例与重复定义：重名角色、重复实例 ID、双审绑定同实例、重名步骤均失败', () => {
    const dupRoleTeam: Team = {
      ...createDualReviewTeam(),
      roles: [...createDualReviewTeam().roles, createDualReviewTeam().roles[0]!],
    };
    expectCompileError(
      () => compileRun(createDualReviewFlow(), dupRoleTeam, createBaseProject(), 'local', createCompileOptions()),
      'duplicate-role',
    );

    const dupInstanceInRoleTeam: Team = {
      ...createDualReviewTeam(),
      roles: createDualReviewTeam().roles.map(r =>
        r.roleId === 'spec-review' ? { ...r, count: 2, instanceIds: ['dup-1', 'dup-1'] } : r,
      ),
    };
    expectCompileError(
      () =>
        compileRun(
          createDualReviewFlow(),
          dupInstanceInRoleTeam,
          createBaseProject(),
          'local',
          createCompileOptions(),
        ),
      'duplicate-role-instance',
    );

    const dupInstanceAcrossRolesTeam: Team = {
      ...createDualReviewTeam(),
      roles: createDualReviewTeam().roles.map(r =>
        r.roleId === 'spec-review' || r.roleId === 'quality-review'
          ? { ...r, instanceIds: ['shared-inst'] }
          : r,
      ),
    };
    expectCompileError(
      () =>
        compileRun(
          createDualReviewFlow(),
          dupInstanceAcrossRolesTeam,
          createBaseProject(),
          'local',
          createCompileOptions(),
        ),
      'duplicate-role-instance',
    );

    // 显式把并行双审绑定到同一实例 ID
    const sharedInstanceFlow: Flow = {
      ...createDualReviewFlow(),
      steps: createDualReviewFlow().steps.map(s =>
        s.id === 'spec-review' || s.id === 'quality-review'
          ? { ...s, roleId: 'reviewer', roleInstanceId: 'rev-1' }
          : s,
      ),
    };
    const twoReviewerTeam: Team = {
      id: 'team-two',
      version: '1.0.0',
      roles: [
        { roleId: 'dev', cli: 'claude', modelGroup: 'mg-code', count: 1, permissions: ['read', 'write', 'execute'] },
        {
          roleId: 'reviewer',
          cli: 'claude',
          modelGroup: 'mg-review',
          count: 2,
          instanceIds: ['rev-1', 'rev-2'],
          permissions: ['read'],
          maxPermissions: ['read'],
        },
        { roleId: 'test', cli: 'pi', modelGroup: 'mg-verify', count: 1, permissions: ['read', 'execute'] },
      ],
      parallelRoles: [['reviewer', 'reviewer']],
    };
    expectCompileError(
      () => compileRun(sharedInstanceFlow, twoReviewerTeam, createBaseProject(), 'local', createCompileOptions()),
      'duplicate-role-instance',
    );

    const dupStepFlow: Flow = {
      ...createDualReviewFlow(),
      steps: [...createDualReviewFlow().steps, createDualReviewFlow().steps[0]!],
    };
    expectCompileError(
      () => compileRun(dupStepFlow, createDualReviewTeam(), createBaseProject(), 'local', createCompileOptions()),
      'duplicate-step',
    );

    // 同一并行段内一步自动分配、后一步显式绑定首个实例时，不应误报重复实例
    const mixedBindingFlow: Flow = {
      ...createDualReviewFlow(),
      steps: createDualReviewFlow().steps.map(s => {
        if (s.id === 'spec-review') return { ...s, roleId: 'reviewer' };
        if (s.id === 'quality-review') return { ...s, roleId: 'reviewer', roleInstanceId: 'rev-1' };
        return s;
      }),
    };
    const mixedPlan = compileRun(
      mixedBindingFlow,
      twoReviewerTeam,
      createBaseProject(),
      'local',
      createCompileOptions('run-mixed-inst'),
    );
    expect(mixedPlan.units.find(u => u.unitId === 'quality-review')!.roleInstanceId).toBe('rev-1');
    expect(mixedPlan.units.find(u => u.unitId === 'spec-review')!.roleInstanceId).toBe('rev-2');

    // 并行段含已有前后依赖的步骤或重复并行段 ID 应拒绝
    const conflictingGroupFlow: Flow = {
      ...createDualReviewFlow(),
      parallelGroups: [{ id: 'bad-group', stepIds: ['dev', 'spec-review'] }],
    };
    expectCompileError(
      () =>
        compileRun(
          conflictingGroupFlow,
          createDualReviewTeam(),
          createBaseProject(),
          'local',
          createCompileOptions(),
        ),
      'invalid-parallel-group',
    );

    const dupGroupFlow: Flow = {
      ...createDualReviewFlow(),
      parallelGroups: [
        { id: 'dual-review', stepIds: ['spec-review', 'quality-review'] },
        { id: 'dual-review', stepIds: ['spec-review', 'quality-review'] },
      ],
    };
    expectCompileError(
      () => compileRun(dupGroupFlow, createDualReviewTeam(), createBaseProject(), 'local', createCompileOptions()),
      'duplicate-parallel-group',
    );
  });

  it('越权与权限边界：低于权限下限、超过角色上限、写范围越过只读上限、非安全根充当根角色均失败', () => {
    // 低于步骤权限下限（dev 缺 write）
    const underPrivilegedTeam: Team = {
      ...createDualReviewTeam(),
      roles: createDualReviewTeam().roles.map(r => (r.roleId === 'dev' ? { ...r, permissions: ['read'] } : r)),
    };
    expectCompileError(
      () =>
        compileRun(
          createDualReviewFlow(),
          underPrivilegedTeam,
          createBaseProject(),
          'local',
          createCompileOptions(),
        ),
      'permission-below-floor',
    );

    // 超过流程声明的只读审查角色上限（spec-review 被赋予 write）
    const overPrivilegedTeam: Team = {
      ...createDualReviewTeam(),
      roles: createDualReviewTeam().roles.map(r =>
        r.roleId === 'spec-review' ? { ...r, permissions: ['read', 'write'], maxPermissions: ['read', 'write'] } : r,
      ),
    };
    expectCompileError(
      () =>
        compileRun(
          createDualReviewFlow(),
          overPrivilegedTeam,
          createBaseProject(),
          'local',
          createCompileOptions(),
        ),
      'permission-exceeds-ceiling',
    );

    // 团队自身配置权限超过其角色上限
    const selfOverCeilingTeam: Team = {
      ...createDualReviewTeam(),
      roles: createDualReviewTeam().roles.map(r =>
        r.roleId === 'dev' ? { ...r, permissions: ['read', 'write', 'execute'], maxPermissions: ['read', 'write'] } : r,
      ),
    };
    expectCompileError(
      () =>
        compileRun(
          createDualReviewFlow(),
          selfOverCeilingTeam,
          createBaseProject(),
          'local',
          createCompileOptions(),
        ),
      'permission-exceeds-ceiling',
    );

    // 步骤声明写范围但权限上限不含 write
    const writeOnReadOnlyStep: Flow = {
      ...createDualReviewFlow(),
      steps: createDualReviewFlow().steps.map(s =>
        s.id === 'spec-review' ? { ...s, writeScopes: ['docs'] } : s,
      ),
    };
    expectCompileError(
      () =>
        compileRun(
          writeOnReadOnlyStep,
          createDualReviewTeam(),
          createBaseProject(),
          'local',
          createCompileOptions(),
        ),
      'permission-exceeds-ceiling',
    );

    // 需要安全根角色的步骤，拒绝未声明 rootSafe 的角色或带写/执行权限的角色
    const rootStepFlow: Flow = {
      id: 'root-flow',
      version: '1.0.0',
      steps: [
        {
          id: 'lead',
          phase: 'plan',
          roleId: 'lead',
          dependsOn: [],
          requiredPermissions: ['read', 'coordinate'],
          maxPermissions: ['read', 'coordinate'],
          requiresRootSafe: true,
          readScopes: ['docs'],
          writeScopes: [],
        },
      ],
    };
    const unsafeRootTeam: Team = {
      id: 'team-unsafe-root',
      version: '1.0.0',
      roles: [
        {
          roleId: 'lead',
          cli: 'codex',
          modelGroup: 'mg-lead',
          count: 1,
          permissions: ['read', 'coordinate'],
          maxPermissions: ['read', 'coordinate'],
          rootSafe: false,
        },
      ],
    };
    expectCompileError(
      () => compileRun(rootStepFlow, unsafeRootTeam, createBaseProject(), 'local', createCompileOptions()),
      'role-capability-violation',
    );

    const safeRootTeam: Team = {
      ...unsafeRootTeam,
      roles: [{ ...unsafeRootTeam.roles[0]!, cli: 'claude', rootSafe: true }],
    };
    const safePlan = compileRun(
      rootStepFlow,
      safeRootTeam,
      createBaseProject(),
      'local',
      createCompileOptions('run-root-ok'),
    );
    expect(safePlan.units[0]!.rootSafe).toBe(true);
  });

  it('跨运行依赖与缺失前置均失败', () => {
    const crossRunObjectFlow: Flow = {
      ...createDualReviewFlow(),
      steps: createDualReviewFlow().steps.map(s =>
        s.id === 'spec-review' ? { ...s, dependsOn: [{ runId: 'other-run', stepId: 'dev' }] } : s,
      ),
    };
    expectCompileError(
      () =>
        compileRun(
          crossRunObjectFlow,
          createDualReviewTeam(),
          createBaseProject(),
          'local',
          createCompileOptions('run-now'),
        ),
      'cross-run-dependency',
    );

    const crossRunStringFlow: Flow = {
      ...createDualReviewFlow(),
      steps: createDualReviewFlow().steps.map(s =>
        s.id === 'spec-review' ? { ...s, dependsOn: ['other-run:dev'] } : s,
      ),
    };
    expectCompileError(
      () =>
        compileRun(
          crossRunStringFlow,
          createDualReviewTeam(),
          createBaseProject(),
          'local',
          createCompileOptions('run-now'),
        ),
      'cross-run-dependency',
    );

    const missingDepFlow: Flow = {
      ...createDualReviewFlow(),
      steps: createDualReviewFlow().steps.map(s =>
        s.id === 'spec-review' ? { ...s, dependsOn: ['nonexistent-step'] } : s,
      ),
    };
    expectCompileError(
      () => compileRun(missingDepFlow, createDualReviewTeam(), createBaseProject(), 'local', createCompileOptions()),
      'missing-dependency',
    );
  });

  it('校验真实根与根内读写范围：非项目根、不存在目录、路径穿越与软链逃逸均拒绝', () => {
    // 非项目根（无 .git 且无 .serena/project.yml）
    const plainDir = makeTempDir('bt-not-repo-');
    expectCompileError(
      () =>
        compileRun(createDualReviewFlow(), createDualReviewTeam(), createBaseProject(), 'local', {
          workspaceRoots: { 'root-main': plainDir },
        }),
      'invalid-root',
    );

    // 不存在的目录
    expectCompileError(
      () =>
        compileRun(createDualReviewFlow(), createDualReviewTeam(), createBaseProject(), 'local', {
          workspaceRoots: { 'root-main': join(plainDir, 'missing') },
        }),
      'invalid-root',
    );

    // 读写范围目录穿越与绝对路径
    for (const badScope of ['../outside', '/etc/passwd', '~/secret', 'src/../../outside', '']) {
      const badScopeFlow: Flow = {
        ...createDualReviewFlow(),
        steps: createDualReviewFlow().steps.map(s =>
          s.id === 'dev' ? { ...s, readScopes: [badScope] } : s,
        ),
      };
      expectCompileError(
        () => compileRun(badScopeFlow, createDualReviewTeam(), createBaseProject(), 'local', createCompileOptions()),
        'invalid-scope',
      );
    }

    // 真实根内子路径软链逃逸出项目根
    const repo = makeProjectRepo('bt-escape-repo-');
    const outside = makeTempDir('bt-outside-');
    symlinkSync(outside, join(repo, 'escape-dir'));
    const escapeFlow: Flow = {
      ...createDualReviewFlow(),
      steps: createDualReviewFlow().steps.map(s =>
        s.id === 'dev' ? { ...s, readScopes: ['escape-dir'] } : s,
      ),
    };
    expectCompileError(
      () =>
        compileRun(escapeFlow, createDualReviewTeam(), createBaseProject(), 'local', {
          workspaceRoots: { 'root-main': repo },
        }),
      'invalid-scope',
    );
  });

  it('拒收正文、未知字段、非法后端与非法调度状态，错误只含固定原因码不回显私密标记', () => {
    const secret = 'SECRET_BODY_TOKEN_9F2A';

    expectCompileError(
      () =>
        compileRun(
          { ...createDualReviewFlow(), prompt: secret } as unknown as Flow,
          createDualReviewTeam(),
          createBaseProject(),
          'local',
          createCompileOptions(),
        ),
      'invalid-flow',
      secret,
    );

    expectCompileError(
      () =>
        compileRun(
          {
            ...createDualReviewFlow(),
            steps: createDualReviewFlow().steps.map((s, idx) =>
              idx === 0 ? ({ ...s, reports: [{ body: secret }] } as unknown as Flow['steps'][number]) : s,
            ),
          },
          createDualReviewTeam(),
          createBaseProject(),
          'local',
          createCompileOptions(),
        ),
      'invalid-flow',
      secret,
    );

    expectCompileError(
      () =>
        compileRun(
          createDualReviewFlow(),
          { ...createDualReviewTeam(), secretNote: secret } as unknown as Team,
          createBaseProject(),
          'local',
          createCompileOptions(),
        ),
      'invalid-team',
      secret,
    );

    expectCompileError(
      () =>
        compileRun(
          createDualReviewFlow(),
          createDualReviewTeam(),
          { projectId: 'project-alpha', rootBindingId: '../bad', subject: secret } as unknown as ProjectRef,
          'local',
          createCompileOptions(),
        ),
      'invalid-project',
      secret,
    );

    expectCompileError(
      () =>
        compileRun(
          createDualReviewFlow(),
          createDualReviewTeam(),
          createBaseProject(),
          'remote-cloud' as unknown as Backend,
          createCompileOptions(),
        ),
      'invalid-backend',
    );

    const plan = compileRun(
      createDualReviewFlow(),
      createDualReviewTeam(),
      createBaseProject(),
      'local',
      createCompileOptions('run-state-check'),
    );
    expectCompileError(
      () => promoteReadyTasks(plan, { 'unknown-unit': 'succeeded' }),
      'invalid-schedule-state',
    );
    expectCompileError(
      () => promoteReadyTasks(plan, { dev: 'succeeded' }, { manualApprovals: new Set(['dev']) }),
      'invalid-manual-entry',
    );
  });

  it('缺少真实根映射或缺少任一引用绑定时以 invalid-root 拒收，不产出可认领计划', () => {
    const rawCompileRun = compileRun as (...args: unknown[]) => unknown;

    // 省略 options（无真实根证据）不得产出 RunPlan
    expectCompileError(
      () => rawCompileRun(createDualReviewFlow(), createDualReviewTeam(), createBaseProject(), 'local'),
      'invalid-root',
    );

    // 传入 options 但省略 workspaceRoots（无真实根证据）不得产出 RunPlan
    expectCompileError(
      () =>
        rawCompileRun(createDualReviewFlow(), createDualReviewTeam(), createBaseProject(), 'local', {
          runId: 'run-missing-roots',
        }),
      'invalid-root',
    );

    // workspaceRoots 为空（缺少项目主根绑定）
    expectCompileError(
      () =>
        compileRun(createDualReviewFlow(), createDualReviewTeam(), createBaseProject(), 'local', {
          runId: 'run-empty-roots',
          workspaceRoots: {},
        }),
      'invalid-root',
    );

    // workspaceRoots 只含项目主根，但步骤引用了未映射的第二工作区绑定
    const repoMain = makeProjectRepo('bt-partial-main-');
    const multiRootFlow: Flow = {
      ...createDualReviewFlow(),
      steps: createDualReviewFlow().steps.map(s =>
        s.id === 'quality-review' ? { ...s, workspaceBindingId: 'root-wt-b' } : s,
      ),
    };
    expectCompileError(
      () =>
        compileRun(multiRootFlow, createDualReviewTeam(), createBaseProject(), 'local', {
          runId: 'run-missing-step-root',
          workspaceRoots: { 'root-main': repoMain },
        }),
      'invalid-root',
    );

    // 补齐隔离临时真根与软链别名后保留根校验、别名归并且不写入物理路径
    const aliasParent = makeTempDir('bt-rework-alias-');
    const symlinkToMain = join(aliasParent, 'main-link');
    symlinkSync(repoMain, symlinkToMain);
    const verifiedPlan = compileRun(multiRootFlow, createDualReviewTeam(), createBaseProject(), 'local', {
      runId: 'run-verified-roots',
      workspaceRoots: { 'root-main': repoMain, 'root-wt-b': symlinkToMain },
    });
    const specUnit = verifiedPlan.units.find(u => u.unitId === 'spec-review')!;
    const qualityUnit = verifiedPlan.units.find(u => u.unitId === 'quality-review')!;
    expect(specUnit.workspaceKey).toBe(qualityUnit.workspaceKey);
    expect(JSON.stringify(verifiedPlan)).not.toContain(repoMain);
    expect(JSON.stringify(verifiedPlan)).not.toContain(symlinkToMain);
  });

  it('状态表已有 ready 但必经前置未成功时撤回 pending，不得列入 readyUnitIds，且不阻断合法并行分支', () => {
    const base = createDualReviewFlow();
    const [devStep, specStep, qualityStep, testStep] = base.steps;
    const manualJoinFlow: Flow = {
      ...base,
      steps: [
        devStep!,
        specStep!,
        qualityStep!,
        {
          id: 'spec-followup',
          phase: 'review',
          roleId: 'spec-review',
          dependsOn: ['spec-review'],
          requiredPermissions: ['read'],
          maxPermissions: ['read'],
          readScopes: ['docs'],
          writeScopes: [],
        },
        { ...testStep!, entry: 'manual' as const },
      ],
      manualEntries: ['test'],
    };

    const plan = compileRun(
      manualJoinFlow,
      createDualReviewTeam(),
      createBaseProject(),
      'local',
      createCompileOptions('run-stale-ready-deps'),
    );

    // 状态表中手动下游 test 已被标为 ready，但 quality-review 仍在 running（甚至已传入合成确认句柄也不得放行）
    const runningPeer = promoteReadyTasks(
      plan,
      {
        dev: 'succeeded',
        'spec-review': 'succeeded',
        'spec-followup': 'ready',
        'quality-review': 'running',
        test: 'ready',
      },
      { manualApprovals: new Set(['test']) },
    );
    expect(runningPeer.readyUnitIds).toStrictEqual(['spec-followup']);
    expect(runningPeer.states['spec-followup']).toBe('ready');
    expect(runningPeer.states['test']).toBe('pending');
    expect(runningPeer.blockedManualUnitIds).toStrictEqual([]);

    // 状态表中 test 已被标为 ready，但 quality-review 失败，依然撤回为 pending 且不阻断独立分支
    const failedPeer = promoteReadyTasks(plan, {
      dev: 'succeeded',
      'spec-review': 'succeeded',
      'spec-followup': 'ready',
      'quality-review': 'failed',
      test: 'ready',
    });
    expect(failedPeer.readyUnitIds).toStrictEqual(['spec-followup']);
    expect(failedPeer.states['test']).toBe('pending');
  });

  it('状态表已有 ready 的手动下游缺人工确认时转为 waiting-manual，合法已有 ready 与活动写冲突继续受控', () => {
    const base = createDualReviewFlow();
    const manualFlow: Flow = {
      ...base,
      steps: base.steps.map(step => (step.id === 'test' ? { ...step, entry: 'manual' as const } : step)),
      manualEntries: ['test'],
    };

    const plan = compileRun(
      manualFlow,
      createDualReviewTeam(),
      createBaseProject(),
      'local',
      createCompileOptions('run-stale-ready-manual'),
    );

    // 前置全成功、状态表中 test 已有 ready，但没有人工确认：必须撤回为 waiting-manual，不得列入 readyUnitIds
    const unapproved = promoteReadyTasks(plan, {
      dev: 'succeeded',
      'spec-review': 'succeeded',
      'quality-review': 'succeeded',
      test: 'ready',
    });
    expect(unapproved.readyUnitIds).toStrictEqual([]);
    expect(unapproved.blockedManualUnitIds).toStrictEqual(['test']);
    expect(unapproved.states['test']).toBe('waiting-manual');

    // 兼容：已有合法 ready 的手动下游在提供显式确认输入后保持 ready
    const approved = promoteReadyTasks(
      plan,
      {
        dev: 'succeeded',
        'spec-review': 'succeeded',
        'quality-review': 'succeeded',
        test: 'ready',
      },
      { manualApprovals: new Set(['test']) },
    );
    expect(approved.readyUnitIds).toStrictEqual(['test']);
    expect(approved.states['test']).toBe('ready');

    // 兼容：已有合法 ready 的审查员与未受影响的并行审查员同时处于 readyUnitIds
    const parallelReady = promoteReadyTasks(plan, {
      dev: 'succeeded',
      'spec-review': 'ready',
      'quality-review': 'pending',
    });
    expect(parallelReady.readyUnitIds).toStrictEqual(['spec-review', 'quality-review']);

    // 活动写冲突继续受控：同工作区写单元运行中，另一个状态表误标 ready 的写单元必须撤回为 pending
    const writersFlow: Flow = {
      id: 'rework-writers-flow',
      version: '1.0.0',
      steps: [
        {
          id: 'dev-a',
          phase: 'implement',
          roleId: 'dev-a',
          dependsOn: [],
          requiredPermissions: ['read', 'write'],
          readScopes: ['src'],
          writeScopes: ['src/a'],
        },
        {
          id: 'dev-b',
          phase: 'implement',
          roleId: 'dev-b',
          dependsOn: [],
          requiredPermissions: ['read', 'write'],
          readScopes: ['src'],
          writeScopes: ['src/b'],
        },
      ],
      parallelGroups: [{ id: 'writers', stepIds: ['dev-a', 'dev-b'] }],
    };
    const writersTeam: Team = {
      id: 'team-rework-writers',
      version: '1.0.0',
      roles: [
        { roleId: 'dev-a', cli: 'claude', modelGroup: 'mg-code', count: 1, permissions: ['read', 'write'] },
        { roleId: 'dev-b', cli: 'codex', modelGroup: 'mg-code', count: 1, permissions: ['read', 'write'] },
      ],
      parallelRoles: [['dev-a', 'dev-b']],
    };
    const writersPlan = compileRun(
      writersFlow,
      writersTeam,
      createBaseProject(),
      'local',
      createCompileOptions('run-ready-write-conflict'),
    );

    const runningConflict = promoteReadyTasks(writersPlan, {
      'dev-a': 'running',
      'dev-b': 'ready',
    });
    expect(runningConflict.readyUnitIds).toStrictEqual([]);
    expect(runningConflict.states['dev-b']).toBe('pending');

    // 非法 ready 写单元（dev-b）被撤回后，不得误阻同工作区真正合法可就绪的 dev-a
    const illegalReadyNoPoison = promoteReadyTasks(writersPlan, {
      'dev-a': 'pending',
      'dev-b': 'ready',
    });
    expect(illegalReadyNoPoison.readyUnitIds).toStrictEqual(['dev-a']);
    expect(illegalReadyNoPoison.states['dev-b']).toBe('pending');
  });
});
