import type { ProjectRef } from '../contracts.js';

export const RUN_PLAN_SCHEMA_VERSION = 1;

export const BACKENDS = Object.freeze(['local', 'orca'] as const);
export type Backend = (typeof BACKENDS)[number];

export const CLI_IDS = Object.freeze(['claude', 'codex', 'pi', 'agy'] as const);
export type CliId = (typeof CLI_IDS)[number];

export const PERMISSIONS = Object.freeze(['read', 'write', 'execute', 'coordinate'] as const);
export type Permission = (typeof PERMISSIONS)[number];

export const STEP_ENTRIES = Object.freeze(['auto', 'manual'] as const);
export type StepEntry = (typeof STEP_ENTRIES)[number];

export const UNIT_SCHEDULE_STATES = Object.freeze([
  'pending',
  'waiting-manual',
  'ready',
  'running',
  'succeeded',
  'failed',
  'cancelled',
] as const);
export type UnitScheduleState = (typeof UNIT_SCHEDULE_STATES)[number];

export const SERIALIZATION_REASONS = Object.freeze([
  'workspace-write-conflict',
  'flow-parallel-not-allowed',
  'team-parallel-not-allowed',
] as const);
export type SerializationReason = (typeof SERIALIZATION_REASONS)[number];

export const COMPILE_ERROR_CODES = Object.freeze([
  'invalid-flow',
  'invalid-team',
  'invalid-project',
  'invalid-backend',
  'invalid-options',
  'invalid-root',
  'invalid-scope',
  'missing-role',
  'insufficient-members',
  'duplicate-role',
  'duplicate-step',
  'duplicate-parallel-group',
  'duplicate-role-instance',
  'cross-run-dependency',
  'missing-dependency',
  'dependency-cycle',
  'permission-below-floor',
  'permission-exceeds-ceiling',
  'role-capability-violation',
  'invalid-parallel-group',
  'invalid-manual-entry',
  'invalid-schedule-state',
] as const);
export type CompileErrorCode = (typeof COMPILE_ERROR_CODES)[number];

// 编译与调度错误仅携带固定原因码，不回显自由文本、未知字段名或业务正文。
export class ScheduleCompileError extends Error {
  readonly code: CompileErrorCode;

  constructor(code: CompileErrorCode) {
    super(code);
    this.name = 'ScheduleCompileError';
    this.code = code;
  }
}

export type StepDependency =
  | string
  | {
      readonly runId: string;
      readonly stepId: string;
    };

export interface FlowStep {
  readonly id: string;
  readonly phase: string;
  readonly roleId: string;
  readonly dependsOn: readonly StepDependency[];
  readonly entry?: StepEntry;
  readonly requiredPermissions: readonly Permission[];
  readonly maxPermissions?: readonly Permission[];
  readonly requiresRootSafe?: boolean;
  readonly instances?: number;
  readonly roleInstanceId?: string;
  readonly workspaceBindingId?: string;
  readonly readScopes: readonly string[];
  readonly writeScopes: readonly string[];
}

export interface FlowParallelGroup {
  readonly id: string;
  readonly stepIds: readonly string[];
}

/**
 * 供编译消费的最小流程定义。
 * Flow 只描述可编译的步骤、依赖、允许的并行段和人工入口，
 * 不含提示词、报告正文、可执行脚本或作者资产内容；
 * 供后续流程加载（任务 4）与运行编译共同复用。
 */
export interface Flow {
  readonly id: string;
  readonly version: string;
  readonly steps: readonly FlowStep[];
  readonly parallelGroups?: readonly FlowParallelGroup[];
  readonly manualEntries?: readonly string[];
}

export interface TeamRole {
  readonly roleId: string;
  readonly cli: CliId;
  readonly modelGroup: string;
  readonly count: number;
  readonly instanceIds?: readonly string[];
  readonly permissions: readonly Permission[];
  readonly maxPermissions?: readonly Permission[];
  readonly rootSafe?: boolean;
}

/**
 * 供编译消费的最小团队定义（角色、CLI、模型组、人数、可并行关系、权限与版本）。
 * 只保存声明式引用与权限约束，不含凭据或业务正文；
 * 供后续配置导入与本机整理（任务 15）复用。
 */
export interface Team {
  readonly id: string;
  readonly version: string;
  readonly rulesVersion?: string;
  readonly roles: readonly TeamRole[];
  readonly parallelRoles?: readonly (readonly [string, string])[];
}

export interface CompileRunOptions {
  readonly runId?: string;
  // 必填：本次运行引用的全部工作区绑定 ID 到本机物理根目录的映射；
  // 仅用于编译期核验真实根、软链归并与防逃逸，绝对路径不写入 RunPlan。
  readonly workspaceRoots: Readonly<Record<string, string>>;
}

export interface SerializedConstraint {
  readonly afterUnitId: string;
  readonly reason: SerializationReason;
}

export interface RunUnit {
  readonly unitId: string;
  readonly stepId: string;
  readonly phase: string;
  readonly roleId: string;
  readonly roleInstanceId: string;
  readonly contextId: string;
  readonly cli: CliId;
  readonly modelGroup: string;
  readonly entry: StepEntry;
  readonly dependsOn: readonly string[];
  readonly explicitDependsOn: readonly string[];
  readonly serializedAfter: readonly SerializedConstraint[];
  readonly permissions: readonly Permission[];
  readonly rootSafe: boolean;
  readonly workspaceBindingId: string;
  readonly workspaceKey: string;
  readonly readScopes: readonly string[];
  readonly writeScopes: readonly string[];
}

export interface RunPlanVersions {
  readonly planSchemaVersion: typeof RUN_PLAN_SCHEMA_VERSION;
  readonly flowId: string;
  readonly flowVersion: string;
  readonly teamId: string;
  readonly teamVersion: string;
  readonly rulesVersion?: string;
}

export interface CompiledParallelGroup {
  readonly id: string;
  readonly unitIds: readonly string[];
}

/**
 * 不可变运行快照：仅记录版本引用、受约束的任务依赖图与各单元读写范围，
 * 不含提示词、报告正文、本机绝对路径或业务正文。
 */
export interface RunPlan {
  readonly runId: string;
  readonly backend: Backend;
  readonly project: Readonly<ProjectRef>;
  readonly versions: Readonly<RunPlanVersions>;
  readonly parallelGroups: readonly CompiledParallelGroup[];
  readonly units: readonly RunUnit[];
}

export interface PromoteReadyOptions {
  readonly manualApprovals?: ReadonlySet<string>;
  readonly activeWriteWorkspaces?: ReadonlySet<string>;
}

export interface PromoteReadyResult {
  readonly states: Readonly<Record<string, UnitScheduleState>>;
  readonly readyUnitIds: readonly string[];
  readonly blockedManualUnitIds: readonly string[];
}
