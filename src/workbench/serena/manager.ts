// Serena 隔离管理预览与一次性确认核心：物理零写入、无真实管理执行器、不允许任何输入解锁真实管理。
// CLI 与桌面 UI 共用本类的 preview / confirm / execute 受控策略路径。
import { createHash, randomBytes } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { projectSchema } from '../config/discover.js';
import type { Approval, ProjectRef } from '../contracts.js';
import type { DesktopErrorCode } from '../ipc.js';
import type { DesktopActionHandlers } from '../service.js';
import {
  hostConfigSnapshotSchema,
  previewBindings,
  SERENA_OPERATIONS,
  type HostBindingPreview,
  type HostConfigSnapshot,
  type SerenaManagementOperation,
} from './hosts.js';
import {
  inspectReadOnly,
  type SerenaFacts,
  type SerenaReadOnlyAccess,
} from './inventory.js';
import {
  loadRuntimeLock,
  RUNTIME_REQUIREMENT_KEYS,
  type RuntimeLockDescriptor,
  type RuntimeRequirementKey,
} from './runtime.js';

export const MAX_SERENA_PROJECT_FILES = 30_000 as const;
export const SERENA_MANAGEMENT_OPERATIONS = SERENA_OPERATIONS;
export type ActionOrigin = 'ui' | 'cli';

const LANGUAGE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]{0,31}$/;
const DEFAULT_PREVIEW_PORT = 39199;
const LOOPBACK_TRUST_NOTICE =
  '可信本机模式：Serena MCP 与 Dashboard 仅监听 127.0.0.1 回环，无 Bearer 认证网关；本机其他进程可能访问，非多用户或沙箱隔离。';
const JAVA_COST_NOTICE =
  '检测到 Java 语言：JDTLS 语言服务器冷启动与索引内存占用显著较高，请确认本机内存余量。';

const actionSchema = z.enum(SERENA_OPERATIONS);
const originSchema = z.enum(['ui', 'cli']);
const portSchema = z.number().int().min(1).max(65535);
const languagesSchema = z.array(z.string().regex(LANGUAGE_PATTERN)).min(1).max(32);

const nativeActionSchema = z.strictObject({
  kind: actionSchema,
  root: z.string().min(1).refine(v => isAbsolute(v) && !v.includes('\0')),
  project: projectSchema,
  origin: originSchema,
});

export interface ProjectMetaSnapshot {
  readonly root: string;
  readonly files: number;
  readonly languages: readonly string[];
  readonly hostSnapshots?: readonly HostConfigSnapshot[];
}

/**
 * 受控只读事实来源：物理上仅含只读投影与只读元信息，不接受任何写入回调、原始命令或测试解锁开关。
 */
export interface SerenaManagerAccess {
  readonly serena: SerenaReadOnlyAccess;
  inspectProjectMeta(root: string): Promise<unknown>;
  readonly proposedPort?: number;
}

export interface PreviewOptions {
  readonly action?: SerenaManagementOperation;
  readonly origin?: ActionOrigin;
  readonly languages?: readonly string[];
}

export interface RequiredConfirmCheck {
  readonly id: string;
  readonly label: string;
}

export interface Preview {
  readonly readOnly: true;
  readonly mutations: 0;
  readonly isolatedDrill: true;
  readonly realExecutionEnabled: false;
  readonly confirmable: boolean;
  readonly previewId: string;
  readonly action: SerenaManagementOperation;
  readonly origin: ActionOrigin;
  readonly canonicalRoot?: string;
  readonly project?: ProjectRef;
  readonly fingerprint: string;
  readonly fileCount?: number;
  readonly maxFiles: typeof MAX_SERENA_PROJECT_FILES;
  readonly languages: readonly string[];
  readonly hasJava: boolean;
  readonly loopbackTrustNotice: string;
  readonly javaCostNotice?: string;
  readonly missingSources: readonly RuntimeRequirementKey[];
  readonly requiredChecks: readonly RequiredConfirmCheck[];
  readonly whitelistUiOnly: true;
  readonly facts: SerenaFacts;
  readonly hostBindings?: HostBindingPreview;
  readonly reasonCode: string;
}

export interface ConfirmDecision {
  readonly approved: boolean;
  readonly cancelled?: boolean;
  readonly acknowledgedChecks?: readonly string[];
}

export type ConfirmIssueOutcome =
  | { readonly ok: true; readonly status: 'approved'; readonly approval: Approval }
  | { readonly ok: false; readonly status: 'cancelled' | 'rejected'; readonly reasonCode: string };

export interface NativeAction {
  readonly kind: SerenaManagementOperation;
  readonly root: string;
  readonly project: ProjectRef;
  readonly origin: ActionOrigin;
}

export interface NativeResult {
  readonly ok: boolean;
  readonly status: 'drill-validated' | 'cancelled' | 'rejected';
  readonly policyApproved: boolean;
  readonly isolatedDrill: true;
  readonly realExecutionEnabled: false;
  readonly realEffectApplied: false;
  readonly mutations: 0;
  readonly action: SerenaManagementOperation;
  readonly project?: ProjectRef;
  readonly fingerprint?: string;
  readonly desiredStatePreserved: boolean;
  readonly missingSources: readonly RuntimeRequirementKey[];
  readonly reasonCode: string;
  readonly notice: string;
  readonly hostBindings?: HostBindingPreview;
}

interface InternalPreviewRecord {
  readonly action: SerenaManagementOperation;
  readonly origin: ActionOrigin;
  readonly canonicalRoot: string;
  readonly rootIdentity: string;
  readonly project: ProjectRef;
  readonly fileCount: number;
  readonly languages: readonly string[];
  readonly hasJava: boolean;
  readonly fingerprint: string;
  readonly requiredCheckIds: readonly string[];
  readonly missingSources: readonly RuntimeRequirementKey[];
  readonly hostBindings: HostBindingPreview;
  readonly requestedLanguages?: readonly string[];
  consumed: boolean;
}

interface InternalGrant {
  readonly record: InternalPreviewRecord;
  used: boolean;
}

type RootCheck =
  | { readonly ok: true; readonly canonicalRoot: string; readonly identity: string }
  | { readonly ok: false; readonly reasonCode: 'invalid-root' | 'wrong-root' | 'symlink-root-rejected' | 'permission-denied' | 'offline-volume' };

type MetaCheck =
  | {
      readonly ok: true;
      readonly files: number;
      readonly languages: readonly string[];
      readonly detectedLanguages: readonly string[];
      readonly hostSnapshots?: readonly HostConfigSnapshot[];
    }
  | {
      readonly ok: false;
      readonly reasonCode: 'invalid-file-count' | 'over-limit' | 'wrong-root' | 'invalid-project-meta' | 'language-mismatch';
    };

function isErrno(error: unknown, ...codes: string[]): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && codes.includes(String((error as NodeJS.ErrnoException).code)));
}

function isCanonicalAbsolutePath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0') && isAbsolute(value) && resolve(value) === value;
}

function isForbiddenNonProjectRoot(candidate: string): boolean {
  const normalized = resolve(candidate);
  const home = resolve(homedir());
  return dirname(normalized) === normalized
    || normalized === home
    || normalized === join(home, 'Desktop')
    || normalized === join(home, 'Downloads')
    || normalized === join(home, 'cache');
}

async function checkChainNoSymlinks(targetPath: string): Promise<'ok' | 'missing' | 'symlink' | 'permission-denied' | 'invalid'> {
  if (!isCanonicalAbsolutePath(targetPath)) return 'invalid';
  const parts = targetPath.split(sep).filter(Boolean);
  let cursor: string = sep;
  for (let i = 0; i < parts.length; i++) {
    cursor = join(cursor, parts[i]!);
    try {
      const info = await lstat(cursor, { bigint: true });
      if (info.isSymbolicLink()) return 'symlink';
      if (i < parts.length - 1 && !info.isDirectory()) return 'invalid';
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return 'missing';
      if (isErrno(error, 'EACCES', 'EPERM')) return 'permission-denied';
      return 'invalid';
    }
  }
  return 'ok';
}

async function checkRelativeChainNoSymlinks(baseDir: string, targetPath: string): Promise<'ok' | 'symlink' | 'other'> {
  const rel = relative(baseDir, targetPath);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return 'other';
  const parts = rel.split(sep).filter(Boolean);
  let cursor = baseDir;
  for (let i = 0; i < parts.length; i++) {
    cursor = join(cursor, parts[i]!);
    try {
      const info = await lstat(cursor, { bigint: true });
      if (info.isSymbolicLink()) return 'symlink';
      if (i < parts.length - 1 && !info.isDirectory()) return 'other';
    } catch {
      return 'other';
    }
  }
  return 'ok';
}

async function inspectCanonicalProjectRoot(
  input: string,
  selectedRoot: string,
  volumeState?: 'online' | 'offline',
  sandboxRoot?: string,
): Promise<RootCheck> {
  if (!isCanonicalAbsolutePath(input) || !isCanonicalAbsolutePath(selectedRoot)) {
    return { ok: false, reasonCode: 'invalid-root' };
  }
  if (isForbiddenNonProjectRoot(input) || isForbiddenNonProjectRoot(selectedRoot)) {
    return { ok: false, reasonCode: 'invalid-root' };
  }

  // 先按已选规范根做词法门禁，绝不向隔离边界之外的未授权路径发出 lstat / realpath 探测。
  if (input !== selectedRoot) {
    if (sandboxRoot && isCanonicalAbsolutePath(sandboxRoot) && !isForbiddenNonProjectRoot(sandboxRoot)) {
      const rel = relative(sandboxRoot, input);
      if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
        const sandboxChain = await checkChainNoSymlinks(sandboxRoot);
        if (sandboxChain === 'ok') {
          const inner = await checkRelativeChainNoSymlinks(sandboxRoot, input);
          if (inner === 'symlink') return { ok: false, reasonCode: 'symlink-root-rejected' };
        }
      }
    }
    return { ok: false, reasonCode: 'wrong-root' };
  }

  const chain = await checkChainNoSymlinks(selectedRoot);
  if (chain === 'symlink') return { ok: false, reasonCode: 'symlink-root-rejected' };
  if (chain === 'permission-denied') return { ok: false, reasonCode: 'permission-denied' };
  if (chain === 'missing') return { ok: false, reasonCode: 'offline-volume' };
  if (chain !== 'ok') return { ok: false, reasonCode: 'invalid-root' };

  let dirStat;
  try {
    dirStat = await lstat(selectedRoot, { bigint: true });
  } catch (error) {
    if (isErrno(error, 'EACCES', 'EPERM')) return { ok: false, reasonCode: 'permission-denied' };
    return { ok: false, reasonCode: 'invalid-root' };
  }
  if (dirStat.isSymbolicLink()) return { ok: false, reasonCode: 'symlink-root-rejected' };
  if (!dirStat.isDirectory()) return { ok: false, reasonCode: 'invalid-root' };

  let canonicalRoot: string;
  try {
    canonicalRoot = await realpath(selectedRoot);
  } catch (error) {
    if (isErrno(error, 'EACCES', 'EPERM')) return { ok: false, reasonCode: 'permission-denied' };
    return { ok: false, reasonCode: 'invalid-root' };
  }
  if (canonicalRoot !== selectedRoot) return { ok: false, reasonCode: 'wrong-root' };
  if (isForbiddenNonProjectRoot(canonicalRoot)) return { ok: false, reasonCode: 'invalid-root' };
  if (volumeState === 'offline') return { ok: false, reasonCode: 'offline-volume' };

  let marker;
  try {
    const gitInfo = await lstat(join(canonicalRoot, '.git'), { bigint: true });
    if (gitInfo.isSymbolicLink()) return { ok: false, reasonCode: 'invalid-root' };
    if (gitInfo.isDirectory() || (gitInfo.isFile() && gitInfo.size > 0n && gitInfo.nlink === 1n)) {
      marker = gitInfo;
    } else {
      return { ok: false, reasonCode: 'invalid-root' };
    }
  } catch (error) {
    if (isErrno(error, 'EACCES', 'EPERM')) return { ok: false, reasonCode: 'permission-denied' };
    if (!isErrno(error, 'ENOENT')) return { ok: false, reasonCode: 'invalid-root' };
  }

  if (!marker) {
    try {
      const serenaDir = await lstat(join(canonicalRoot, '.serena'), { bigint: true });
      if (serenaDir.isSymbolicLink() || !serenaDir.isDirectory()) return { ok: false, reasonCode: 'invalid-root' };
      const yml = await lstat(join(canonicalRoot, '.serena', 'project.yml'), { bigint: true });
      if (yml.isSymbolicLink() || !yml.isFile() || yml.nlink !== 1n) return { ok: false, reasonCode: 'invalid-root' };
      marker = yml;
    } catch (error) {
      if (isErrno(error, 'EACCES', 'EPERM')) return { ok: false, reasonCode: 'permission-denied' };
      return { ok: false, reasonCode: 'invalid-root' };
    }
  }

  const markerStamp = marker.isFile() ? `${marker.size}:${marker.mtimeNs}:${marker.ctimeNs}` : 'dir';
  return {
    ok: true,
    canonicalRoot,
    identity: `${dirStat.dev}:${dirStat.ino}:${marker.dev}:${marker.ino}:${markerStamp}`,
  };
}

function parseProjectMeta(raw: unknown, canonicalRoot: string, overrideLanguages?: readonly string[]): MetaCheck {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reasonCode: 'invalid-project-meta' };
  }
  const obj = raw as Record<string, unknown>;
  const allowedKeys = new Set(['root', 'files', 'languages', 'hostSnapshots']);
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) return { ok: false, reasonCode: 'invalid-project-meta' };
  }
  if (typeof obj.root !== 'string' || obj.root !== canonicalRoot) {
    return { ok: false, reasonCode: 'wrong-root' };
  }
  if (typeof obj.files !== 'number' || !Number.isSafeInteger(obj.files) || obj.files < 0) {
    return { ok: false, reasonCode: 'invalid-file-count' };
  }
  if (obj.files > MAX_SERENA_PROJECT_FILES) {
    return { ok: false, reasonCode: 'over-limit' };
  }
  // 始终先严格验证原项目元数据语言列表，绝不允许 --languages 覆盖跳过原语言检验或隐去 Java 成本提示。
  const parsedDetected = languagesSchema.safeParse(obj.languages);
  if (!parsedDetected.success) {
    return { ok: false, reasonCode: 'invalid-project-meta' };
  }
  const detectedUnique: string[] = [];
  const detectedLower = new Set<string>();
  for (const lang of parsedDetected.data) {
    const lower = lang.toLowerCase();
    if (!detectedLower.has(lower)) {
      detectedLower.add(lower);
      detectedUnique.push(lang);
    }
  }

  let effectiveLangs: readonly string[] = Object.freeze(detectedUnique);
  if (overrideLanguages !== undefined) {
    const parsedOverride = languagesSchema.safeParse(overrideLanguages);
    if (!parsedOverride.success) {
      return { ok: false, reasonCode: 'invalid-project-meta' };
    }
    const overrideUnique: string[] = [];
    const overrideLower = new Set<string>();
    for (const lang of parsedOverride.data) {
      const lower = lang.toLowerCase();
      if (!overrideLower.has(lower)) {
        overrideLower.add(lower);
        overrideUnique.push(lang);
      }
    }
    // 禁止通过 --languages 省略或隐藏项目已检测到的语言（尤其是 Java）。
    for (const reqLang of detectedLower) {
      if (!overrideLower.has(reqLang)) {
        return { ok: false, reasonCode: 'language-mismatch' };
      }
    }
    effectiveLangs = Object.freeze(overrideUnique);
  }

  let hostSnapshots: readonly HostConfigSnapshot[] | undefined;
  if (obj.hostSnapshots !== undefined) {
    const parsedHosts = z.array(hostConfigSnapshotSchema).safeParse(obj.hostSnapshots);
    if (!parsedHosts.success) return { ok: false, reasonCode: 'invalid-project-meta' };
    hostSnapshots = Object.freeze(parsedHosts.data);
  }
  return {
    ok: true,
    files: obj.files,
    languages: effectiveLangs,
    detectedLanguages: Object.freeze(detectedUnique),
    hostSnapshots,
  };
}

function buildRequiredChecks(
  action: SerenaManagementOperation,
  hasJava: boolean,
): readonly RequiredConfirmCheck[] {
  const checks: RequiredConfirmCheck[] = [
    Object.freeze({
      id: 'loopback-trust',
      label: '确认已知晓本机回环信任边界（仅 127.0.0.1，无 Bearer 网关，非多用户隔离）',
    }),
    Object.freeze({
      id: 'isolated-drill',
      label: '确认本次仅为无副作用隔离演练（缺获准独立核心与运行时发布物，不真实写入或启停）',
    }),
    Object.freeze({
      id: 'host-boundary',
      label: '确认仅针对当前规范项目根，区分五类项目内配置与 Antigravity 外部 Hook 且保留无关 MCP',
    }),
  ];
  if (hasJava) {
    checks.push(Object.freeze({
      id: 'java-memory-cost',
      label: '确认已知晓 Java 项目 JDTLS 内存占用成本',
    }));
  }
  if (action === 'exempt-add' || action === 'exempt-remove') {
    checks.push(Object.freeze({
      id: 'whitelist-ui-boundary',
      label: '确认白名单仅由受权 UI 逐项确认展示边界（CLI 不可越权，且本次不真实写入白名单）',
    }));
  }
  if (action === 'unregister') {
    checks.push(Object.freeze({
      id: 'stopped-before-unregister',
      label: '确认服务已停止且保留停用意图后再执行受控注销演练',
    }));
  }
  return Object.freeze(checks);
}

function computePreviewFingerprint(payload: {
  readonly canonicalRoot: string;
  readonly rootIdentity: string;
  readonly project: ProjectRef;
  readonly action: SerenaManagementOperation;
  readonly origin: ActionOrigin;
  readonly fileCount: number;
  readonly languages: readonly string[];
  readonly detectedLanguages: readonly string[];
  readonly facts: SerenaFacts;
  readonly hostBindings: HostBindingPreview;
  readonly lockStatus: string;
}): string {
  return createHash('sha256').update(JSON.stringify({
    v: 2,
    canonicalRoot: payload.canonicalRoot,
    rootIdentity: payload.rootIdentity,
    project: payload.project,
    action: payload.action,
    origin: payload.origin,
    fileCount: payload.fileCount,
    languages: payload.languages,
    detectedLanguages: payload.detectedLanguages,
    facts: {
      rootState: payload.facts.rootState,
      overall: payload.facts.overall,
      reasonCode: payload.facts.reasonCode,
      admission: payload.facts.admission,
      process: payload.facts.process,
      hostConnection: payload.facts.hostConnection,
      semantics: payload.facts.semantics,
    },
    hostBindings: {
      expectedEndpoint: payload.hostBindings.expectedEndpoint ?? null,
      projectManagedHosts: payload.hostBindings.projectManagedHosts.map(h => ({
        host: h.host,
        action: h.action,
        expectedEndpoint: h.expectedEndpoint ?? null,
        observedTransport: h.observedTransport,
        observedPort: h.observedPort ?? null,
        observedEntryDigest: h.observedEntryDigest,
        replacesLegacyStdio: h.replacesLegacyStdio,
        preservedMcpServers: h.preservedMcpServers,
      })),
      externalHookHosts: payload.hostBindings.externalHookHosts.map(h => ({
        host: h.host,
        action: h.action,
        expectedEndpoint: h.expectedEndpoint ?? null,
        observedTransport: h.observedTransport,
        observedPort: h.observedPort ?? null,
        observedEntryDigest: h.observedEntryDigest,
        preservedMcpServers: h.preservedMcpServers,
      })),
      hasConflict: payload.hostBindings.hasConflict,
      conflictReasons: payload.hostBindings.conflictReasons,
    },
    lockStatus: payload.lockStatus,
  })).digest('hex');
}

function evaluatePolicyBlock(
  action: SerenaManagementOperation,
  origin: ActionOrigin,
  facts: SerenaFacts,
  hostBindings: HostBindingPreview,
): string | null {
  if ((action === 'exempt-add' || action === 'exempt-remove') && origin !== 'ui') {
    return 'ui-approval-required';
  }
  if (facts.rootState === 'symlink-rejected') return 'symlink-root-rejected';
  if (facts.rootState === 'wrong-root') return 'wrong-root';
  if (facts.rootState === 'invalid-root') return 'invalid-root';
  if (facts.overall === 'permission-denied' || facts.admission.state === 'permission-denied') {
    return 'permission-denied';
  }
  if (facts.overall === 'offline-volume') return 'offline-volume';
  if (facts.reasonCode === 'state-drifted') return 'facts-drifted';
  if (facts.reasonCode === 'desired-state-conflict') return 'desired-state-conflict';

  if (facts.admission.state === 'invalid-registry') {
    return facts.admission.unsafePermissions ? 'unsafe-registry-permissions' : 'invalid-registry';
  }
  if (facts.admission.state === 'duplicate-port') return 'duplicate-port';
  if (facts.admission.state === 'duplicate-root') return 'duplicate-root';
  if (facts.admission.state === 'invalid-exemptions') return 'invalid-exemptions';
  if (facts.admission.state === 'partial') return 'partial-registration';
  if (facts.admission.state === 'unverified') return 'unverified-facts';

  switch (action) {
    case 'register':
      if (facts.admission.state === 'registered') return 'already-registered';
      if (facts.admission.state === 'exempted') return 'already-exempted';
      if (facts.admission.state !== 'unregistered') return 'unverified-facts';
      break;
    case 'start':
    case 'stop':
    case 'restart':
      if (facts.admission.state !== 'registered') return 'not-registered';
      if (facts.process.state === 'unknown' || facts.process.state === 'unverified') return 'unverified-facts';
      break;
    case 'reconcile-hosts':
      if (facts.admission.state !== 'registered') return 'not-registered';
      break;
    case 'unregister':
      if (facts.admission.state !== 'registered') return 'not-registered';
      if (facts.process.state !== 'stopped' || facts.admission.desiredState !== 'stopped') {
        return 'not-stopped';
      }
      break;
    case 'exempt-add':
      if (facts.admission.state === 'registered') return 'already-registered';
      if (facts.admission.state === 'exempted') return 'already-exempted';
      if (facts.admission.state !== 'unregistered') return 'unverified-facts';
      break;
    case 'exempt-remove':
      if (facts.admission.state !== 'exempted') return 'not-exempted';
      break;
  }

  if (hostBindings.hasConflict) return 'host-config-conflict';
  return null;
}

function makeUnverifiedFacts(reasonCode: string, project?: ProjectRef): SerenaFacts {
  return Object.freeze({
    readOnly: true,
    mutations: 0,
    rootState: 'unverified',
    ...(project ? { project } : {}),
    overall: 'unverified',
    reasonCode,
    admission: Object.freeze({ state: 'unverified' as const, preservedRecord: false }),
    process: Object.freeze({ state: 'unverified' as const, observedVia: 'none' as const }),
    hostConnection: Object.freeze({ state: 'unverified' as const, hosts: Object.freeze([]) }),
    semantics: Object.freeze({ state: 'unverified' as const }),
  });
}

function makeBlockedPreview(params: {
  readonly action: SerenaManagementOperation;
  readonly origin: ActionOrigin;
  readonly reasonCode: string;
  readonly missingSources: readonly RuntimeRequirementKey[];
  readonly canonicalRoot?: string;
  readonly project?: ProjectRef;
  readonly fileCount?: number;
  readonly languages?: readonly string[];
  readonly facts?: SerenaFacts;
  readonly hostBindings?: HostBindingPreview;
}): Preview {
  const langs = Object.freeze([...(params.languages ?? [])]);
  const hasJava = langs.some(l => l.toLowerCase() === 'java');
  const fingerprint = createHash('sha256').update(JSON.stringify({
    blocked: true,
    action: params.action,
    origin: params.origin,
    canonicalRoot: params.canonicalRoot ?? null,
    project: params.project ?? null,
    reasonCode: params.reasonCode,
  })).digest('hex');

  return Object.freeze({
    readOnly: true,
    mutations: 0,
    isolatedDrill: true,
    realExecutionEnabled: false,
    confirmable: false,
    previewId: `prv-${randomBytes(16).toString('hex')}`,
    action: params.action,
    origin: params.origin,
    ...(params.canonicalRoot ? { canonicalRoot: params.canonicalRoot } : {}),
    ...(params.project ? { project: params.project } : {}),
    fingerprint,
    ...(params.fileCount !== undefined ? { fileCount: params.fileCount } : {}),
    maxFiles: MAX_SERENA_PROJECT_FILES,
    languages: langs,
    hasJava,
    loopbackTrustNotice: LOOPBACK_TRUST_NOTICE,
    ...(hasJava ? { javaCostNotice: JAVA_COST_NOTICE } : {}),
    missingSources: Object.freeze([...params.missingSources]),
    requiredChecks: Object.freeze([]),
    whitelistUiOnly: true,
    facts: params.facts ?? makeUnverifiedFacts(params.reasonCode, params.project),
    ...(params.hostBindings ? { hostBindings: params.hostBindings } : {}),
    reasonCode: params.reasonCode,
  });
}

function collectMissingLockSources(lock?: RuntimeLockDescriptor): readonly RuntimeRequirementKey[] {
  if (!lock) return Object.freeze([...RUNTIME_REQUIREMENT_KEYS]);
  return Object.freeze(RUNTIME_REQUIREMENT_KEYS.filter(key => lock.requirements[key] !== 'verified'));
}

export class SerenaManager {
  readonly #access?: SerenaManagerAccess;
  readonly #previews = new WeakMap<Preview, InternalPreviewRecord>();
  readonly #grants = new WeakMap<Approval, InternalGrant>();
  readonly #activeRoots = new Set<string>();

  constructor(access?: SerenaManagerAccess) {
    this.#access = access;
  }

  async #evaluateState(
    root: string,
    action: SerenaManagementOperation,
    origin: ActionOrigin,
    overrideLanguages?: readonly string[],
  ): Promise<
    | {
        readonly ok: true;
        readonly canonicalRoot: string;
        readonly rootIdentity: string;
        readonly project: ProjectRef;
        readonly fileCount: number;
        readonly languages: readonly string[];
        readonly hasJava: boolean;
        readonly facts: SerenaFacts;
        readonly hostBindings: HostBindingPreview;
        readonly fingerprint: string;
        readonly missingSources: readonly RuntimeRequirementKey[];
        readonly requiredChecks: readonly RequiredConfirmCheck[];
      }
    | {
        readonly ok: false;
        readonly reasonCode: string;
        readonly missingSources: readonly RuntimeRequirementKey[];
        readonly canonicalRoot?: string;
        readonly project?: ProjectRef;
        readonly fileCount?: number;
        readonly languages?: readonly string[];
        readonly facts?: SerenaFacts;
        readonly hostBindings?: HostBindingPreview;
      }
  > {
    let lock: RuntimeLockDescriptor;
    try {
      lock = await loadRuntimeLock();
    } catch {
      return {
        ok: false,
        reasonCode: 'invalid-runtime-lock',
        missingSources: Object.freeze([...RUNTIME_REQUIREMENT_KEYS]),
      };
    }
    const missingSources = collectMissingLockSources(lock);

    // 零磁盘探测前置门禁：CLI 越权白名单直接拒绝，绝不探测任意路径。
    if ((action === 'exempt-add' || action === 'exempt-remove') && origin !== 'ui') {
      return { ok: false, reasonCode: 'ui-approval-required', missingSources };
    }

    const access = this.#access;
    if (!access || typeof access.inspectProjectMeta !== 'function' || !access.serena) {
      return { ok: false, reasonCode: 'no-trusted-source', missingSources };
    }

    const serena = access.serena;
    const inspectMeta = access.inspectProjectMeta;
    const proposedPort = access.proposedPort;
    if (proposedPort !== undefined && !portSchema.safeParse(proposedPort).success) {
      return { ok: false, reasonCode: 'invalid-port', missingSources };
    }

    const {
      selectedRoot, projectId, stateDir, registryFile, exemptionsFile,
      volumeState, sandboxRoot, knownRoots, probeProcess, probeHosts, probeSemantics,
    } = serena;
    const knownRootsCopy = knownRoots ? Object.freeze([...knownRoots]) : undefined;
    // 固定不可变受信只读来源快照，确保后续 inspectReadOnly 绝不读取异步期间被篡改的路径。
    const frozenSerena: SerenaReadOnlyAccess = Object.freeze({
      selectedRoot,
      projectId,
      stateDir,
      registryFile,
      ...(exemptionsFile !== undefined ? { exemptionsFile } : {}),
      ...(volumeState !== undefined ? { volumeState } : {}),
      ...(sandboxRoot !== undefined ? { sandboxRoot } : {}),
      ...(knownRootsCopy !== undefined ? { knownRoots: knownRootsCopy } : {}),
      ...(probeProcess !== undefined ? { probeProcess } : {}),
      ...(probeHosts !== undefined ? { probeHosts } : {}),
      ...(probeSemantics !== undefined ? { probeSemantics } : {}),
    });

    const accessUnchanged = () => access.serena === serena
      && access.inspectProjectMeta === inspectMeta
      && access.proposedPort === proposedPort
      && serena.selectedRoot === selectedRoot
      && serena.projectId === projectId
      && serena.stateDir === stateDir
      && serena.registryFile === registryFile
      && serena.exemptionsFile === exemptionsFile
      && serena.volumeState === volumeState
      && serena.sandboxRoot === sandboxRoot
      && isDeepStrictEqual(serena.knownRoots, knownRootsCopy)
      && serena.probeProcess === probeProcess
      && serena.probeHosts === probeHosts
      && serena.probeSemantics === probeSemantics;

    const rootCheck = await inspectCanonicalProjectRoot(root, selectedRoot, volumeState, sandboxRoot);
    if (!rootCheck.ok) {
      return { ok: false, reasonCode: rootCheck.reasonCode, missingSources };
    }
    const canonicalRoot = rootCheck.canonicalRoot;
    const rootBindingId = `root-${createHash('sha256').update(selectedRoot).digest('hex')}`;
    const projectParsed = projectSchema.safeParse({ projectId, rootBindingId });
    if (!projectParsed.success) {
      return { ok: false, reasonCode: 'invalid-project-ref', missingSources, canonicalRoot };
    }
    const project = Object.freeze(projectParsed.data);

    let rawMeta: unknown;
    try {
      rawMeta = await inspectMeta.call(access, canonicalRoot);
    } catch {
      return { ok: false, reasonCode: 'invalid-project-meta', missingSources, canonicalRoot, project };
    }
    // 读库存前先行核验受信来源未被回调篡改，绝不先读篡改后的路径再报错。
    if (!accessUnchanged()) {
      return { ok: false, reasonCode: 'facts-drifted', missingSources, canonicalRoot, project };
    }
    const metaCheck = parseProjectMeta(rawMeta, canonicalRoot, overrideLanguages);
    if (!metaCheck.ok) {
      return { ok: false, reasonCode: metaCheck.reasonCode, missingSources, canonicalRoot, project };
    }

    const facts = await inspectReadOnly(canonicalRoot, frozenSerena);
    if (!accessUnchanged()) {
      return { ok: false, reasonCode: 'facts-drifted', missingSources, canonicalRoot, project, fileCount: metaCheck.files, languages: metaCheck.languages, facts };
    }
    const afterRoot = await inspectCanonicalProjectRoot(root, selectedRoot, volumeState, sandboxRoot);
    if (!afterRoot.ok) {
      return { ok: false, reasonCode: afterRoot.reasonCode, missingSources, canonicalRoot, project, fileCount: metaCheck.files, languages: metaCheck.languages, facts };
    }
    if (afterRoot.identity !== rootCheck.identity) {
      return { ok: false, reasonCode: 'root-changed', missingSources, canonicalRoot, project, fileCount: metaCheck.files, languages: metaCheck.languages, facts };
    }

    const portForPreview = facts.admission.port ?? (action === 'register' ? (proposedPort ?? DEFAULT_PREVIEW_PORT) : undefined);
    const hostBindings = previewBindings({
      project,
      canonicalRoot,
      operation: action,
      ...(portForPreview !== undefined ? { port: portForPreview } : {}),
      ...(metaCheck.hostSnapshots ? { snapshots: metaCheck.hostSnapshots } : {}),
    });

    const policyBlock = evaluatePolicyBlock(action, origin, facts, hostBindings);
    if (policyBlock) {
      return {
        ok: false,
        reasonCode: policyBlock,
        missingSources,
        canonicalRoot,
        project,
        fileCount: metaCheck.files,
        languages: metaCheck.languages,
        facts,
        hostBindings,
      };
    }

    const hasJava = metaCheck.detectedLanguages.some(l => l.toLowerCase() === 'java')
      || metaCheck.languages.some(l => l.toLowerCase() === 'java');
    const requiredChecks = buildRequiredChecks(action, hasJava);
    const fingerprint = computePreviewFingerprint({
      canonicalRoot,
      rootIdentity: rootCheck.identity,
      project,
      action,
      origin,
      fileCount: metaCheck.files,
      languages: metaCheck.languages,
      detectedLanguages: metaCheck.detectedLanguages,
      facts,
      hostBindings,
      lockStatus: lock.status,
    });

    return {
      ok: true,
      canonicalRoot,
      rootIdentity: rootCheck.identity,
      project,
      fileCount: metaCheck.files,
      languages: metaCheck.languages,
      hasJava,
      facts,
      hostBindings,
      fingerprint,
      missingSources,
      requiredChecks,
    };
  }

  async preview(root: string, options?: PreviewOptions): Promise<Preview> {
    const parsedAction = actionSchema.safeParse(options?.action ?? 'register');
    const parsedOrigin = originSchema.safeParse(options?.origin ?? 'ui');
    if (!parsedAction.success || !parsedOrigin.success) {
      return makeBlockedPreview({
        action: 'register',
        origin: 'ui',
        reasonCode: 'invalid-action',
        missingSources: RUNTIME_REQUIREMENT_KEYS,
      });
    }
    const action = parsedAction.data;
    const origin = parsedOrigin.data;

    let overrideLanguages: readonly string[] | undefined;
    if (options?.languages !== undefined) {
      const checkedLangs = languagesSchema.safeParse(options.languages);
      if (!checkedLangs.success) {
        return makeBlockedPreview({
          action,
          origin,
          reasonCode: 'invalid-project-meta',
          missingSources: RUNTIME_REQUIREMENT_KEYS,
        });
      }
      overrideLanguages = Object.freeze([...checkedLangs.data]);
    }

    const evaluated = await this.#evaluateState(root, action, origin, overrideLanguages);
    if (!evaluated.ok) {
      return makeBlockedPreview({
        action,
        origin,
        reasonCode: evaluated.reasonCode,
        missingSources: evaluated.missingSources,
        canonicalRoot: evaluated.canonicalRoot,
        project: evaluated.project,
        fileCount: evaluated.fileCount,
        languages: evaluated.languages,
        facts: evaluated.facts,
        hostBindings: evaluated.hostBindings,
      });
    }

    const previewId = `prv-${randomBytes(16).toString('hex')}`;
    const preview: Preview = Object.freeze({
      readOnly: true,
      mutations: 0,
      isolatedDrill: true,
      realExecutionEnabled: false,
      confirmable: true,
      previewId,
      action,
      origin,
      canonicalRoot: evaluated.canonicalRoot,
      project: evaluated.project,
      fingerprint: evaluated.fingerprint,
      fileCount: evaluated.fileCount,
      maxFiles: MAX_SERENA_PROJECT_FILES,
      languages: evaluated.languages,
      hasJava: evaluated.hasJava,
      loopbackTrustNotice: LOOPBACK_TRUST_NOTICE,
      ...(evaluated.hasJava ? { javaCostNotice: JAVA_COST_NOTICE } : {}),
      missingSources: evaluated.missingSources,
      requiredChecks: evaluated.requiredChecks,
      whitelistUiOnly: true,
      facts: evaluated.facts,
      hostBindings: evaluated.hostBindings,
      reasonCode: 'preview-ready',
    });

    this.#previews.set(preview, {
      action,
      origin,
      canonicalRoot: evaluated.canonicalRoot,
      rootIdentity: evaluated.rootIdentity,
      project: evaluated.project,
      fileCount: evaluated.fileCount,
      languages: evaluated.languages,
      hasJava: evaluated.hasJava,
      fingerprint: evaluated.fingerprint,
      requiredCheckIds: Object.freeze(evaluated.requiredChecks.map(item => item.id)),
      missingSources: evaluated.missingSources,
      hostBindings: evaluated.hostBindings,
      ...(overrideLanguages ? { requestedLanguages: overrideLanguages } : {}),
      consumed: false,
    });

    return preview;
  }

  /**
   * 显式逐项确认或取消：仅对本实例签发的未消费预览生效；
   * 批准前再次实时复核物理根与当前事实，未漂移才签发绑定在私有 WeakMap 中的一次性 Approval。
   */
  async confirm(preview: Preview, decision: ConfirmDecision): Promise<ConfirmIssueOutcome> {
    const record = this.#previews.get(preview);
    if (!record) {
      return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'forged-approval' });
    }
    if (record.consumed) {
      return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'stale-preview' });
    }
    record.consumed = true;

    if (!decision || typeof decision !== 'object') {
      return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });
    }
    if (decision.cancelled === true) {
      return Object.freeze({ ok: false, status: 'cancelled', reasonCode: 'cancelled' });
    }
    if (decision.approved !== true) {
      return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });
    }

    const required = record.requiredCheckIds;
    const checks = decision.acknowledgedChecks;
    // 先比较原始长度，再逐项匹配，避免去重后把重复勾选当成有效确认。
    if (!Array.isArray(checks) || required.length === 0 || checks.length !== required.length
      || new Set(required).size !== required.length || !required.every(id => checks.includes(id))) {
      return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });
    }

    // 签发前再次复核物理根与当前事实是否已漂移
    const fresh = await this.#evaluateState(
      record.canonicalRoot,
      record.action,
      record.origin,
      record.requestedLanguages,
    );
    if (!fresh.ok) {
      return Object.freeze({ ok: false, status: 'rejected', reasonCode: fresh.reasonCode });
    }
    if (fresh.rootIdentity !== record.rootIdentity) {
      return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'root-changed' });
    }
    if (fresh.fingerprint !== record.fingerprint) {
      return Object.freeze({ ok: false, status: 'rejected', reasonCode: 'stale-preview' });
    }

    const approval: Approval = Object.freeze({
      action: record.action,
      target: record.project.rootBindingId,
      fingerprint: record.fingerprint,
    });
    this.#grants.set(approval, { record, used: false });
    return Object.freeze({ ok: true, status: 'approved', approval });
  }

  /**
   * 隔离策略执行演练：强制一次性批准消费、同根并发互斥、实时根与指纹复核；
   * 永远无真实管理执行器、零写入、不回报已启停/已登记/已注销等真实成功状态。
   */
  async execute(action: NativeAction, approval: Approval): Promise<NativeResult> {
    const parsedAction = nativeActionSchema.safeParse(action);
    const safeKind: SerenaManagementOperation = parsedAction.success ? parsedAction.data.kind : 'register';
    const reject = (
      reasonCode: string,
      notice: string,
      opts?: { project?: ProjectRef; fingerprint?: string; missingSources?: readonly RuntimeRequirementKey[] },
    ): NativeResult => Object.freeze({
      ok: false,
      status: 'rejected',
      policyApproved: false,
      isolatedDrill: true,
      realExecutionEnabled: false,
      realEffectApplied: false,
      mutations: 0,
      action: safeKind,
      ...(opts?.project ? { project: opts.project } : {}),
      ...(opts?.fingerprint ? { fingerprint: opts.fingerprint } : {}),
      desiredStatePreserved: true,
      missingSources: Object.freeze([...(opts?.missingSources ?? RUNTIME_REQUIREMENT_KEYS)]),
      reasonCode,
      notice,
    });

    if (!parsedAction.success) {
      return reject('invalid-action', '管理动作参数不符合安全契约，已拒绝。');
    }
    const req = parsedAction.data;
    if (!this.#access) {
      return reject('no-trusted-source', '缺少受信只读事实来源，默认拒绝执行。', { project: req.project });
    }
    if (!approval || typeof approval !== 'object') {
      return reject('approval-missing', '缺少一次性受控批准，既有只读事实不授权操作。', { project: req.project });
    }

    const grant = this.#grants.get(approval);
    if (!grant) {
      return reject('forged-approval', '批准令牌并非由当前服务签发，已拒绝伪造批准。', { project: req.project });
    }
    if (grant.used) {
      return reject('approval-replayed', '一次性批准已被消费，禁止重放，请重新预览并确认。', {
        project: req.project,
        fingerprint: approval.fingerprint,
        missingSources: grant.record.missingSources,
      });
    }

    const { record } = grant;
    if (approval.action !== req.kind || record.action !== req.kind) {
      grant.used = true;
      return reject('action-mismatch', '批准绑定的动作与当前请求不一致，已拒绝换动作复用。', {
        project: req.project,
        fingerprint: record.fingerprint,
        missingSources: record.missingSources,
      });
    }
    if (record.origin !== req.origin) {
      grant.used = true;
      return reject(
        (req.kind === 'exempt-add' || req.kind === 'exempt-remove') ? 'ui-approval-required' : 'permission-denied',
        '批准绑定的授权渠道与当前调用渠道不一致，已拒绝。',
        { project: req.project, fingerprint: record.fingerprint, missingSources: record.missingSources },
      );
    }
    if (req.root !== record.canonicalRoot) {
      grant.used = true;
      return reject('cross-root-approval', '批准绑定其他规范项目根，严禁跨根复用。', {
        project: req.project,
        fingerprint: record.fingerprint,
        missingSources: record.missingSources,
      });
    }
    if (
      approval.target !== record.project.rootBindingId
      || req.project.projectId !== record.project.projectId
      || req.project.rootBindingId !== record.project.rootBindingId
    ) {
      grant.used = true;
      return reject('project-mismatch', '批准绑定的项目身份与当前目标不一致，已拒绝。', {
        project: req.project,
        fingerprint: record.fingerprint,
        missingSources: record.missingSources,
      });
    }
    if (approval.fingerprint !== record.fingerprint) {
      grant.used = true;
      return reject('stale-preview', '批准指纹与受控预览不一致，已拒绝。', {
        project: req.project,
        fingerprint: record.fingerprint,
        missingSources: record.missingSources,
      });
    }

    // 同步检查并占用同规范根并发写互斥锁；在任何 await 之前消费一次性批准防 TOCTOU 重放。
    if (this.#activeRoots.has(record.canonicalRoot)) {
      grant.used = true;
      return reject('concurrent-write', '同一规范项目根已有并发操作在途，已按互斥锁拒绝。', {
        project: record.project,
        fingerprint: record.fingerprint,
        missingSources: record.missingSources,
      });
    }

    grant.used = true;
    this.#activeRoots.add(record.canonicalRoot);
    try {
      // 实时核验物理根是否变为软链或发生原地换根
      const liveRoot = await inspectCanonicalProjectRoot(
        req.root,
        this.#access.serena.selectedRoot,
        this.#access.serena.volumeState,
        this.#access.serena.sandboxRoot,
      );
      if (!liveRoot.ok) {
        return reject(liveRoot.reasonCode, '执行前核验目标规范根失败（软链或根无效），已安全中止。', {
          project: record.project,
          fingerprint: record.fingerprint,
          missingSources: record.missingSources,
        });
      }
      if (liveRoot.identity !== record.rootIdentity) {
        return reject('root-changed', '预览确认后目标目录身份已变化（疑似换根），已拒绝执行。', {
          project: record.project,
          fingerprint: record.fingerprint,
          missingSources: record.missingSources,
        });
      }

      // 执行前完整实时重算事实与指纹
      const fresh = await this.#evaluateState(
        req.root,
        req.kind,
        req.origin,
        record.requestedLanguages,
      );
      if (!fresh.ok) {
        return reject(fresh.reasonCode, `执行前实时复核未通过（${fresh.reasonCode}），已安全拒绝。`, {
          project: record.project,
          fingerprint: record.fingerprint,
          missingSources: fresh.missingSources,
        });
      }
      if (fresh.rootIdentity !== record.rootIdentity) {
        return reject('root-changed', '执行前复核发现目录身份变化，已安全拒绝。', {
          project: record.project,
          fingerprint: record.fingerprint,
          missingSources: fresh.missingSources,
        });
      }
      if (fresh.fingerprint !== record.fingerprint) {
        return reject('stale-preview', '预览确认后项目文件数或只读事实已变化，请重新预览并确认。', {
          project: record.project,
          fingerprint: record.fingerprint,
          missingSources: fresh.missingSources,
        });
      }

      // 全部策略门禁通过：明确返回无副作用隔离演练结果，绝不宣称真实已登记/已启停/已注销。
      return Object.freeze({
        ok: true,
        status: 'drill-validated',
        policyApproved: true,
        isolatedDrill: true,
        realExecutionEnabled: false,
        realEffectApplied: false,
        mutations: 0,
        action: req.kind,
        project: fresh.project,
        fingerprint: fresh.fingerprint,
        desiredStatePreserved: true,
        missingSources: fresh.missingSources,
        reasonCode: 'isolated-drill-only',
        notice: `隔离演练通过全部门禁校验（动作 ${req.kind}）；因尚未取得获准独立管理核心与运行时发布物，真实管理未启用，未发生实际写入、启停或注销。`,
        hostBindings: fresh.hostBindings,
      });
    } finally {
      this.#activeRoots.delete(record.canonicalRoot);
    }
  }
}

export interface SerenaProjectBinding {
  readonly projectId: string;
  readonly rootBindingId: string;
  readonly root: string;
  readonly manager: SerenaManager;
}

const MAX_PENDING_DESKTOP_PREVIEWS = 128;
const MAX_CONSUMED_DESKTOP_PREVIEWS = 256;

function mapSerenaReasonToDesktopCode(reasonCode: string): DesktopErrorCode {
  switch (reasonCode) {
    case 'over-limit':
      return 'over-limit';
    case 'not-stopped':
      return 'not-stopped';
    case 'concurrent-write':
      return 'concurrent-write';
    case 'real-management-disabled':
      return 'real-management-disabled';
    case 'cancelled':
      return 'cancelled';
    case 'invalid-root':
    case 'symlink-root-rejected':
    case 'root-changed':
      return 'invalid-root';
    case 'project-mismatch':
    case 'wrong-root':
    case 'cross-root-approval':
    case 'invalid-project-ref':
      return 'project-mismatch';
    case 'stale-preview':
    case 'facts-drifted':
    case 'approval-replayed':
      return 'stale-preview';
    case 'no-trusted-source':
    case 'unverified-facts':
    case 'offline-volume':
      return 'source-unavailable';
    default:
      return 'permission-denied';
  }
}

/**
 * 交付层受控桌面适配器：将无真实执行后端的独立 SerenaManager 实例绑定到桌面服务动作，
 * 与 CLI runNative 共用完全同一套策略与一次性确认签发；
 * 按独立 previewId 维护有界待确认表与有界已消费环，重复预览、取消或拒绝绝不复活旧批准。
 */
export function createSerenaDesktopHandlers(
  bindings: readonly SerenaProjectBinding[],
): Pick<DesktopActionHandlers, 'previewSerena' | 'confirmSerena'> {
  if (!Array.isArray(bindings)) {
    throw new Error('invalid-serena-bindings');
  }
  const byScope = new Map<string, SerenaProjectBinding>();
  for (const item of bindings) {
    if (!item || typeof item !== 'object' || !(item.manager instanceof SerenaManager)) {
      throw new Error('invalid-serena-bindings');
    }
    if (!isCanonicalAbsolutePath(item.root) || isForbiddenNonProjectRoot(item.root)) {
      throw new Error('invalid-serena-bindings');
    }
    const expectedBinding = `root-${createHash('sha256').update(item.root).digest('hex')}`;
    const parsedProj = projectSchema.safeParse({ projectId: item.projectId, rootBindingId: item.rootBindingId });
    if (!parsedProj.success || item.rootBindingId !== expectedBinding) {
      throw new Error('invalid-serena-bindings');
    }
    const scopeKey = `${item.projectId}::${item.rootBindingId}`;
    if (byScope.has(scopeKey)) {
      throw new Error('duplicate-serena-binding');
    }
    byScope.set(scopeKey, Object.freeze({ ...item }));
  }

  interface PendingDesktopPreview {
    readonly preview: Preview;
    readonly binding: SerenaProjectBinding;
    readonly scopeOpKey: string;
  }

  const pending = new Map<string, PendingDesktopPreview>();
  const consumedRing: string[] = [];
  const consumedSet = new Set<string>();

  const recordConsumed = (id: string): void => {
    if (consumedSet.has(id)) return;
    consumedSet.add(id);
    consumedRing.push(id);
    while (consumedRing.length > MAX_CONSUMED_DESKTOP_PREVIEWS) {
      const oldest = consumedRing.shift()!;
      consumedSet.delete(oldest);
    }
  };

  return Object.freeze({
    async previewSerena(params) {
      const scopeKey = `${params.projectId}::${params.rootBindingId}`;
      const binding = byScope.get(scopeKey);
      if (!binding) {
        return { ok: false, code: 'project-mismatch' };
      }
      const preview = await binding.manager.preview(binding.root, { action: params.operation, origin: 'ui' });
      const proj = preview.project ?? { projectId: binding.projectId, rootBindingId: binding.rootBindingId };
      if (proj.projectId !== params.projectId || proj.rootBindingId !== params.rootBindingId) {
        return { ok: false, code: 'project-mismatch' };
      }

      const scopeOpKey = `${scopeKey}::${params.operation}`;
      // 同一工作区同动作重新预览时，立即失效之前的未消费活跃预览并记入有界已消费环，绝不复活旧批准。
      for (const [oldId, oldRec] of pending) {
        if (oldRec.scopeOpKey === scopeOpKey) {
          pending.delete(oldId);
          recordConsumed(oldId);
        }
      }

      if (preview.confirmable) {
        pending.set(preview.previewId, { preview, binding, scopeOpKey });
        while (pending.size > MAX_PENDING_DESKTOP_PREVIEWS) {
          const oldestId = pending.keys().next().value!;
          pending.delete(oldestId);
          recordConsumed(oldestId);
        }
      }

      return {
        ok: true,
        data: {
          previewId: preview.previewId,
          project: proj,
          operation: preview.action,
          previewFingerprint: preview.fingerprint,
          confirmable: preview.confirmable,
          isolatedDrill: true,
          realExecutionEnabled: false,
          mutations: 0,
          ...(preview.fileCount !== undefined ? { fileCount: preview.fileCount } : {}),
          maxFiles: MAX_SERENA_PROJECT_FILES,
          languages: [...preview.languages],
          hasJava: preview.hasJava,
          admissionState: preview.facts.admission.state,
          desiredState: preview.facts.admission.desiredState ?? 'unknown',
          processState: preview.facts.process.state,
          loopbackTrustNotice: preview.loopbackTrustNotice,
          ...(preview.javaCostNotice ? { javaCostNotice: preview.javaCostNotice } : {}),
          missingSources: [...preview.missingSources],
          requiredChecks: preview.requiredChecks.map(c => ({ id: c.id, label: c.label })),
          hostBindings: [
            ...(preview.hostBindings?.projectManagedHosts ?? []),
            ...(preview.hostBindings?.externalHookHosts ?? []),
          ].map(h => ({
            host: h.host,
            management: h.management,
            action: h.action,
            preservedMcpCount: h.preservedMcpServers.length,
          })),
          whitelistUiOnly: true,
          reasonCode: preview.reasonCode,
        },
      };
    },

    async confirmSerena(params) {
      const scopeKey = `${params.projectId}::${params.rootBindingId}`;
      const binding = byScope.get(scopeKey);
      if (!binding) {
        return { ok: false, code: 'project-mismatch' };
      }
      const entry = pending.get(params.previewId);
      if (!entry || consumedSet.has(params.previewId)) {
        return { ok: false, code: 'stale-preview' };
      }
      // 在任何 await 前立即消费该 previewId，杜绝重放与并发竞争。
      pending.delete(params.previewId);
      recordConsumed(params.previewId);

      const { preview } = entry;
      if (
        !preview.project
        || preview.project.projectId !== params.projectId
        || preview.project.rootBindingId !== params.rootBindingId
        || preview.action !== params.operation
        || preview.fingerprint !== params.previewFingerprint
      ) {
        return { ok: false, code: 'stale-preview' };
      }

      if (params.decision === 'cancel') {
        await binding.manager.confirm(preview, { approved: false, cancelled: true });
        return {
          ok: true,
          data: {
            previewId: params.previewId,
            project: preview.project,
            operation: params.operation,
            previewFingerprint: params.previewFingerprint,
            outcome: 'cancelled',
            isolatedDrill: true,
            realExecutionEnabled: false,
            realEffectApplied: false,
            mutations: 0,
            desiredStatePreserved: true,
            reasonCode: 'cancelled',
            notice: '已取消本次 Serena 管理确认，未执行任何变更。',
          },
        };
      }

      const issued = await binding.manager.confirm(preview, {
        approved: params.decision === 'approve',
        acknowledgedChecks: params.acknowledgedChecks,
      });
      if (!issued.ok) {
        return { ok: false, code: mapSerenaReasonToDesktopCode(issued.reasonCode) };
      }

      const exec = await binding.manager.execute(
        { kind: params.operation, root: binding.root, project: preview.project, origin: 'ui' },
        issued.approval,
      );
      if (!exec.ok) {
        return { ok: false, code: mapSerenaReasonToDesktopCode(exec.reasonCode) };
      }
      return {
        ok: true,
        data: {
          previewId: params.previewId,
          project: preview.project,
          operation: params.operation,
          previewFingerprint: params.previewFingerprint,
          outcome: 'drill-validated',
          isolatedDrill: true,
          realExecutionEnabled: false,
          realEffectApplied: false,
          mutations: 0,
          desiredStatePreserved: exec.desiredStatePreserved,
          reasonCode: exec.reasonCode,
          notice: exec.notice,
        },
      };
    },
  });
}
