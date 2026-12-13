import { z } from 'zod';
import { RUNTIME_REQUIREMENT_KEYS, type RuntimeRequirementKey } from './runtime.js';
import { ownerFactsSchema, referencesLegacyAppBundle, type OwnerFacts } from './takeover.js';

export interface ResumeProjectEntry {
  readonly projectId: string;
  readonly root: string;
  readonly serviceLabel: string;
  readonly port: number;
  readonly admissionState: 'registered' | 'unregistered' | 'exempted' | 'conflict' | 'unknown';
  readonly desiredState: 'running' | 'stopped' | 'unknown';
  readonly volumeState: 'online' | 'offline';
  readonly rootState: 'verified' | 'missing' | 'permission-denied' | 'symlink' | 'unknown';
  readonly permissionsOk: boolean;
  readonly hasWhitelist: boolean;
  readonly hasIndexes: boolean;
  readonly hasLocks: boolean;
}

export interface ResumeDesiredInput {
  readonly loginSessionId: string;
  readonly owner: OwnerFacts;
  readonly projects: readonly ResumeProjectEntry[];
  readonly realExecutionRequested?: boolean;
}

export interface ResumeDesiredOptions {
  readonly previewOnly?: boolean;
}

export interface ResumeProjectOutcome {
  readonly projectId: string;
  readonly root: string;
  readonly serviceLabel: string;
  readonly port: number;
  readonly decision: 'drill-would-resume' | 'skipped-stopped' | 'preserved-without-change';
  readonly reasonCode: string;
  readonly realStarted: false;
  readonly unregistered: false;
  readonly cleared: false;
  readonly preservedPort: number;
  readonly preservedDesiredState: ResumeProjectEntry['desiredState'];
  readonly preservedWhitelist: boolean;
  readonly preservedIndexes: boolean;
  readonly preservedLocks: boolean;
}

export interface ResumeDesiredResult {
  readonly ok: boolean;
  readonly status: 'drill-validated' | 'rejected';
  readonly policyApproved: boolean;
  readonly action: 'resume-desired';
  readonly isolatedDrill: true;
  readonly realExecutionEnabled: false;
  readonly realEffectApplied: false;
  readonly mutations: 0;
  readonly desiredStatePreserved: true;
  readonly reasonCode: string;
  readonly notice: string;
  readonly loginSessionId?: string;
  readonly uniqueLoginResumeLabel?: string;
  readonly wokenProjects: readonly ResumeProjectOutcome[];
  readonly skippedProjects: readonly ResumeProjectOutcome[];
  readonly preservedProjects: readonly ResumeProjectOutcome[];
  readonly missingSources: readonly RuntimeRequirementKey[];
}

const idSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
const portSchema = z.number().int().min(1).max(65535);

const resumeProjectEntrySchema = z.strictObject({
  projectId: idSchema,
  root: z.string().min(1).max(512),
  serviceLabel: idSchema,
  port: portSchema,
  admissionState: z.enum(['registered', 'unregistered', 'exempted', 'conflict', 'unknown']),
  desiredState: z.enum(['running', 'stopped', 'unknown']),
  volumeState: z.enum(['online', 'offline']),
  rootState: z.enum(['verified', 'missing', 'permission-denied', 'symlink', 'unknown']),
  permissionsOk: z.boolean(),
  hasWhitelist: z.boolean(),
  hasIndexes: z.boolean(),
  hasLocks: z.boolean(),
});

const resumeInputSchema = z.strictObject({
  loginSessionId: idSchema,
  owner: ownerFactsSchema,
  projects: z.array(resumeProjectEntrySchema).max(256),
  realExecutionRequested: z.boolean().optional(),
});

const MAX_SEEN_LOGIN_SESSIONS = 256;
const seenLoginSessionSet = new Set<string>();
const seenLoginSessionRing: string[] = [];

function recordLoginSession(sessionId: string): void {
  if (seenLoginSessionSet.has(sessionId)) return;
  seenLoginSessionSet.add(sessionId);
  seenLoginSessionRing.push(sessionId);
  while (seenLoginSessionRing.length > MAX_SEEN_LOGIN_SESSIONS) {
    const oldest = seenLoginSessionRing.shift();
    if (oldest) seenLoginSessionSet.delete(oldest);
  }
}

function rejectResume(
  reasonCode: string,
  notice: string,
  loginSessionId?: string,
): ResumeDesiredResult {
  return Object.freeze({
    ok: false,
    status: 'rejected',
    policyApproved: false,
    action: 'resume-desired',
    isolatedDrill: true,
    realExecutionEnabled: false,
    realEffectApplied: false,
    mutations: 0,
    desiredStatePreserved: true,
    reasonCode,
    notice,
    ...(loginSessionId ? { loginSessionId } : {}),
    wokenProjects: Object.freeze([]),
    skippedProjects: Object.freeze([]),
    preservedProjects: Object.freeze([]),
    missingSources: RUNTIME_REQUIREMENT_KEYS,
  });
}

function classifyProject(
  item: ResumeProjectEntry,
  owner: OwnerFacts,
  ownerByProjectId: ReadonlyMap<string, OwnerFacts['projectServiceLabels'][number]>,
  ownerProjectCounts: ReadonlyMap<string, number>,
): ResumeProjectOutcome {
  const ownerEntry = ownerByProjectId.get(item.projectId);
  const ownerDesired = owner.preservedState.desiredStates[item.projectId];
  const anyStopped = item.desiredState === 'stopped'
    || ownerEntry?.desiredState === 'stopped'
    || ownerDesired === 'stopped';

  const base = {
    projectId: item.projectId,
    root: item.root,
    serviceLabel: item.serviceLabel,
    port: item.port,
    realStarted: false as const,
    unregistered: false as const,
    cleared: false as const,
    preservedPort: item.port,
    preservedDesiredState: anyStopped ? ('stopped' as const) : item.desiredState,
    preservedWhitelist: item.hasWhitelist,
    preservedIndexes: item.hasIndexes,
    preservedLocks: item.hasLocks,
  };

  // 1. 主动停用意图最高优先（三源任一为 stopped 均绝不唤醒，彻底拦截过期 running）
  if (anyStopped) {
    return Object.freeze({
      ...base,
      decision: 'skipped-stopped',
      reasonCode: 'intentionally-stopped',
    });
  }

  // 2. 外置盘离线、临时缺失、无权限、软链或未登记/未知状态：绝不注销、不擅自启停、不清空
  if (item.volumeState === 'offline') {
    return Object.freeze({ ...base, decision: 'preserved-without-change', reasonCode: 'offline-volume' });
  }
  if (item.rootState === 'missing') {
    return Object.freeze({ ...base, decision: 'preserved-without-change', reasonCode: 'missing-root' });
  }
  if (item.rootState === 'permission-denied' || !item.permissionsOk) {
    return Object.freeze({ ...base, decision: 'preserved-without-change', reasonCode: 'permission-denied' });
  }
  if (item.rootState === 'symlink') {
    return Object.freeze({ ...base, decision: 'preserved-without-change', reasonCode: 'symlink-root-rejected' });
  }
  if (item.rootState !== 'verified' || item.desiredState !== 'running' || item.admissionState !== 'registered') {
    return Object.freeze({ ...base, decision: 'preserved-without-change', reasonCode: 'unknown-state' });
  }

  // 3. 多源交叉核对：必须与受信 owner.projectServiceLabels 及 owner.preservedState 完全一致
  if (!ownerEntry || (ownerProjectCounts.get(item.projectId) ?? 0) > 1) {
    return Object.freeze({ ...base, decision: 'preserved-without-change', reasonCode: 'owner-fact-mismatch' });
  }
  if (ownerEntry.root !== item.root
    || ownerEntry.serviceLabel !== item.serviceLabel
    || ownerEntry.port !== item.port
    || ownerEntry.owner !== 'baton'
    || !owner.preservedState.ports.includes(item.port)) {
    return Object.freeze({ ...base, decision: 'preserved-without-change', reasonCode: 'owner-fact-mismatch' });
  }
  if (ownerEntry.desiredState !== 'running' || ownerDesired !== 'running') {
    return Object.freeze({ ...base, decision: 'preserved-without-change', reasonCode: 'desired-state-mismatch' });
  }

  // 4. 仅当全部多源事实一致为已核实登记、在线、有权限且期望为 running 时，输出隔离演练拟恢复项（零真实启动）
  return Object.freeze({
    ...base,
    decision: 'drill-would-resume',
    reasonCode: 'verified-running-desired',
  });
}

/**
 * RF4 隔离登录恢复模型：
 * - 无受信输入或尝试真实执行时安全拒绝，绝不扫描本机真实配置或 launchd；
 * - 强制校验 Baton 单一管理权、唯一 Baton CLI（禁止旧 CLI 仍在）、全局唯一登录恢复项、不与逐项目服务标识冲突、不引用 Proxy RS App 包；
 * - 对照项目 ID、规范根、服务标识、端口、归属及各份期望状态，过期 running 或任一错配绝不唤醒、不注销不清理；
 * - options.previewOnly=true 时纯只读可重复，不消耗 loginSessionId 幂等记录；非预览模式首次演练后幂等拦截重复触发。
 */
export async function resumeDesired(
  input?: ResumeDesiredInput,
  options?: ResumeDesiredOptions,
): Promise<ResumeDesiredResult> {
  const previewOnly = options?.previewOnly === true;
  if (input === undefined) {
    return rejectResume('no-trusted-source', '缺少受信隔离登录恢复状态，默认拒绝且不扫描本机登录项。');
  }
  const parsed = resumeInputSchema.safeParse(input);
  if (!parsed.success) {
    return rejectResume('unverified-facts', '登录恢复输入未通过严格契约校验，已安全拒绝。');
  }
  const data = parsed.data;
  if (data.realExecutionRequested === true || data.owner.realExecutionRequested === true) {
    return rejectResume('real-management-disabled', '真实登录恢复未获授权，已拒绝真实执行请求。', data.loginSessionId);
  }
  if (seenLoginSessionSet.has(data.loginSessionId)) {
    return rejectResume('duplicate-login-resume', '当前登录会话已执行过恢复演练，已幂等拦截重复触发。', data.loginSessionId);
  }

  const owner = data.owner;
  if (referencesLegacyAppBundle(owner.candidateBatonExecutorRef) || referencesLegacyAppBundle(owner.cliBinaryRef)) {
    return rejectResume('legacy-app-bundle-dependency', '登录恢复执行器或 CLI 不得依赖 Proxy RS App 包，已阻断。', data.loginSessionId);
  }
  if (owner.activeOwner === 'both' || owner.cliOwner === 'both') {
    return rejectResume('dual-manager-detected', '检测到双管理权冲突，禁止触发登录恢复。', data.loginSessionId);
  }
  if (owner.activeOwner !== 'baton') {
    return rejectResume('wrong-owner', '当前并非 Baton 单一管理权，拒绝由 Baton 触发登录恢复。', data.loginSessionId);
  }
  if (owner.cliOwner !== 'baton') {
    return rejectResume('legacy-cli-still-active', '旧 CLI 归属尚未完成交接，禁止触发登录恢复。', data.loginSessionId);
  }

  const enabledResumes = owner.loginResumeItems.filter(item => item.enabled);
  if (enabledResumes.length > 1) {
    return rejectResume('dual-resume-items-detected', '检测到多个启用中的登录恢复项，已阻断以防双恢复。', data.loginSessionId);
  }
  if (enabledResumes.length === 0 || enabledResumes[0]!.owner !== 'baton') {
    return rejectResume('wrong-owner', '缺少唯一的 Baton 登录恢复项或归属不匹配，已阻断。', data.loginSessionId);
  }
  const uniqueResume = enabledResumes[0]!;
  if (referencesLegacyAppBundle(uniqueResume.targetExecutorRef)) {
    return rejectResume('legacy-app-bundle-dependency', '登录恢复项目标执行器不得引用 Proxy RS App 包，已阻断。', data.loginSessionId);
  }

  // 逐项目服务标识必须与全局登录恢复项严格分离
  const projectLabelSet = new Set([
    ...owner.projectServiceLabels.map(p => p.serviceLabel),
    ...data.projects.map(p => p.serviceLabel),
  ]);
  if (projectLabelSet.has(uniqueResume.label)) {
    return rejectResume('service-label-collision', '登录恢复项标识与逐项目服务标识冲突，已阻断。', data.loginSessionId);
  }

  // 统计项目级重复身份/根/服务标识/端口，防止重复实体误唤醒
  const idCount = new Map<string, number>();
  const rootCount = new Map<string, number>();
  const labelCount = new Map<string, number>();
  const portCount = new Map<number, number>();
  for (const proj of data.projects) {
    idCount.set(proj.projectId, (idCount.get(proj.projectId) ?? 0) + 1);
    rootCount.set(proj.root, (rootCount.get(proj.root) ?? 0) + 1);
    labelCount.set(proj.serviceLabel, (labelCount.get(proj.serviceLabel) ?? 0) + 1);
    portCount.set(proj.port, (portCount.get(proj.port) ?? 0) + 1);
  }

  const ownerByProjectId = new Map<string, OwnerFacts['projectServiceLabels'][number]>();
  const ownerProjectCounts = new Map<string, number>();
  for (const entry of owner.projectServiceLabels) {
    ownerProjectCounts.set(entry.projectId, (ownerProjectCounts.get(entry.projectId) ?? 0) + 1);
    if (!ownerByProjectId.has(entry.projectId)) ownerByProjectId.set(entry.projectId, entry);
  }

  const woken: ResumeProjectOutcome[] = [];
  const skipped: ResumeProjectOutcome[] = [];
  const preserved: ResumeProjectOutcome[] = [];

  for (const proj of data.projects) {
    const dupIdentity = (idCount.get(proj.projectId) ?? 0) > 1
      || (rootCount.get(proj.root) ?? 0) > 1
      || (labelCount.get(proj.serviceLabel) ?? 0) > 1;
    const dupPort = (portCount.get(proj.port) ?? 0) > 1;
    if (dupIdentity || dupPort) {
      preserved.push(Object.freeze({
        projectId: proj.projectId,
        root: proj.root,
        serviceLabel: proj.serviceLabel,
        port: proj.port,
        decision: 'preserved-without-change',
        reasonCode: dupPort ? 'duplicate-port' : 'duplicate-identity',
        realStarted: false,
        unregistered: false,
        cleared: false,
        preservedPort: proj.port,
        preservedDesiredState: proj.desiredState,
        preservedWhitelist: proj.hasWhitelist,
        preservedIndexes: proj.hasIndexes,
        preservedLocks: proj.hasLocks,
      }));
      continue;
    }

    const out = classifyProject(proj, owner, ownerByProjectId, ownerProjectCounts);
    if (out.decision === 'drill-would-resume') woken.push(out);
    else if (out.decision === 'skipped-stopped') skipped.push(out);
    else preserved.push(out);
  }

  // 仅非预览的实际演练才消费登录会话幂等记录；previewOnly 完全只读、可重复。
  if (!previewOnly) {
    recordLoginSession(data.loginSessionId);
  }

  return Object.freeze({
    ok: true,
    status: 'drill-validated',
    policyApproved: true,
    action: 'resume-desired',
    isolatedDrill: true,
    realExecutionEnabled: false,
    realEffectApplied: false,
    mutations: 0,
    desiredStatePreserved: true,
    reasonCode: previewOnly ? 'preview-only-drill' : 'isolated-drill-only',
    notice: previewOnly
      ? '隔离登录恢复只读预览完成（未消费登录幂等记录，零真实启动）。'
      : '隔离演练已完成登录恢复分类：仅对已核实多源一致运行项给出拟恢复清单，主动停用与离线/缺失/无权限/错配/未知项目全部保留原状且零真实启动。',
    loginSessionId: data.loginSessionId,
    uniqueLoginResumeLabel: uniqueResume.label,
    wokenProjects: Object.freeze(woken),
    skippedProjects: Object.freeze(skipped),
    preservedProjects: Object.freeze(preserved),
    missingSources: RUNTIME_REQUIREMENT_KEYS,
  });
}
