import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Approval, ProjectRef } from '../contracts.js';
import type { DesktopErrorCode } from '../ipc.js';
import type { DesktopActionHandlers } from '../service.js';
import type { SerenaFacts } from './inventory.js';
import { RUNTIME_REQUIREMENT_KEYS, type RuntimeRequirementKey } from './runtime.js';

export const TAKEOVER_STEP_ORDER = Object.freeze([
  'verify-previous-stop-write',
  'snapshot-prestate',
  'handover-cli',
  'handover-login-resume',
  'enable-baton-owner',
] as const);

export const ROLLBACK_STEP_ORDER = Object.freeze([
  'revoke-baton-owner',
  'restore-previous-login-resume',
  'restore-previous-cli',
  'verify-single-owner-restored',
] as const);

export type OwnerManagerKind = 'proxy-rs' | 'baton' | 'none' | 'both' | 'unknown';
export type TakeoverOperationKind = 'plan-takeover' | 'apply-takeover' | 'rollback-takeover' | 'resume-desired';

export interface LoginResumeItemFact {
  readonly id: string;
  readonly label: string;
  readonly owner: OwnerManagerKind;
  readonly enabled: boolean;
  readonly targetExecutorRef: string;
}

export interface ProjectServiceIdentityFact {
  readonly root: string;
  readonly projectId: string;
  readonly serviceLabel: string;
  readonly port: number;
  readonly desiredState: 'running' | 'stopped';
  readonly owner: OwnerManagerKind;
}

export interface StopWriteProof {
  readonly verifiedBy: 'independent-audit' | 'imported-bundle' | 'ui-flag' | 'cli-flag' | 'env-var' | 'unknown';
  readonly legacyVersion: string;
  readonly startupWriteDisabled: boolean;
  readonly restartWillNotOverwrite: boolean;
  readonly updateWillNotOverwrite: boolean;
  readonly evidenceDigest: string;
  readonly issuedForRootBindingId: string;
}

export interface PrestateSnapshotFact {
  readonly snapshotId: string;
  readonly capturedAt: number;
  readonly digest: string;
  readonly verified: boolean;
  readonly preservesRegistry: boolean;
  readonly preservesPorts: boolean;
  readonly preservesDesiredState: boolean;
  readonly preservesIndexes: boolean;
  readonly preservesLocks: boolean;
  readonly preservesWhitelist: boolean;
}

export interface TakeoverPreservedState {
  readonly registryDigest: string;
  readonly ports: readonly number[];
  readonly desiredStates: Readonly<Record<string, 'running' | 'stopped'>>;
  readonly indexDigests: readonly string[];
  readonly lockDigests: readonly string[];
  readonly whitelistRoots: readonly string[];
}

export interface OwnerFacts {
  readonly schemaVersion: 1;
  readonly activeOwner: OwnerManagerKind;
  readonly ownerEpoch: number;
  readonly cliOwner: OwnerManagerKind;
  readonly cliBinaryRef: string;
  readonly candidateBatonExecutorRef: string;
  readonly loginResumeItems: readonly LoginResumeItemFact[];
  readonly projectServiceLabels: readonly ProjectServiceIdentityFact[];
  readonly stopWriteProof?: StopWriteProof;
  readonly prestateSnapshot?: PrestateSnapshotFact;
  readonly preservedState: TakeoverPreservedState;
  readonly realExecutionRequested?: boolean;
}

export interface RequiredTakeoverCheck {
  readonly id: string;
  readonly label: string;
}

export interface TakeoverPlan {
  readonly planId: string;
  readonly fingerprint: string;
  readonly project?: ProjectRef;
  readonly isolatedDrill: true;
  readonly realExecutionEnabled: false;
  readonly mutations: 0;
  readonly previewOnly: boolean;
  readonly confirmable: boolean;
  readonly stopWriteVerified: boolean;
  readonly singleOwnerVerified: boolean;
  readonly dualResumeDetected: boolean;
  readonly prestateSnapshotVerified: boolean;
  readonly reasonCode: string;
  readonly blockReasons: readonly string[];
  readonly steps: readonly string[];
  readonly rollbackOrder: readonly string[];
  readonly requiredChecks: readonly RequiredTakeoverCheck[];
  readonly missingSources: readonly RuntimeRequirementKey[];
}

export interface TakeoverConfirmDecision {
  readonly approved: boolean;
  readonly cancelled?: boolean;
  readonly decision?: string;
  readonly acknowledgedChecks?: readonly string[];
}

export type TakeoverConfirmOutcome =
  | { readonly ok: true; readonly status: 'approved'; readonly approval: Approval }
  | { readonly ok: false; readonly status: 'cancelled' | 'rejected'; readonly reasonCode: string };

export interface TakeoverStepTrace {
  readonly step: string;
  readonly status: 'completed' | 'failed';
  readonly activeOwner: OwnerManagerKind;
  readonly cliOwner: OwnerManagerKind;
  readonly enabledResumeCount: number;
  readonly activeWriters: number;
  readonly singleOwnerInvariantHeld: boolean;
}

export interface TakeoverReceipt {
  readonly receiptId: string;
  readonly planId: string;
  readonly fingerprint: string;
  readonly project?: ProjectRef;
  readonly isolatedDrill: true;
  readonly realExecutionEnabled: false;
  readonly realEffectApplied: false;
  readonly mutations: 0;
  readonly desiredStatePreserved: true;
  readonly status: 'drill-validated' | 'paused-for-rollback' | 'rejected';
  readonly reasonCode: string;
  readonly notice: string;
  readonly completedSteps: readonly string[];
  readonly failedStep?: string;
  readonly stepTrace: readonly TakeoverStepTrace[];
  readonly singleOwnerInvariantHeld: boolean;
  readonly dualWriteDetected: boolean;
  readonly dualResumeDetected: boolean;
  readonly resultingOwner: OwnerManagerKind;
  readonly resultingCliOwner: OwnerManagerKind;
  readonly resultingOwnerEpoch: number;
  readonly preservedState?: TakeoverPreservedState;
  readonly rollbackOrder: readonly string[];
  readonly missingSources: readonly RuntimeRequirementKey[];
}

export interface PostHandoffChange {
  readonly changeId: string;
  readonly projectId: string;
  readonly kind: 'desired-state' | 'port' | 'registration' | 'whitelist';
  readonly owner: 'baton' | 'external-unverified';
  readonly conflict?: boolean;
  readonly summary: string;
}

export interface TakeoverDrillContext {
  readonly injectFailureAtStep?: string;
  readonly inspectCurrent?: () => Promise<{
    readonly facts?: SerenaFacts;
    readonly owner?: OwnerFacts;
    readonly legacyReasserted?: boolean;
    readonly dualResumeDetected?: boolean;
  }>;
}

export interface RollbackDrillContext {
  readonly injectRollbackFailureAtStep?: string;
  readonly inspectCurrent?: () => Promise<{
    readonly activeOwner?: OwnerManagerKind;
    readonly postHandoffChanges?: readonly PostHandoffChange[];
  }>;
}

export interface TakeoverRollbackResult {
  readonly ok: boolean;
  readonly status: 'drill-validated' | 'rejected';
  readonly policyApproved: boolean;
  readonly action: 'takeover-rollback';
  readonly isolatedDrill: true;
  readonly realExecutionEnabled: false;
  readonly realEffectApplied: false;
  readonly mutations: 0;
  readonly desiredStatePreserved: true;
  readonly reasonCode: string;
  readonly notice: string;
  readonly rollbackStepsExecuted: readonly string[];
  readonly failedStep?: string;
  readonly retryable: boolean;
  readonly singleOwnerInvariantHeld: boolean;
  readonly dualResumeDetected: boolean;
  readonly restoredOwner: OwnerManagerKind;
  readonly preservedPostChanges: readonly PostHandoffChange[];
  readonly preservedState?: TakeoverPreservedState;
  readonly missingSources: readonly RuntimeRequirementKey[];
}

export interface TakeoverProjectBinding {
  readonly projectId: string;
  readonly rootBindingId: string;
  readonly root: string;
  readonly inspectFacts: () => Promise<SerenaFacts>;
  readonly inspectOwner: () => Promise<OwnerFacts>;
}

const idSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
const hex64Schema = z.string().regex(/^[0-9a-f]{64}$/);
const ownerKindSchema = z.enum(['proxy-rs', 'baton', 'none', 'both', 'unknown']);
const portSchema = z.number().int().min(1).max(65535);
const safeRefSchema = z.string().min(1).max(256);

const loginResumeItemSchema = z.strictObject({
  id: idSchema,
  label: idSchema,
  owner: ownerKindSchema,
  enabled: z.boolean(),
  targetExecutorRef: safeRefSchema,
});

const projectServiceIdentitySchema = z.strictObject({
  root: z.string().min(1).max(512),
  projectId: idSchema,
  serviceLabel: idSchema,
  port: portSchema,
  desiredState: z.enum(['running', 'stopped']),
  owner: ownerKindSchema,
});

const stopWriteProofSchema = z.strictObject({
  verifiedBy: z.enum(['independent-audit', 'imported-bundle', 'ui-flag', 'cli-flag', 'env-var', 'unknown']),
  legacyVersion: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  startupWriteDisabled: z.boolean(),
  restartWillNotOverwrite: z.boolean(),
  updateWillNotOverwrite: z.boolean(),
  evidenceDigest: hex64Schema,
  issuedForRootBindingId: idSchema,
});

const prestateSnapshotSchema = z.strictObject({
  snapshotId: idSchema,
  capturedAt: z.number().int().safe().positive(),
  digest: hex64Schema,
  verified: z.boolean(),
  preservesRegistry: z.boolean(),
  preservesPorts: z.boolean(),
  preservesDesiredState: z.boolean(),
  preservesIndexes: z.boolean(),
  preservesLocks: z.boolean(),
  preservesWhitelist: z.boolean(),
});

const preservedStateSchema = z.strictObject({
  registryDigest: hex64Schema,
  ports: z.array(portSchema).max(128),
  desiredStates: z.record(idSchema, z.enum(['running', 'stopped'])),
  indexDigests: z.array(hex64Schema).max(128),
  lockDigests: z.array(hex64Schema).max(128),
  whitelistRoots: z.array(z.string().min(1).max(512)).max(128),
});

export const ownerFactsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  activeOwner: ownerKindSchema,
  ownerEpoch: z.number().int().safe().positive(),
  cliOwner: ownerKindSchema,
  cliBinaryRef: safeRefSchema,
  candidateBatonExecutorRef: safeRefSchema,
  loginResumeItems: z.array(loginResumeItemSchema).max(16),
  projectServiceLabels: z.array(projectServiceIdentitySchema).max(128),
  stopWriteProof: stopWriteProofSchema.optional(),
  prestateSnapshot: prestateSnapshotSchema.optional(),
  preservedState: preservedStateSchema,
  realExecutionRequested: z.boolean().optional(),
});

const projectRefSchema = z.strictObject({
  projectId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
  rootBindingId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
});

const LEGACY_APP_BUNDLE_PATTERN = /(proxy[\s._-]?rs|\.app\/contents\/)/i;
const MAX_PENDING_PLANS = 128;
const MAX_CONSUMED_IDS = 256;

const ROLLBACK_REQUIRED_CHECKS: readonly RequiredTakeoverCheck[] = Object.freeze([
  { id: 'revoke-new-owner-first', label: '确认先撤销 Baton 新管理权与恢复项，再反向恢复旧管理方' },
  { id: 'preserve-post-handoff-changes', label: '确认核对交接后归属，不静默覆盖后续合法更改' },
  { id: 'isolated-drill-only', label: '确认本次仅为隔离演练回退，不发生真实系统写入' },
]);

interface PendingPlanEntry {
  readonly plan: TakeoverPlan;
  readonly scopeKey: string;
  readonly project: ProjectRef;
  readonly facts: SerenaFacts;
  readonly owner: OwnerFacts;
  readonly requiredCheckIds: readonly string[];
}

interface PlanApprovalGrant {
  readonly kind: 'apply-takeover';
  readonly planId: string;
  readonly scopeKey: string;
  readonly project: ProjectRef;
  readonly fingerprint: string;
  readonly facts: SerenaFacts;
  readonly owner: OwnerFacts;
  readonly steps: readonly string[];
  used: boolean;
}

interface RollbackApprovalGrant {
  readonly kind: 'rollback-takeover';
  readonly receiptId: string;
  readonly project: ProjectRef;
  readonly fingerprint: string;
  used: boolean;
}

interface RollbackCandidateEntry {
  readonly receipt: TakeoverReceipt;
  readonly project: ProjectRef;
  readonly initialOwner: OwnerFacts;
  readonly completedSteps: readonly string[];
  readonly preservedState: TakeoverPreservedState;
  currentOwner: OwnerManagerKind;
  completed: boolean;
}

const pendingPlans = new Map<string, PendingPlanEntry>();
const pendingPlanOrder: string[] = [];
const consumedPlanSet = new Set<string>();
const consumedPlanRing: string[] = [];

const rollbackCandidates = new Map<string, RollbackCandidateEntry>();
const rollbackCandidateOrder: string[] = [];
const completedRollbackSet = new Set<string>();
const completedRollbackRing: string[] = [];

const planApprovalRegistry = new WeakMap<Approval, PlanApprovalGrant>();
const rollbackApprovalRegistry = new WeakMap<Approval, RollbackApprovalGrant>();
const activeTargetLocks = new Set<string>();

function nextId(prefix: string): string {
  return `${prefix}-${randomBytes(16).toString('hex')}`;
}

function appendBounded(set: Set<string>, ring: string[], id: string): void {
  if (set.has(id)) return;
  set.add(id);
  ring.push(id);
  while (ring.length > MAX_CONSUMED_IDS) {
    const oldest = ring.shift();
    if (oldest) set.delete(oldest);
  }
}

function removeFromOrder(order: string[], id: string): void {
  const idx = order.indexOf(id);
  if (idx >= 0) order.splice(idx, 1);
}

/**
 * 与 Go exactChecksMatch 和 Task 20 接手修复 9adaddf 保持严格同口径：
 * 先核对原始数组长度相等，再核对必选集合非空无重复、全部元素为非空字符串且逐项出现。
 */
export function exactTakeoverChecksMatch(required: readonly string[], acknowledged: unknown): boolean {
  if (!Array.isArray(acknowledged) || required.length === 0) return false;
  if (acknowledged.length !== required.length) return false;
  if (new Set(required).size !== required.length) return false;
  for (const item of acknowledged) {
    if (typeof item !== 'string' || item.length === 0) return false;
  }
  return required.every(id => acknowledged.includes(id));
}

export function referencesLegacyAppBundle(ref: string): boolean {
  return LEGACY_APP_BUNDLE_PATTERN.test(ref);
}

function clonePreservedState(state: TakeoverPreservedState): TakeoverPreservedState {
  return Object.freeze({
    registryDigest: state.registryDigest,
    ports: Object.freeze([...state.ports]),
    desiredStates: Object.freeze({ ...state.desiredStates }),
    indexDigests: Object.freeze([...state.indexDigests]),
    lockDigests: Object.freeze([...state.lockDigests]),
    whitelistRoots: Object.freeze([...state.whitelistRoots]),
  });
}

function buildPlanRequiredChecks(hasLoginResume: boolean): readonly RequiredTakeoverCheck[] {
  const checks: RequiredTakeoverCheck[] = [
    { id: 'previous-stop-write-verified', label: '确认旧管理方已停写且重启/更新不再覆写 CLI 与登录恢复项' },
    { id: 'single-owner-exclusive', label: '确认全程严格保持单一管理权，绝不出现双管理或双写入' },
    { id: 'reverse-rollback-ready', label: '确认保留可恢复前态快照，失败按逆序先撤新权再复旧方' },
    { id: 'isolated-drill-only', label: '确认本次仅为隔离演练，真实切换未启用且零实际系统写入' },
  ];
  if (hasLoginResume) {
    checks.push({ id: 'unique-login-resume-item', label: '确认登录恢复项全局唯一，与逐项目服务标识严格分离' });
  }
  return Object.freeze(checks);
}

function computeTakeoverFingerprint(facts: SerenaFacts, owner: OwnerFacts): string {
  const canonical = JSON.stringify({
    v: 1,
    project: facts.project ?? null,
    factsSummary: {
      rootState: facts.rootState,
      overall: facts.overall,
      reasonCode: facts.reasonCode,
      admission: {
        state: facts.admission.state,
        port: facts.admission.port ?? null,
        desiredState: facts.admission.desiredState ?? null,
        serviceLabel: facts.admission.serviceLabel ?? null,
        preservedRecord: facts.admission.preservedRecord,
      },
      processState: facts.process.state,
      semanticsState: facts.semantics.state,
    },
    owner: {
      activeOwner: owner.activeOwner,
      ownerEpoch: owner.ownerEpoch,
      cliOwner: owner.cliOwner,
      cliBinaryDigest: createHash('sha256').update(owner.cliBinaryRef).digest('hex'),
      candidateDigest: createHash('sha256').update(owner.candidateBatonExecutorRef).digest('hex'),
      loginResumeItems: [...owner.loginResumeItems]
        .map(r => ({
          id: r.id,
          label: r.label,
          owner: r.owner,
          enabled: r.enabled,
          targetDigest: createHash('sha256').update(r.targetExecutorRef).digest('hex'),
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      projectServiceLabels: [...owner.projectServiceLabels]
        .map(p => ({
          projectId: p.projectId,
          serviceLabel: p.serviceLabel,
          port: p.port,
          desiredState: p.desiredState,
          owner: p.owner,
        }))
        .sort((a, b) => a.projectId.localeCompare(b.projectId)),
      stopWriteProof: owner.stopWriteProof ?? null,
      prestateSnapshot: owner.prestateSnapshot ?? null,
      preservedState: owner.preservedState,
    },
  });
  return createHash('sha256').update(canonical).digest('hex');
}

function evaluateTakeoverBlockReasons(
  facts: SerenaFacts,
  owner: OwnerFacts,
): {
  readonly reasons: readonly string[];
  readonly stopWriteVerified: boolean;
  readonly singleOwnerVerified: boolean;
  readonly dualResumeDetected: boolean;
  readonly prestateSnapshotVerified: boolean;
} {
  const reasons: string[] = [];

  if (owner.realExecutionRequested === true) {
    reasons.push('real-management-disabled');
  }

  // 1. 校验只读事实
  if (!facts || facts.readOnly !== true || facts.mutations !== 0 || !facts.project) {
    reasons.push('unverified-facts');
  } else {
    const parsedProj = projectRefSchema.safeParse(facts.project);
    if (!parsedProj.success
      || facts.rootState !== 'valid'
      || facts.overall === 'unverified'
      || facts.overall === 'degraded'
      || facts.overall === 'offline-volume'
      || facts.overall === 'permission-denied'
      || facts.admission.unsafePermissions === true
      || (facts.admission.duplicatePorts && facts.admission.duplicatePorts.length > 0)) {
      reasons.push('unverified-facts');
    }
  }

  // 2. 校验新方执行器绝不依赖 Proxy RS App 包
  if (referencesLegacyAppBundle(owner.candidateBatonExecutorRef)) {
    reasons.push('legacy-app-bundle-dependency');
  }

  // 3. 校验单一管理权与无双恢复项、且登录恢复项与逐项目服务标识严格分离
  const enabledResumes = owner.loginResumeItems.filter(item => item.enabled);
  const dualResumeDetected = enabledResumes.length > 1;
  if (dualResumeDetected) {
    reasons.push('dual-resume-items-detected');
  }

  const projectLabels = new Set(owner.projectServiceLabels.map(p => p.serviceLabel));
  const hasLabelCollision = owner.loginResumeItems.some(r => projectLabels.has(r.label));
  if (hasLabelCollision) {
    reasons.push('service-label-collision');
  }

  let singleOwnerVerified = true;
  if (owner.activeOwner === 'both' || owner.cliOwner === 'both') {
    singleOwnerVerified = false;
    reasons.push('dual-manager-detected');
  } else if (owner.activeOwner === 'unknown' || owner.cliOwner === 'unknown') {
    singleOwnerVerified = false;
    reasons.push('unverified-facts');
  } else if (owner.activeOwner !== 'proxy-rs' || owner.cliOwner !== 'proxy-rs') {
    singleOwnerVerified = false;
    reasons.push('wrong-owner');
  } else if (enabledResumes.length === 1 && enabledResumes[0]!.owner !== 'proxy-rs') {
    singleOwnerVerified = false;
    reasons.push('dual-manager-detected');
  }

  // 4. 校验旧方停写证明（拒绝缺失、伪造/UI/CLI/环境变量/单纯导入包，以及旧版重启或更新仍可覆写）
  let stopWriteVerified = false;
  if (!owner.stopWriteProof) {
    reasons.push('missing-stop-write-proof');
  } else {
    const proof = owner.stopWriteProof;
    if (proof.verifiedBy !== 'independent-audit'
      || (facts.project && proof.issuedForRootBindingId !== facts.project.rootBindingId)) {
      reasons.push('unverified-stop-write-proof');
    } else if (!proof.startupWriteDisabled || !proof.restartWillNotOverwrite || !proof.updateWillNotOverwrite) {
      reasons.push('legacy-reassert-risk');
    } else {
      stopWriteVerified = true;
    }
  }

  // 5. 校验可恢复前态快照完整性
  let prestateSnapshotVerified = false;
  if (!owner.prestateSnapshot) {
    reasons.push('unverified-prestate-snapshot');
  } else {
    const snap = owner.prestateSnapshot;
    if (!snap.verified || !snap.preservesRegistry || !snap.preservesPorts
      || !snap.preservesDesiredState || !snap.preservesIndexes || !snap.preservesLocks || !snap.preservesWhitelist) {
      reasons.push('unverified-prestate-snapshot');
    } else {
      prestateSnapshotVerified = true;
    }
  }

  return {
    reasons: Object.freeze([...new Set(reasons)]),
    stopWriteVerified,
    singleOwnerVerified,
    dualResumeDetected,
    prestateSnapshotVerified,
  };
}

/**
 * 纯无副作用交接规划：依据只读 SerenaFacts 与合成 OwnerFacts 生成交接演练计划。
 * 缺少独立停写证明或存在双管理/双恢复/旧版覆写/旧 App 包依赖/未验证快照时，只返回 previewOnly 阻断计划。
 */
export function planTakeover(facts: SerenaFacts, previous: OwnerFacts): TakeoverPlan {
  const planId = nextId('tkp');
  const parsedOwner = ownerFactsSchema.safeParse(previous);
  if (!parsedOwner.success || !facts || typeof facts !== 'object') {
    return Object.freeze({
      planId,
      fingerprint: createHash('sha256').update(`invalid-plan:${planId}`).digest('hex'),
      isolatedDrill: true,
      realExecutionEnabled: false,
      mutations: 0,
      previewOnly: true,
      confirmable: false,
      stopWriteVerified: false,
      singleOwnerVerified: false,
      dualResumeDetected: false,
      prestateSnapshotVerified: false,
      reasonCode: 'unverified-facts',
      blockReasons: Object.freeze(['unverified-facts']),
      steps: TAKEOVER_STEP_ORDER,
      rollbackOrder: ROLLBACK_STEP_ORDER,
      requiredChecks: Object.freeze([]),
      missingSources: RUNTIME_REQUIREMENT_KEYS,
    });
  }

  const owner = parsedOwner.data;
  const evalRes = evaluateTakeoverBlockReasons(facts, owner);
  const fingerprint = computeTakeoverFingerprint(facts, owner);
  const confirmable = evalRes.reasons.length === 0;
  const project = facts.project && projectRefSchema.safeParse(facts.project).success
    ? Object.freeze({ projectId: facts.project.projectId, rootBindingId: facts.project.rootBindingId })
    : undefined;
  const requiredChecks = confirmable
    ? buildPlanRequiredChecks(owner.loginResumeItems.length > 0)
    : Object.freeze([]);

  const plan: TakeoverPlan = Object.freeze({
    planId,
    fingerprint,
    ...(project ? { project } : {}),
    isolatedDrill: true,
    realExecutionEnabled: false,
    mutations: 0,
    previewOnly: !confirmable,
    confirmable,
    stopWriteVerified: evalRes.stopWriteVerified,
    singleOwnerVerified: evalRes.singleOwnerVerified,
    dualResumeDetected: evalRes.dualResumeDetected,
    prestateSnapshotVerified: evalRes.prestateSnapshotVerified,
    reasonCode: confirmable ? 'preview-ready' : evalRes.reasons[0]!,
    blockReasons: evalRes.reasons,
    steps: TAKEOVER_STEP_ORDER,
    rollbackOrder: ROLLBACK_STEP_ORDER,
    requiredChecks,
    missingSources: RUNTIME_REQUIREMENT_KEYS,
  });

  if (confirmable && project) {
    const scopeKey = `${project.projectId}::${project.rootBindingId}`;
    // 同目标重复预览立即淘汰旧未消费 planId 入有界已消费环，绝不复活旧批准。
    for (const [oldId, oldEntry] of pendingPlans.entries()) {
      if (oldEntry.scopeKey === scopeKey) {
        pendingPlans.delete(oldId);
        removeFromOrder(pendingPlanOrder, oldId);
        appendBounded(consumedPlanSet, consumedPlanRing, oldId);
      }
    }
    pendingPlans.set(planId, {
      plan,
      scopeKey,
      project,
      facts,
      owner,
      requiredCheckIds: requiredChecks.map(c => c.id),
    });
    pendingPlanOrder.push(planId);
    while (pendingPlanOrder.length > MAX_PENDING_PLANS) {
      const oldest = pendingPlanOrder.shift();
      if (oldest) {
        pendingPlans.delete(oldest);
        appendBounded(consumedPlanSet, consumedPlanRing, oldest);
      }
    }
  }

  return plan;
}

/**
 * 受控逐项确认交接计划：严格精确匹配必选集合，仅接受显式 approve/cancel，
 * 重复项、多余项、非法项、未知决策、取消或陈旧计划均安全拒绝并永不复活。
 */
export function confirmTakeoverPlan(
  plan: TakeoverPlan,
  decision: TakeoverConfirmDecision,
): TakeoverConfirmOutcome {
  if (!plan || typeof plan !== 'object' || !plan.confirmable || plan.previewOnly) {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: plan?.reasonCode || 'permission-denied' });
  }
  if (consumedPlanSet.has(plan.planId)) {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'stale-plan' });
  }
  const entry = pendingPlans.get(plan.planId);
  if (!entry || entry.plan.fingerprint !== plan.fingerprint) {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'stale-plan' });
  }

  // 立即一次性移出活跃表并入有界已消费环，无论取消、拒绝还是批准均绝不复活。
  pendingPlans.delete(plan.planId);
  removeFromOrder(pendingPlanOrder, plan.planId);
  appendBounded(consumedPlanSet, consumedPlanRing, plan.planId);

  if (!decision || typeof decision !== 'object') {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });
  }
  if (decision.decision !== undefined && decision.decision !== 'approve' && decision.decision !== 'cancel') {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });
  }
  if (decision.cancelled === true || decision.decision === 'cancel') {
    if (decision.approved === true) {
      return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });
    }
    return Object.freeze({ ok: false, status: 'cancelled', reasonCode: 'cancelled' });
  }
  if (decision.approved !== true) {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });
  }
  if (!exactTakeoverChecksMatch(entry.requiredCheckIds, decision.acknowledgedChecks)) {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });
  }

  const approval: Approval = Object.freeze({
    action: 'apply-takeover',
    target: entry.project.rootBindingId,
    fingerprint: plan.fingerprint,
  });
  planApprovalRegistry.set(approval, {
    kind: 'apply-takeover',
    planId: plan.planId,
    scopeKey: entry.scopeKey,
    project: entry.project,
    fingerprint: plan.fingerprint,
    facts: entry.facts,
    owner: entry.owner,
    steps: plan.steps,
    used: false,
  });
  return Object.freeze({ ok: true, status: 'approved', approval });
}

function registerRollbackCandidate(entry: RollbackCandidateEntry): void {
  const id = entry.receipt.receiptId;
  rollbackCandidates.set(id, entry);
  rollbackCandidateOrder.push(id);
  while (rollbackCandidateOrder.length > MAX_PENDING_PLANS) {
    const oldest = rollbackCandidateOrder.shift();
    if (oldest) rollbackCandidates.delete(oldest);
  }
}

/**
 * 受控逐项确认交接回退：基于隔离交接回执签发一次性逆序回退 Approval。
 */
export function confirmTakeoverRollback(
  receipt: TakeoverReceipt,
  decision: TakeoverConfirmDecision,
): TakeoverConfirmOutcome {
  if (!receipt || typeof receipt !== 'object' || !receipt.receiptId) {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'invalid-receipt' });
  }
  if (completedRollbackSet.has(receipt.receiptId)) {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'approval-replayed' });
  }
  const candidate = rollbackCandidates.get(receipt.receiptId);
  if (!candidate || candidate.completed || candidate.receipt.fingerprint !== receipt.fingerprint) {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'forged-receipt' });
  }
  if (!decision || typeof decision !== 'object') {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });
  }
  if (decision.decision !== undefined && decision.decision !== 'approve' && decision.decision !== 'cancel') {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });
  }
  if (decision.cancelled === true || decision.decision === 'cancel') {
    if (decision.approved === true) {
      return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });
    }
    return Object.freeze({ ok: false, status: 'cancelled', reasonCode: 'cancelled' });
  }
  if (decision.approved !== true) {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });
  }
  const required = ROLLBACK_REQUIRED_CHECKS.map(c => c.id);
  if (!exactTakeoverChecksMatch(required, decision.acknowledgedChecks)) {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });
  }

  const approval: Approval = Object.freeze({
    action: 'rollback-takeover',
    target: candidate.project.rootBindingId,
    fingerprint: receipt.fingerprint,
  });
  rollbackApprovalRegistry.set(approval, {
    kind: 'rollback-takeover',
    receiptId: receipt.receiptId,
    project: candidate.project,
    fingerprint: receipt.fingerprint,
    used: false,
  });
  return Object.freeze({ ok: true, status: 'approved', approval });
}

/**
 * 隔离演练执行交接状态机：逐步模拟旧方停写锁定、固化前态、切换唯一 CLI、切换唯一登录恢复项、
 * 启用 Baton 单管理权；任意步骤中断或旧版反扑立即暂停保快照，绝不出现双管理或双恢复，零真实写入。
 */
export async function applyTakeover(
  plan: TakeoverPlan,
  approval: Approval,
  drillContext?: TakeoverDrillContext,
): Promise<TakeoverReceipt> {
  const receiptId = nextId('tkr');
  const rejectReceipt = (
    reasonCode: string,
    notice: string,
    opts?: { project?: ProjectRef; ownerEpoch?: number; owner?: OwnerManagerKind; cli?: OwnerManagerKind },
  ): TakeoverReceipt => Object.freeze({
    receiptId,
    planId: plan?.planId ?? 'tkp-invalid',
    fingerprint: plan?.fingerprint ?? '0'.repeat(64),
    ...(opts?.project ? { project: opts.project } : {}),
    isolatedDrill: true,
    realExecutionEnabled: false,
    realEffectApplied: false,
    mutations: 0,
    desiredStatePreserved: true,
    status: 'rejected',
    reasonCode,
    notice,
    completedSteps: Object.freeze([]),
    stepTrace: Object.freeze([]),
    singleOwnerInvariantHeld: true,
    dualWriteDetected: false,
    dualResumeDetected: false,
    resultingOwner: opts?.owner ?? 'unknown',
    resultingCliOwner: opts?.cli ?? 'unknown',
    resultingOwnerEpoch: opts?.ownerEpoch ?? 0,
    rollbackOrder: ROLLBACK_STEP_ORDER,
    missingSources: RUNTIME_REQUIREMENT_KEYS,
  });

  if (!plan || !plan.confirmable || plan.previewOnly || !plan.project) {
    return rejectReceipt(plan?.reasonCode || 'permission-denied', '交接计划未通过前置停写与安全门禁，已拒绝。');
  }
  if (!approval || typeof approval !== 'object') {
    return rejectReceipt('forged-approval', '缺少一次性受控批准，已拒绝交接演练。', { project: plan.project });
  }
  const grant = planApprovalRegistry.get(approval);
  if (!grant) {
    return rejectReceipt('forged-approval', '交接批准令牌非受控签发，已拒绝伪造批准。', { project: plan.project });
  }
  if (grant.used) {
    return rejectReceipt('approval-replayed', '一次性交接批准已被消费，禁止重放。', { project: plan.project });
  }
  if (grant.kind !== 'apply-takeover' || approval.action !== 'apply-takeover') {
    grant.used = true;
    return rejectReceipt('action-mismatch', '批准动作与交接不匹配，已拒绝。', { project: plan.project });
  }
  if (grant.planId !== plan.planId || grant.fingerprint !== plan.fingerprint
    || approval.fingerprint !== plan.fingerprint || approval.target !== plan.project.rootBindingId) {
    grant.used = true;
    return rejectReceipt('cross-target-approval', '批准绑定目标或指纹与当前交接计划不匹配，已拒绝。', { project: plan.project });
  }

  const lockKey = grant.project.rootBindingId;
  if (activeTargetLocks.has(lockKey)) {
    grant.used = true;
    return rejectReceipt('concurrent-takeover', '同一目标已有在途交接操作，已按互斥锁拒绝。', {
      project: grant.project,
      owner: grant.owner.activeOwner,
      cli: grant.owner.cliOwner,
      ownerEpoch: grant.owner.ownerEpoch,
    });
  }

  grant.used = true;
  activeTargetLocks.add(lockKey);
  try {
    const preserved = clonePreservedState(grant.owner.preservedState);
    const completedSteps: string[] = [];
    const stepTrace: TakeoverStepTrace[] = [];

    let currentOwner: OwnerManagerKind = grant.owner.activeOwner;
    let currentCli: OwnerManagerKind = grant.owner.cliOwner;
    let enabledResumeCount = grant.owner.loginResumeItems.filter(r => r.enabled).length;
    let ownerEpoch = grant.owner.ownerEpoch;

    const pauseAt = (failedStep: string, reasonCode: string, notice: string): TakeoverReceipt => {
      stepTrace.push(Object.freeze({
        step: failedStep,
        status: 'failed',
        activeOwner: currentOwner,
        cliOwner: currentCli,
        enabledResumeCount,
        activeWriters: currentOwner === 'both' ? 2 : (currentOwner === 'none' ? 0 : 1),
        singleOwnerInvariantHeld: currentOwner !== 'both' && enabledResumeCount <= 1,
      }));
      const pausedReceipt: TakeoverReceipt = Object.freeze({
        receiptId,
        planId: plan.planId,
        fingerprint: plan.fingerprint,
        project: grant.project,
        isolatedDrill: true,
        realExecutionEnabled: false,
        realEffectApplied: false,
        mutations: 0,
        desiredStatePreserved: true,
        status: 'paused-for-rollback',
        reasonCode,
        notice,
        completedSteps: Object.freeze([...completedSteps]),
        failedStep,
        stepTrace: Object.freeze([...stepTrace]),
        singleOwnerInvariantHeld: currentOwner !== 'both' && enabledResumeCount <= 1,
        dualWriteDetected: false,
        dualResumeDetected: enabledResumeCount > 1,
        resultingOwner: currentOwner,
        resultingCliOwner: currentCli,
        resultingOwnerEpoch: ownerEpoch,
        preservedState: preserved,
        rollbackOrder: ROLLBACK_STEP_ORDER,
        missingSources: RUNTIME_REQUIREMENT_KEYS,
      });
      registerRollbackCandidate({
        receipt: pausedReceipt,
        project: grant.project,
        initialOwner: grant.owner,
        completedSteps: [...completedSteps],
        preservedState: preserved,
        currentOwner,
        completed: false,
      });
      return pausedReceipt;
    };

    for (const step of TAKEOVER_STEP_ORDER) {
      if (drillContext?.inspectCurrent) {
        const live = await drillContext.inspectCurrent();
        if (live.legacyReasserted) {
          return pauseAt(step, 'legacy-reassert-risk', '交接过程中检测到旧管理方重启或覆写风险，已立即暂停并保留可回退快照。');
        }
        if (live.dualResumeDetected) {
          return pauseAt(step, 'dual-resume-items-detected', '交接过程中检测到重复登录恢复项，已立即暂停并防止双恢复。');
        }
        if (live.facts || live.owner) {
          const checkFacts = live.facts ?? grant.facts;
          const checkOwner = live.owner ?? grant.owner;
          if (computeTakeoverFingerprint(checkFacts, checkOwner) !== grant.fingerprint) {
            return pauseAt(step, 'stale-plan', '交接执行前事实已发生漂移，已暂停并保留原快照。');
          }
        }
      }

      if (drillContext?.injectFailureAtStep === step) {
        return pauseAt(step, 'step-failed-paused', `步骤 ${step} 发生隔离演练中断，已立即暂停并保留可恢复版本（无双管理、无双恢复）。`);
      }

      // 执行单步纯内存受控状态转换（零真实写入），每步严格维持 activeWriters <= 1 且 enabledResumeCount <= 1
      switch (step) {
        case 'verify-previous-stop-write':
          // 锁定旧方进入停写态，当前活跃写者清零
          currentOwner = 'none';
          break;
        case 'snapshot-prestate':
          // 固化不可变前态快照，不引入第二个写者
          break;
        case 'handover-cli':
          // 先释旧 CLI，再绑定唯一 Baton CLI
          currentCli = 'none';
          currentCli = 'baton';
          break;
        case 'handover-login-resume':
          // 先停旧登录恢复项归零，再启用唯一 Baton 登录恢复项（与逐项目 serviceLabel 严格分离）
          enabledResumeCount = 0;
          enabledResumeCount = 1;
          break;
        case 'enable-baton-owner':
          currentOwner = 'baton';
          ownerEpoch = grant.owner.ownerEpoch + 1;
          break;
      }

      completedSteps.push(step);
      stepTrace.push(Object.freeze({
        step,
        status: 'completed',
        activeOwner: currentOwner,
        cliOwner: currentCli,
        enabledResumeCount,
        activeWriters: currentOwner === 'none' ? 0 : 1,
        singleOwnerInvariantHeld: currentOwner !== 'both' && enabledResumeCount <= 1,
      }));
    }

    const doneReceipt: TakeoverReceipt = Object.freeze({
      receiptId,
      planId: plan.planId,
      fingerprint: plan.fingerprint,
      project: grant.project,
      isolatedDrill: true,
      realExecutionEnabled: false,
      realEffectApplied: false,
      mutations: 0,
      desiredStatePreserved: true,
      status: 'drill-validated',
      reasonCode: 'isolated-drill-only',
      notice: '隔离演练已完成 5 步单管理权交接模拟；因无获准独立管理核心与真实停写执行授权，未发生任何实际切换或写入。',
      completedSteps: Object.freeze([...completedSteps]),
      stepTrace: Object.freeze([...stepTrace]),
      singleOwnerInvariantHeld: true,
      dualWriteDetected: false,
      dualResumeDetected: false,
      resultingOwner: currentOwner,
      resultingCliOwner: currentCli,
      resultingOwnerEpoch: ownerEpoch,
      preservedState: preserved,
      rollbackOrder: ROLLBACK_STEP_ORDER,
      missingSources: RUNTIME_REQUIREMENT_KEYS,
    });

    registerRollbackCandidate({
      receipt: doneReceipt,
      project: grant.project,
      initialOwner: grant.owner,
      completedSteps: [...completedSteps],
      preservedState: preserved,
      currentOwner,
      completed: false,
    });
    return doneReceipt;
  } finally {
    activeTargetLocks.delete(lockKey);
  }
}

/**
 * 隔离演练严格逆序回退：先核对当前归属与后续合法更改，再按逆序先撤销 Baton 新权、
 * 停用新恢复项与新 CLI，最后恢复旧方单一管理权；绝不静默覆盖后续合法改动，失败亦停在零双写安全态支持再恢复。
 */
export async function rollbackTakeover(
  receipt: TakeoverReceipt,
  approval: Approval,
  drillContext?: RollbackDrillContext,
): Promise<TakeoverRollbackResult> {
  const rejectRollback = (
    reasonCode: string,
    notice: string,
    opts?: {
      steps?: readonly string[];
      failedStep?: string;
      retryable?: boolean;
      owner?: OwnerManagerKind;
      preserved?: TakeoverPreservedState;
      postChanges?: readonly PostHandoffChange[];
    },
  ): TakeoverRollbackResult => Object.freeze({
    ok: false,
    status: 'rejected',
    policyApproved: false,
    action: 'takeover-rollback',
    isolatedDrill: true,
    realExecutionEnabled: false,
    realEffectApplied: false,
    mutations: 0,
    desiredStatePreserved: true,
    reasonCode,
    notice,
    rollbackStepsExecuted: Object.freeze([...(opts?.steps ?? [])]),
    ...(opts?.failedStep ? { failedStep: opts.failedStep } : {}),
    retryable: opts?.retryable ?? false,
    singleOwnerInvariantHeld: true,
    dualResumeDetected: false,
    restoredOwner: opts?.owner ?? 'unknown',
    preservedPostChanges: Object.freeze([...(opts?.postChanges ?? [])]),
    ...(opts?.preserved ? { preservedState: opts.preserved } : {}),
    missingSources: RUNTIME_REQUIREMENT_KEYS,
  });

  if (!receipt || !receipt.receiptId) {
    return rejectRollback('invalid-receipt', '缺少有效交接回执，无法执行逆序回退。');
  }
  if (!approval || typeof approval !== 'object') {
    return rejectRollback('forged-approval', '缺少一次性回退批准，已拒绝。');
  }
  const grant = rollbackApprovalRegistry.get(approval);
  if (!grant) {
    return rejectRollback('forged-approval', '回退批准非受控签发，已拒绝伪造批准。');
  }
  if (grant.used) {
    return rejectRollback('approval-replayed', '一次性回退批准已消费，禁止重放。');
  }
  if (grant.receiptId !== receipt.receiptId || grant.fingerprint !== receipt.fingerprint
    || approval.action !== 'rollback-takeover' || approval.target !== grant.project.rootBindingId) {
    grant.used = true;
    return rejectRollback('cross-target-approval', '回退批准与交接回执目标或指纹不匹配，已拒绝。');
  }

  const candidate = rollbackCandidates.get(receipt.receiptId);
  if (!candidate || candidate.completed) {
    grant.used = true;
    return rejectRollback('approval-replayed', '该交接回执已完成回退或不存在可恢复候选记录。');
  }

  const lockKey = grant.project.rootBindingId;
  if (activeTargetLocks.has(lockKey)) {
    grant.used = true;
    return rejectRollback('concurrent-takeover', '同一目标正在进行交接或回退，已按互斥锁拒绝。');
  }

  grant.used = true;
  activeTargetLocks.add(lockKey);
  try {
    let observedOwner: OwnerManagerKind = candidate.currentOwner;
    let postChanges: readonly PostHandoffChange[] = Object.freeze([]);
    if (drillContext?.inspectCurrent) {
      const live = await drillContext.inspectCurrent();
      if (live.activeOwner !== undefined) observedOwner = live.activeOwner;
      if (live.postHandoffChanges) postChanges = Object.freeze([...live.postHandoffChanges]);
    }

    // 核对归属：只允许从 baton 或中断暂停态（none / proxy-rs）执行回退；unknown 或 both 立即阻断。
    if (observedOwner !== 'baton' && observedOwner !== 'none' && observedOwner !== 'proxy-rs') {
      return rejectRollback('wrong-owner', '当前管理归属异常或未知，已阻断回退以防越权覆写。', {
        owner: observedOwner,
        preserved: candidate.preservedState,
      });
    }

    // 核对交接后产生的后续变更：若存在冲突或不可信外源变更，暂停回退，绝不静默覆盖。
    for (const chg of postChanges) {
      if (chg.conflict === true || chg.owner !== 'baton') {
        return rejectRollback(
          'post-handoff-change-conflict',
          '检测到交接后的冲突或外部未验证变更，已暂停回退以避免覆盖合法改动。',
          {
            retryable: true,
            owner: observedOwner,
            preserved: candidate.preservedState,
            postChanges,
          },
        );
      }
    }

    const executed: string[] = [];
    let liveOwner: OwnerManagerKind = observedOwner;

    for (const step of ROLLBACK_STEP_ORDER) {
      if (drillContext?.injectRollbackFailureAtStep === step) {
        // 第一步 revoke-baton-owner 已先撤销新权，故障时保持零双写暂停态并允许重新确认后重试
        candidate.currentOwner = liveOwner;
        return rejectRollback(
          'rollback-failed-paused',
          `逆序回退在步骤 ${step} 中断；新管理权已先撤销，当前处于零双写安全暂停态，可重新确认后继续回退。`,
          {
            steps: executed,
            failedStep: step,
            retryable: true,
            owner: liveOwner,
            preserved: candidate.preservedState,
            postChanges,
          },
        );
      }

      switch (step) {
        case 'revoke-baton-owner':
          liveOwner = 'none';
          break;
        case 'restore-previous-login-resume':
          // 先确保新恢复项归零，再恢复旧方唯一登录恢复项
          break;
        case 'restore-previous-cli':
          // 先释放 Baton CLI，再恢复旧方唯一 CLI
          break;
        case 'verify-single-owner-restored':
          liveOwner = 'proxy-rs';
          break;
      }
      executed.push(step);
    }

    candidate.currentOwner = 'proxy-rs';
    candidate.completed = true;
    rollbackCandidates.delete(receipt.receiptId);
    removeFromOrder(rollbackCandidateOrder, receipt.receiptId);
    appendBounded(completedRollbackSet, completedRollbackRing, receipt.receiptId);

    return Object.freeze({
      ok: true,
      status: 'drill-validated',
      policyApproved: true,
      action: 'takeover-rollback',
      isolatedDrill: true,
      realExecutionEnabled: false,
      realEffectApplied: false,
      mutations: 0,
      desiredStatePreserved: true,
      reasonCode: 'isolated-drill-only',
      notice: '隔离演练已完成严格逆序回退（先撤销新管理权再恢复旧方，保留后续合法更改且零真实写入）。',
      rollbackStepsExecuted: Object.freeze(executed),
      retryable: false,
      singleOwnerInvariantHeld: true,
      dualResumeDetected: false,
      restoredOwner: 'proxy-rs',
      preservedPostChanges: postChanges,
      preservedState: candidate.preservedState,
      missingSources: RUNTIME_REQUIREMENT_KEYS,
    });
  } finally {
    activeTargetLocks.delete(lockKey);
  }
}

function mapTakeoverReasonToDesktopCode(reasonCode: string): DesktopErrorCode {
  switch (reasonCode) {
    case 'cancelled':
      return 'cancelled';
    case 'real-management-disabled':
      return 'real-management-disabled';
    case 'concurrent-takeover':
      return 'concurrent-write';
    case 'stale-plan':
    case 'approval-replayed':
      return 'stale-preview';
    case 'project-mismatch':
    case 'cross-target-approval':
    case 'wrong-owner':
      return 'project-mismatch';
    case 'unverified-facts':
      return 'source-unavailable';
    default:
      return 'permission-denied';
  }
}

/**
 * 交付层受控交接桌面适配器：与 CLI runNative 共用 planTakeover / confirmTakeoverPlan / applyTakeover / rollbackTakeover，
 * 保持 service.ts 四文件编译锁与默认未绑定 action-unavailable，仅做隔离演练，零真实切换。
 */
export function createTakeoverDesktopHandlers(
  bindings: readonly TakeoverProjectBinding[],
): Pick<DesktopActionHandlers, 'previewTakeover' | 'confirmTakeover'> {
  if (!Array.isArray(bindings)) {
    throw new Error('invalid-takeover-bindings');
  }
  const byScope = new Map<string, TakeoverProjectBinding>();
  for (const item of bindings) {
    if (!item || typeof item !== 'object' || typeof item.inspectFacts !== 'function' || typeof item.inspectOwner !== 'function') {
      throw new Error('invalid-takeover-bindings');
    }
    const parsedProj = projectRefSchema.safeParse({ projectId: item.projectId, rootBindingId: item.rootBindingId });
    const expectedBinding = `root-${createHash('sha256').update(item.root).digest('hex')}`;
    if (!parsedProj.success || item.rootBindingId !== expectedBinding) {
      throw new Error('invalid-takeover-bindings');
    }
    byScope.set(`${item.projectId}::${item.rootBindingId}`, item);
  }

  interface PendingDesktopTakeover {
    readonly previewId: string;
    readonly scopeKey: string;
    readonly operation: TakeoverOperationKind;
    readonly plan?: TakeoverPlan;
    readonly receipt?: TakeoverReceipt;
    readonly fingerprint: string;
    readonly requiredCheckIds: readonly string[];
    readonly project: ProjectRef;
  }

  const pending = new Map<string, PendingDesktopTakeover>();
  const pendingOrder: string[] = [];
  const consumedSet = new Set<string>();
  const consumedRing: string[] = [];
  const latestReceiptByScope = new Map<string, TakeoverReceipt>();

  const consumeId = (id: string) => {
    pending.delete(id);
    removeFromOrder(pendingOrder, id);
    appendBounded(consumedSet, consumedRing, id);
  };

  return {
    async previewTakeover(params) {
      const scopeKey = `${params.projectId}::${params.rootBindingId}`;
      const binding = byScope.get(scopeKey);
      if (!binding) return { ok: false, code: 'project-mismatch' };

      const [facts, owner] = await Promise.all([binding.inspectFacts(), binding.inspectOwner()]);
      const project: ProjectRef = { projectId: binding.projectId, rootBindingId: binding.rootBindingId };

      if (params.operation === 'rollback-takeover') {
        const lastReceipt = latestReceiptByScope.get(scopeKey);
        const previewId = nextId('tkp');
        const confirmable = Boolean(lastReceipt && rollbackCandidates.has(lastReceipt.receiptId));
        const fp = lastReceipt?.fingerprint ?? createHash('sha256').update(`no-receipt:${scopeKey}`).digest('hex');
        const requiredChecks = confirmable ? [...ROLLBACK_REQUIRED_CHECKS] : [];
        if (confirmable && lastReceipt) {
          for (const [oldId, rec] of pending.entries()) {
            if (rec.scopeKey === scopeKey && rec.operation === 'rollback-takeover') consumeId(oldId);
          }
          pending.set(previewId, {
            previewId,
            scopeKey,
            operation: 'rollback-takeover',
            receipt: lastReceipt,
            fingerprint: fp,
            requiredCheckIds: requiredChecks.map(c => c.id),
            project,
          });
          pendingOrder.push(previewId);
          while (pendingOrder.length > MAX_PENDING_PLANS) {
            const oldest = pendingOrder.shift();
            if (oldest) consumeId(oldest);
          }
        }
        return {
          ok: true,
          data: {
            project,
            operation: params.operation,
            previewId,
            previewFingerprint: fp,
            confirmable,
            previewOnly: !confirmable,
            isolatedDrill: true as const,
            realExecutionEnabled: false as const,
            mutations: 0 as const,
            stopWriteVerified: confirmable,
            singleOwnerVerified: true,
            dualResumeDetected: false,
            prestateSnapshotVerified: confirmable,
            reasonCode: confirmable ? 'preview-ready' : 'no-rollback-receipt',
            blockReasons: confirmable ? [] : ['no-rollback-receipt'],
            steps: [...ROLLBACK_STEP_ORDER],
            rollbackOrder: [...ROLLBACK_STEP_ORDER],
            requiredChecks: requiredChecks.map(c => ({ id: c.id, label: c.label })),
            missingSources: [...RUNTIME_REQUIREMENT_KEYS],
          },
        };
      }

      const plan = planTakeover(facts, owner);
      const isPlanOnlyOp = params.operation === 'plan-takeover' || params.operation === 'resume-desired';
      const confirmable = !isPlanOnlyOp && plan.confirmable;
      if (confirmable) {
        for (const [oldId, rec] of pending.entries()) {
          if (rec.scopeKey === scopeKey && rec.operation === params.operation) consumeId(oldId);
        }
        pending.set(plan.planId, {
          previewId: plan.planId,
          scopeKey,
          operation: params.operation,
          plan,
          fingerprint: plan.fingerprint,
          requiredCheckIds: plan.requiredChecks.map(c => c.id),
          project,
        });
        pendingOrder.push(plan.planId);
        while (pendingOrder.length > MAX_PENDING_PLANS) {
          const oldest = pendingOrder.shift();
          if (oldest) consumeId(oldest);
        }
      }

      return {
        ok: true,
        data: {
          project,
          operation: params.operation,
          previewId: plan.planId,
          previewFingerprint: plan.fingerprint,
          confirmable,
          previewOnly: isPlanOnlyOp ? true : plan.previewOnly,
          isolatedDrill: true as const,
          realExecutionEnabled: false as const,
          mutations: 0 as const,
          stopWriteVerified: plan.stopWriteVerified,
          singleOwnerVerified: plan.singleOwnerVerified,
          dualResumeDetected: plan.dualResumeDetected,
          prestateSnapshotVerified: plan.prestateSnapshotVerified,
          reasonCode: isPlanOnlyOp && plan.confirmable ? 'preview-only-drill' : plan.reasonCode,
          blockReasons: [...plan.blockReasons],
          steps: [...plan.steps],
          rollbackOrder: [...plan.rollbackOrder],
          requiredChecks: confirmable ? plan.requiredChecks.map(c => ({ id: c.id, label: c.label })) : [],
          missingSources: [...plan.missingSources],
        },
      };
    },

    async confirmTakeover(params) {
      const scopeKey = `${params.projectId}::${params.rootBindingId}`;
      if (!byScope.has(scopeKey)) return { ok: false, code: 'project-mismatch' };
      if (consumedSet.has(params.previewId)) return { ok: false, code: 'stale-preview' };

      const rec = pending.get(params.previewId);
      if (!rec) return { ok: false, code: 'stale-preview' };
      // 立即一次性消费，取消、拒绝、错配、异常均永不复活
      consumeId(params.previewId);

      if (rec.scopeKey !== scopeKey || rec.operation !== params.operation || rec.fingerprint !== params.previewFingerprint) {
        return { ok: false, code: 'stale-preview' };
      }

      if (params.decision === 'cancel') {
        if (rec.plan) {
          confirmTakeoverPlan(rec.plan, { approved: false, cancelled: true, decision: 'cancel' });
        } else if (rec.receipt) {
          confirmTakeoverRollback(rec.receipt, { approved: false, cancelled: true, decision: 'cancel' });
        }
        return {
          ok: true,
          data: {
            project: rec.project,
            operation: params.operation,
            previewId: params.previewId,
            previewFingerprint: params.previewFingerprint,
            outcome: 'cancelled' as const,
            isolatedDrill: true as const,
            realExecutionEnabled: false as const,
            realEffectApplied: false as const,
            mutations: 0 as const,
            desiredStatePreserved: true as const,
            singleOwnerInvariantHeld: true as const,
            dualResumeDetected: false as const,
            reasonCode: 'cancelled',
            notice: '已取消本次 Serena 交接隔离演练，未发生任何变更。',
          },
        };
      }

      if (params.decision !== 'approve') {
        return { ok: false, code: 'permission-denied' };
      }
      if (!exactTakeoverChecksMatch(rec.requiredCheckIds, params.acknowledgedChecks)) {
        return { ok: false, code: 'permission-denied' };
      }

      if (rec.operation === 'apply-takeover' && rec.plan) {
        const issued = confirmTakeoverPlan(rec.plan, {
          approved: true,
          decision: 'approve',
          acknowledgedChecks: params.acknowledgedChecks,
        });
        if (!issued.ok) {
          return { ok: false, code: mapTakeoverReasonToDesktopCode(issued.reasonCode) };
        }
        const receipt = await applyTakeover(rec.plan, issued.approval);
        if (receipt.status === 'rejected') {
          return { ok: false, code: mapTakeoverReasonToDesktopCode(receipt.reasonCode) };
        }
        latestReceiptByScope.set(scopeKey, receipt);
        return {
          ok: true,
          data: {
            project: rec.project,
            operation: params.operation,
            previewId: params.previewId,
            previewFingerprint: params.previewFingerprint,
            outcome: receipt.status === 'drill-validated' ? ('drill-validated' as const) : ('paused-for-rollback' as const),
            isolatedDrill: true as const,
            realExecutionEnabled: false as const,
            realEffectApplied: false as const,
            mutations: 0 as const,
            desiredStatePreserved: true as const,
            singleOwnerInvariantHeld: receipt.singleOwnerInvariantHeld,
            dualResumeDetected: receipt.dualResumeDetected,
            reasonCode: receipt.reasonCode,
            notice: receipt.notice,
          },
        };
      }

      if (rec.operation === 'rollback-takeover' && rec.receipt) {
        const issued = confirmTakeoverRollback(rec.receipt, {
          approved: true,
          decision: 'approve',
          acknowledgedChecks: params.acknowledgedChecks,
        });
        if (!issued.ok) {
          return { ok: false, code: mapTakeoverReasonToDesktopCode(issued.reasonCode) };
        }
        const rb = await rollbackTakeover(rec.receipt, issued.approval);
        if (!rb.ok) {
          return { ok: false, code: mapTakeoverReasonToDesktopCode(rb.reasonCode) };
        }
        latestReceiptByScope.delete(scopeKey);
        return {
          ok: true,
          data: {
            project: rec.project,
            operation: params.operation,
            previewId: params.previewId,
            previewFingerprint: params.previewFingerprint,
            outcome: 'drill-validated' as const,
            isolatedDrill: true as const,
            realExecutionEnabled: false as const,
            realEffectApplied: false as const,
            mutations: 0 as const,
            desiredStatePreserved: true as const,
            singleOwnerInvariantHeld: rb.singleOwnerInvariantHeld,
            dualResumeDetected: rb.dualResumeDetected,
            reasonCode: rb.reasonCode,
            notice: rb.notice,
          },
        };
      }

      return { ok: false, code: 'permission-denied' };
    },
  };
}
