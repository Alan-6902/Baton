import type {
  FRAME_REASON_CODES,
  FRAME_SOURCES,
  FRAME_STATES,
  ProjectRef,
  Ref,
  StatusFrame,
} from '../contracts.js';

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

export const RUN_SNAPSHOT_VERSION = 1;

export type FrameSource = (typeof FRAME_SOURCES)[number];
export type FrameState = (typeof FRAME_STATES)[number];
export type FrameReasonCode = (typeof FRAME_REASON_CODES)[number];

export const SCHEDULE_ERROR_CODES = Object.freeze([
  'invalid-run-plan',
  'invalid-run-snapshot',
  'snapshot-conflict',
  'run-already-exists',
  'run-not-found',
  'task-not-found',
  'invalid-claim-request',
  'invalid-observation',
  'request-conflict',
  'task-already-claimed',
  'task-not-ready',
  'manual-gate-blocked',
  'workspace-write-conflict',
  'identity-mismatch',
  'permission-denied',
  'attempt-mismatch',
  'stale-attempt',
  'epoch-mismatch',
  'instance-mismatch',
  'process-epoch-mismatch',
  'invalid-frame-state',
  'attempt-already-settled',
  'retry-not-allowed',
  'conflicting-sequence',
  'store-write-failed',
  'unsafe-store',
] as const);
export type ScheduleErrorCode = (typeof SCHEDULE_ERROR_CODES)[number];

// 调度与持久化错误仅携带固定原因码，不回显自由文本、未知字段名或业务正文。
export class ScheduleError extends Error {
  readonly code: ScheduleErrorCode;

  constructor(code: ScheduleErrorCode) {
    super(code);
    this.name = 'ScheduleError';
    this.code = code;
  }
}

/**
 * 持久化认领记录：绑定尝试 ID、执行方、不可变运行版本、角色、工作区范围与去重请求；
 * 不含提示词、用户输入、报告正文或本机绝对路径。
 * fresh=true 表示本次调用新获得派发权；幂等重放复用同尝试时 fresh=false。
 */
export interface Claim {
  readonly ref: Readonly<Ref>;
  readonly backend: Backend;
  readonly versions: Readonly<RunPlanVersions>;
  readonly roleId: string;
  readonly roleInstanceId: string;
  readonly contextId: string;
  readonly phase: string;
  readonly cli: CliId;
  readonly modelGroup: string;
  readonly permissions: readonly Permission[];
  readonly rootSafe: boolean;
  readonly workspaceBindingId: string;
  readonly workspaceKey: string;
  readonly readScopes: readonly string[];
  readonly writeScopes: readonly string[];
  readonly ownerEpoch: number;
  readonly requestId: string;
  readonly claimedAt: number;
  readonly fresh: boolean;
  readonly attemptState?: FrameState;
  // 仅显式取消仍待停止证明时存在，不能把普通状态帧当作停止证明。
  readonly cancelPending?: true;
  readonly lastSeq?: number;
  readonly executionInstanceId?: string;
  readonly processEpoch?: number;
  readonly retriedFromAttemptId?: string;
  readonly retiredInstances?: readonly Readonly<ExecutionInstance>[];
}

export interface PersistedAttempt {
  readonly ref: Readonly<Ref>;
  readonly backend: Backend;
  readonly roleId: string;
  readonly roleInstanceId: string;
  readonly contextId: string;
  readonly phase: string;
  readonly cli: CliId;
  readonly modelGroup: string;
  readonly permissions: readonly Permission[];
  readonly rootSafe: boolean;
  readonly workspaceBindingId: string;
  readonly workspaceKey: string;
  readonly readScopes: readonly string[];
  readonly writeScopes: readonly string[];
  readonly ownerEpoch: number;
  readonly requestId: string;
  readonly claimedAt: number;
  readonly state: FrameState;
  readonly cancelPending?: true;
  readonly lastSeq: number;
  readonly lastSource?: FrameSource;
  readonly lastObservedAt?: number;
  readonly reasonCode?: FrameReasonCode;
  readonly configuredModelRef?: string;
  readonly actualModelRef?: string;
  readonly jumpRef?: string;
  readonly executionInstanceId?: string;
  readonly processEpoch?: number;
  readonly retriedFromAttemptId?: string;
}

export interface PersistedTaskState {
  readonly state: UnitScheduleState;
  readonly currentAttemptId?: string;
}

export interface PersistedRequestBinding {
  readonly taskId: string;
  readonly attemptId: string;
}

export interface PersistedRunSnapshot {
  readonly version: typeof RUN_SNAPSHOT_VERSION;
  readonly generation: number;
  readonly ownerEpoch: number;
  readonly runId: string;
  readonly plan: RunPlan;
  readonly tasks: Readonly<Record<string, PersistedTaskState>>;
  readonly attempts: Readonly<Record<string, PersistedAttempt>>;
  readonly requests: Readonly<Record<string, PersistedRequestBinding>>;
  readonly joinTriggers: readonly string[];
  readonly manualApprovals: readonly string[];
}

export interface RunTaskView {
  readonly unitId: string;
  readonly stepId: string;
  readonly phase: string;
  readonly roleId: string;
  readonly roleInstanceId: string;
  readonly contextId: string;
  readonly entry: StepEntry;
  readonly state: UnitScheduleState;
  readonly ready: boolean;
  readonly waitingManual: boolean;
  readonly currentAttemptId?: string;
  readonly currentAttemptState?: FrameState;
  readonly ownerEpoch?: number;
  readonly lastSeq?: number;
  readonly lastSource?: FrameSource;
  readonly lastObservedAt?: number;
  readonly reasonCode?: FrameReasonCode;
  readonly configuredModelRef?: string;
  readonly actualModelRef?: string;
  readonly jumpRef?: string;
  readonly executionInstanceId?: string;
  readonly processEpoch?: number;
  readonly retriedFromAttemptId?: string;
}

export interface RunView {
  readonly runId: string;
  readonly project: Readonly<ProjectRef>;
  readonly backend: Backend;
  readonly versions: Readonly<RunPlanVersions>;
  readonly ownerEpoch: number;
  readonly generation: number;
  readonly tasks: Readonly<Record<string, RunTaskView>>;
  readonly readyUnitIds: readonly string[];
  readonly blockedManualUnitIds: readonly string[];
  readonly activeWriteWorkspaces: readonly string[];
  readonly joinTriggers: readonly string[];
}

export interface SchedulerOptions {
  readonly ownerEpoch?: number;
  readonly now?: () => number;
}

export type SettlementFrame = StatusFrame;

export const DECISION_KINDS = Object.freeze(['accept', 'ignore', 'verify', 'reject'] as const);
export type DecisionKind = (typeof DECISION_KINDS)[number];

export const DECISION_REASON_CODES = Object.freeze([
  'state-accepted',
  'cancelled-confirmed',
  'duplicate-terminal',
  'stale-sequence',
  'duplicate-sequence',
  'evidence-missing',
  'stop-unproven',
  'invalid-input',
  'identity-mismatch',
  'permission-denied',
  'attempt-mismatch',
  'epoch-mismatch',
  'instance-mismatch',
  'process-epoch-mismatch',
  'invalid-frame-state',
  'attempt-already-settled',
  'conflicting-sequence',
] as const);
export type DecisionReasonCode = (typeof DECISION_REASON_CODES)[number];

export const OBSERVATION_EVIDENCE_KINDS = Object.freeze([
  'verified',
  'stop-proven',
  'unverified',
] as const);
export type ObservationEvidence = (typeof OBSERVATION_EVIDENCE_KINDS)[number];

/**
 * 受确认的执行实例绑定：用不透明 instanceId 与正整数 processEpoch 标识，
 * 与快照 generation 和运行 ownerEpoch 严格区分，不含显示名或本机路径。
 */
export interface ExecutionInstance {
  readonly instanceId: string;
  readonly processEpoch: number;
}

/**
 * 受控观测记录：仅承载尝试身份、来源、角色、阶段、运行代次、执行实例、受限状态、序号与证据等级；
 * 严禁携带会话正文、报告正文、显示名、终端流或自由文本错误。
 */
export interface Observation {
  readonly ref: Readonly<Ref>;
  readonly source: FrameSource;
  readonly roleId: string;
  readonly phase: string;
  readonly ownerEpoch: number;
  readonly instance?: Readonly<ExecutionInstance>;
  readonly state: FrameState;
  readonly seq: number;
  readonly observedAt: number;
  readonly evidence: ObservationEvidence;
  readonly reasonCode?: FrameReasonCode;
  readonly configuredModelRef?: string;
  readonly actualModelRef?: string;
  readonly jumpRef?: string;
}

/**
 * 对账恢复与结果接纳的统一受限决策：限定 accept / ignore / verify / reject 四类。
 */
export interface Decision {
  readonly kind: DecisionKind;
  readonly reasonCode: DecisionReasonCode;
  readonly nextState?: FrameState;
  readonly releaseLease: boolean;
  readonly advanceSeq: boolean;
  readonly boundInstance?: Readonly<ExecutionInstance>;
}

export interface ReconcileResult {
  readonly decision: Readonly<Decision>;
  readonly view: Readonly<RunView>;
}

export interface CancelRequest {
  readonly ref: Readonly<Ref>;
  readonly backend: Backend;
  readonly roleId: string;
  readonly phase: string;
  readonly ownerEpoch: number;
  readonly actorPermissions: readonly Permission[];
  readonly observation?: Readonly<Observation>;
}

export interface RetryRequest {
  readonly projectId: string;
  readonly runId: string;
  readonly taskId: string;
  readonly previousAttemptId: string;
  readonly requestId: string;
  readonly backend: Backend;
  readonly roleId: string;
  readonly phase: string;
  readonly actorPermissions: readonly Permission[];
}
