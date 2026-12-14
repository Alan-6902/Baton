import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import {
  KNOWLEDGE_SCHEMA_VERSION,
  KNOWLEDGE_SOURCES,
  PORTABLE_ENTRY_KINDS,
  type KnowledgeSourceKind,
  type Manifest,
  type ManifestEntry,
  type PortableEntry,
  type PortableEntryKind,
  type PortableSet,
  type SourceSummary,
} from '../knowledge/sources.js';
import { isValidLogicalId } from '../knowledge/obsidian.js';
import {
  checkPrivateDirectory,
  readPrivateFile,
  writePrivateFileAtomic,
} from '../storage.js';
import {
  createSnapshotStore,
  openSnapshot,
  SnapshotError,
  type KeyRef,
  type OpenSnapshotOptions,
  type SealedSnapshot,
} from './snapshot.js';
import { parsePortableConfigBytes } from './portable.js';
import {
  GitHubStore,
  REAL_PUBLISH_VERIFIED_FLAG,
} from './github.js';
import { previewTransfer, type TransferPreview } from './transfer.js';
import {
  assertSafeRestoreRelativePath,
  BindingError,
  FORBIDDEN_ADMISSION_SEGMENTS,
  parseDestinationId,
  resolveDestinationBinding,
  verifyBindingIdentity,
  type Binding,
  type BindingStore,
  type DestinationCandidate,
  type SourceKey,
} from './bindings.js';

export const RESTORE_SCHEMA_VERSION = 1 as const;
export const RESTORE_STATE_FILENAME = 'restore-state.json';
export const CONFLICT_MARKER_INFIX = '.baton-conflict-';
export const REMOTE_DELETED_MARKER_INFIX = '.baton-remote-deleted-';

const PRIVATE_DIR_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const SHA256_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const SAFE_SNAP_TOKEN_PATTERN = /[^a-zA-Z0-9._-]/g;
const UTF8_STRICT_DECODER = new TextDecoder('utf-8', { fatal: true });

const MACOS_SYSTEM_ROOT_SYMLINKS: Readonly<Record<string, string>> = Object.freeze({
  '/var': 'private/var',
  '/tmp': 'private/tmp',
  '/etc': 'private/etc',
});

const KNOWN_SOURCE_SET = new Set<string>(KNOWLEDGE_SOURCES);
const KNOWN_ENTRY_KIND_SET = new Set<string>(PORTABLE_ENTRY_KINDS);

export const RESTORE_ERROR_CODES = [
  'invalid-manifest',
  'duplicate-manifest-entry',
  'path-traversal',
  'absolute-path',
  'admission-config-forbidden',
  'symlink-escape',
  'unsafe-storage-directory',
  'decryption-failed',
  'integrity-mismatch',
  'staged-source-missing',
  'write-failed',
  'corrupted-restore-state',
] as const;

export type RestoreErrorCode = (typeof RESTORE_ERROR_CODES)[number];

export class RestoreError extends Error {
  readonly code: RestoreErrorCode;

  constructor(code: RestoreErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'RestoreError';
    this.code = code;
  }
}

export const RESTORE_ACTION_KINDS = [
  'accept-remote',
  'keep-local',
  'keep-local-deletion',
  'conflict-both-modified',
  'conflict-remote-deleted',
  'conflict-local-deleted-remote-modified',
  'conflict-path-collision',
  'noop-in-sync',
] as const;

export type RestoreActionKind = (typeof RESTORE_ACTION_KINDS)[number];

export const RESTORE_CONFLICT_REASONS = [
  'both-modified',
  'remote-deleted',
  'local-deleted-remote-modified',
  'path-collision',
] as const;

export type RestoreConflictReason = (typeof RESTORE_CONFLICT_REASONS)[number];

export const SOURCE_RESTORE_STATUSES = [
  'applied',
  'applied-with-conflicts',
  'staged-awaiting-binding',
  'blocked-identity-changed',
  'blocked-sync-overlap',
  'blocked-unsafe-destination',
  'failed',
] as const;

export type SourceRestoreStatus = (typeof SOURCE_RESTORE_STATUSES)[number];

export interface RestorePlanItem {
  readonly entryKey: string;
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly sourceKey: SourceKey;
  readonly relativePath: string;
  readonly action: RestoreActionKind;
  readonly baseDigest: string | null;
  readonly localDigest: string | null;
  readonly remoteDigest: string | null;
  readonly conflictReason?: RestoreConflictReason;
  readonly collidingLocalPaths?: readonly string[];
  readonly localModified?: boolean;
}

export interface RestoreConflictItem {
  readonly entryKey: string;
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly sourceKey: SourceKey;
  readonly relativePath: string;
  readonly reason: RestoreConflictReason;
  readonly baseDigest: string | null;
  readonly localDigest: string | null;
  readonly remoteDigest: string | null;
  readonly collidingLocalPaths?: readonly string[];
  readonly localModified?: boolean;
}

export interface SourceRestorePlan {
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly sourceKey: SourceKey;
  readonly actions: readonly RestorePlanItem[];
  readonly conflicts: readonly RestoreConflictItem[];
  readonly counts: {
    readonly acceptRemote: number;
    readonly keepLocal: number;
    readonly keepLocalDeletion: number;
    readonly conflicts: number;
    readonly noop: number;
  };
}

export interface RestorePlan {
  readonly schemaVersion: typeof RESTORE_SCHEMA_VERSION;
  readonly actions: readonly RestorePlanItem[];
  readonly conflicts: readonly RestoreConflictItem[];
  readonly sourcePlans: readonly SourceRestorePlan[];
  readonly hasConflicts: boolean;
  readonly counts: {
    readonly acceptRemote: number;
    readonly keepLocal: number;
    readonly keepLocalDeletion: number;
    readonly conflicts: number;
    readonly noop: number;
  };
}

export interface ConflictArtifact {
  readonly sourceKey: SourceKey;
  readonly relativePath: string;
  readonly reason: RestoreConflictReason;
  readonly snapshotId: string;
  readonly localPreserved: true;
  readonly artifactPath: string | null;
  readonly baseDigest: string | null;
  readonly localDigest: string | null;
  readonly remoteDigest: string | null;
}

export interface SourceRestoreResult {
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly sourceKey: SourceKey;
  readonly status: SourceRestoreStatus;
  readonly snapshotId: string;
  readonly destinationRoot: string | null;
  readonly appliedCount: number;
  readonly keptLocalCount: number;
  readonly conflicts: readonly ConflictArtifact[];
  readonly baselineAdvanced: boolean;
  readonly errorCode?: RestoreErrorCode | string;
  readonly resolutionReason?: string;
}

export interface RestoreExecutionResult {
  readonly snapshotId: string;
  readonly sources: readonly SourceRestoreResult[];
  readonly conflicts: readonly ConflictArtifact[];
  readonly retryableSourceKeys: readonly SourceKey[];
}

export interface StagedSourceRecord {
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly sourceKey: SourceKey;
  readonly snapshotId: string;
  readonly entryCount: number;
  readonly totalBytes: number;
  readonly stagedAt: string;
}

export interface StagedSnapshotState {
  readonly snapshotId: string;
  readonly remoteHeadOid: string | null;
  readonly stagedSources: readonly StagedSourceRecord[];
  readonly blockedSources: PortableSet['blockedSources'];
}

export interface RestoreStateRecord {
  readonly schemaVersion: typeof RESTORE_SCHEMA_VERSION;
  readonly activeSnapshotId: string | null;
  readonly activeRemoteHeadOid: string | null;
  readonly previousSnapshotId: string | null;
  readonly stagedSources: readonly StagedSourceRecord[];
  readonly baselines: Readonly<Record<string, Manifest>>;
  readonly lastAppliedSnapshotIds: Readonly<Record<string, string>>;
  readonly unresolvedConflicts: readonly ConflictArtifact[];
}

export interface RestoreFaultInjector {
  beforeWrite?(sourceKey: SourceKey, relativePath: string): void | Promise<void>;
}

export type PrivateLocalDiffKind =
  | 'local-added'
  | 'local-modified'
  | 'local-deleted'
  | 'unresolved-conflict';

export interface PrivateLocalDiffItem {
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly sourceKey: SourceKey;
  readonly relativePath: string;
  readonly kind: PrivateLocalDiffKind;
  readonly autoPublish: false;
  readonly baseDigest: string | null;
  readonly localDigest: string | null;
}

export interface SwitchToPublisherPreview {
  readonly transferPreview: TransferPreview;
  readonly privateLocalDiffs: readonly PrivateLocalDiffItem[];
  readonly willAutoPublishLocalDiffs: false;
  readonly requiresExplicitPreviewConfirmation: true;
  readonly realPublishVerified: false;
}

export interface ApplyRestoreOptions {
  readonly bindingStore?: BindingStore;
  readonly bindings?: readonly Binding[];
  readonly candidatesBySource?: ReadonlyMap<string, readonly DestinationCandidate[]>;
  readonly onlySourceKeys?: readonly SourceKey[];
  readonly existingSyncRoots?: readonly string[];
  readonly faultInjector?: RestoreFaultInjector;
}

export interface RestoreStore {
  stageVerifiedSnapshot(
    sealed: SealedSnapshot,
    key: KeyRef,
    options?: {
      readonly remoteHeadOid?: string | null;
      readonly openOptions?: OpenSnapshotOptions;
    },
  ): Promise<StagedSnapshotState>;
  readState(): Promise<RestoreStateRecord>;
  readBaseline(sourceKey: SourceKey): Promise<Manifest>;
  applyStagedRestore(options: ApplyRestoreOptions): Promise<RestoreExecutionResult>;
  retrySource(
    sourceKey: SourceKey,
    options: Omit<ApplyRestoreOptions, 'onlySourceKeys'>,
  ): Promise<SourceRestoreResult>;
  previewSwitchToPublisher(options: {
    readonly store: GitHubStore;
    readonly targetDeviceId: string;
    readonly bindings: readonly Binding[];
    readonly existingSyncRoots?: readonly string[];
  }): Promise<SwitchToPublisherPreview>;
}

const RESTORE_STORE_LOCKS = new Map<string, Promise<void>>();

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function sha256Digest(data: Uint8Array | string): string {
  return `sha256:${sha256Hex(data)}`;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter(k => obj[k] !== undefined)
    .sort(cmp);
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

function foldedKey(relativePath: string): string {
  return relativePath.normalize('NFC').toLowerCase();
}

function isErrnoCode(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === code;
}

function isBatonArtifactFileName(fileName: string): boolean {
  return (
    fileName.includes(CONFLICT_MARKER_INFIX) ||
    fileName.includes(REMOTE_DELETED_MARKER_INFIX)
  );
}

/** 构造空 Manifest（用于首次新设备接收基线或空来源）。 */
export function emptyManifest(): Manifest {
  return Object.freeze({
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    entries: Object.freeze([]),
    sourceSummaries: Object.freeze([]),
    deduplicatedCount: 0,
    excluded: Object.freeze([]),
    oversizedAttachments: Object.freeze([]),
    conflicts: Object.freeze([]),
    blockedSources: Object.freeze([]),
  });
}

function buildManifestFromEntries(entries: readonly ManifestEntry[]): Manifest {
  const sorted = [...entries].sort((a, b) => cmp(a.id, b.id));
  const summaryMap = new Map<
    SourceKey,
    { source: KnowledgeSourceKind; logicalId: string; entryCount: number; totalBytes: number }
  >();
  for (const entry of sorted) {
    const sk = `${entry.source}:${entry.logicalId}` as SourceKey;
    const prev = summaryMap.get(sk);
    if (prev) {
      prev.entryCount += 1;
      prev.totalBytes += entry.sizeBytes;
    } else {
      summaryMap.set(sk, {
        source: entry.source,
        logicalId: entry.logicalId,
        entryCount: 1,
        totalBytes: entry.sizeBytes,
      });
    }
  }
  const summaries: SourceSummary[] = [...summaryMap.entries()]
    .sort(([a], [b]) => cmp(a, b))
    .map(([, val]) =>
      Object.freeze({
        source: val.source,
        logicalId: val.logicalId,
        entryCount: val.entryCount,
        totalBytes: val.totalBytes,
      }),
    );

  return Object.freeze({
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    entries: Object.freeze(sorted.map(e => Object.freeze({ ...e }))),
    sourceSummaries: Object.freeze(summaries),
    deduplicatedCount: 0,
    excluded: Object.freeze([]),
    oversizedAttachments: Object.freeze([]),
    conflicts: Object.freeze([]),
    blockedSources: Object.freeze([]),
  });
}

function validateAndIndexManifest(manifest: Manifest): Map<SourceKey, Map<string, ManifestEntry>> {
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) {
    throw new RestoreError('invalid-manifest');
  }
  if (manifest.schemaVersion !== KNOWLEDGE_SCHEMA_VERSION || !Array.isArray(manifest.entries)) {
    throw new RestoreError('invalid-manifest');
  }

  const bySource = new Map<SourceKey, Map<string, ManifestEntry>>();
  for (const entry of manifest.entries) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new RestoreError('invalid-manifest');
    }
    if (typeof entry.source !== 'string' || !KNOWN_SOURCE_SET.has(entry.source)) {
      throw new RestoreError('invalid-manifest');
    }
    if (typeof entry.logicalId !== 'string' || !isValidLogicalId(entry.logicalId)) {
      throw new RestoreError('invalid-manifest');
    }
    if (typeof entry.kind !== 'string' || !KNOWN_ENTRY_KIND_SET.has(entry.kind)) {
      throw new RestoreError('invalid-manifest');
    }
    if (
      typeof entry.digest !== 'string' ||
      !SHA256_DIGEST_PATTERN.test(entry.digest) ||
      typeof entry.sizeBytes !== 'number' ||
      !Number.isSafeInteger(entry.sizeBytes) ||
      entry.sizeBytes < 0
    ) {
      throw new RestoreError('invalid-manifest');
    }

    // 路径安全防线：fail-closed 阻断任何路径穿越、绝对路径或准入配置路径
    try {
      assertSafeRestoreRelativePath(entry.relativePath);
    } catch (err) {
      if (err instanceof BindingError) {
        if (err.code === 'absolute-path') {
          throw new RestoreError('absolute-path', entry.relativePath);
        }
        if (err.code === 'admission-config-forbidden') {
          throw new RestoreError('admission-config-forbidden', entry.relativePath);
        }
        throw new RestoreError('path-traversal', entry.relativePath);
      }
      throw new RestoreError('path-traversal');
    }

    const parsed = parseDestinationId(entry.logicalId, entry.source);
    let sourceBucket = bySource.get(parsed.sourceKey);
    if (!sourceBucket) {
      sourceBucket = new Map<string, ManifestEntry>();
      bySource.set(parsed.sourceKey, sourceBucket);
    }
    if (sourceBucket.has(entry.relativePath)) {
      throw new RestoreError('duplicate-manifest-entry', `${parsed.sourceKey}:${entry.relativePath}`);
    }
    sourceBucket.set(entry.relativePath, entry);
  }

  return bySource;
}

/**
 * 纯三方差异规划：比较上次接收基线 (base)、本机现状 (local) 与远端已认证快照 (remote)。
 * 红线：
 * - 未改直接接收 (`accept-remote`)；
 * - 本地新增与仅本地修改保留本地 (`keep-local`)；
 * - 双方同改、远端删除、本地删除后远端修改及跨平台大小写/Unicode 碰撞均不静默覆盖，也不静默删除本地文件；
 * - 任何路径穿越、绝对路径或准入配置路径立即 fail-closed 抛错阻断。
 */
export function planRestore(base: Manifest, local: Manifest, remote: Manifest): RestorePlan {
  const baseBySource = validateAndIndexManifest(base);
  const localBySource = validateAndIndexManifest(local);
  const remoteBySource = validateAndIndexManifest(remote);

  const allSourceKeys = new Set<SourceKey>([
    ...baseBySource.keys(),
    ...localBySource.keys(),
    ...remoteBySource.keys(),
  ]);

  const allActions: RestorePlanItem[] = [];
  const allConflicts: RestoreConflictItem[] = [];
  const sourcePlans: SourceRestorePlan[] = [];

  for (const sourceKey of [...allSourceKeys].sort(cmp)) {
    const parsed = parseDestinationId(sourceKey);
    const bMap = baseBySource.get(sourceKey) ?? new Map<string, ManifestEntry>();
    const lMap = localBySource.get(sourceKey) ?? new Map<string, ManifestEntry>();
    const rMap = remoteBySource.get(sourceKey) ?? new Map<string, ManifestEntry>();

    // 为当前来源建立本地及远端路径折叠索引（检测 macOS APFS 大小写及 NFC/NFD 碰撞）
    const localFoldedMap = new Map<string, string[]>();
    for (const localPath of lMap.keys()) {
      const fk = foldedKey(localPath);
      const bucket = localFoldedMap.get(fk) ?? [];
      bucket.push(localPath);
      localFoldedMap.set(fk, bucket);
    }
    const remoteFoldedMap = new Map<string, string[]>();
    for (const remotePath of rMap.keys()) {
      const fk = foldedKey(remotePath);
      const bucket = remoteFoldedMap.get(fk) ?? [];
      bucket.push(remotePath);
      remoteFoldedMap.set(fk, bucket);
    }

    const allPaths = new Set<string>([...bMap.keys(), ...lMap.keys(), ...rMap.keys()]);
    const srcActions: RestorePlanItem[] = [];
    const srcConflicts: RestoreConflictItem[] = [];
    let acceptRemote = 0;
    let keepLocal = 0;
    let keepLocalDeletion = 0;
    let conflicts = 0;
    let noop = 0;

    for (const relPath of [...allPaths].sort(cmp)) {
      const b = bMap.get(relPath);
      const l = lMap.get(relPath);
      const r = rMap.get(relPath);
      const entryKey = `${sourceKey}:${relPath}`;

      let action: RestoreActionKind;
      let conflictReason: RestoreConflictReason | undefined;
      let collidingLocalPaths: readonly string[] | undefined;
      let localModified: boolean | undefined;

      if (!b && !l && r) {
        // 远端新增：先检查是否与本机不同大小写/Unicode 形式或同批远端另一路径碰撞
        const fk = foldedKey(relPath);
        const existingFolded = (localFoldedMap.get(fk) ?? []).filter(p => p !== relPath).sort(cmp);
        const remotePeerFolded = (remoteFoldedMap.get(fk) ?? []).filter(p => p !== relPath).sort(cmp);
        const allCollisions = [...new Set([...existingFolded, ...remotePeerFolded])].sort(cmp);
        if (allCollisions.length > 0) {
          action = 'conflict-path-collision';
          conflictReason = 'path-collision';
          collidingLocalPaths = Object.freeze(allCollisions);
        } else {
          action = 'accept-remote';
        }
      } else if (!b && l && !r) {
        // 本地新增：保留本地
        action = 'keep-local';
      } else if (!b && l && r) {
        // 双方独立新增
        if (l.digest === r.digest) {
          action = 'noop-in-sync';
        } else {
          action = 'conflict-both-modified';
          conflictReason = 'both-modified';
          localModified = true;
        }
      } else if (b && l && r) {
        const lChanged = l.digest !== b.digest;
        const rChanged = r.digest !== b.digest;
        if (!lChanged && !rChanged) {
          action = 'noop-in-sync';
        } else if (!lChanged && rChanged) {
          action = 'accept-remote';
        } else if (lChanged && !rChanged) {
          action = 'keep-local';
        } else if (l.digest === r.digest) {
          action = 'noop-in-sync';
        } else {
          action = 'conflict-both-modified';
          conflictReason = 'both-modified';
          localModified = true;
        }
      } else if (b && l && !r) {
        // 远端删除：按规格 §3 G 一律保留本地文件并生成删除标记提示，绝不静默删除
        action = 'conflict-remote-deleted';
        conflictReason = 'remote-deleted';
        localModified = l.digest !== b.digest;
      } else if (b && !l && r) {
        // 本地已删除
        if (r.digest === b.digest) {
          action = 'keep-local-deletion';
        } else {
          // 本地删除但远端又改了：不静默覆盖，生成远端冲突副本提示
          action = 'conflict-local-deleted-remote-modified';
          conflictReason = 'local-deleted-remote-modified';
        }
      } else {
        // 双方均已删除
        action = 'noop-in-sync';
      }

      const item: RestorePlanItem = Object.freeze({
        entryKey,
        source: parsed.source,
        logicalId: parsed.logicalId,
        sourceKey,
        relativePath: relPath,
        action,
        baseDigest: b?.digest ?? null,
        localDigest: l?.digest ?? null,
        remoteDigest: r?.digest ?? null,
        ...(conflictReason !== undefined ? { conflictReason } : {}),
        ...(collidingLocalPaths !== undefined ? { collidingLocalPaths } : {}),
        ...(localModified !== undefined ? { localModified } : {}),
      });
      srcActions.push(item);
      allActions.push(item);

      if (conflictReason !== undefined) {
        conflicts += 1;
        const conflictItem: RestoreConflictItem = Object.freeze({
          entryKey,
          source: parsed.source,
          logicalId: parsed.logicalId,
          sourceKey,
          relativePath: relPath,
          reason: conflictReason,
          baseDigest: b?.digest ?? null,
          localDigest: l?.digest ?? null,
          remoteDigest: r?.digest ?? null,
          ...(collidingLocalPaths !== undefined ? { collidingLocalPaths } : {}),
          ...(localModified !== undefined ? { localModified } : {}),
        });
        srcConflicts.push(conflictItem);
        allConflicts.push(conflictItem);
      } else if (action === 'accept-remote') {
        acceptRemote += 1;
      } else if (action === 'keep-local') {
        keepLocal += 1;
      } else if (action === 'keep-local-deletion') {
        keepLocalDeletion += 1;
      } else {
        noop += 1;
      }
    }

    sourcePlans.push(
      Object.freeze({
        source: parsed.source,
        logicalId: parsed.logicalId,
        sourceKey,
        actions: Object.freeze(srcActions),
        conflicts: Object.freeze(srcConflicts),
        counts: Object.freeze({
          acceptRemote,
          keepLocal,
          keepLocalDeletion,
          conflicts,
          noop,
        }),
      }),
    );
  }

  const totalCounts = Object.freeze({
    acceptRemote: sourcePlans.reduce((s, p) => s + p.counts.acceptRemote, 0),
    keepLocal: sourcePlans.reduce((s, p) => s + p.counts.keepLocal, 0),
    keepLocalDeletion: sourcePlans.reduce((s, p) => s + p.counts.keepLocalDeletion, 0),
    conflicts: sourcePlans.reduce((s, p) => s + p.counts.conflicts, 0),
    noop: sourcePlans.reduce((s, p) => s + p.counts.noop, 0),
  });

  return Object.freeze({
    schemaVersion: RESTORE_SCHEMA_VERSION,
    actions: Object.freeze(allActions),
    conflicts: Object.freeze(allConflicts),
    sourcePlans: Object.freeze(sourcePlans),
    hasConflicts: allConflicts.length > 0,
    counts: totalCounts,
  });
}

function guessKindAndMediaType(
  source: KnowledgeSourceKind,
  relativePath: string,
): { readonly kind: PortableEntryKind; readonly mediaType: string } {
  if (source === 'portable-config') {
    return { kind: 'portable-config', mediaType: 'application/json' };
  }
  const ext = extname(relativePath).toLowerCase();
  if (ext === '.md' || ext === '.markdown') {
    return { kind: 'markdown', mediaType: 'text/markdown' };
  }
  if (ext === '.json') {
    return { kind: 'memory-record', mediaType: 'application/json' };
  }
  return { kind: 'attachment', mediaType: 'application/octet-stream' };
}

/**
 * 安全扫描已绑定目标目录，生成本机当前 Manifest：
 * - 绝不跟随任何软链（文件或目录软链均跳过）；
 * - 跳过所有禁止准入/机器目录与 Baton 自身生成的冲突/删除标记文件。
 */
export async function scanLocalDestinationManifest(
  source: KnowledgeSourceKind,
  logicalId: string,
  canonicalRoot: string,
): Promise<Manifest> {
  const entries: ManifestEntry[] = [];

  const walk = async (currentDir: string, relPrefix: string): Promise<void> => {
    const dirEntries = await readdir(currentDir, { withFileTypes: true });
    dirEntries.sort((a, b) => cmp(a.name, b.name));

    for (const dirent of dirEntries) {
      const name = dirent.name;
      const lower = name.toLowerCase();
      if (FORBIDDEN_ADMISSION_SEGMENTS.has(lower)) {
        continue;
      }
      if (isBatonArtifactFileName(name)) {
        continue;
      }
      const fullPath = join(currentDir, name);
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;

      let info;
      try {
        info = await lstat(fullPath);
      } catch {
        continue;
      }
      // 严禁跟随软链读取外部数据
      if (info.isSymbolicLink()) {
        continue;
      }
      if (info.isDirectory()) {
        await walk(fullPath, relPath);
        continue;
      }
      if (!info.isFile()) {
        continue;
      }
      try {
        assertSafeRestoreRelativePath(relPath);
      } catch {
        continue;
      }
      const buf = await readFile(fullPath);
      const { kind, mediaType } = guessKindAndMediaType(source, relPath);
      entries.push(
        Object.freeze({
          id: `${source}:${logicalId}:${relPath}`,
          source,
          logicalId,
          relativePath: relPath,
          kind,
          mediaType,
          sizeBytes: buf.byteLength,
          digest: sha256Digest(buf),
        }),
      );
    }
  };

  await walk(canonicalRoot, '');
  return buildManifestFromEntries(entries);
}

/** 在写入前逐级 lstat 检查目标根内路径链，发现任何软链或越出 canonicalRoot 立即阻断。 */
async function preflightCheckTargetPathWithinRoot(
  canonicalRoot: string,
  relativePath: string,
): Promise<void> {
  try {
    assertSafeRestoreRelativePath(relativePath);
  } catch (err) {
    if (err instanceof BindingError && err.code === 'admission-config-forbidden') {
      throw new RestoreError('admission-config-forbidden', relativePath);
    }
    if (err instanceof BindingError && err.code === 'absolute-path') {
      throw new RestoreError('absolute-path', relativePath);
    }
    throw new RestoreError('path-traversal', relativePath);
  }

  const segments = relativePath.split('/');
  let current = canonicalRoot;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    current = join(current, seg);
    const isLast = i === segments.length - 1;
    let info;
    try {
      info = await lstat(current);
    } catch (err) {
      if (isErrnoCode(err, 'ENOENT')) {
        // 尚不存在的后代路径段本身无软链
        break;
      }
      throw new RestoreError('write-failed', relativePath);
    }
    if (info.isSymbolicLink()) {
      throw new RestoreError('symlink-escape', relativePath);
    }
    if (!isLast && !info.isDirectory()) {
      throw new RestoreError('symlink-escape', relativePath);
    }
    if (isLast && !info.isFile()) {
      throw new RestoreError('symlink-escape', relativePath);
    }
    const real = await realpath(current);
    if (real !== canonicalRoot && !real.startsWith(`${canonicalRoot}${sep}`)) {
      throw new RestoreError('symlink-escape', relativePath);
    }
  }
}

/** 原子且安全地向 canonicalRoot 内写入目标文件：全程逐级无软链复核 + 原子重命名。 */
async function safeWriteWithinRoot(
  canonicalRoot: string,
  relativePath: string,
  bytes: Uint8Array,
  sourceKey: SourceKey,
  faultInjector?: RestoreFaultInjector,
): Promise<string> {
  await preflightCheckTargetPathWithinRoot(canonicalRoot, relativePath);

  const segments = relativePath.split('/');
  let currentDir = canonicalRoot;
  for (let i = 0; i < segments.length - 1; i++) {
    currentDir = join(currentDir, segments[i]!);
    let info;
    try {
      info = await lstat(currentDir);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new RestoreError('symlink-escape', relativePath);
      }
    } catch (err) {
      if (err instanceof RestoreError) throw err;
      if (isErrnoCode(err, 'ENOENT')) {
        await mkdir(currentDir, { mode: 0o755 });
        const created = await lstat(currentDir);
        if (created.isSymbolicLink() || !created.isDirectory()) {
          throw new RestoreError('symlink-escape', relativePath);
        }
      } else {
        throw new RestoreError('write-failed', relativePath);
      }
    }
    const realDir = await realpath(currentDir);
    if (realDir !== canonicalRoot && !realDir.startsWith(`${canonicalRoot}${sep}`)) {
      throw new RestoreError('symlink-escape', relativePath);
    }
  }

  const targetPath = join(currentDir, segments[segments.length - 1]!);
  try {
    const existing = await lstat(targetPath);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new RestoreError('symlink-escape', relativePath);
    }
  } catch (err) {
    if (err instanceof RestoreError) throw err;
    if (!isErrnoCode(err, 'ENOENT')) {
      throw new RestoreError('write-failed', relativePath);
    }
  }

  if (faultInjector?.beforeWrite) {
    try {
      await faultInjector.beforeWrite(sourceKey, relativePath);
    } catch {
      throw new RestoreError('write-failed', relativePath);
    }
  }

  const tempPath = join(currentDir, `.baton-tmp-${randomUUID()}`);
  const fh = await open(tempPath, 'wx', PRIVATE_FILE_MODE);
  try {
    await fh.writeFile(bytes);
    await fh.sync();
  } catch {
    await fh.close();
    await rm(tempPath, { force: true });
    throw new RestoreError('write-failed', relativePath);
  }
  await fh.close();

  try {
    await rename(tempPath, targetPath);
    const dirFh = await open(currentDir, 'r');
    try {
      await dirFh.sync();
    } finally {
      await dirFh.close();
    }
  } catch {
    await rm(tempPath, { force: true });
    throw new RestoreError('write-failed', relativePath);
  }

  return targetPath;
}

function sanitizeSnapshotToken(snapshotId: string): string {
  const cleaned = snapshotId.replace(SAFE_SNAP_TOKEN_PATTERN, '-').slice(0, 24);
  return cleaned.length > 0 ? cleaned : 'snapshot';
}

function buildArtifactRelativePath(
  relativePath: string,
  infix: string,
  snapshotId: string,
  forceExtension: string | null,
  attemptIndex: number,
): string {
  const token = sanitizeSnapshotToken(snapshotId);
  const suffix = attemptIndex === 0 ? token : `${token}-${attemptIndex + 1}`;
  const dirPart = dirname(relativePath);
  const baseName = basename(relativePath);
  const origExt = extname(baseName);
  const stem = origExt ? baseName.slice(0, -origExt.length) : baseName;
  const finalExt = forceExtension ?? origExt;
  const fileName = `${stem}${infix}${suffix}${finalExt}`;
  return dirPart === '.' ? fileName : `${dirPart}/${fileName}`;
}

/**
 * 幂等落盘冲突副本或远端删除标记：
 * - 若目标位置已存在普通文件且内容摘要完全一致，幂等复用不重复创建；
 * - 若目标位置被不同内容占用，递增序号绝不静默覆盖已有文件。
 */
async function writeArtifactIdempotent(
  canonicalRoot: string,
  relativePath: string,
  infix: string,
  snapshotId: string,
  forceExtension: string | null,
  bytes: Uint8Array,
  sourceKey: SourceKey,
  faultInjector?: RestoreFaultInjector,
): Promise<string> {
  const expectedDigest = sha256Digest(bytes);
  for (let attempt = 0; attempt < 64; attempt++) {
    const candidateRel = buildArtifactRelativePath(
      relativePath,
      infix,
      snapshotId,
      forceExtension,
      attempt,
    );
    await preflightCheckTargetPathWithinRoot(canonicalRoot, candidateRel);
    const candidateAbs = join(canonicalRoot, ...candidateRel.split('/'));
    if (existsSync(candidateAbs)) {
      const info = await lstat(candidateAbs);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new RestoreError('symlink-escape', candidateRel);
      }
      const existingBytes = await readFile(candidateAbs);
      if (sha256Digest(existingBytes) === expectedDigest) {
        return candidateAbs;
      }
      continue;
    }
    return safeWriteWithinRoot(canonicalRoot, candidateRel, bytes, sourceKey, faultInjector);
  }
  throw new RestoreError('write-failed', relativePath);
}

async function assertPrivateRestoreStateDir(stateDir: string): Promise<string> {
  if (typeof stateDir !== 'string' || !isAbsolute(stateDir) || CONTROL_CHAR_PATTERN.test(stateDir)) {
    throw new RestoreError('unsafe-storage-directory');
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
        throw new RestoreError('unsafe-storage-directory');
      }
      const target = readlinkSync(current);
      if (target !== expected && target !== `/${expected}`) {
        throw new RestoreError('unsafe-storage-directory');
      }
    }
  }
  try {
    await checkPrivateDirectory(normalized);
  } catch {
    throw new RestoreError('unsafe-storage-directory');
  }
  return realpathSync(normalized);
}

async function withRestoreLock<T>(realDir: string, fn: () => Promise<T>): Promise<T> {
  const prev = RESTORE_STORE_LOCKS.get(realDir) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolvePromise => {
    release = resolvePromise;
  });
  const chained = prev.then(() => current);
  RESTORE_STORE_LOCKS.set(realDir, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (RESTORE_STORE_LOCKS.get(realDir) === chained) {
      RESTORE_STORE_LOCKS.delete(realDir);
    }
  }
}

function defaultRestoreState(): RestoreStateRecord {
  return Object.freeze({
    schemaVersion: RESTORE_SCHEMA_VERSION,
    activeSnapshotId: null,
    activeRemoteHeadOid: null,
    previousSnapshotId: null,
    stagedSources: Object.freeze([]),
    baselines: Object.freeze(Object.create(null) as Record<string, Manifest>),
    lastAppliedSnapshotIds: Object.freeze(Object.create(null) as Record<string, string>),
    unresolvedConflicts: Object.freeze([]),
  });
}

function parseRestoreState(raw: string): RestoreStateRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new RestoreError('corrupted-restore-state');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new RestoreError('corrupted-restore-state');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== RESTORE_SCHEMA_VERSION || !Array.isArray(obj.stagedSources)) {
    throw new RestoreError('corrupted-restore-state');
  }

  const baselinesMap: Record<string, Manifest> = Object.create(null);
  if (typeof obj.baselines === 'object' && obj.baselines !== null && !Array.isArray(obj.baselines)) {
    for (const [k, v] of Object.entries(obj.baselines as Record<string, unknown>)) {
      validateAndIndexManifest(v as Manifest);
      baselinesMap[k] = v as Manifest;
    }
  }

  const lastAppliedMap: Record<string, string> = Object.create(null);
  if (
    typeof obj.lastAppliedSnapshotIds === 'object' &&
    obj.lastAppliedSnapshotIds !== null &&
    !Array.isArray(obj.lastAppliedSnapshotIds)
  ) {
    for (const [k, v] of Object.entries(obj.lastAppliedSnapshotIds as Record<string, unknown>)) {
      if (typeof v === 'string') {
        lastAppliedMap[k] = v;
      }
    }
  }

  const unresolvedConflicts = Array.isArray(obj.unresolvedConflicts)
    ? (obj.unresolvedConflicts as ConflictArtifact[])
    : [];

  return Object.freeze({
    schemaVersion: RESTORE_SCHEMA_VERSION,
    activeSnapshotId: typeof obj.activeSnapshotId === 'string' ? obj.activeSnapshotId : null,
    activeRemoteHeadOid: typeof obj.activeRemoteHeadOid === 'string' ? obj.activeRemoteHeadOid : null,
    previousSnapshotId: typeof obj.previousSnapshotId === 'string' ? obj.previousSnapshotId : null,
    stagedSources: Object.freeze(obj.stagedSources as StagedSourceRecord[]),
    baselines: Object.freeze(baselinesMap),
    lastAppliedSnapshotIds: Object.freeze(lastAppliedMap),
    unresolvedConflicts: Object.freeze(unresolvedConflicts),
  });
}

function stagedSourceDirName(sourceKey: SourceKey): string {
  return sha256Hex(sourceKey);
}

/** 创建隔离私有恢复存储：管理整份认证暂存、逐来源接收基线、按来源重试及发布端切换预览。 */
export function createRestoreStore(stateDir: string): RestoreStore {
  const readStateInternal = async (realDir: string): Promise<RestoreStateRecord> => {
    const filePath = join(realDir, RESTORE_STATE_FILENAME);
    if (!existsSync(filePath)) {
      return defaultRestoreState();
    }
    const raw = await readPrivateFile(filePath);
    let text: string;
    try {
      text = UTF8_STRICT_DECODER.decode(raw);
    } catch {
      throw new RestoreError('corrupted-restore-state');
    }
    return parseRestoreState(text);
  };

  const writeStateInternal = async (realDir: string, state: RestoreStateRecord): Promise<void> => {
    await writePrivateFileAtomic(
      join(realDir, RESTORE_STATE_FILENAME),
      `${JSON.stringify(state, null, 2)}\n`,
    );
  };

  const loadStagedSourcePayload = async (
    realDir: string,
    sourceKey: SourceKey,
  ): Promise<{
    readonly manifest: Manifest;
    readonly bytesByPath: Map<string, Uint8Array>;
  }> => {
    const sourceDir = join(realDir, 'staged', stagedSourceDirName(sourceKey));
    const manifestPath = join(sourceDir, 'manifest.json');
    if (!existsSync(manifestPath)) {
      throw new RestoreError('staged-source-missing', sourceKey);
    }
    let manifestText: string;
    try {
      manifestText = UTF8_STRICT_DECODER.decode(await readPrivateFile(manifestPath));
    } catch {
      throw new RestoreError('integrity-mismatch', sourceKey);
    }
    const manifest = JSON.parse(manifestText) as Manifest;
    validateAndIndexManifest(manifest);

    const bytesByPath = new Map<string, Uint8Array>();
    for (const entry of manifest.entries) {
      const filePath = join(sourceDir, 'files', `${sha256Hex(entry.relativePath)}.bin`);
      if (!existsSync(filePath)) {
        throw new RestoreError('integrity-mismatch', entry.relativePath);
      }
      const data = new Uint8Array(await readFile(filePath));
      if (data.byteLength !== entry.sizeBytes || sha256Digest(data) !== entry.digest) {
        throw new RestoreError('integrity-mismatch', entry.relativePath);
      }
      bytesByPath.set(entry.relativePath, data);
    }
    return { manifest, bytesByPath };
  };

  const applyOneSourceInternal = async (
    realDir: string,
    state: RestoreStateRecord,
    stagedRec: StagedSourceRecord,
    bindings: readonly Binding[],
    options: ApplyRestoreOptions,
  ): Promise<{
    readonly result: SourceRestoreResult;
    readonly nextBaseline?: Manifest;
    readonly nextLastAppliedSnapshotId?: string;
    readonly nextConflictsForSource: readonly ConflictArtifact[];
  }> => {
    const sourceKey = stagedRec.sourceKey;
    const candidates = options.candidatesBySource?.get(sourceKey);
    const resolution = resolveDestinationBinding(
      stagedRec.source,
      stagedRec.logicalId,
      bindings,
      candidates,
      { existingSyncRoots: options.existingSyncRoots },
    );

    if (
      resolution.status === 'unbound' ||
      resolution.status === 'ambiguous' ||
      resolution.status === 'unconfirmed'
    ) {
      return {
        result: Object.freeze({
          source: stagedRec.source,
          logicalId: stagedRec.logicalId,
          sourceKey,
          status: 'staged-awaiting-binding' as const,
          snapshotId: stagedRec.snapshotId,
          destinationRoot: null,
          appliedCount: 0,
          keptLocalCount: 0,
          conflicts: Object.freeze([]),
          baselineAdvanced: false,
          resolutionReason: resolution.reason,
        }),
        nextConflictsForSource: state.unresolvedConflicts.filter(c => c.sourceKey === sourceKey),
      };
    }

    if (resolution.status === 'identity-changed') {
      return {
        result: Object.freeze({
          source: stagedRec.source,
          logicalId: stagedRec.logicalId,
          sourceKey,
          status: 'blocked-identity-changed' as const,
          snapshotId: stagedRec.snapshotId,
          destinationRoot: resolution.binding?.canonicalRoot ?? null,
          appliedCount: 0,
          keptLocalCount: 0,
          conflicts: Object.freeze([]),
          baselineAdvanced: false,
          resolutionReason: resolution.reason,
        }),
        nextConflictsForSource: state.unresolvedConflicts.filter(c => c.sourceKey === sourceKey),
      };
    }

    if (resolution.status === 'sync-overlap') {
      return {
        result: Object.freeze({
          source: stagedRec.source,
          logicalId: stagedRec.logicalId,
          sourceKey,
          status: 'blocked-sync-overlap' as const,
          snapshotId: stagedRec.snapshotId,
          destinationRoot: resolution.binding?.canonicalRoot ?? null,
          appliedCount: 0,
          keptLocalCount: 0,
          conflicts: Object.freeze([]),
          baselineAdvanced: false,
          resolutionReason: resolution.reason,
        }),
        nextConflictsForSource: state.unresolvedConflicts.filter(c => c.sourceKey === sourceKey),
      };
    }

    if (resolution.status === 'unsafe-destination' || !resolution.binding) {
      return {
        result: Object.freeze({
          source: stagedRec.source,
          logicalId: stagedRec.logicalId,
          sourceKey,
          status: 'blocked-unsafe-destination' as const,
          snapshotId: stagedRec.snapshotId,
          destinationRoot: resolution.binding?.canonicalRoot ?? null,
          appliedCount: 0,
          keptLocalCount: 0,
          conflicts: Object.freeze([]),
          baselineAdvanced: false,
          resolutionReason: resolution.reason,
        }),
        nextConflictsForSource: state.unresolvedConflicts.filter(c => c.sourceKey === sourceKey),
      };
    }

    const binding = resolution.binding;
    if (!binding.autoRestore) {
      return {
        result: Object.freeze({
          source: stagedRec.source,
          logicalId: stagedRec.logicalId,
          sourceKey,
          status: 'staged-awaiting-binding' as const,
          snapshotId: stagedRec.snapshotId,
          destinationRoot: binding.canonicalRoot,
          appliedCount: 0,
          keptLocalCount: 0,
          conflicts: Object.freeze([]),
          baselineAdvanced: false,
          resolutionReason: 'binding-not-confirmed',
        }),
        nextConflictsForSource: state.unresolvedConflicts.filter(c => c.sourceKey === sourceKey),
      };
    }

    try {
      const { manifest: remoteManifest, bytesByPath } = await loadStagedSourcePayload(
        realDir,
        sourceKey,
      );
      const baseManifest = Object.prototype.hasOwnProperty.call(state.baselines, sourceKey)
        ? state.baselines[sourceKey]!
        : emptyManifest();
      const localManifest = await scanLocalDestinationManifest(
        stagedRec.source,
        stagedRec.logicalId,
        binding.canonicalRoot,
      );

      const plan = planRestore(baseManifest, localManifest, remoteManifest);
      const sourcePlan = plan.sourcePlans.find(sp => sp.sourceKey === sourceKey);
      const actions = sourcePlan?.actions ?? [];

      // 全量软链与路径逃逸预检：若任一写入目标含软链逃逸，零写入阻断并不推进基线
      for (const item of actions) {
        if (
          item.action === 'accept-remote' ||
          item.action === 'conflict-both-modified' ||
          item.action === 'conflict-local-deleted-remote-modified' ||
          item.action === 'conflict-path-collision' ||
          item.action === 'conflict-remote-deleted'
        ) {
          await preflightCheckTargetPathWithinRoot(binding.canonicalRoot, item.relativePath);
        }
      }

      let appliedCount = 0;
      let keptLocalCount = 0;
      const producedConflicts: ConflictArtifact[] = [];

      for (const item of actions) {
        if (item.action === 'accept-remote') {
          const contentBytes = bytesByPath.get(item.relativePath);
          if (!contentBytes) {
            throw new RestoreError('integrity-mismatch', item.relativePath);
          }
          if (item.source === 'portable-config') {
            try {
              parsePortableConfigBytes(contentBytes);
            } catch {
              throw new RestoreError('integrity-mismatch', item.relativePath);
            }
          }
          await safeWriteWithinRoot(
            binding.canonicalRoot,
            item.relativePath,
            contentBytes,
            sourceKey,
            options.faultInjector,
          );
          appliedCount += 1;
        } else if (item.action === 'keep-local' || item.action === 'keep-local-deletion') {
          keptLocalCount += 1;
        } else if (
          item.action === 'conflict-both-modified' ||
          item.action === 'conflict-local-deleted-remote-modified' ||
          item.action === 'conflict-path-collision'
        ) {
          // 保留原本地文件不动，远端版本以受控冲突副本落盘
          const remoteBytes = bytesByPath.get(item.relativePath);
          if (!remoteBytes) {
            throw new RestoreError('integrity-mismatch', item.relativePath);
          }
          const artifactPath = await writeArtifactIdempotent(
            binding.canonicalRoot,
            item.relativePath,
            CONFLICT_MARKER_INFIX,
            stagedRec.snapshotId,
            null,
            remoteBytes,
            sourceKey,
            options.faultInjector,
          );
          producedConflicts.push(
            Object.freeze({
              sourceKey,
              relativePath: item.relativePath,
              reason: item.conflictReason!,
              snapshotId: stagedRec.snapshotId,
              localPreserved: true as const,
              artifactPath,
              baseDigest: item.baseDigest,
              localDigest: item.localDigest,
              remoteDigest: item.remoteDigest,
            }),
          );
          keptLocalCount += 1;
        } else if (item.action === 'conflict-remote-deleted') {
          // 保留原本地文件不动，写出远端删除标记
          const markerPayload = JSON.stringify(
            {
              schemaVersion: RESTORE_SCHEMA_VERSION,
              source: item.source,
              logicalId: item.logicalId,
              relativePath: item.relativePath,
              snapshotId: stagedRec.snapshotId,
              reason: 'remote-deleted',
              localModified: Boolean(item.localModified),
              baseDigest: item.baseDigest,
              localDigest: item.localDigest,
            },
            null,
            2,
          );
          const markerBytes = new Uint8Array(Buffer.from(`${markerPayload}\n`, 'utf8'));
          const artifactPath = await writeArtifactIdempotent(
            binding.canonicalRoot,
            item.relativePath,
            REMOTE_DELETED_MARKER_INFIX,
            stagedRec.snapshotId,
            '.json',
            markerBytes,
            sourceKey,
            options.faultInjector,
          );
          producedConflicts.push(
            Object.freeze({
              sourceKey,
              relativePath: item.relativePath,
              reason: 'remote-deleted' as const,
              snapshotId: stagedRec.snapshotId,
              localPreserved: true as const,
              artifactPath,
              baseDigest: item.baseDigest,
              localDigest: item.localDigest,
              remoteDigest: null,
            }),
          );
          keptLocalCount += 1;
        }
      }

      // 构建该来源推进后的基线：无冲突条目对齐远端，未解决冲突条目保留原基线（保证重试幂等且不吞掉冲突）
      const conflictedPaths = new Set(producedConflicts.map(c => c.relativePath));
      const baseEntryByPath = new Map(baseManifest.entries.map(e => [e.relativePath, e]));
      const remoteEntryByPath = new Map(remoteManifest.entries.map(e => [e.relativePath, e]));
      const nextBaselineEntries: ManifestEntry[] = [];
      const seenPaths = new Set<string>([...baseEntryByPath.keys(), ...remoteEntryByPath.keys()]);
      for (const relPath of [...seenPaths].sort(cmp)) {
        if (conflictedPaths.has(relPath)) {
          const oldEntry = baseEntryByPath.get(relPath);
          if (oldEntry) {
            nextBaselineEntries.push(oldEntry);
          }
        } else {
          const remEntry = remoteEntryByPath.get(relPath);
          if (remEntry) {
            nextBaselineEntries.push(remEntry);
          }
        }
      }
      const nextBaseline = buildManifestFromEntries(nextBaselineEntries);
      const hasConflicts = producedConflicts.length > 0;
      const baselineAdvanced = !hasConflicts || appliedCount > 0;

      return {
        result: Object.freeze({
          source: stagedRec.source,
          logicalId: stagedRec.logicalId,
          sourceKey,
          status: hasConflicts ? ('applied-with-conflicts' as const) : ('applied' as const),
          snapshotId: stagedRec.snapshotId,
          destinationRoot: binding.canonicalRoot,
          appliedCount,
          keptLocalCount,
          conflicts: Object.freeze(producedConflicts),
          baselineAdvanced,
        }),
        nextBaseline,
        nextLastAppliedSnapshotId: hasConflicts
          ? state.lastAppliedSnapshotIds[sourceKey]
          : stagedRec.snapshotId,
        nextConflictsForSource: producedConflicts,
      };
    } catch (err) {
      const errorCode =
        err instanceof RestoreError
          ? err.code
          : err instanceof BindingError
            ? err.code
            : 'write-failed';
      return {
        result: Object.freeze({
          source: stagedRec.source,
          logicalId: stagedRec.logicalId,
          sourceKey,
          status: 'failed' as const,
          snapshotId: stagedRec.snapshotId,
          destinationRoot: binding.canonicalRoot,
          appliedCount: 0,
          keptLocalCount: 0,
          conflicts: Object.freeze([]),
          baselineAdvanced: false,
          errorCode,
        }),
        nextConflictsForSource: state.unresolvedConflicts.filter(c => c.sourceKey === sourceKey),
      };
    }
  };

  return {
    async readState(): Promise<RestoreStateRecord> {
      const realDir = await assertPrivateRestoreStateDir(stateDir);
      return readStateInternal(realDir);
    },

    async readBaseline(sourceKey: SourceKey): Promise<Manifest> {
      const parsed = parseDestinationId(sourceKey);
      const state = await this.readState();
      if (Object.prototype.hasOwnProperty.call(state.baselines, parsed.sourceKey)) {
        return state.baselines[parsed.sourceKey]!;
      }
      return emptyManifest();
    },

    async stageVerifiedSnapshot(
      sealed: SealedSnapshot,
      key: KeyRef,
      options?: {
        readonly remoteHeadOid?: string | null;
        readonly openOptions?: OpenSnapshotOptions;
      },
    ): Promise<StagedSnapshotState> {
      const realDir = await assertPrivateRestoreStateDir(stateDir);
      return withRestoreLock(realDir, async () => {
        // 1. 强制先完成整份密文认证解密与摘要/配置校验，失败则零落地、旧状态与基线毫发无损
        let portableSet: PortableSet;
        try {
          portableSet = await openSnapshot(sealed, key, options?.openOptions);
        } catch (err) {
          if (err instanceof SnapshotError) {
            if (err.code === 'decryption-failed') {
              throw new RestoreError('decryption-failed');
            }
            throw new RestoreError('integrity-mismatch', err.code);
          }
          throw new RestoreError('decryption-failed');
        }

        // 2. 校验解封清单全部条目路径安全（fail-closed）
        validateAndIndexManifest(portableSet.manifest);

        // 3. 写入独立加密快照仓（保留上一份有效快照，且禁止同 snapshotId 偷换不同密文）
        const snapshotsDir = join(realDir, 'snapshots');
        if (!existsSync(snapshotsDir)) {
          await mkdir(snapshotsDir, { recursive: true, mode: PRIVATE_DIR_MODE });
        }
        const snapshotStore = createSnapshotStore(snapshotsDir);
        const existingActive = await snapshotStore.readActiveRecord();
        const incomingManifestDigest = sha256Digest(
          Buffer.from(canonicalJson(sealed.encryptedManifest), 'utf8'),
        );
        if (existingActive && existingActive.activeSnapshotId === sealed.snapshotId) {
          if (existingActive.activeManifestDigest !== incomingManifestDigest) {
            throw new RestoreError('integrity-mismatch', 'snapshot-id-reused-with-different-content');
          }
        } else {
          try {
            await snapshotStore.commitVerifiedSnapshot(sealed, key, options?.openOptions);
          } catch (err) {
            if (err instanceof SnapshotError) {
              throw new RestoreError('integrity-mismatch', err.code);
            }
            throw new RestoreError('write-failed');
          }
        }

        // 4. 按来源分组并原子写入受保护暂存区（包含远端已清空所有条目的非阻塞既有基线来源）
        const prevState = await readStateInternal(realDir);
        const blockedKeySet = new Set<string>(
          portableSet.blockedSources.map(b => `${b.source}:${b.logicalId}`),
        );
        const bySource = new Map<SourceKey, PortableEntry[]>();
        for (const entry of portableSet.entries) {
          const parsed = parseDestinationId(entry.logicalId, entry.source);
          const list = bySource.get(parsed.sourceKey) ?? [];
          list.push(entry);
          bySource.set(parsed.sourceKey, list);
        }
        for (const summary of portableSet.manifest.sourceSummaries) {
          const parsed = parseDestinationId(summary.logicalId, summary.source);
          if (!blockedKeySet.has(parsed.sourceKey) && !bySource.has(parsed.sourceKey)) {
            bySource.set(parsed.sourceKey, []);
          }
        }
        for (const prevBaselineKey of Object.keys(prevState.baselines)) {
          const parsed = parseDestinationId(prevBaselineKey);
          if (!blockedKeySet.has(parsed.sourceKey) && !bySource.has(parsed.sourceKey)) {
            bySource.set(parsed.sourceKey, []);
          }
        }

        const stagedRoot = join(realDir, 'staged');
        if (!existsSync(stagedRoot)) {
          await mkdir(stagedRoot, { recursive: true, mode: PRIVATE_DIR_MODE });
        }

        const stagedAt = new Date().toISOString();
        const stagedSources: StagedSourceRecord[] = [];
        for (const sourceKey of [...bySource.keys()].sort(cmp)) {
          const parsed = parseDestinationId(sourceKey);
          const entries = bySource.get(sourceKey)!;
          const sourceManifest = buildManifestFromEntries(entries);
          const targetDir = join(stagedRoot, stagedSourceDirName(sourceKey));
          const tempStageDir = join(stagedRoot, `.tmp-${randomUUID()}`);
          const tempFilesDir = join(tempStageDir, 'files');
          await mkdir(tempFilesDir, { recursive: true, mode: PRIVATE_DIR_MODE });

          try {
            for (const entry of entries) {
              const fileTarget = join(tempFilesDir, `${sha256Hex(entry.relativePath)}.bin`);
              const fh = await open(fileTarget, 'wx', PRIVATE_FILE_MODE);
              try {
                await fh.writeFile(entry.bytes);
                await fh.sync();
              } finally {
                await fh.close();
              }
            }
            await writePrivateFileAtomic(
              join(tempStageDir, 'manifest.json'),
              `${JSON.stringify(sourceManifest, null, 2)}\n`,
            );
            if (existsSync(targetDir)) {
              const backupDir = join(stagedRoot, `.old-${randomUUID()}`);
              await rename(targetDir, backupDir);
              try {
                await rename(tempStageDir, targetDir);
                await rm(backupDir, { recursive: true, force: true });
              } catch (swapErr) {
                await rename(backupDir, targetDir);
                throw swapErr;
              }
            } else {
              await rename(tempStageDir, targetDir);
            }
          } catch (stageErr) {
            await rm(tempStageDir, { recursive: true, force: true });
            if (stageErr instanceof RestoreError) throw stageErr;
            throw new RestoreError('write-failed', sourceKey);
          }

          stagedSources.push(
            Object.freeze({
              source: parsed.source,
              logicalId: parsed.logicalId,
              sourceKey,
              snapshotId: sealed.snapshotId,
              entryCount: entries.length,
              totalBytes: entries.reduce((sum, e) => sum + e.sizeBytes, 0),
              stagedAt,
            }),
          );
        }

        const nextState: RestoreStateRecord = Object.freeze({
          schemaVersion: RESTORE_SCHEMA_VERSION,
          activeSnapshotId: sealed.snapshotId,
          activeRemoteHeadOid: options?.remoteHeadOid ?? prevState.activeRemoteHeadOid,
          previousSnapshotId:
            prevState.activeSnapshotId && prevState.activeSnapshotId !== sealed.snapshotId
              ? prevState.activeSnapshotId
              : prevState.previousSnapshotId,
          stagedSources: Object.freeze(stagedSources),
          baselines: prevState.baselines,
          lastAppliedSnapshotIds: prevState.lastAppliedSnapshotIds,
          unresolvedConflicts: prevState.unresolvedConflicts,
        });
        await writeStateInternal(realDir, nextState);

        return Object.freeze({
          snapshotId: sealed.snapshotId,
          remoteHeadOid: nextState.activeRemoteHeadOid,
          stagedSources: Object.freeze(stagedSources),
          blockedSources: portableSet.blockedSources,
        });
      });
    },

    async applyStagedRestore(options: ApplyRestoreOptions): Promise<RestoreExecutionResult> {
      const realDir = await assertPrivateRestoreStateDir(stateDir);
      const bindings = options.bindings
        ? options.bindings
        : options.bindingStore
          ? await options.bindingStore.list()
          : [];

      return withRestoreLock(realDir, async () => {
        const state = await readStateInternal(realDir);
        if (!state.activeSnapshotId) {
          throw new RestoreError('staged-source-missing');
        }

        const onlySet = options.onlySourceKeys ? new Set<SourceKey>(options.onlySourceKeys) : null;
        const targets = onlySet
          ? state.stagedSources.filter(s => onlySet.has(s.sourceKey))
          : state.stagedSources;

        if (onlySet && targets.length === 0) {
          throw new RestoreError('staged-source-missing');
        }

        const nextBaselines: Record<string, Manifest> = Object.assign(
          Object.create(null),
          state.baselines,
        );
        const nextLastApplied: Record<string, string> = Object.assign(
          Object.create(null),
          state.lastAppliedSnapshotIds,
        );
        const touchedSources = new Set<SourceKey>(targets.map(t => t.sourceKey));
        const keptOtherConflicts = state.unresolvedConflicts.filter(
          c => !touchedSources.has(c.sourceKey),
        );
        const updatedConflicts: ConflictArtifact[] = [...keptOtherConflicts];

        const results: SourceRestoreResult[] = [];
        const allConflictsInBatch: ConflictArtifact[] = [];
        const retryableSourceKeys: SourceKey[] = [];

        for (const stagedRec of targets) {
          const outcome = await applyOneSourceInternal(
            realDir,
            state,
            stagedRec,
            bindings,
            options,
          );
          results.push(outcome.result);
          allConflictsInBatch.push(...outcome.result.conflicts);
          updatedConflicts.push(...outcome.nextConflictsForSource);

          if (outcome.nextBaseline) {
            nextBaselines[stagedRec.sourceKey] = outcome.nextBaseline;
          }
          if (outcome.nextLastAppliedSnapshotId) {
            nextLastApplied[stagedRec.sourceKey] = outcome.nextLastAppliedSnapshotId;
          }
          if (
            outcome.result.status === 'failed' ||
            outcome.result.status === 'blocked-identity-changed' ||
            outcome.result.status === 'blocked-sync-overlap' ||
            outcome.result.status === 'blocked-unsafe-destination'
          ) {
            retryableSourceKeys.push(stagedRec.sourceKey);
          }
        }

        const nextState: RestoreStateRecord = Object.freeze({
          schemaVersion: RESTORE_SCHEMA_VERSION,
          activeSnapshotId: state.activeSnapshotId,
          activeRemoteHeadOid: state.activeRemoteHeadOid,
          previousSnapshotId: state.previousSnapshotId,
          stagedSources: state.stagedSources,
          baselines: Object.freeze(nextBaselines),
          lastAppliedSnapshotIds: Object.freeze(nextLastApplied),
          unresolvedConflicts: Object.freeze(updatedConflicts),
        });
        await writeStateInternal(realDir, nextState);

        return Object.freeze({
          snapshotId: state.activeSnapshotId,
          sources: Object.freeze(results),
          conflicts: Object.freeze(allConflictsInBatch),
          retryableSourceKeys: Object.freeze(retryableSourceKeys),
        });
      });
    },

    async retrySource(
      sourceKey: SourceKey,
      options: Omit<ApplyRestoreOptions, 'onlySourceKeys'>,
    ): Promise<SourceRestoreResult> {
      const parsed = parseDestinationId(sourceKey);
      const batch = await this.applyStagedRestore({
        ...options,
        onlySourceKeys: [parsed.sourceKey],
      });
      const hit = batch.sources.find(s => s.sourceKey === parsed.sourceKey);
      if (!hit) {
        throw new RestoreError('staged-source-missing', parsed.sourceKey);
      }
      return hit;
    },

    async previewSwitchToPublisher(options: {
      readonly store: GitHubStore;
      readonly targetDeviceId: string;
      readonly bindings: readonly Binding[];
      readonly existingSyncRoots?: readonly string[];
    }): Promise<SwitchToPublisherPreview> {
      // 1. 复用 Task 24 受控发布权转移预览（严格只读、不写远端）
      const transferPreview = await previewTransfer(options.store, {
        action: 'transfer',
        targetDeviceId: options.targetDeviceId,
      });

      const state = await this.readState();
      const diffs: PrivateLocalDiffItem[] = [];

      for (const binding of options.bindings) {
        if (!binding.confirmed) continue;
        const verified = verifyBindingIdentity(binding, {
          existingSyncRoots: options.existingSyncRoots,
        });
        if (!verified.ok) continue;

        const baseManifest = Object.prototype.hasOwnProperty.call(state.baselines, binding.sourceKey)
          ? state.baselines[binding.sourceKey]!
          : emptyManifest();
        const localManifest = await scanLocalDestinationManifest(
          binding.source,
          binding.logicalId,
          binding.canonicalRoot,
        );

        const baseByPath = new Map(baseManifest.entries.map(e => [e.relativePath, e]));
        const localByPath = new Map(localManifest.entries.map(e => [e.relativePath, e]));
        const allPaths = new Set<string>([...baseByPath.keys(), ...localByPath.keys()]);

        for (const relPath of [...allPaths].sort(cmp)) {
          const b = baseByPath.get(relPath);
          const l = localByPath.get(relPath);
          if (!b && l) {
            diffs.push(
              Object.freeze({
                source: binding.source,
                logicalId: binding.logicalId,
                sourceKey: binding.sourceKey,
                relativePath: relPath,
                kind: 'local-added' as const,
                autoPublish: false as const,
                baseDigest: null,
                localDigest: l.digest,
              }),
            );
          } else if (b && l && b.digest !== l.digest) {
            diffs.push(
              Object.freeze({
                source: binding.source,
                logicalId: binding.logicalId,
                sourceKey: binding.sourceKey,
                relativePath: relPath,
                kind: 'local-modified' as const,
                autoPublish: false as const,
                baseDigest: b.digest,
                localDigest: l.digest,
              }),
            );
          } else if (b && !l) {
            diffs.push(
              Object.freeze({
                source: binding.source,
                logicalId: binding.logicalId,
                sourceKey: binding.sourceKey,
                relativePath: relPath,
                kind: 'local-deleted' as const,
                autoPublish: false as const,
                baseDigest: b.digest,
                localDigest: null,
              }),
            );
          }
        }
      }

      for (const conflict of state.unresolvedConflicts) {
        const parsed = parseDestinationId(conflict.sourceKey);
        diffs.push(
          Object.freeze({
            source: parsed.source,
            logicalId: parsed.logicalId,
            sourceKey: parsed.sourceKey,
            relativePath: conflict.relativePath,
            kind: 'unresolved-conflict' as const,
            autoPublish: false as const,
            baseDigest: conflict.baseDigest,
            localDigest: conflict.localDigest,
          }),
        );
      }

      return Object.freeze({
        transferPreview,
        privateLocalDiffs: Object.freeze(diffs),
        willAutoPublishLocalDiffs: false as const,
        requiresExplicitPreviewConfirmation: true as const,
        realPublishVerified: REAL_PUBLISH_VERIFIED_FLAG,
      });
    },
  };
}
