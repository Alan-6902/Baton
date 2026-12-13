import { createHash, randomBytes } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Approval, ProjectRef } from '../contracts.js';
import type { DesktopErrorCode } from '../ipc.js';
import type { DesktopActionHandlers } from '../service.js';
import type { SerenaFacts } from './inventory.js';
import type { ResumeDesiredInput } from './resume.js';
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

export const RESUME_PREVIEW_STEP_ORDER = Object.freeze([
  'verify-unique-login-resume',
  'reconcile-owner-desired-states',
  'classify-resume-candidates',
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

export interface SimulatedOwnershipState {
  readonly activeOwner: OwnerManagerKind;
  readonly ownerEpoch: number;
  readonly cliOwner: OwnerManagerKind;
  readonly cliBinaryRef: string;
  readonly loginResumeItems: readonly LoginResumeItemFact[];
  readonly projectServiceLabels: readonly ProjectServiceIdentityFact[];
  readonly preservedState: TakeoverPreservedState;
  readonly previousWriteFrozen: boolean;
}

export interface TakeoverStepTrace {
  readonly step: string;
  readonly status: 'completed' | 'failed';
  readonly beforeOwner: OwnerManagerKind;
  readonly beforeCliOwner: OwnerManagerKind;
  readonly activeOwner: OwnerManagerKind;
  readonly cliOwner: OwnerManagerKind;
  readonly cliBinaryRef: string;
  readonly enabledResumeLabels: readonly string[];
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
  readonly resultingState?: SimulatedOwnershipState;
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
  readonly desiredState?: 'running' | 'stopped';
  readonly port?: number;
  readonly root?: string;
  readonly whitelistOp?: 'add' | 'remove';
  readonly registryDigest?: string;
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
    readonly ownerEpoch?: number;
    readonly dualResumeDetected?: boolean;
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
  readonly rollbackStepTrace: readonly TakeoverStepTrace[];
  readonly failedStep?: string;
  readonly retryable: boolean;
  readonly newOwnerRevoked: boolean;
  readonly singleOwnerInvariantHeld: boolean;
  readonly dualResumeDetected: boolean;
  readonly restoredOwner: OwnerManagerKind;
  readonly resultingState?: SimulatedOwnershipState;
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
  readonly inspectResume?: () => Promise<ResumeDesiredInput | undefined>;
  readonly inspectRollbackCurrent?: RollbackDrillContext['inspectCurrent'];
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
  readonly project: ProjectRef;
  readonly facts: SerenaFacts;
  readonly owner: OwnerFacts;
  readonly requiredCheckIds: readonly string[];
}

interface PlanApprovalGrant {
  readonly kind: 'apply-takeover';
  readonly plan: TakeoverPlan;
  readonly project: ProjectRef;
  readonly fingerprint: string;
  readonly facts: SerenaFacts;
  readonly owner: OwnerFacts;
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
  simState: SimulatedOwnershipState;
  remainingRollbackSteps: string[];
  completedRollbackSteps: string[];
  mergedPostChanges: PostHandoffChange[];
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
// 全局唯一 CLI 与登录恢复项属于全局独占资源，绝不允许跨项目并发争用。
let globalHandoffLockHolder: string | null = null;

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

function cloneSimState(sim: SimulatedOwnershipState): SimulatedOwnershipState {
  return Object.freeze({
    activeOwner: sim.activeOwner,
    ownerEpoch: sim.ownerEpoch,
    cliOwner: sim.cliOwner,
    cliBinaryRef: sim.cliBinaryRef,
    loginResumeItems: Object.freeze(sim.loginResumeItems.map(r => Object.freeze({ ...r }))),
    projectServiceLabels: Object.freeze(sim.projectServiceLabels.map(p => Object.freeze({ ...p }))),
    preservedState: clonePreservedState(sim.preservedState),
    previousWriteFrozen: sim.previousWriteFrozen,
  });
}

function makeInitialSimState(owner: OwnerFacts): SimulatedOwnershipState {
  return cloneSimState({
    activeOwner: owner.activeOwner,
    ownerEpoch: owner.ownerEpoch,
    cliOwner: owner.cliOwner,
    cliBinaryRef: owner.cliBinaryRef,
    loginResumeItems: owner.loginResumeItems,
    projectServiceLabels: owner.projectServiceLabels,
    preservedState: owner.preservedState,
    previousWriteFrozen: false,
  });
}

function computeOwnershipMetrics(sim: SimulatedOwnershipState): {
  readonly enabledResumeLabels: readonly string[];
  readonly enabledResumeCount: number;
  readonly activeWriters: number;
  readonly dualWriteDetected: boolean;
  readonly dualResumeDetected: boolean;
  readonly singleOwnerInvariantHeld: boolean;
} {
  const enabledResumes = sim.loginResumeItems.filter(r => r.enabled);
  const enabledResumeLabels = Object.freeze(enabledResumes.map(r => r.label));
  const enabledResumeCount = enabledResumes.length;
  const dualResumeDetected = enabledResumeCount > 1;
  const enabledResumeOwners = new Set(enabledResumes.map(r => r.owner));

  let activeWriters: number;
  if (sim.activeOwner === 'both' || sim.cliOwner === 'both' || enabledResumeOwners.size > 1) {
    activeWriters = 2;
  } else if (sim.activeOwner === 'baton' && !sim.previousWriteFrozen) {
    activeWriters = 2;
  } else if (sim.activeOwner === 'unknown' || sim.cliOwner === 'unknown') {
    activeWriters = 2;
  } else if (sim.activeOwner === 'none') {
    activeWriters = 0;
  } else {
    activeWriters = 1;
  }

  const dualWriteDetected = activeWriters > 1;
  const singleOwnerInvariantHeld = !dualWriteDetected
    && !dualResumeDetected
    && sim.activeOwner !== 'unknown'
    && sim.cliOwner !== 'unknown';

  return {
    enabledResumeLabels,
    enabledResumeCount,
    activeWriters,
    dualWriteDetected,
    dualResumeDetected,
    singleOwnerInvariantHeld,
  };
}

function deriveRollbackSteps(completedSteps: readonly string[]): string[] {
  const done = new Set(completedSteps);
  const plan: string[] = [];
  if (done.has('enable-baton-owner')) plan.push('revoke-baton-owner');
  if (done.has('handover-login-resume')) plan.push('restore-previous-login-resume');
  if (done.has('handover-cli')) plan.push('restore-previous-cli');
  plan.push('verify-single-owner-restored');
  return plan;
}

function applyPostHandoffChangesToState(
  sim: SimulatedOwnershipState,
  changes: readonly PostHandoffChange[],
): { ok: true; state: SimulatedOwnershipState } | { ok: false; reasonCode: string } {
  let registryDigest = sim.preservedState.registryDigest;
  const ports = [...sim.preservedState.ports];
  const desiredStates: Record<string, 'running' | 'stopped'> = { ...sim.preservedState.desiredStates };
  const whitelistRoots = [...sim.preservedState.whitelistRoots];
  const projectLabels = sim.projectServiceLabels.map(p => ({ ...p }));

  for (const chg of changes) {
    if (!chg || typeof chg !== 'object' || chg.conflict === true || chg.owner !== 'baton') {
      return { ok: false, reasonCode: 'post-handoff-change-conflict' };
    }
    if (chg.kind === 'desired-state' && (chg.desiredState === 'running' || chg.desiredState === 'stopped')) {
      desiredStates[chg.projectId] = chg.desiredState;
      for (const item of projectLabels) {
        if (item.projectId === chg.projectId) item.desiredState = chg.desiredState;
      }
    } else if (chg.kind === 'port' && typeof chg.port === 'number' && Number.isSafeInteger(chg.port) && chg.port >= 1 && chg.port <= 65535) {
      if (!ports.includes(chg.port)) ports.push(chg.port);
      for (const item of projectLabels) {
        if (item.projectId === chg.projectId) item.port = chg.port;
      }
    } else if (chg.kind === 'whitelist' && typeof chg.root === 'string' && chg.root.length > 0) {
      if (chg.whitelistOp === 'remove') {
        const idx = whitelistRoots.indexOf(chg.root);
        if (idx >= 0) whitelistRoots.splice(idx, 1);
      } else if (!whitelistRoots.includes(chg.root)) {
        whitelistRoots.push(chg.root);
      }
    } else if (chg.kind === 'registration' && typeof chg.registryDigest === 'string' && hex64Schema.safeParse(chg.registryDigest).success) {
      registryDigest = chg.registryDigest;
    }
  }

  return {
    ok: true,
    state: cloneSimState({
      ...sim,
      projectServiceLabels: projectLabels,
      preservedState: {
        ...sim.preservedState,
        registryDigest,
        ports,
        desiredStates,
        whitelistRoots,
      },
    }),
  };
}

// 已签发与未确认是两种状态。同根重新预览时两者都作废，已消费并持锁的操作不受影响。
const outstandingApprovals = new Map<string, Approval>();

function registerApproval(approval: Approval): void {
  outstandingApprovals.delete(approval.target);
  outstandingApprovals.set(approval.target, approval);
  if (outstandingApprovals.size > MAX_PENDING_PLANS) {
    outstandingApprovals.delete(outstandingApprovals.keys().next().value!);
  }
}

function consumeApproval(approval: Approval): boolean {
  if (outstandingApprovals.get(approval.target) !== approval) return false;
  outstandingApprovals.delete(approval.target);
  return true;
}

export function invalidateTakeoverPreview(rootBindingId: string): void {
  outstandingApprovals.delete(rootBindingId);
  for (const [id, entry] of pendingPlans) {
    if (entry.project.rootBindingId !== rootBindingId) continue;
    pendingPlans.delete(id);
    removeFromOrder(pendingPlanOrder, id);
    appendBounded(consumedPlanSet, consumedPlanRing, id);
  }
}

// 只比较合成目录中的规范路径与绑定摘要，不访问文件系统或按显示名猜测项目。
export function matchesServiceBinding(project: ProjectRef, owner: OwnerFacts): boolean {
  const parsed = ownerFactsSchema.safeParse(owner);
  if (!parsed.success) return false;
  const services = parsed.data.projectServiceLabels;
  const target = services.find(item => item.projectId === project.projectId);
  if (!target || !isAbsolute(target.root) || resolve(target.root) !== target.root
    || `root-${createHash('sha256').update(target.root).digest('hex')}` !== project.rootBindingId) return false;
  return !services.some(item => item !== target && (item.projectId === target.projectId || item.root === target.root
    || item.serviceLabel === target.serviceLabel || item.port === target.port));
}

function isPlanUnmodified(given: TakeoverPlan, expected: TakeoverPlan): boolean {
  return isDeepStrictEqual(given, expected);
}

function isReceiptUnmodified(given: TakeoverReceipt, expected: TakeoverReceipt): boolean {
  return isDeepStrictEqual(given, expected);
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
          root: p.root,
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
    if (parsedProj.success && !matchesServiceBinding(parsedProj.data, owner)) reasons.push('project-mismatch');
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
  const project = facts && typeof facts === 'object' && facts.project && projectRefSchema.safeParse(facts.project).success
    ? Object.freeze({ projectId: facts.project.projectId, rootBindingId: facts.project.rootBindingId })
    : undefined;

  if (facts?.project?.rootBindingId) invalidateTakeoverPreview(facts.project.rootBindingId);

  const parsedOwner = ownerFactsSchema.safeParse(previous);
  if (!parsedOwner.success || !facts || typeof facts !== 'object') {
    return Object.freeze({
      planId,
      fingerprint: createHash('sha256').update(`invalid-plan:${planId}`).digest('hex'),
      ...(project ? { project } : {}),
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
    pendingPlans.set(planId, {
      plan: structuredClone(plan),
      project,
      facts: structuredClone(facts),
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
  if (!entry) {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'stale-plan' });
  }

  // 立即一次性移出活跃表并入有界已消费环，无论取消、拒绝、篡改还是批准均绝不复活。
  pendingPlans.delete(plan.planId);
  removeFromOrder(pendingPlanOrder, plan.planId);
  appendBounded(consumedPlanSet, consumedPlanRing, plan.planId);

  if (!isPlanUnmodified(plan, entry.plan)) {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'forged-plan' });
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
  if (!exactTakeoverChecksMatch(entry.requiredCheckIds, decision.acknowledgedChecks)) {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });
  }

  const approval: Approval = Object.freeze({
    action: 'apply-takeover',
    target: entry.project.rootBindingId,
    fingerprint: plan.fingerprint,
  });
  registerApproval(approval);
  planApprovalRegistry.set(approval, {
    kind: 'apply-takeover',
    plan: entry.plan,
    project: entry.project,
    fingerprint: entry.plan.fingerprint,
    facts: entry.facts,
    owner: entry.owner,
    used: false,
  });
  return Object.freeze({ ok: true, status: 'approved', approval });
}

function registerRollbackCandidate(entry: RollbackCandidateEntry): void {
  const id = entry.receipt.receiptId;
  rollbackCandidates.set(id, { ...entry, receipt: structuredClone(entry.receipt) });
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
  if (!candidate || candidate.completed || !isReceiptUnmodified(receipt, candidate.receipt)) {
    return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'forged-receipt' });
  }
  // 同一回执重新决定时，取消和拒绝也使先前尚未使用的回退批准失效。
  outstandingApprovals.delete(candidate.project.rootBindingId);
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
  registerApproval(approval);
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
    opts?: { project?: ProjectRef; ownerEpoch?: number; owner?: OwnerManagerKind; cli?: OwnerManagerKind; simState?: SimulatedOwnershipState },
  ): TakeoverReceipt => {
    const metrics = opts?.simState
      ? computeOwnershipMetrics(opts.simState)
      : { singleOwnerInvariantHeld: false, dualWriteDetected: false, dualResumeDetected: false };
    return Object.freeze({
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
      singleOwnerInvariantHeld: opts?.simState ? metrics.singleOwnerInvariantHeld : true,
      dualWriteDetected: metrics.dualWriteDetected,
      dualResumeDetected: metrics.dualResumeDetected,
      resultingOwner: opts?.simState?.activeOwner ?? opts?.owner ?? 'unknown',
      resultingCliOwner: opts?.simState?.cliOwner ?? opts?.cli ?? 'unknown',
      resultingOwnerEpoch: opts?.simState?.ownerEpoch ?? opts?.ownerEpoch ?? 0,
      ...(opts?.simState ? { resultingState: opts.simState } : {}),
      rollbackOrder: ROLLBACK_STEP_ORDER,
      missingSources: RUNTIME_REQUIREMENT_KEYS,
    });
  };

  // 在检查调用方提供的计划前消费有效凭据，篡改计划被拒后也不能重试旧批准。
  const grant = planApprovalRegistry.get(approval);
  if (!grant) {
    return rejectReceipt('forged-approval', '交接批准令牌非受控签发，已拒绝伪造批准。');
  }
  if (grant.used) {
    return rejectReceipt('approval-replayed', '一次性交接批准已被消费，禁止重放。', { project: grant.project });
  }
  grant.used = true;
  if (!consumeApproval(approval)) {
    return rejectReceipt('stale-plan', '同根交接批准已失效，请重新预览并确认。', { project: grant.project });
  }
  if (grant.kind !== 'apply-takeover' || approval.action !== grant.kind) {
    return rejectReceipt('action-mismatch', '批准动作与交接不匹配，已拒绝。', { project: grant.project });
  }
  if (grant.plan.planId !== plan?.planId || approval.target !== plan.project?.rootBindingId
    || grant.project.projectId !== plan.project.projectId) {
    return rejectReceipt('cross-target-approval', '批准绑定目标与当前交接计划不匹配，已拒绝。', { project: grant.project });
  }
  if (!isPlanUnmodified(plan, grant.plan)) {
    return rejectReceipt('forged-plan', '计划与签发批准时的完整快照不一致，已拒绝。', { project: grant.project });
  }
  // 后续探针可能异步挂起，不再从调用方持有的对象读取回执字段。
  plan = grant.plan;

  // 全局唯一交接互斥锁：绝不允许同项目或跨项目并发争用全局唯一 CLI 与登录恢复项。
  const lockToken = `${grant.project.projectId}::${grant.project.rootBindingId}::${receiptId}`;
  if (globalHandoffLockHolder !== null) {
    return rejectReceipt('concurrent-takeover', '已有在途交接或回退操作占用全局唯一 CLI/恢复项互斥锁，已拒绝并发请求。', {
      project: grant.project,
      simState: makeInitialSimState(grant.owner),
    });
  }

  globalHandoffLockHolder = lockToken;
  try {
    let simState = makeInitialSimState(grant.owner);
    const completedSteps: string[] = [];
    const stepTrace: TakeoverStepTrace[] = [];

    const pauseAt = (failedStep: string, reasonCode: string, notice: string): TakeoverReceipt => {
      const frozenSim = cloneSimState(simState);
      const metrics = computeOwnershipMetrics(frozenSim);
      stepTrace.push(Object.freeze({
        step: failedStep,
        status: 'failed',
        beforeOwner: frozenSim.activeOwner,
        beforeCliOwner: frozenSim.cliOwner,
        activeOwner: frozenSim.activeOwner,
        cliOwner: frozenSim.cliOwner,
        cliBinaryRef: frozenSim.cliBinaryRef,
        enabledResumeLabels: metrics.enabledResumeLabels,
        enabledResumeCount: metrics.enabledResumeCount,
        activeWriters: metrics.activeWriters,
        singleOwnerInvariantHeld: metrics.singleOwnerInvariantHeld,
      }));
      const rollbackSteps = deriveRollbackSteps(completedSteps);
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
        singleOwnerInvariantHeld: metrics.singleOwnerInvariantHeld,
        dualWriteDetected: metrics.dualWriteDetected,
        dualResumeDetected: metrics.dualResumeDetected,
        resultingOwner: frozenSim.activeOwner,
        resultingCliOwner: frozenSim.cliOwner,
        resultingOwnerEpoch: frozenSim.ownerEpoch,
        resultingState: frozenSim,
        preservedState: frozenSim.preservedState,
        rollbackOrder: Object.freeze([...rollbackSteps]),
        missingSources: RUNTIME_REQUIREMENT_KEYS,
      });
      registerRollbackCandidate({
        receipt: pausedReceipt,
        project: grant.project,
        initialOwner: grant.owner,
        completedSteps: [...completedSteps],
        simState: frozenSim,
        remainingRollbackSteps: rollbackSteps,
        completedRollbackSteps: [],
        mergedPostChanges: [],
        completed: false,
      });
      return pausedReceipt;
    };

    for (const step of TAKEOVER_STEP_ORDER) {
      if (drillContext?.inspectCurrent) {
        let live: Awaited<ReturnType<NonNullable<TakeoverDrillContext['inspectCurrent']>>>;
        try {
          live = await drillContext.inspectCurrent();
        } catch {
          return pauseAt(step, 'probe-interrupted', `步骤 ${step} 执行前实时探针中断，已安全暂停并保留可恢复快照。`);
        }
        if (live.legacyReasserted) {
          return pauseAt(step, 'legacy-reassert-risk', '交接过程中检测到旧管理方重启或覆写风险，已立即暂停并保留可回退快照。');
        }
        if (live.dualResumeDetected) {
          return pauseAt(step, 'dual-resume-items-detected', '交接过程中检测到重复登录恢复项，已立即暂停并防止双恢复。');
        }
        if (live.facts || live.owner) {
          const checkFacts = live.facts ?? grant.facts;
          const checkOwnerRaw = live.owner ?? grant.owner;
          const parsedLiveOwner = ownerFactsSchema.safeParse(checkOwnerRaw);
          if (!parsedLiveOwner.success) {
            return pauseAt(step, 'unverified-facts', '交接期间实时管理方状态非法，已安全暂停。');
          }
          const checkOwner = parsedLiveOwner.data;
          if (!checkFacts.project
            || checkFacts.project.projectId !== grant.project.projectId
            || checkFacts.project.rootBindingId !== grant.project.rootBindingId) {
            return pauseAt(step, 'project-mismatch', '交接期间检测到项目身份错配，已安全暂停。');
          }
          const liveEval = evaluateTakeoverBlockReasons(checkFacts, checkOwner);
          if (liveEval.reasons.length > 0) {
            return pauseAt(step, liveEval.reasons[0]!, `交接期间前置条件失效（${liveEval.reasons[0]}），已安全暂停并保留快照。`);
          }
          if (computeTakeoverFingerprint(checkFacts, checkOwner) !== grant.fingerprint) {
            return pauseAt(step, 'stale-plan', '交接执行前事实已发生漂移，已暂停并保留原快照。');
          }
        }
      }

      if (drillContext?.injectFailureAtStep === step) {
        return pauseAt(step, 'step-failed-paused', `步骤 ${step} 发生隔离演练中断，已立即暂停并保留可恢复版本。`);
      }

      const beforeOwner = simState.activeOwner;
      const beforeCliOwner = simState.cliOwner;

      // 在内存中逐步真实更新模拟状态，并实时按结果计算不变量（绝不使用常量代替校验）
      switch (step) {
        case 'verify-previous-stop-write':
          simState = cloneSimState({
            ...simState,
            previousWriteFrozen: true,
            activeOwner: 'none',
          });
          break;
        case 'snapshot-prestate':
          // 固化当前不可变前态快照，核验前后快照一致且零双写
          simState = cloneSimState(simState);
          break;
        case 'handover-cli': {
          // 两阶段切换：先清空旧 CLI 归属，再切到唯一 Baton 隔离执行器
          const clearedCli = cloneSimState({ ...simState, cliOwner: 'none', cliBinaryRef: '' });
          if (clearedCli.cliOwner !== 'none') {
            return pauseAt(step, 'dual-manager-detected', '释放旧 CLI 失败，已安全暂停。');
          }
          simState = cloneSimState({
            ...clearedCli,
            cliOwner: 'baton',
            cliBinaryRef: grant.owner.candidateBatonExecutorRef,
          });
          break;
        }
        case 'handover-login-resume': {
          // 两阶段切换：先停用所有旧恢复项确认启用数归零，再启用唯一 Baton 登录恢复项
          const disabledLegacy = simState.loginResumeItems.map(item => Object.freeze({ ...item, enabled: false }));
          const zeroState = cloneSimState({ ...simState, loginResumeItems: disabledLegacy });
          if (computeOwnershipMetrics(zeroState).enabledResumeCount !== 0) {
            return pauseAt(step, 'dual-resume-items-detected', '停用旧登录恢复项未归零，已安全暂停。');
          }
          const batonResumeLabel = 'local.baton.serena.resume';
          if (simState.projectServiceLabels.some(p => p.serviceLabel === batonResumeLabel)) {
            return pauseAt(step, 'service-label-collision', 'Baton 登录恢复项标识与逐项目服务标识冲突，已安全暂停。');
          }
          simState = cloneSimState({
            ...zeroState,
            loginResumeItems: [
              ...disabledLegacy,
              {
                id: 'baton-login-resume',
                label: batonResumeLabel,
                owner: 'baton',
                enabled: true,
                targetExecutorRef: grant.owner.candidateBatonExecutorRef,
              },
            ],
          });
          break;
        }
        case 'enable-baton-owner':
          simState = cloneSimState({
            ...simState,
            activeOwner: 'baton',
            ownerEpoch: grant.owner.ownerEpoch + 1,
            projectServiceLabels: simState.projectServiceLabels.map(item => ({
              ...item,
              owner: 'baton' as const,
            })),
          });
          break;
      }

      const afterMetrics = computeOwnershipMetrics(simState);
      if (!afterMetrics.singleOwnerInvariantHeld) {
        return pauseAt(step, 'dual-manager-detected', `步骤 ${step} 后单一管理权不变量未满足，已安全暂停。`);
      }

      completedSteps.push(step);
      stepTrace.push(Object.freeze({
        step,
        status: 'completed',
        beforeOwner,
        beforeCliOwner,
        activeOwner: simState.activeOwner,
        cliOwner: simState.cliOwner,
        cliBinaryRef: simState.cliBinaryRef,
        enabledResumeLabels: afterMetrics.enabledResumeLabels,
        enabledResumeCount: afterMetrics.enabledResumeCount,
        activeWriters: afterMetrics.activeWriters,
        singleOwnerInvariantHeld: afterMetrics.singleOwnerInvariantHeld,
      }));
    }

    const finalSim = cloneSimState(simState);
    const finalMetrics = computeOwnershipMetrics(finalSim);
    const rollbackSteps = deriveRollbackSteps(completedSteps);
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
      notice: '隔离演练已完成 5 步内存单管理权交接模拟；因无获准独立管理核心与真实停写授权，未发生任何实际切换或系统写入。',
      completedSteps: Object.freeze([...completedSteps]),
      stepTrace: Object.freeze([...stepTrace]),
      singleOwnerInvariantHeld: finalMetrics.singleOwnerInvariantHeld,
      dualWriteDetected: finalMetrics.dualWriteDetected,
      dualResumeDetected: finalMetrics.dualResumeDetected,
      resultingOwner: finalSim.activeOwner,
      resultingCliOwner: finalSim.cliOwner,
      resultingOwnerEpoch: finalSim.ownerEpoch,
      resultingState: finalSim,
      preservedState: finalSim.preservedState,
      rollbackOrder: Object.freeze([...rollbackSteps]),
      missingSources: RUNTIME_REQUIREMENT_KEYS,
    });

    registerRollbackCandidate({
      receipt: doneReceipt,
      project: grant.project,
      initialOwner: grant.owner,
      completedSteps: [...completedSteps],
      simState: finalSim,
      remainingRollbackSteps: rollbackSteps,
      completedRollbackSteps: [],
      mergedPostChanges: [],
      completed: false,
    });
    return doneReceipt;
  } finally {
    if (globalHandoffLockHolder === lockToken) {
      globalHandoffLockHolder = null;
    }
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
      trace?: readonly TakeoverStepTrace[];
      failedStep?: string;
      retryable?: boolean;
      newOwnerRevoked?: boolean;
      simState?: SimulatedOwnershipState;
      owner?: OwnerManagerKind;
      postChanges?: readonly PostHandoffChange[];
    },
  ): TakeoverRollbackResult => {
    const metrics = opts?.simState
      ? computeOwnershipMetrics(opts.simState)
      : { singleOwnerInvariantHeld: true, dualResumeDetected: false };
    return Object.freeze({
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
      rollbackStepTrace: Object.freeze([...(opts?.trace ?? [])]),
      ...(opts?.failedStep ? { failedStep: opts.failedStep } : {}),
      retryable: opts?.retryable ?? false,
      newOwnerRevoked: opts?.newOwnerRevoked ?? (opts?.simState ? opts.simState.activeOwner !== 'baton' : false),
      singleOwnerInvariantHeld: metrics.singleOwnerInvariantHeld,
      dualResumeDetected: metrics.dualResumeDetected,
      restoredOwner: opts?.simState?.activeOwner ?? opts?.owner ?? 'unknown',
      ...(opts?.simState ? { resultingState: opts.simState, preservedState: opts.simState.preservedState } : {}),
      preservedPostChanges: Object.freeze([...(opts?.postChanges ?? [])]),
      missingSources: RUNTIME_REQUIREMENT_KEYS,
    });
  };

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
  grant.used = true;
  if (!consumeApproval(approval)) {
    return rejectRollback('approval-replayed', '回退批准已失效，请重新确认。');
  }
  if (!receipt || !receipt.receiptId) {
    return rejectRollback('invalid-receipt', '缺少有效交接回执，无法执行逆序回退。');
  }
  if (grant.receiptId !== receipt.receiptId || grant.fingerprint !== receipt.fingerprint
    || approval.action !== 'rollback-takeover' || approval.target !== grant.project.rootBindingId) {
    return rejectRollback('cross-target-approval', '回退批准与交接回执目标或指纹不匹配，已拒绝。');
  }

  const candidate = rollbackCandidates.get(receipt.receiptId);
  if (!candidate || candidate.completed || !isReceiptUnmodified(receipt, candidate.receipt)) {
    return rejectRollback('forged-receipt', '交接回执已完成回退、不存在或已被篡改，已拒绝。');
  }

  receipt = candidate.receipt;
  const lockToken = `rb::${grant.project.projectId}::${grant.project.rootBindingId}::${receipt.receiptId}`;
  if (globalHandoffLockHolder !== null) {
    return rejectRollback('concurrent-takeover', '已有在途交接或回退操作占用全局唯一互斥锁，已拒绝并发回退。', {
      simState: candidate.simState,
    });
  }

  globalHandoffLockHolder = lockToken;
  try {
    let simState = cloneSimState(candidate.simState);
    let postChanges: readonly PostHandoffChange[] = Object.freeze([...candidate.mergedPostChanges]);

    if (drillContext?.inspectCurrent) {
      let live: Awaited<ReturnType<NonNullable<RollbackDrillContext['inspectCurrent']>>>;
      try {
        live = await drillContext.inspectCurrent();
      } catch {
        return rejectRollback('probe-interrupted', '回退前实时核验探针中断，已安全暂停并保留当前状态。', {
          retryable: true,
          simState,
          postChanges,
        });
      }
      if (live.dualResumeDetected === true) {
        return rejectRollback('dual-resume-items-detected', '回退前检测到双登录恢复项，已阻断回退以防双恢复。', {
          retryable: true,
          simState,
          postChanges,
        });
      }
      if (live.ownerEpoch !== undefined && live.ownerEpoch !== simState.ownerEpoch) {
        return rejectRollback('owner-mismatch', '当前管理代次与预期交接状态不一致，已阻断回退。', {
          simState,
          postChanges,
        });
      }
      if (live.activeOwner !== undefined && live.activeOwner !== simState.activeOwner) {
        // 已完整切换至 baton 或处于停写暂停态时观测到 proxy-rs 重新出现，属于旧方违背停写反扑，绝不可当作正常回退放行。
        const code = (simState.activeOwner === 'baton' || simState.previousWriteFrozen) && live.activeOwner === 'proxy-rs'
          ? 'legacy-reassert-risk'
          : 'wrong-owner';
        return rejectRollback(
          code,
          code === 'legacy-reassert-risk'
            ? '交接后检测到旧管理方反扑重现，与当前交接进度冲突，已阻断回退。'
            : '当前观测管理归属与本次交接进度不匹配，已阻断回退以防越权覆写。',
          {
            simState,
            owner: live.activeOwner,
            postChanges,
          },
        );
      }
      if (live.postHandoffChanges && live.postHandoffChanges.length > 0) {
        const merged = applyPostHandoffChangesToState(simState, live.postHandoffChanges);
        if (!merged.ok) {
          return rejectRollback(
            merged.reasonCode,
            '检测到交接后的冲突或外部未验证变更，已暂停回退以避免覆盖合法改动。',
            {
              retryable: true,
              simState,
              postChanges: live.postHandoffChanges,
            },
          );
        }
        simState = merged.state;
        const existingIds = new Set(candidate.mergedPostChanges.map(c => c.changeId));
        for (const chg of live.postHandoffChanges) {
          if (!existingIds.has(chg.changeId)) {
            candidate.mergedPostChanges.push(chg);
            existingIds.add(chg.changeId);
          }
        }
        candidate.simState = simState;
        postChanges = Object.freeze([...candidate.mergedPostChanges]);
      }
    }

    const executedThisCall: string[] = [];
    const stepTrace: TakeoverStepTrace[] = [];

    // 从上次安全暂停态的剩余逆序补偿步骤继续执行（不重复已完成的补偿步，也不丢失已合入的合法后续变更）
    while (candidate.remainingRollbackSteps.length > 0) {
      const step = candidate.remainingRollbackSteps[0]!;
      const beforeOwner = simState.activeOwner;
      const beforeCliOwner = simState.cliOwner;

      if (drillContext?.injectRollbackFailureAtStep === step) {
        candidate.simState = simState;
        const metrics = computeOwnershipMetrics(simState);
        stepTrace.push(Object.freeze({
          step,
          status: 'failed',
          beforeOwner,
          beforeCliOwner,
          activeOwner: simState.activeOwner,
          cliOwner: simState.cliOwner,
          cliBinaryRef: simState.cliBinaryRef,
          enabledResumeLabels: metrics.enabledResumeLabels,
          enabledResumeCount: metrics.enabledResumeCount,
          activeWriters: metrics.activeWriters,
          singleOwnerInvariantHeld: metrics.singleOwnerInvariantHeld,
        }));
        const revoked = simState.activeOwner !== 'baton';
        const pauseNotice = step === 'revoke-baton-owner'
          ? '逆序回退首步撤销 Baton 新管理权失败：新管理权尚未撤销，未触碰旧管理方，保持单管理权无双写，可重新确认后重试。'
          : `逆序回退在步骤 ${step} 中断：${revoked ? '新管理权已撤销，' : ''}当前保持单管理权安全暂停态，可重新确认后从断点继续回退。`;
        return rejectRollback('rollback-failed-paused', pauseNotice, {
          steps: [...candidate.completedRollbackSteps],
          trace: stepTrace,
          failedStep: step,
          retryable: true,
          newOwnerRevoked: revoked,
          simState,
          postChanges,
        });
      }

      switch (step) {
        case 'revoke-baton-owner':
          simState = cloneSimState({
            ...simState,
            activeOwner: 'none',
            projectServiceLabels: simState.projectServiceLabels.map(item => ({
              ...item,
              owner: 'none' as const,
            })),
          });
          break;
        case 'restore-previous-login-resume': {
          // 两阶段逆序：先将 Baton 登录恢复项停用并验证归零，再按前态恢复原旧方唯一登录恢复项
          const clearedBaton = simState.loginResumeItems.map(item => Object.freeze({ ...item, enabled: false }));
          const zeroState = cloneSimState({ ...simState, loginResumeItems: clearedBaton });
          if (computeOwnershipMetrics(zeroState).enabledResumeCount !== 0) {
            return rejectRollback('dual-resume-items-detected', '停用 Baton 恢复项未归零，已暂停回退。', {
              steps: [...candidate.completedRollbackSteps],
              trace: stepTrace,
              failedStep: step,
              retryable: true,
              simState: zeroState,
              postChanges,
            });
          }
          const restoredResumes = candidate.initialOwner.loginResumeItems.map(item => Object.freeze({ ...item }));
          simState = cloneSimState({
            ...zeroState,
            loginResumeItems: restoredResumes,
          });
          break;
        }
        case 'restore-previous-cli': {
          // 两阶段逆序：先释放 Baton CLI，再恢复旧方唯一 CLI 归属与逻辑引用
          const releasedCli = cloneSimState({ ...simState, cliOwner: 'none', cliBinaryRef: '' });
          simState = cloneSimState({
            ...releasedCli,
            cliOwner: candidate.initialOwner.cliOwner,
            cliBinaryRef: candidate.initialOwner.cliBinaryRef,
          });
          break;
        }
        case 'verify-single-owner-restored':
          simState = cloneSimState({
            ...simState,
            previousWriteFrozen: false,
            activeOwner: candidate.initialOwner.activeOwner,
            projectServiceLabels: simState.projectServiceLabels.map(item => ({
              ...item,
              owner: candidate.initialOwner.activeOwner,
            })),
          });
          break;
      }

      const afterMetrics = computeOwnershipMetrics(simState);
      if (!afterMetrics.singleOwnerInvariantHeld) {
        candidate.simState = simState;
        return rejectRollback('dual-manager-detected', `逆序步骤 ${step} 后单一管理权不变量未满足，已暂停。`, {
          steps: [...candidate.completedRollbackSteps],
          trace: stepTrace,
          failedStep: step,
          retryable: true,
          simState,
          postChanges,
        });
      }

      candidate.remainingRollbackSteps.shift();
      candidate.completedRollbackSteps.push(step);
      candidate.simState = simState;
      executedThisCall.push(step);
      stepTrace.push(Object.freeze({
        step,
        status: 'completed',
        beforeOwner,
        beforeCliOwner,
        activeOwner: simState.activeOwner,
        cliOwner: simState.cliOwner,
        cliBinaryRef: simState.cliBinaryRef,
        enabledResumeLabels: afterMetrics.enabledResumeLabels,
        enabledResumeCount: afterMetrics.enabledResumeCount,
        activeWriters: afterMetrics.activeWriters,
        singleOwnerInvariantHeld: afterMetrics.singleOwnerInvariantHeld,
      }));
    }

    const finalSim = cloneSimState(simState);
    const finalMetrics = computeOwnershipMetrics(finalSim);
    const allExecuted = Object.freeze([...candidate.completedRollbackSteps]);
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
      notice: `隔离演练已完成严格逆序回退（本次执行 ${executedThisCall.length} 步，总计 ${allExecuted.length} 步，已恢复旧方单一管理权并完整保留后续合法更改，零真实写入）。`,
      rollbackStepsExecuted: allExecuted,
      rollbackStepTrace: Object.freeze(stepTrace),
      retryable: false,
      newOwnerRevoked: finalSim.activeOwner !== 'baton',
      singleOwnerInvariantHeld: finalMetrics.singleOwnerInvariantHeld,
      dualResumeDetected: finalMetrics.dualResumeDetected,
      restoredOwner: finalSim.activeOwner,
      resultingState: finalSim,
      preservedPostChanges: postChanges,
      preservedState: finalSim.preservedState,
      missingSources: RUNTIME_REQUIREMENT_KEYS,
    });
  } finally {
    if (globalHandoffLockHolder === lockToken) {
      globalHandoffLockHolder = null;
    }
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
    const key = `${item.projectId}::${item.rootBindingId}`;
    if (byScope.has(key)) throw new Error('duplicate-takeover-binding');
    byScope.set(key, Object.freeze({ ...item }));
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

  const evictScopeOp = (scopeKey: string, operation: TakeoverOperationKind) => {
    for (const [oldId, rec] of pending.entries()) {
      if (rec.scopeKey !== scopeKey) continue;
      if (rec.operation === operation || (operation === 'plan-takeover' && rec.operation === 'apply-takeover')) {
        consumeId(oldId);
      }
    }
  };

  const factsMatchBinding = (facts: SerenaFacts, binding: TakeoverProjectBinding): boolean => Boolean(
    facts
    && typeof facts === 'object'
    && facts.readOnly === true
    && facts.mutations === 0
    && facts.project
    && facts.project.projectId === binding.projectId
    && facts.project.rootBindingId === binding.rootBindingId,
  );

  const ownerMatchesBinding = (owner: OwnerFacts, binding: TakeoverProjectBinding): boolean =>
    matchesServiceBinding(binding, owner);

  return {
    async previewTakeover(params) {
      const scopeKey = `${params.projectId}::${params.rootBindingId}`;
      const binding = byScope.get(scopeKey);
      if (!binding) return { ok: false, code: 'project-mismatch' };

      // 无论本次预览成功还是被阻断，先淘汰同作用域旧未消费预览 ID，绝不复活旧批准。
      evictScopeOp(scopeKey, params.operation);
      if (params.operation !== 'resume-desired') invalidateTakeoverPreview(binding.rootBindingId);

      const project: ProjectRef = { projectId: binding.projectId, rootBindingId: binding.rootBindingId };

      // resume-desired 使用独立 RF4 登录恢复只读核验（与 CLI resume-preview 同口径），绝不误用旧方 planTakeover 条件。
      if (params.operation === 'resume-desired') {
        const previewId = nextId('tkp');
        if (typeof binding.inspectResume !== 'function') {
          return {
            ok: true,
            data: {
              project,
              operation: params.operation,
              previewId,
              previewFingerprint: createHash('sha256').update(`resume-no-source:${scopeKey}`).digest('hex'),
              confirmable: false,
              previewOnly: true,
              isolatedDrill: true as const,
              realExecutionEnabled: false as const,
              mutations: 0 as const,
              stopWriteVerified: false,
              singleOwnerVerified: false,
              dualResumeDetected: false,
              prestateSnapshotVerified: false,
              reasonCode: 'no-trusted-source',
              blockReasons: ['no-trusted-source'],
              steps: [...RESUME_PREVIEW_STEP_ORDER],
              rollbackOrder: [...ROLLBACK_STEP_ORDER],
              requiredChecks: [],
              missingSources: [...RUNTIME_REQUIREMENT_KEYS],
            },
          };
        }
        let resumeInput: ResumeDesiredInput | undefined;
        try {
          resumeInput = await binding.inspectResume();
        } catch {
          return { ok: false, code: 'source-unavailable' };
        }
        const { resumeDesired } = await import('./resume.js');
        const resumePreview = await resumeDesired(resumeInput, { previewOnly: true });
        const resumeFp = createHash('sha256').update(JSON.stringify({
          scopeKey,
          reasonCode: resumePreview.reasonCode,
          woken: resumePreview.wokenProjects.map(p => p.projectId),
          skipped: resumePreview.skippedProjects.map(p => p.projectId),
          preserved: resumePreview.preservedProjects.map(p => p.projectId),
        })).digest('hex');
        return {
          ok: true,
          data: {
            project,
            operation: params.operation,
            previewId,
            previewFingerprint: resumeFp,
            confirmable: false,
            previewOnly: true,
            isolatedDrill: true as const,
            realExecutionEnabled: false as const,
            mutations: 0 as const,
            stopWriteVerified: false,
            singleOwnerVerified: resumePreview.ok,
            dualResumeDetected: resumePreview.reasonCode === 'dual-resume-items-detected',
            prestateSnapshotVerified: false,
            reasonCode: resumePreview.ok ? 'preview-only-drill' : resumePreview.reasonCode,
            blockReasons: resumePreview.ok ? [] : [resumePreview.reasonCode],
            steps: [...RESUME_PREVIEW_STEP_ORDER],
            rollbackOrder: [...ROLLBACK_STEP_ORDER],
            requiredChecks: [],
            missingSources: [...RUNTIME_REQUIREMENT_KEYS],
          },
        };
      }

      let facts: SerenaFacts;
      let owner: OwnerFacts;
      try {
        [facts, owner] = await Promise.all([binding.inspectFacts(), binding.inspectOwner()]);
      } catch {
        return { ok: false, code: 'source-unavailable' };
      }

      // 绝不把同根不同 projectId 的事实投影成当前绑定项目！
      if (!factsMatchBinding(facts, binding) || !ownerMatchesBinding(owner, binding)) {
        return { ok: false, code: 'project-mismatch' };
      }

      if (params.operation === 'rollback-takeover') {
        const lastReceipt = latestReceiptByScope.get(scopeKey);
        const previewId = nextId('tkp');
        const enabledResumes = owner.loginResumeItems.filter(r => r.enabled);
        const dualResumeDetected = enabledResumes.length > 1;
        const singleOwnerVerified = !dualResumeDetected
          && owner.activeOwner !== 'both' && owner.cliOwner !== 'both'
          && owner.activeOwner !== 'unknown' && owner.cliOwner !== 'unknown';
        const rbBlocks: string[] = [];
        if (dualResumeDetected) rbBlocks.push('dual-resume-items-detected');
        if (!singleOwnerVerified && !dualResumeDetected) rbBlocks.push('wrong-owner');
        if (!lastReceipt || !rollbackCandidates.has(lastReceipt.receiptId)) rbBlocks.push('no-rollback-receipt');
        const confirmable = rbBlocks.length === 0;
        const fp = lastReceipt?.fingerprint ?? createHash('sha256').update(`no-receipt:${scopeKey}`).digest('hex');
        const requiredChecks = confirmable ? [...ROLLBACK_REQUIRED_CHECKS] : [];
        if (confirmable && lastReceipt) {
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
            singleOwnerVerified,
            dualResumeDetected,
            prestateSnapshotVerified: confirmable,
            reasonCode: confirmable ? 'preview-ready' : rbBlocks[0]!,
            blockReasons: rbBlocks,
            steps: [...ROLLBACK_STEP_ORDER],
            rollbackOrder: [...ROLLBACK_STEP_ORDER],
            requiredChecks: requiredChecks.map(c => ({ id: c.id, label: c.label })),
            missingSources: [...RUNTIME_REQUIREMENT_KEYS],
          },
        };
      }

      const plan = planTakeover(facts, owner);
      const isPlanOnlyOp = params.operation === 'plan-takeover';
      const confirmable = !isPlanOnlyOp && plan.confirmable;
      if (confirmable) {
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
      const binding = byScope.get(scopeKey);
      if (!binding) return { ok: false, code: 'project-mismatch' };
      if (consumedSet.has(params.previewId)) return { ok: false, code: 'stale-preview' };

      const rec = pending.get(params.previewId);
      if (!rec) return { ok: false, code: 'stale-preview' };
      // 立即一次性消费，取消、拒绝、错配、撤权或异常均永不复活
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

      // 确认执行前实时重新获取受信事实与管理方状态，禁止复用过期旧快照或绕过已撤回的停写证明！
      let liveFacts: SerenaFacts;
      let liveOwner: OwnerFacts;
      try {
        [liveFacts, liveOwner] = await Promise.all([binding.inspectFacts(), binding.inspectOwner()]);
      } catch {
        return { ok: false, code: 'source-unavailable' };
      }
      if (!factsMatchBinding(liveFacts, binding) || !ownerMatchesBinding(liveOwner, binding)) {
        return { ok: false, code: 'project-mismatch' };
      }

      if (rec.operation === 'apply-takeover' && rec.plan) {
        const liveEval = evaluateTakeoverBlockReasons(liveFacts, liveOwner);
        if (liveEval.reasons.length > 0 || computeTakeoverFingerprint(liveFacts, liveOwner) !== rec.fingerprint) {
          confirmTakeoverPlan(rec.plan, { approved: false, cancelled: true, decision: 'cancel' });
          return { ok: false, code: 'stale-preview' };
        }
        const issued = confirmTakeoverPlan(rec.plan, {
          approved: true,
          decision: 'approve',
          acknowledgedChecks: params.acknowledgedChecks,
        });
        if (!issued.ok) {
          return { ok: false, code: mapTakeoverReasonToDesktopCode(issued.reasonCode) };
        }
        const receipt = await applyTakeover(rec.plan, issued.approval, {
          async inspectCurrent() {
            const [curFacts, curOwner] = await Promise.all([binding.inspectFacts(), binding.inspectOwner()]);
            return { facts: curFacts, owner: curOwner };
          },
        });
        if (receipt.status === 'rejected') {
          return { ok: false, code: mapTakeoverReasonToDesktopCode(receipt.reasonCode) };
        }
        if (receipt.status === 'paused-for-rollback') {
          latestReceiptByScope.set(scopeKey, receipt);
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
            outcome: 'drill-validated' as const,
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
        const liveDualResume = liveOwner.loginResumeItems.filter(r => r.enabled).length > 1;
        if (liveDualResume || liveOwner.activeOwner === 'both' || liveOwner.cliOwner === 'both'
          || liveOwner.activeOwner === 'unknown' || liveOwner.cliOwner === 'unknown') {
          return { ok: false, code: 'permission-denied' };
        }
        const issued = confirmTakeoverRollback(rec.receipt, {
          approved: true,
          decision: 'approve',
          acknowledgedChecks: params.acknowledgedChecks,
        });
        if (!issued.ok) {
          return { ok: false, code: mapTakeoverReasonToDesktopCode(issued.reasonCode) };
        }
        const rb = await rollbackTakeover(
          rec.receipt,
          issued.approval,
          binding.inspectRollbackCurrent ? { inspectCurrent: binding.inspectRollbackCurrent } : undefined,
        );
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
