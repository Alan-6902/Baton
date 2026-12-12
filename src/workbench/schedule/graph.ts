import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { z } from 'zod';
import type { ProjectRef } from '../contracts.js';
import {
  BACKENDS,
  CLI_IDS,
  PERMISSIONS,
  RUN_PLAN_SCHEMA_VERSION,
  STEP_ENTRIES,
  UNIT_SCHEDULE_STATES,
  ScheduleCompileError,
  type Backend,
  type CompileRunOptions,
  type CompiledParallelGroup,
  type Flow,
  type FlowStep,
  type Permission,
  type PromoteReadyOptions,
  type PromoteReadyResult,
  type RunPlan,
  type RunPlanVersions,
  type RunUnit,
  type SerializationReason,
  type SerializedConstraint,
  type StepDependency,
  type StepEntry,
  type Team,
  type TeamRole,
  type UnitScheduleState,
} from './types.js';

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:/;
const GLOB_META_PATTERN = /[*?[\]]/;
const WORKSPACE_HASH_LENGTH = 16;

const idSchema = z.string().regex(ID_PATTERN);
const versionSchema = z.string().regex(VERSION_PATTERN);
const permissionSchema = z.enum(PERMISSIONS);
const backendSchema = z.enum(BACKENDS);
const cliSchema = z.enum(CLI_IDS);
const entrySchema = z.enum(STEP_ENTRIES);

const stepDependencySchema = z.union([
  z.string().min(1),
  z.strictObject({
    runId: idSchema,
    stepId: idSchema,
  }),
]);

const flowStepSchema = z.strictObject({
  id: idSchema,
  phase: idSchema,
  roleId: idSchema,
  dependsOn: z.array(stepDependencySchema),
  entry: entrySchema.optional(),
  requiredPermissions: z.array(permissionSchema).min(1),
  maxPermissions: z.array(permissionSchema).min(1).optional(),
  requiresRootSafe: z.boolean().optional(),
  instances: z.number().int().safe().optional(),
  roleInstanceId: idSchema.optional(),
  workspaceBindingId: idSchema.optional(),
  readScopes: z.array(z.string()),
  writeScopes: z.array(z.string()),
});

const flowParallelGroupSchema = z.strictObject({
  id: idSchema,
  stepIds: z.array(idSchema).min(1),
});

const flowSchema = z.strictObject({
  id: idSchema,
  version: versionSchema,
  steps: z.array(flowStepSchema).min(1),
  parallelGroups: z.array(flowParallelGroupSchema).optional(),
  manualEntries: z.array(idSchema).optional(),
});

const teamRoleSchema = z.strictObject({
  roleId: idSchema,
  cli: cliSchema,
  modelGroup: idSchema,
  count: z.number().int().safe().nonnegative(),
  instanceIds: z.array(idSchema).optional(),
  permissions: z.array(permissionSchema).min(1),
  maxPermissions: z.array(permissionSchema).min(1).optional(),
  rootSafe: z.boolean().optional(),
});

const teamSchema = z.strictObject({
  id: idSchema,
  version: versionSchema,
  rulesVersion: versionSchema.optional(),
  roles: z.array(teamRoleSchema).min(1),
  parallelRoles: z.array(z.tuple([idSchema, idSchema])).optional(),
});

const projectRefSchema = z.strictObject({
  projectId: idSchema,
  rootBindingId: idSchema,
});

const compileOptionsSchema = z
  .strictObject({
    runId: idSchema.optional(),
    workspaceRoots: z.record(idSchema, z.string().min(1)).optional(),
  })
  .optional();

const VALID_SCHEDULE_STATES = new Set<string>(UNIT_SCHEDULE_STATES);

function pairKey(a: string, b: string): string {
  return a < b ? `${a}\0${b}` : `${b}\0${a}`;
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

function dedupeSorted<T extends string>(items: readonly T[]): T[] {
  return [...new Set(items)].sort();
}

function normalizeScope(raw: string): string {
  if (
    raw.length === 0 ||
    raw.trim() !== raw ||
    raw.includes('\0') ||
    raw.includes('\r') ||
    raw.includes('\n') ||
    raw.includes('\\') ||
    raw.startsWith('/') ||
    raw.startsWith('~') ||
    WINDOWS_DRIVE_PATTERN.test(raw)
  ) {
    throw new ScheduleCompileError('invalid-scope');
  }
  const trimmed = raw.endsWith('/') && raw.length > 1 ? raw.slice(0, -1) : raw;
  const rawSegments = trimmed.split('/');
  const segments: string[] = [];
  for (const segment of rawSegments) {
    if (segment === '' || segment === '..') {
      throw new ScheduleCompileError('invalid-scope');
    }
    if (segment !== '.') {
      segments.push(segment);
    }
  }
  return segments.length === 0 ? '.' : segments.join('/');
}

function normalizeScopes(scopes: readonly string[]): string[] {
  return dedupeSorted(scopes.map(normalizeScope));
}

function isWithinRoot(candidate: string, realRoot: string): boolean {
  return candidate === realRoot || candidate.startsWith(`${realRoot}${sep}`);
}

function resolveVerifiedRealRoot(rawPath: string): string {
  if (!isAbsolute(rawPath) || rawPath.includes('\0')) {
    throw new ScheduleCompileError('invalid-root');
  }
  let realRoot: string;
  try {
    realRoot = realpathSync(rawPath);
    if (!statSync(realRoot).isDirectory()) {
      throw new ScheduleCompileError('invalid-root');
    }
  } catch (error) {
    if (error instanceof ScheduleCompileError) throw error;
    throw new ScheduleCompileError('invalid-root');
  }

  // 文件系统根目录与常见非代码用户目录不允许作为项目真实根。
  if (dirname(realRoot) === realRoot) {
    throw new ScheduleCompileError('invalid-root');
  }
  let realHome: string | undefined;
  try {
    realHome = realpathSync(homedir());
  } catch {
    realHome = undefined;
  }
  if (
    realHome &&
    (realRoot === realHome ||
      realRoot === join(realHome, 'Desktop') ||
      realRoot === join(realHome, 'Downloads'))
  ) {
    throw new ScheduleCompileError('invalid-root');
  }

  const hasGit = existsSync(join(realRoot, '.git'));
  const hasSerenaProject = existsSync(join(realRoot, '.serena', 'project.yml'));
  if (!hasGit && !hasSerenaProject) {
    throw new ScheduleCompileError('invalid-root');
  }
  return realRoot;
}

function verifyScopeWithinRealRoot(scope: string, realRoot: string): void {
  if (scope === '.') return;
  const segments = scope.split('/');
  let current = realRoot;
  for (const segment of segments) {
    if (GLOB_META_PATTERN.test(segment)) break;
    current = join(current, segment);
    try {
      lstatSync(current);
    } catch {
      // 尚未创建的子路径无需存在，父级已核验在真实根内。
      break;
    }
    let resolved: string;
    try {
      resolved = realpathSync(current);
    } catch {
      throw new ScheduleCompileError('invalid-scope');
    }
    if (!isWithinRoot(resolved, realRoot)) {
      throw new ScheduleCompileError('invalid-scope');
    }
  }
}

function workspaceKeyForRealRoot(realRoot: string): string {
  const digest = createHash('sha256').update(realRoot).digest('hex').slice(0, WORKSPACE_HASH_LENGTH);
  return `ws-${digest}`;
}

interface NormalizedRole {
  readonly role: TeamRole;
  readonly permissions: ReadonlySet<Permission>;
  readonly maxPermissions?: ReadonlySet<Permission>;
  readonly instanceIds: readonly string[];
}

function parseTeamRoles(team: Team): {
  rolesById: Map<string, NormalizedRole>;
  parallelPairs: Set<string>;
} {
  const rolesById = new Map<string, NormalizedRole>();
  const seenInstanceIds = new Set<string>();

  for (const role of team.roles) {
    if (rolesById.has(role.roleId)) {
      throw new ScheduleCompileError('duplicate-role');
    }
    if (role.count < 1) {
      throw new ScheduleCompileError('insufficient-members');
    }

    let instanceIds: string[];
    if (role.instanceIds !== undefined) {
      for (const instanceId of role.instanceIds) {
        if (seenInstanceIds.has(instanceId)) {
          throw new ScheduleCompileError('duplicate-role-instance');
        }
        seenInstanceIds.add(instanceId);
      }
      if (role.instanceIds.length < role.count) {
        throw new ScheduleCompileError('insufficient-members');
      }
      if (role.instanceIds.length > role.count) {
        throw new ScheduleCompileError('invalid-team');
      }
      instanceIds = [...role.instanceIds];
    } else {
      instanceIds = [];
      for (let i = 1; i <= role.count; i++) {
        const generated = `${role.roleId}-${i}`;
        if (seenInstanceIds.has(generated)) {
          throw new ScheduleCompileError('duplicate-role-instance');
        }
        seenInstanceIds.add(generated);
        instanceIds.push(generated);
      }
    }

    const permissions = new Set<Permission>(role.permissions);
    const maxPermissions = role.maxPermissions ? new Set<Permission>(role.maxPermissions) : undefined;
    if (maxPermissions) {
      for (const perm of permissions) {
        if (!maxPermissions.has(perm)) {
          throw new ScheduleCompileError('permission-exceeds-ceiling');
        }
      }
    }

    rolesById.set(role.roleId, { role, permissions, maxPermissions, instanceIds });
  }

  const parallelPairs = new Set<string>();
  for (const [roleA, roleB] of team.parallelRoles ?? []) {
    if (!rolesById.has(roleA) || !rolesById.has(roleB)) {
      throw new ScheduleCompileError('missing-role');
    }
    parallelPairs.add(pairKey(roleA, roleB));
  }

  return { rolesById, parallelPairs };
}

function validateStepPermissions(
  step: FlowStep,
  normalizedRole: NormalizedRole,
  writeScopes: readonly string[],
): Permission[] {
  const required = dedupeSorted(step.requiredPermissions);
  const stepMax = step.maxPermissions ? new Set<Permission>(step.maxPermissions) : undefined;

  if (stepMax) {
    for (const perm of normalizedRole.permissions) {
      if (!stepMax.has(perm)) {
        throw new ScheduleCompileError('permission-exceeds-ceiling');
      }
    }
    for (const perm of required) {
      if (!stepMax.has(perm)) {
        throw new ScheduleCompileError('permission-exceeds-ceiling');
      }
    }
  }

  if (writeScopes.length > 0) {
    if (
      (stepMax && !stepMax.has('write')) ||
      (normalizedRole.maxPermissions && !normalizedRole.maxPermissions.has('write'))
    ) {
      throw new ScheduleCompileError('permission-exceeds-ceiling');
    }
    if (!required.includes('write') || !normalizedRole.permissions.has('write')) {
      throw new ScheduleCompileError('permission-below-floor');
    }
  }

  for (const perm of required) {
    if (!normalizedRole.permissions.has(perm)) {
      throw new ScheduleCompileError('permission-below-floor');
    }
  }

  if (step.requiresRootSafe) {
    if (
      normalizedRole.role.rootSafe !== true ||
      normalizedRole.permissions.has('write') ||
      normalizedRole.permissions.has('execute') ||
      writeScopes.length > 0
    ) {
      throw new ScheduleCompileError('role-capability-violation');
    }
  }

  return required;
}

function resolveStepDependency(
  dependency: StepDependency,
  runId: string,
  knownStepIds: ReadonlySet<string>,
): string {
  if (typeof dependency !== 'string') {
    if (dependency.runId !== runId) {
      throw new ScheduleCompileError('cross-run-dependency');
    }
    if (!knownStepIds.has(dependency.stepId)) {
      throw new ScheduleCompileError('missing-dependency');
    }
    return dependency.stepId;
  }

  if (dependency.includes(':') || dependency.includes('/')) {
    const separator = dependency.includes(':') ? ':' : '/';
    const [prefix, rest, ...extra] = dependency.split(separator);
    if (extra.length > 0 || !prefix || !rest || prefix !== runId) {
      throw new ScheduleCompileError('cross-run-dependency');
    }
    if (!ID_PATTERN.test(rest)) {
      throw new ScheduleCompileError('invalid-flow');
    }
    if (!knownStepIds.has(rest)) {
      throw new ScheduleCompileError('missing-dependency');
    }
    return rest;
  }

  if (!ID_PATTERN.test(dependency)) {
    throw new ScheduleCompileError('invalid-flow');
  }
  if (!knownStepIds.has(dependency)) {
    throw new ScheduleCompileError('missing-dependency');
  }
  return dependency;
}

function topologicalOrder(
  ids: readonly string[],
  depsById: ReadonlyMap<string, readonly string[]>,
): string[] {
  const orderIndex = new Map<string, number>();
  ids.forEach((id, idx) => orderIndex.set(id, idx));

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const id of ids) {
    const deps = depsById.get(id) ?? [];
    inDegree.set(id, deps.length);
    for (const dep of deps) {
      const list = dependents.get(dep) ?? [];
      list.push(id);
      dependents.set(dep, list);
    }
  }

  const queue = ids.filter(id => inDegree.get(id) === 0);
  const result: string[] = [];

  while (queue.length > 0) {
    queue.sort((a, b) => orderIndex.get(a)! - orderIndex.get(b)!);
    const current = queue.shift()!;
    result.push(current);
    for (const next of dependents.get(current) ?? []) {
      const remaining = inDegree.get(next)! - 1;
      inDegree.set(next, remaining);
      if (remaining === 0) {
        queue.push(next);
      }
    }
  }

  if (result.length !== ids.length) {
    throw new ScheduleCompileError('dependency-cycle');
  }
  return result;
}

function computeReachability(
  orderedIds: readonly string[],
  depsById: ReadonlyMap<string, readonly string[]>,
): Map<string, Set<string>> {
  // ancestors.get(v) = v 依赖的所有祖先集合（不含 v 自身）
  const ancestors = new Map<string, Set<string>>();
  for (const id of orderedIds) {
    const set = new Set<string>();
    for (const dep of depsById.get(id) ?? []) {
      set.add(dep);
      for (const ancestor of ancestors.get(dep) ?? []) {
        set.add(ancestor);
      }
    }
    ancestors.set(id, set);
  }
  return ancestors;
}

function addReachabilityEdge(
  fromId: string,
  toId: string,
  orderedIds: readonly string[],
  ancestors: Map<string, Set<string>>,
): void {
  const toAncestors = ancestors.get(toId)!;
  toAncestors.add(fromId);
  for (const anc of ancestors.get(fromId)!) {
    toAncestors.add(anc);
  }
  for (const candidate of orderedIds) {
    const candAncestors = ancestors.get(candidate)!;
    if (candAncestors.has(toId)) {
      candAncestors.add(fromId);
      for (const anc of ancestors.get(fromId)!) {
        candAncestors.add(anc);
      }
    }
  }
}

export function compileRun(
  flow: Flow,
  team: Team,
  project: ProjectRef,
  backend: Backend,
  options?: CompileRunOptions,
): RunPlan {
  const parsedBackend = backendSchema.safeParse(backend);
  if (!parsedBackend.success) throw new ScheduleCompileError('invalid-backend');

  const parsedProject = projectRefSchema.safeParse(project);
  if (!parsedProject.success) throw new ScheduleCompileError('invalid-project');

  const parsedOptions = compileOptionsSchema.safeParse(options);
  if (!parsedOptions.success) throw new ScheduleCompileError('invalid-options');

  const parsedFlow = flowSchema.safeParse(flow);
  if (!parsedFlow.success) throw new ScheduleCompileError('invalid-flow');

  const parsedTeam = teamSchema.safeParse(team);
  if (!parsedTeam.success) throw new ScheduleCompileError('invalid-team');

  const validFlow = parsedFlow.data;
  const validTeam = parsedTeam.data;
  const validProject = parsedProject.data;
  const validBackend = parsedBackend.data;
  const runId = parsedOptions.data?.runId ?? `run-${randomUUID()}`;

  const { rolesById, parallelPairs } = parseTeamRoles(validTeam);

  const stepsById = new Map<string, FlowStep>();
  for (const step of validFlow.steps) {
    if (stepsById.has(step.id)) {
      throw new ScheduleCompileError('duplicate-step');
    }
    if (step.instances !== undefined && step.instances < 1) {
      throw new ScheduleCompileError('invalid-flow');
    }
    if ((step.instances ?? 1) > 1 && step.roleInstanceId !== undefined) {
      throw new ScheduleCompileError('duplicate-role-instance');
    }
    if (!rolesById.has(step.roleId)) {
      throw new ScheduleCompileError('missing-role');
    }
    stepsById.set(step.id, step);
  }

  const manualEntries = new Set<string>();
  for (const manualStepId of validFlow.manualEntries ?? []) {
    const step = stepsById.get(manualStepId);
    if (!step || step.entry === 'auto') {
      throw new ScheduleCompileError('invalid-manual-entry');
    }
    manualEntries.add(manualStepId);
  }

  // 解析并校验工作区真实根（如果提供了物理根映射）。
  const workspaceRoots = parsedOptions.data?.workspaceRoots;
  const realRootByBinding = new Map<string, string>();
  const workspaceKeyByBinding = new Map<string, string>();

  const referencedBindings = new Set<string>([validProject.rootBindingId]);
  for (const step of validFlow.steps) {
    referencedBindings.add(step.workspaceBindingId ?? validProject.rootBindingId);
  }

  if (workspaceRoots !== undefined) {
    for (const bindingId of referencedBindings) {
      const rawRoot = workspaceRoots[bindingId];
      if (!rawRoot) {
        throw new ScheduleCompileError('invalid-root');
      }
      const realRoot = resolveVerifiedRealRoot(rawRoot);
      realRootByBinding.set(bindingId, realRoot);
      workspaceKeyByBinding.set(bindingId, workspaceKeyForRealRoot(realRoot));
    }
  } else {
    for (const bindingId of referencedBindings) {
      workspaceKeyByBinding.set(bindingId, bindingId);
    }
  }

  // 校验每步的读写范围与权限边界。
  const normalizedScopesByStep = new Map<
    string,
    {
      readScopes: string[];
      writeScopes: string[];
      grantedPermissions: Permission[];
      entry: StepEntry;
      workspaceBindingId: string;
      workspaceKey: string;
    }
  >();

  for (const step of validFlow.steps) {
    const readScopes = normalizeScopes(step.readScopes);
    const writeScopes = normalizeScopes(step.writeScopes);
    const workspaceBindingId = step.workspaceBindingId ?? validProject.rootBindingId;
    const realRoot = realRootByBinding.get(workspaceBindingId);
    if (realRoot !== undefined) {
      for (const scope of readScopes) verifyScopeWithinRealRoot(scope, realRoot);
      for (const scope of writeScopes) verifyScopeWithinRealRoot(scope, realRoot);
    }

    const normalizedRole = rolesById.get(step.roleId)!;
    const grantedPermissions = validateStepPermissions(step, normalizedRole, writeScopes);
    const entry: StepEntry =
      step.entry === 'manual' || manualEntries.has(step.id) ? 'manual' : 'auto';

    normalizedScopesByStep.set(step.id, {
      readScopes,
      writeScopes,
      grantedPermissions,
      entry,
      workspaceBindingId,
      workspaceKey: workspaceKeyByBinding.get(workspaceBindingId)!,
    });
  }

  // 校验步骤级前置依赖并执行拓扑与环检测。
  const knownStepIds = new Set(stepsById.keys());
  const stepDeps = new Map<string, string[]>();
  for (const step of validFlow.steps) {
    const resolved = dedupeSorted(
      step.dependsOn.map(dep => resolveStepDependency(dep, runId, knownStepIds)),
    );
    stepDeps.set(step.id, resolved);
  }
  const orderedStepIds = topologicalOrder(
    validFlow.steps.map(step => step.id),
    stepDeps,
  );
  const stepAncestors = computeReachability(orderedStepIds, stepDeps);

  // 校验流程声明的并行段。
  const seenGroupIds = new Set<string>();
  const parallelGroupStepSets: Array<{ id: string; stepIds: Set<string> }> = [];
  for (const group of validFlow.parallelGroups ?? []) {
    if (seenGroupIds.has(group.id)) {
      throw new ScheduleCompileError('duplicate-parallel-group');
    }
    seenGroupIds.add(group.id);
    const memberSet = new Set<string>();
    for (const stepId of group.stepIds) {
      if (!knownStepIds.has(stepId)) {
        throw new ScheduleCompileError('invalid-parallel-group');
      }
      if (memberSet.has(stepId)) {
        throw new ScheduleCompileError('duplicate-step');
      }
      memberSet.add(stepId);
    }
    for (const stepA of memberSet) {
      for (const stepB of memberSet) {
        if (stepA !== stepB && stepAncestors.get(stepB)!.has(stepA)) {
          throw new ScheduleCompileError('invalid-parallel-group');
        }
      }
    }
    parallelGroupStepSets.push({ id: group.id, stepIds: memberSet });
  }

  function flowAllowsParallelSteps(stepIdA: string, stepIdB: string): boolean {
    if (stepIdA === stepIdB) {
      return parallelGroupStepSets.some(group => group.stepIds.has(stepIdA));
    }
    for (const group of parallelGroupStepSets) {
      if (group.stepIds.has(stepIdA) && group.stepIds.has(stepIdB)) {
        return true;
      }
      // 仅允许从同一已批准并行段的不同成员分出、且无重叠并行段祖先的两条独立分支并发；
      // 同时依赖多个并行成员的汇合节点不属于独立分支。
      const ancestorsA = [stepIdA, ...stepAncestors.get(stepIdA)!].filter(id =>
        group.stepIds.has(id),
      );
      const ancestorsB = [stepIdB, ...stepAncestors.get(stepIdB)!].filter(id =>
        group.stepIds.has(id),
      );
      if (
        ancestorsA.length > 0 &&
        ancestorsB.length > 0 &&
        ancestorsA.every(a => !ancestorsB.includes(a))
      ) {
        return true;
      }
    }
    return false;
  }

  // 校验并行段与单步多实例人数上限及显式重复实例绑定。
  for (const step of validFlow.steps) {
    const normalizedRole = rolesById.get(step.roleId)!;
    const countNeeded = step.instances ?? 1;
    if (countNeeded > normalizedRole.role.count) {
      throw new ScheduleCompileError('insufficient-members');
    }
    if (step.roleInstanceId && !normalizedRole.instanceIds.includes(step.roleInstanceId)) {
      throw new ScheduleCompileError('invalid-flow');
    }
  }

  for (const group of parallelGroupStepSets) {
    const demandByRole = new Map<string, number>();
    const explicitInstances = new Set<string>();
    for (const stepId of group.stepIds) {
      const step = stepsById.get(stepId)!;
      demandByRole.set(step.roleId, (demandByRole.get(step.roleId) ?? 0) + (step.instances ?? 1));
      if (step.roleInstanceId) {
        if (explicitInstances.has(step.roleInstanceId)) {
          throw new ScheduleCompileError('duplicate-role-instance');
        }
        explicitInstances.add(step.roleInstanceId);
      }
    }
    for (const [roleId, needed] of demandByRole) {
      if (needed > rolesById.get(roleId)!.role.count) {
        throw new ScheduleCompileError('insufficient-members');
      }
    }
  }

  // 展开步骤为受约束的任务单元。
  const unitIdsByStep = new Map<string, string[]>();
  const seenUnitIds = new Set<string>();

  interface DraftUnit {
    readonly unitId: string;
    readonly step: FlowStep;
    roleInstanceId: string;
    readonly explicitDependsOn: string[];
    readonly dependsOn: string[];
    readonly serializedAfter: SerializedConstraint[];
  }

  const draftUnits: DraftUnit[] = [];
  for (const stepId of orderedStepIds) {
    const step = stepsById.get(stepId)!;
    const instances = step.instances ?? 1;
    const expandedIds: string[] = [];
    for (let i = 1; i <= instances; i++) {
      const unitId = instances === 1 ? step.id : `${step.id}-${i}`;
      if (seenUnitIds.has(unitId)) {
        throw new ScheduleCompileError('duplicate-step');
      }
      seenUnitIds.add(unitId);
      expandedIds.push(unitId);
      draftUnits.push({
        unitId,
        step,
        roleInstanceId: '',
        explicitDependsOn: [],
        dependsOn: [],
        serializedAfter: [],
      });
    }
    unitIdsByStep.set(stepId, expandedIds);
  }

  const draftById = new Map<string, DraftUnit>(draftUnits.map(unit => [unit.unitId, unit]));
  const explicitDepsByUnit = new Map<string, string[]>();
  for (const unit of draftUnits) {
    const depUnitIds: string[] = [];
    for (const depStepId of stepDeps.get(unit.step.id) ?? []) {
      depUnitIds.push(...unitIdsByStep.get(depStepId)!);
    }
    unit.explicitDependsOn.push(...depUnitIds);
    unit.dependsOn.push(...depUnitIds);
    explicitDepsByUnit.set(unit.unitId, depUnitIds);
  }

  const orderedUnitIds = topologicalOrder(
    draftUnits.map(unit => unit.unitId),
    explicitDepsByUnit,
  );
  const unitAncestors = computeReachability(orderedUnitIds, explicitDepsByUnit);

  function usedConcurrentInstances(unit: DraftUnit): Set<string> {
    return new Set(
      orderedUnitIds
        .map(id => draftById.get(id)!)
        .filter(
          other =>
            other.unitId !== unit.unitId &&
            other.roleInstanceId !== '' &&
            other.step.roleId === unit.step.roleId &&
            !unitAncestors.get(unit.unitId)!.has(other.unitId) &&
            !unitAncestors.get(other.unitId)!.has(unit.unitId) &&
            flowAllowsParallelSteps(unit.step.id, other.step.id),
        )
        .map(other => other.roleInstanceId),
    );
  }

  // 两趟分配角色实例：先锁定显式指定的实例绑定，再为其余单元分配无并发冲突的空闲实例。
  for (const unitId of orderedUnitIds) {
    const unit = draftById.get(unitId)!;
    if (!unit.step.roleInstanceId) continue;
    if (usedConcurrentInstances(unit).has(unit.step.roleInstanceId)) {
      throw new ScheduleCompileError('duplicate-role-instance');
    }
    unit.roleInstanceId = unit.step.roleInstanceId;
  }

  for (const unitId of orderedUnitIds) {
    const unit = draftById.get(unitId)!;
    if (unit.roleInstanceId !== '') continue;
    const normalizedRole = rolesById.get(unit.step.roleId)!;
    const usedByConcurrent = usedConcurrentInstances(unit);
    const candidate = normalizedRole.instanceIds.find(id => !usedByConcurrent.has(id));
    if (!candidate) {
      throw new ScheduleCompileError('insufficient-members');
    }
    unit.roleInstanceId = candidate;
  }

  // 对同工作区写冲突、流程未允许并行或团队未允许并行的无前置关系单元施加串行依赖。
  for (let j = 1; j < orderedUnitIds.length; j++) {
    const later = draftById.get(orderedUnitIds[j]!)!;
    const laterMeta = normalizedScopesByStep.get(later.step.id)!;

    for (let i = j - 1; i >= 0; i--) {
      const earlier = draftById.get(orderedUnitIds[i]!)!;
      if (unitAncestors.get(later.unitId)!.has(earlier.unitId)) {
        continue;
      }

      const earlierMeta = normalizedScopesByStep.get(earlier.step.id)!;
      let reason: SerializationReason | undefined;

      if (
        earlierMeta.writeScopes.length > 0 &&
        laterMeta.writeScopes.length > 0 &&
        earlierMeta.workspaceKey === laterMeta.workspaceKey
      ) {
        reason = 'workspace-write-conflict';
      } else if (!flowAllowsParallelSteps(earlier.step.id, later.step.id)) {
        reason = 'flow-parallel-not-allowed';
      } else if (!parallelPairs.has(pairKey(earlier.step.roleId, later.step.roleId))) {
        reason = 'team-parallel-not-allowed';
      }

      if (reason !== undefined) {
        later.dependsOn.push(earlier.unitId);
        later.serializedAfter.push({ afterUnitId: earlier.unitId, reason });
        addReachabilityEdge(earlier.unitId, later.unitId, orderedUnitIds, unitAncestors);
      }
    }
  }

  // 最终环不变量校验：确保串行化后全图依然是无环 DAG。
  const finalDepsMap = new Map<string, string[]>(
    orderedUnitIds.map(id => [id, draftById.get(id)!.dependsOn]),
  );
  topologicalOrder(orderedUnitIds, finalDepsMap);

  const units: RunUnit[] = orderedUnitIds.map(unitId => {
    const draft = draftById.get(unitId)!;
    const normalizedRole = rolesById.get(draft.step.roleId)!;
    const meta = normalizedScopesByStep.get(draft.step.id)!;

    return {
      unitId: draft.unitId,
      stepId: draft.step.id,
      phase: draft.step.phase,
      roleId: draft.step.roleId,
      roleInstanceId: draft.roleInstanceId,
      contextId: `ctx-${runId}-${draft.unitId}`,
      cli: normalizedRole.role.cli,
      modelGroup: normalizedRole.role.modelGroup,
      entry: meta.entry,
      dependsOn: [...draft.dependsOn],
      explicitDependsOn: [...draft.explicitDependsOn],
      serializedAfter: draft.serializedAfter.map(item => ({ ...item })),
      permissions: [...meta.grantedPermissions],
      rootSafe: normalizedRole.role.rootSafe === true,
      workspaceBindingId: meta.workspaceBindingId,
      workspaceKey: meta.workspaceKey,
      readScopes: [...meta.readScopes],
      writeScopes: [...meta.writeScopes],
    };
  });

  const parallelGroups: CompiledParallelGroup[] = parallelGroupStepSets.map(group => ({
    id: group.id,
    unitIds: [...group.stepIds].flatMap(stepId => unitIdsByStep.get(stepId)!),
  }));

  const versions: RunPlanVersions =
    validTeam.rulesVersion !== undefined
      ? {
          planSchemaVersion: RUN_PLAN_SCHEMA_VERSION,
          flowId: validFlow.id,
          flowVersion: validFlow.version,
          teamId: validTeam.id,
          teamVersion: validTeam.version,
          rulesVersion: validTeam.rulesVersion,
        }
      : {
          planSchemaVersion: RUN_PLAN_SCHEMA_VERSION,
          flowId: validFlow.id,
          flowVersion: validFlow.version,
          teamId: validTeam.id,
          teamVersion: validTeam.version,
        };

  const plan: RunPlan = {
    runId,
    backend: validBackend,
    project: {
      projectId: validProject.projectId,
      rootBindingId: validProject.rootBindingId,
    },
    versions,
    parallelGroups,
    units,
  };

  return deepFreeze(plan);
}

/**
 * 纯函数就绪推进（按规格 §3 A 语义，供持久调度在单一写入边界内调用）：
 * 仅当所有必经前置均已 succeeded、未触及未确认人工门禁且无同工作区活跃写冲突时，
 * 单元才转为 ready。
 */
export function promoteReadyTasks(
  plan: RunPlan,
  states: Readonly<Record<string, UnitScheduleState>>,
  options?: PromoteReadyOptions,
): PromoteReadyResult {
  const unitsById = new Map<string, RunUnit>(plan.units.map(unit => [unit.unitId, unit]));

  for (const [unitId, state] of Object.entries(states)) {
    if (!unitsById.has(unitId) || !VALID_SCHEDULE_STATES.has(state)) {
      throw new ScheduleCompileError('invalid-schedule-state');
    }
  }

  const manualApprovals = options?.manualApprovals;
  if (manualApprovals) {
    for (const unitId of manualApprovals) {
      const unit = unitsById.get(unitId);
      if (!unit || unit.entry !== 'manual') {
        throw new ScheduleCompileError('invalid-manual-entry');
      }
    }
  }

  const activeExternalWrites = options?.activeWriteWorkspaces ?? new Set<string>();
  const busyWriteWorkspaces = new Set<string>(activeExternalWrites);
  for (const unit of plan.units) {
    const current = states[unit.unitId] ?? 'pending';
    if (
      unit.writeScopes.length > 0 &&
      (current === 'running' || (current === 'ready' && !activeExternalWrites.has(unit.workspaceKey)))
    ) {
      busyWriteWorkspaces.add(unit.workspaceKey);
    }
  }

  const nextStates: Record<string, UnitScheduleState> = {};
  const readyUnitIds: string[] = [];
  const blockedManualUnitIds: string[] = [];

  for (const unit of plan.units) {
    const current = states[unit.unitId] ?? 'pending';

    if (
      current === 'running' ||
      current === 'succeeded' ||
      current === 'failed' ||
      current === 'cancelled'
    ) {
      nextStates[unit.unitId] = current;
      continue;
    }

    if (current === 'ready') {
      if (unit.writeScopes.length > 0 && activeExternalWrites.has(unit.workspaceKey)) {
        nextStates[unit.unitId] = 'pending';
      } else {
        nextStates[unit.unitId] = 'ready';
        readyUnitIds.push(unit.unitId);
      }
      continue;
    }

    const allDepsSucceeded = unit.dependsOn.every(
      depId => (states[depId] ?? 'pending') === 'succeeded',
    );
    if (!allDepsSucceeded) {
      nextStates[unit.unitId] = 'pending';
      continue;
    }

    if (unit.entry === 'manual' && !manualApprovals?.has(unit.unitId)) {
      nextStates[unit.unitId] = 'waiting-manual';
      blockedManualUnitIds.push(unit.unitId);
      continue;
    }

    if (unit.writeScopes.length > 0 && busyWriteWorkspaces.has(unit.workspaceKey)) {
      nextStates[unit.unitId] = 'pending';
      continue;
    }

    nextStates[unit.unitId] = 'ready';
    readyUnitIds.push(unit.unitId);
    if (unit.writeScopes.length > 0) {
      busyWriteWorkspaces.add(unit.workspaceKey);
    }
  }

  return deepFreeze({
    states: nextStates,
    readyUnitIds,
    blockedManualUnitIds,
  });
}
