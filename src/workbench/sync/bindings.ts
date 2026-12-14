import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, resolve } from 'node:path';
import {
  KNOWLEDGE_SOURCES,
  type KnowledgeSourceKind,
} from '../knowledge/sources.js';
import {
  detectExistingSyncOverlapSync,
  findForbiddenAncestorKind,
  isValidLogicalId,
  pathsOverlapSync,
  type ExistingSyncProvider,
} from '../knowledge/obsidian.js';
import {
  checkPrivateDirectory,
  readPrivateFile,
  writePrivateFileAtomic,
} from '../storage.js';

export const BINDING_SCHEMA_VERSION = 1 as const;
export const DEFAULT_BINDINGS_FILENAME = 'bindings.json';

const PRIVATE_DIR_MODE = 0o700;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_PATTERN = /^[a-zA-Z]:/;
const UTF8_STRICT_DECODER = new TextDecoder('utf-8', { fatal: true });

const MACOS_SYSTEM_ROOT_SYMLINKS: Readonly<Record<string, string>> = Object.freeze({
  '/var': 'private/var',
  '/tmp': 'private/tmp',
  '/etc': 'private/etc',
});

const FORBIDDEN_PROTOTYPE_KEYS = new Set<string>([
  '__proto__',
  'prototype',
  'constructor',
  'toString',
  'valueOf',
  'hasOwnProperty',
]);

/** 禁止作为恢复目标根目录或恢复相对路径分段的目录名（含新机准入、宿主配置与凭据目录）。 */
export const FORBIDDEN_ADMISSION_SEGMENTS: ReadonlySet<string> = new Set<string>([
  '.serena',
  'serena-native',
  '.cursor',
  '.claude',
  '.codex',
  '.kiro',
  '.pi',
  '.gemini',
  '.agents',
  '.ssh',
  '.aws',
  '.gnupg',
  '.git',
  '.obsidian',
  'launchagents',
  'launchdaemons',
  'keychains',
]);

/** 多段祖先路径组合（全部小写）——明确覆盖本机准入与公共资源根。 */
const FORBIDDEN_MULTI_SEGMENTS: readonly (readonly string[])[] = Object.freeze([
  Object.freeze(['.local', 'share', 'serena-native']),
  Object.freeze(['.config', 'magpie']),
  Object.freeze(['library', 'application support', 'magpie']),
  Object.freeze(['library', 'launchagents']),
  Object.freeze(['library', 'keychains']),
]);

/** 禁止通过同步恢复写入的新机准入配置、宿主配置与密钥文件名（小写）。 */
export const FORBIDDEN_ADMISSION_FILENAMES: ReadonlySet<string> = new Set<string>([
  '.mcp.json',
  'mcp_config.json',
  'registry.json',
  'exemptions.json',
  'project.yml',
  'settings.json',
  'hooks.json',
  'config.toml',
  'library.json',
  '.env',
  '.npmrc',
  '.netrc',
  'id_rsa',
  'id_ed25519',
]);

const FORBIDDEN_ADMISSION_FILE_PREFIXES: readonly string[] = Object.freeze([
  '.env.',
  'com.proxy-rs.serena',
  'local.baton.',
]);

const FORBIDDEN_EXECUTABLE_EXTENSIONS = new Set<string>([
  '.sh',
  '.bash',
  '.zsh',
  '.command',
  '.app',
  '.dylib',
  '.so',
  '.dll',
  '.exe',
  '.bat',
  '.cmd',
  '.ps1',
  '.plist',
  '.key',
  '.pem',
  '.p12',
  '.pfx',
]);

export const BINDING_ERROR_CODES = [
  'invalid-destination-id',
  'invalid-root',
  'path-traversal',
  'absolute-path',
  'symlink-escape',
  'forbidden-destination',
  'admission-config-forbidden',
  'sync-overlap',
  'root-overlap',
  'target-missing',
  'target-identity-changed',
  'unsafe-storage-directory',
  'corrupted-binding-store',
] as const;

export type BindingErrorCode = (typeof BINDING_ERROR_CODES)[number];

export class BindingError extends Error {
  readonly code: BindingErrorCode;

  constructor(code: BindingErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'BindingError';
    this.code = code;
  }
}

export type SourceKey = `${KnowledgeSourceKind}:${string}`;

export interface DestinationIdentity {
  readonly canonicalRoot: string;
  readonly dirName: string;
  readonly deviceId: number;
  readonly inode: number;
  readonly identityMarker?: string;
  readonly gitMarkerDigest?: string;
}

export interface Binding {
  readonly schemaVersion: typeof BINDING_SCHEMA_VERSION;
  readonly id: string;
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly sourceKey: SourceKey;
  readonly root: string;
  readonly canonicalRoot: string;
  readonly displayName: string;
  readonly confirmed: boolean;
  readonly autoRestore: boolean;
  readonly targetIdentity: DestinationIdentity;
  readonly boundAt: string;
  readonly updatedAt: string;
}

export interface BindDestinationOptions {
  readonly source?: KnowledgeSourceKind;
  readonly displayName?: string;
  readonly confirmed?: boolean;
  readonly autoRestore?: boolean;
  readonly identityMarker?: string;
  readonly existingSync?: ExistingSyncProvider | null;
  readonly existingSyncRoots?: readonly string[];
  readonly existingBindings?: readonly Binding[];
  readonly now?: string;
}

export interface BindingVerificationResult {
  readonly ok: boolean;
  readonly reason:
    | 'verified'
    | 'target-missing'
    | 'target-identity-changed'
    | 'sync-overlap'
    | 'unsafe-destination';
  readonly binding: Binding;
  readonly currentIdentity?: DestinationIdentity;
  readonly errorCode?: BindingErrorCode;
}

export interface DestinationCandidate {
  readonly root: string;
  readonly name: string;
  readonly source: KnowledgeSourceKind;
  readonly gitRemote?: string;
  readonly vaultName?: string;
}

export type BindingResolutionStatus =
  | 'bound'
  | 'unbound'
  | 'ambiguous'
  | 'unconfirmed'
  | 'identity-changed'
  | 'unsafe-destination'
  | 'sync-overlap';

export type BindingResolutionReason =
  | 'verified'
  | 'unbound-destination'
  | 'ambiguous-multiple-checkouts'
  | 'same-name-vault-not-guessed'
  | 'binding-not-confirmed'
  | 'target-missing'
  | 'target-identity-changed'
  | 'sync-overlap'
  | 'unsafe-destination';

export interface BindingResolutionResult {
  readonly status: BindingResolutionStatus;
  readonly reason: BindingResolutionReason;
  readonly sourceKey: SourceKey;
  readonly binding?: Binding;
  readonly candidates?: readonly DestinationCandidate[];
}

export interface BindingStore {
  list(): Promise<readonly Binding[]>;
  get(sourceKey: SourceKey): Promise<Binding | null>;
  save(binding: Binding): Promise<Binding>;
  remove(sourceKey: SourceKey): Promise<boolean>;
  resolveForSource(
    source: KnowledgeSourceKind,
    logicalId: string,
    candidates?: readonly DestinationCandidate[],
    options?: { readonly existingSyncRoots?: readonly string[] },
  ): Promise<BindingResolutionResult>;
}

const KNOWN_SOURCE_SET = new Set<string>(KNOWLEDGE_SOURCES);
const STORE_LOCKS = new Map<string, Promise<void>>();

function isErrnoCode(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === code;
}

function isKnowledgeSourceKind(value: unknown): value is KnowledgeSourceKind {
  return typeof value === 'string' && KNOWN_SOURCE_SET.has(value);
}

function isForbiddenPrototypeKey(value: string): boolean {
  return FORBIDDEN_PROTOTYPE_KEYS.has(value);
}

function hasForbiddenMultiSegment(segmentsLower: readonly string[]): boolean {
  for (const pattern of FORBIDDEN_MULTI_SEGMENTS) {
    for (let i = 0; i <= segmentsLower.length - pattern.length; i++) {
      let matched = true;
      for (let j = 0; j < pattern.length; j++) {
        if (segmentsLower[i + j] !== pattern[j]) {
          matched = false;
          break;
        }
      }
      if (matched) return true;
    }
  }
  return false;
}

function checkForbiddenDestinationPath(absPath: string): 'admission' | 'forbidden' | null {
  const segmentsLower = absPath
    .split('/')
    .filter(Boolean)
    .map(s => s.toLowerCase());

  if (hasForbiddenMultiSegment(segmentsLower)) {
    return 'admission';
  }
  for (const seg of segmentsLower) {
    if (FORBIDDEN_ADMISSION_SEGMENTS.has(seg)) {
      return 'admission';
    }
  }
  if (findForbiddenAncestorKind(absPath) !== null) {
    return 'forbidden';
  }
  return null;
}

function readGitMarkerDigestSync(canonicalRoot: string): string | undefined {
  const dotGitPath = join(canonicalRoot, '.git');
  if (!existsSync(dotGitPath)) {
    return undefined;
  }
  try {
    const info = lstatSync(dotGitPath);
    if (info.isSymbolicLink()) {
      return undefined;
    }
    if (info.isFile()) {
      // linked worktree 的 .git 文件包含 gitdir 指针，只读计算摘要以识别检出身份
      const content = readFileSync(dotGitPath, 'utf8').slice(0, 1024);
      return `sha256:${createHash('sha256').update(`file:${info.dev}:${info.ino}:${content}`).digest('hex')}`;
    }
    if (info.isDirectory()) {
      return `sha256:${createHash('sha256').update(`dir:${info.dev}:${info.ino}`).digest('hex')}`;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** 校验并解析逻辑目标 ID，支持 `<source>:<logicalId>` 与纯 `<logicalId>` 两种形式。 */
export function parseDestinationId(
  id: string,
  explicitSource?: KnowledgeSourceKind,
): {
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly sourceKey: SourceKey;
} {
  if (typeof id !== 'string' || id.length === 0 || CONTROL_CHAR_PATTERN.test(id)) {
    throw new BindingError('invalid-destination-id');
  }
  if (explicitSource !== undefined && !isKnowledgeSourceKind(explicitSource)) {
    throw new BindingError('invalid-destination-id');
  }

  let source: KnowledgeSourceKind;
  let logicalId: string;
  const colonIdx = id.indexOf(':');
  if (colonIdx !== -1) {
    const rawSource = id.slice(0, colonIdx);
    const rawLogical = id.slice(colonIdx + 1);
    if (!isKnowledgeSourceKind(rawSource) || rawLogical.includes(':')) {
      throw new BindingError('invalid-destination-id');
    }
    if (explicitSource !== undefined && explicitSource !== rawSource) {
      throw new BindingError('invalid-destination-id');
    }
    source = rawSource;
    logicalId = rawLogical;
  } else {
    source = explicitSource ?? 'obsidian';
    logicalId = id;
  }

  if (!isValidLogicalId(logicalId) || isForbiddenPrototypeKey(logicalId)) {
    throw new BindingError('invalid-destination-id');
  }

  return Object.freeze({
    source,
    logicalId,
    sourceKey: `${source}:${logicalId}` as SourceKey,
  });
}

/** 严格校验同步恢复条目的相对路径：阻断绝对路径、路径穿越、越界段与新机准入配置文件。 */
export function assertSafeRestoreRelativePath(relativePath: string): string {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new BindingError('path-traversal');
  }
  if (CONTROL_CHAR_PATTERN.test(relativePath)) {
    throw new BindingError('path-traversal');
  }
  if (
    relativePath.startsWith('/') ||
    relativePath.startsWith('\\') ||
    WINDOWS_DRIVE_PATTERN.test(relativePath)
  ) {
    throw new BindingError('absolute-path');
  }
  if (relativePath.includes('\\')) {
    throw new BindingError('path-traversal');
  }

  const segments = relativePath.split('/');
  const lowerSegments: string[] = [];
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new BindingError('path-traversal');
    }
    const lower = segment.toLowerCase();
    lowerSegments.push(lower);
    if (FORBIDDEN_ADMISSION_SEGMENTS.has(lower)) {
      throw new BindingError('admission-config-forbidden');
    }
  }
  if (hasForbiddenMultiSegment(lowerSegments)) {
    throw new BindingError('admission-config-forbidden');
  }

  const fileNameLower = lowerSegments[lowerSegments.length - 1]!;
  if (FORBIDDEN_ADMISSION_FILENAMES.has(fileNameLower)) {
    throw new BindingError('admission-config-forbidden');
  }
  for (const prefix of FORBIDDEN_ADMISSION_FILE_PREFIXES) {
    if (fileNameLower.startsWith(prefix)) {
      throw new BindingError('admission-config-forbidden');
    }
  }
  const ext = extname(fileNameLower);
  if (FORBIDDEN_EXECUTABLE_EXTENSIONS.has(ext)) {
    throw new BindingError('admission-config-forbidden');
  }

  return relativePath;
}

/**
 * 自顶向下逐级核查目录链路：
 * - 拒绝非绝对路径、反斜杠、`.`/`..` 分段、控制字符；
 * - 除 macOS 标准系统根软链（/var, /tmp, /etc）外拒绝一切软链；
 * - 拒绝新机准入配置目录、宿主私密目录及现有同步重叠目录；
 * - 采集目录规范根与物理身份（dev/ino/可选标记）。
 */
export function assertSafeDestinationRoot(
  root: string,
  options?: {
    readonly existingSync?: ExistingSyncProvider | null;
    readonly existingSyncRoots?: readonly string[];
    readonly identityMarker?: string;
  },
): DestinationIdentity {
  if (typeof root !== 'string' || root.length === 0 || CONTROL_CHAR_PATTERN.test(root)) {
    throw new BindingError('invalid-root');
  }
  if (root.includes('\\')) {
    throw new BindingError('path-traversal');
  }
  if (!isAbsolute(root)) {
    throw new BindingError('invalid-root');
  }
  if (root.split('/').some(seg => seg === '.' || seg === '..')) {
    throw new BindingError('path-traversal');
  }

  const normalized = resolve(root);
  const rawForbidden = checkForbiddenDestinationPath(normalized);
  if (rawForbidden === 'admission') {
    throw new BindingError('admission-config-forbidden');
  }
  if (rawForbidden === 'forbidden') {
    throw new BindingError('forbidden-destination');
  }

  // 自顶向下逐级检查所有祖先分量，禁止非系统软链
  const parts = normalized.split('/').filter(Boolean);
  let current = '/';
  for (const part of parts) {
    current = current === '/' ? `/${part}` : `${current}/${part}`;
    let segInfo;
    try {
      segInfo = lstatSync(current);
    } catch (err) {
      if (isErrnoCode(err, 'ENOENT')) {
        throw new BindingError('target-missing');
      }
      throw new BindingError('invalid-root');
    }
    if (segInfo.isSymbolicLink()) {
      const expectedSystemTarget = MACOS_SYSTEM_ROOT_SYMLINKS[current];
      if (!expectedSystemTarget) {
        throw new BindingError('symlink-escape');
      }
      const linkTarget = readlinkSync(current);
      if (linkTarget !== expectedSystemTarget && linkTarget !== `/${expectedSystemTarget}`) {
        throw new BindingError('symlink-escape');
      }
    }
  }

  let targetStat;
  try {
    targetStat = lstatSync(normalized);
  } catch (err) {
    if (isErrnoCode(err, 'ENOENT')) {
      throw new BindingError('target-missing');
    }
    throw new BindingError('invalid-root');
  }
  if (targetStat.isSymbolicLink()) {
    throw new BindingError('symlink-escape');
  }
  if (!targetStat.isDirectory()) {
    throw new BindingError('invalid-root');
  }

  const canonicalRoot = realpathSync(normalized);
  const realForbidden = checkForbiddenDestinationPath(canonicalRoot);
  if (realForbidden === 'admission') {
    throw new BindingError('admission-config-forbidden');
  }
  if (realForbidden === 'forbidden') {
    throw new BindingError('forbidden-destination');
  }

  const syncOverlap = detectExistingSyncOverlapSync(
    canonicalRoot,
    options?.existingSync,
    options?.existingSyncRoots,
  );
  if (syncOverlap !== null) {
    throw new BindingError('sync-overlap');
  }

  if (
    options?.identityMarker !== undefined &&
    (typeof options.identityMarker !== 'string' ||
      options.identityMarker.length === 0 ||
      CONTROL_CHAR_PATTERN.test(options.identityMarker))
  ) {
    throw new BindingError('invalid-destination-id');
  }

  const gitMarkerDigest = readGitMarkerDigestSync(canonicalRoot);
  return Object.freeze({
    canonicalRoot,
    dirName: basename(canonicalRoot),
    deviceId: targetStat.dev,
    inode: targetStat.ino,
    ...(options?.identityMarker !== undefined ? { identityMarker: options.identityMarker } : {}),
    ...(gitMarkerDigest !== undefined ? { gitMarkerDigest } : {}),
  });
}

/**
 * 显式将逻辑来源绑定到本机物理目录。
 * 兼容双参签名 `bindDestination(id, root)`，并支持显式确认与重叠防冲突检查。
 */
export function bindDestination(
  id: string,
  root: string,
  options?: BindDestinationOptions,
): Binding {
  const parsed = parseDestinationId(id, options?.source);
  const identity = assertSafeDestinationRoot(root, {
    existingSync: options?.existingSync,
    existingSyncRoots: options?.existingSyncRoots,
    identityMarker: options?.identityMarker,
  });

  if (options?.existingBindings) {
    for (const existing of options.existingBindings) {
      if (existing.sourceKey === parsed.sourceKey) continue;
      if (pathsOverlapSync(existing.canonicalRoot, identity.canonicalRoot)) {
        throw new BindingError('root-overlap');
      }
    }
  }

  const displayName = options?.displayName?.trim() || identity.dirName || parsed.logicalId;
  if (CONTROL_CHAR_PATTERN.test(displayName)) {
    throw new BindingError('invalid-destination-id');
  }

  const timestamp = options?.now ?? new Date().toISOString();
  const confirmed = options?.confirmed ?? true;
  const autoRestore = options?.autoRestore ?? confirmed;

  return Object.freeze({
    schemaVersion: BINDING_SCHEMA_VERSION,
    id: parsed.sourceKey,
    source: parsed.source,
    logicalId: parsed.logicalId,
    sourceKey: parsed.sourceKey,
    root: identity.canonicalRoot,
    canonicalRoot: identity.canonicalRoot,
    displayName,
    confirmed,
    autoRestore,
    targetIdentity: identity,
    boundAt: timestamp,
    updatedAt: timestamp,
  });
}

/** 核验已绑定目标目录是否仍然存在、安全且物理身份未发生变化（防改名、改根或同路径替换）。 */
export function verifyBindingIdentity(
  binding: Binding,
  options?: {
    readonly existingSyncRoots?: readonly string[];
    readonly expectedIdentityMarker?: string;
  },
): BindingVerificationResult {
  try {
    const current = assertSafeDestinationRoot(binding.canonicalRoot, {
      existingSyncRoots: options?.existingSyncRoots,
    });

    if (
      current.canonicalRoot !== binding.targetIdentity.canonicalRoot ||
      current.deviceId !== binding.targetIdentity.deviceId ||
      current.inode !== binding.targetIdentity.inode
    ) {
      return Object.freeze({
        ok: false,
        reason: 'target-identity-changed' as const,
        binding,
        currentIdentity: current,
        errorCode: 'target-identity-changed' as const,
      });
    }

    if (
      binding.targetIdentity.identityMarker !== undefined &&
      options?.expectedIdentityMarker !== undefined &&
      binding.targetIdentity.identityMarker !== options.expectedIdentityMarker
    ) {
      return Object.freeze({
        ok: false,
        reason: 'target-identity-changed' as const,
        binding,
        currentIdentity: current,
        errorCode: 'target-identity-changed' as const,
      });
    }

    if (
      binding.targetIdentity.gitMarkerDigest !== undefined &&
      current.gitMarkerDigest !== binding.targetIdentity.gitMarkerDigest
    ) {
      return Object.freeze({
        ok: false,
        reason: 'target-identity-changed' as const,
        binding,
        currentIdentity: current,
        errorCode: 'target-identity-changed' as const,
      });
    }

    return Object.freeze({
      ok: true,
      reason: 'verified' as const,
      binding,
      currentIdentity: current,
    });
  } catch (err) {
    if (err instanceof BindingError) {
      if (err.code === 'target-missing') {
        return Object.freeze({
          ok: false,
          reason: 'target-missing' as const,
          binding,
          errorCode: err.code,
        });
      }
      if (err.code === 'sync-overlap') {
        return Object.freeze({
          ok: false,
          reason: 'sync-overlap' as const,
          binding,
          errorCode: err.code,
        });
      }
      return Object.freeze({
        ok: false,
        reason: 'unsafe-destination' as const,
        binding,
        errorCode: err.code,
      });
    }
    return Object.freeze({
      ok: false,
      reason: 'unsafe-destination' as const,
      binding,
      errorCode: 'invalid-root' as const,
    });
  }
}

/**
 * 解析逻辑来源在本机的已确认绑定。
 * 红线：绝不凭同名目录、同名 Vault 或同一远端仓库的多个检出自动猜测绑定；
 * 未绑定或存在多候选时一律返回 `unbound` / `ambiguous`，交由上层只暂存并等待用户确认。
 */
export function resolveDestinationBinding(
  source: KnowledgeSourceKind,
  logicalId: string,
  bindings: readonly Binding[],
  candidates?: readonly DestinationCandidate[],
  options?: { readonly existingSyncRoots?: readonly string[] },
): BindingResolutionResult {
  const parsed = parseDestinationId(logicalId, source);
  const exact = bindings.find(b => b.sourceKey === parsed.sourceKey);

  if (!exact) {
    const relevantCandidates = candidates ? [...candidates] : [];
    if (relevantCandidates.length > 1) {
      if (source === 'obsidian') {
        return Object.freeze({
          status: 'ambiguous' as const,
          reason: 'same-name-vault-not-guessed' as const,
          sourceKey: parsed.sourceKey,
          candidates: Object.freeze(relevantCandidates),
        });
      }
      return Object.freeze({
        status: 'ambiguous' as const,
        reason: 'ambiguous-multiple-checkouts' as const,
        sourceKey: parsed.sourceKey,
        candidates: Object.freeze(relevantCandidates),
      });
    }
    return Object.freeze({
      status: 'unbound' as const,
      reason: 'unbound-destination' as const,
      sourceKey: parsed.sourceKey,
      ...(relevantCandidates.length > 0 ? { candidates: Object.freeze(relevantCandidates) } : {}),
    });
  }

  if (!exact.confirmed) {
    return Object.freeze({
      status: 'unconfirmed' as const,
      reason: 'binding-not-confirmed' as const,
      sourceKey: parsed.sourceKey,
      binding: exact,
    });
  }

  const verified = verifyBindingIdentity(exact, {
    existingSyncRoots: options?.existingSyncRoots,
  });
  if (!verified.ok) {
    if (verified.reason === 'target-missing' || verified.reason === 'target-identity-changed') {
      return Object.freeze({
        status: 'identity-changed' as const,
        reason: verified.reason,
        sourceKey: parsed.sourceKey,
        binding: exact,
      });
    }
    if (verified.reason === 'sync-overlap') {
      return Object.freeze({
        status: 'sync-overlap' as const,
        reason: 'sync-overlap' as const,
        sourceKey: parsed.sourceKey,
        binding: exact,
      });
    }
    return Object.freeze({
      status: 'unsafe-destination' as const,
      reason: 'unsafe-destination' as const,
      sourceKey: parsed.sourceKey,
      binding: exact,
    });
  }

  return Object.freeze({
    status: 'bound' as const,
    reason: 'verified' as const,
    sourceKey: parsed.sourceKey,
    binding: exact,
  });
}

async function assertPrivateStateDir(stateDir: string): Promise<string> {
  if (typeof stateDir !== 'string' || !isAbsolute(stateDir) || CONTROL_CHAR_PATTERN.test(stateDir)) {
    throw new BindingError('unsafe-storage-directory');
  }
  const normalized = resolve(stateDir);
  if (!existsSync(normalized)) {
    await mkdir(normalized, { recursive: true, mode: PRIVATE_DIR_MODE });
  }
  const parts = normalized.split('/').filter(Boolean);
  let current = '/';
  for (const part of parts) {
    current = current === '/' ? `/${part}` : `${current}/${part}`;
    const segInfo = lstatSync(current);
    if (segInfo.isSymbolicLink()) {
      const expected = MACOS_SYSTEM_ROOT_SYMLINKS[current];
      if (!expected) {
        throw new BindingError('unsafe-storage-directory');
      }
      const target = readlinkSync(current);
      if (target !== expected && target !== `/${expected}`) {
        throw new BindingError('unsafe-storage-directory');
      }
    }
  }
  try {
    await checkPrivateDirectory(normalized);
  } catch {
    throw new BindingError('unsafe-storage-directory');
  }
  return realpathSync(normalized);
}

async function withStoreLock<T>(realDir: string, fn: () => Promise<T>): Promise<T> {
  const prev = STORE_LOCKS.get(realDir) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolvePromise => {
    release = resolvePromise;
  });
  const chained = prev.then(() => current);
  STORE_LOCKS.set(realDir, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (STORE_LOCKS.get(realDir) === chained) {
      STORE_LOCKS.delete(realDir);
    }
  }
}

function parsePersistedBindings(rawText: string): readonly Binding[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new BindingError('corrupted-binding-store');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new BindingError('corrupted-binding-store');
  }
  const record = parsed as Record<string, unknown>;
  if (record.schemaVersion !== BINDING_SCHEMA_VERSION || !Array.isArray(record.bindings)) {
    throw new BindingError('corrupted-binding-store');
  }

  const seenKeys = new Set<string>();
  const result: Binding[] = [];
  for (const item of record.bindings) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new BindingError('corrupted-binding-store');
    }
    const b = item as Record<string, unknown>;
    if (
      b.schemaVersion !== BINDING_SCHEMA_VERSION ||
      typeof b.source !== 'string' ||
      !isKnowledgeSourceKind(b.source) ||
      typeof b.logicalId !== 'string' ||
      !isValidLogicalId(b.logicalId) ||
      isForbiddenPrototypeKey(b.logicalId) ||
      typeof b.canonicalRoot !== 'string' ||
      typeof b.displayName !== 'string' ||
      typeof b.confirmed !== 'boolean' ||
      typeof b.autoRestore !== 'boolean' ||
      typeof b.boundAt !== 'string' ||
      typeof b.updatedAt !== 'string'
    ) {
      throw new BindingError('corrupted-binding-store');
    }
    const idObj = b.targetIdentity as Record<string, unknown> | undefined;
    if (
      !idObj ||
      typeof idObj !== 'object' ||
      typeof idObj.canonicalRoot !== 'string' ||
      typeof idObj.dirName !== 'string' ||
      typeof idObj.deviceId !== 'number' ||
      typeof idObj.inode !== 'number'
    ) {
      throw new BindingError('corrupted-binding-store');
    }
    const sourceKey = `${b.source}:${b.logicalId}` as SourceKey;
    if (seenKeys.has(sourceKey)) {
      throw new BindingError('corrupted-binding-store');
    }
    seenKeys.add(sourceKey);
    result.push(
      Object.freeze({
        schemaVersion: BINDING_SCHEMA_VERSION,
        id: sourceKey,
        source: b.source,
        logicalId: b.logicalId,
        sourceKey,
        root: b.canonicalRoot,
        canonicalRoot: b.canonicalRoot,
        displayName: b.displayName,
        confirmed: b.confirmed,
        autoRestore: b.autoRestore,
        targetIdentity: Object.freeze({
          canonicalRoot: idObj.canonicalRoot,
          dirName: idObj.dirName,
          deviceId: idObj.deviceId,
          inode: idObj.inode,
          ...(typeof idObj.identityMarker === 'string' ? { identityMarker: idObj.identityMarker } : {}),
          ...(typeof idObj.gitMarkerDigest === 'string' ? { gitMarkerDigest: idObj.gitMarkerDigest } : {}),
        }),
        boundAt: b.boundAt,
        updatedAt: b.updatedAt,
      }),
    );
  }
  return Object.freeze(result.sort((a, b) => (a.sourceKey < b.sourceKey ? -1 : a.sourceKey > b.sourceKey ? 1 : 0)));
}

/** 创建仅作用于隔离私有目录的原子绑定存储，绝不读写任何本机宿主或新机准入配置。 */
export function createBindingStore(stateDir: string): BindingStore {
  const readAllInternal = async (realDir: string): Promise<readonly Binding[]> => {
    const filePath = join(realDir, DEFAULT_BINDINGS_FILENAME);
    if (!existsSync(filePath)) {
      return Object.freeze([]);
    }
    const raw = await readPrivateFile(filePath);
    let text: string;
    try {
      text = UTF8_STRICT_DECODER.decode(raw);
    } catch {
      throw new BindingError('corrupted-binding-store');
    }
    return parsePersistedBindings(text);
  };

  const writeAllInternal = async (realDir: string, bindings: readonly Binding[]): Promise<void> => {
    const sorted = [...bindings].sort((a, b) =>
      a.sourceKey < b.sourceKey ? -1 : a.sourceKey > b.sourceKey ? 1 : 0,
    );
    const payload = JSON.stringify(
      {
        schemaVersion: BINDING_SCHEMA_VERSION,
        bindings: sorted,
      },
      null,
      2,
    );
    await writePrivateFileAtomic(join(realDir, DEFAULT_BINDINGS_FILENAME), `${payload}\n`);
  };

  return {
    async list(): Promise<readonly Binding[]> {
      const realDir = await assertPrivateStateDir(stateDir);
      return readAllInternal(realDir);
    },

    async get(sourceKey: SourceKey): Promise<Binding | null> {
      const parsed = parseDestinationId(sourceKey);
      const list = await this.list();
      return list.find(b => b.sourceKey === parsed.sourceKey) ?? null;
    },

    async save(binding: Binding): Promise<Binding> {
      const parsed = parseDestinationId(binding.sourceKey, binding.source);
      // 持久化前复核目标根合法性（防传入手工伪造对象）
      assertSafeDestinationRoot(binding.canonicalRoot);

      const realDir = await assertPrivateStateDir(stateDir);
      return withStoreLock(realDir, async () => {
        const current = await readAllInternal(realDir);
        for (const existing of current) {
          if (existing.sourceKey === parsed.sourceKey) continue;
          if (pathsOverlapSync(existing.canonicalRoot, binding.canonicalRoot)) {
            throw new BindingError('root-overlap');
          }
        }
        const nextList = current.filter(b => b.sourceKey !== parsed.sourceKey);
        nextList.push(binding);
        await writeAllInternal(realDir, nextList);
        return binding;
      });
    },

    async remove(sourceKey: SourceKey): Promise<boolean> {
      const parsed = parseDestinationId(sourceKey);
      const realDir = await assertPrivateStateDir(stateDir);
      return withStoreLock(realDir, async () => {
        const current = await readAllInternal(realDir);
        const nextList = current.filter(b => b.sourceKey !== parsed.sourceKey);
        if (nextList.length === current.length) {
          return false;
        }
        await writeAllInternal(realDir, nextList);
        return true;
      });
    },

    async resolveForSource(
      source: KnowledgeSourceKind,
      logicalId: string,
      candidates?: readonly DestinationCandidate[],
      options?: { readonly existingSyncRoots?: readonly string[] },
    ): Promise<BindingResolutionResult> {
      const list = await this.list();
      return resolveDestinationBinding(source, logicalId, list, candidates, options);
    },
  };
}
