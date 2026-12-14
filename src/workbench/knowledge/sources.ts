import type { Binding, ExistingSyncProvider } from './obsidian.js';
import type { MagpieMemorySelection, MagpieMergeSemantics } from './magpie.js';

import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { declaration as portableDeclarationSchema } from '../config/discover.js';
import {
  DEFAULT_MAGPIE_MAX_ITEM_BYTES,
  exportMagpieCandidates,
  hasDuplicateJsonMembers,
  lockMagpieSelection,
  reconcileLogicalGroup,
} from './magpie.js';
import {
  assertSafeRelativePath,
  bindingSchema,
  detectExistingSyncOverlapSync,
  EXISTING_SYNC_PROVIDERS,
  findForbiddenAncestorKind,
  hasDirectorySyncMarkerSync,
  isValidLogicalId,
  isValidVaultName,
  ObsidianLinkError,
  stripMacSystemPrivatePrefix,
} from './obsidian.js';
export const KNOWLEDGE_SCHEMA_VERSION = 1 as const;

export const KNOWLEDGE_SOURCES = [
  'personal-memory',
  'project-memory',
  'obsidian',
  'magpie-memory',
  'portable-config',
] as const;

export type KnowledgeSourceKind = (typeof KNOWLEDGE_SOURCES)[number];

export const PORTABLE_ENTRY_KINDS = [
  'markdown',
  'attachment',
  'memory-record',
  'portable-config',
] as const;

export type PortableEntryKind = (typeof PORTABLE_ENTRY_KINDS)[number];

export const KNOWLEDGE_ERROR_CODES = [
  'invalid-scope',
  'unselected-source',
  'forbidden-source',
  'absolute-path',
  'path-traversal',
  'symlink-escape',
  'directory-alias',
  'forbidden-directory',
  'cli-private-history',
  'duplicate-sync-conflict',
  'invalid-portable-config',
  'local-only-resource',
  'not-implemented',
] as const;

export type KnowledgeErrorCode = (typeof KNOWLEDGE_ERROR_CODES)[number];

export const EXCLUSION_REASONS = [
  'plugin-directory',
  'cache-directory',
  'private-directory',
  'obsidian-machine-settings',
  'cli-private-history',
  'vcs-directory',
  'unsupported-attachment-type',
  'attachment-type-mismatch',
  'attachment-too-large',
  'markdown-too-large',
  'hidden-machine-file',
] as const;

export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

export const CONFLICT_REASONS = [
  'content-mismatch',
  'case-collision',
  'unicode-collision',
] as const;

export type ConflictReason = (typeof CONFLICT_REASONS)[number];

export const BLOCKED_SOURCE_REASONS = [
  'magpie-source-unconfigured',
  'magpie-real-backend-unverified',
  'magpie-invalid-adapter',
  'magpie-capability-unsupported',
  'magpie-capability-unclean',
  'magpie-unsplittable',
  'magpie-merge-semantics-unverified',
  'magpie-scope-unsupported',
  'magpie-payload-scope-violation',
  'magpie-adapter-mutated',
  'magpie-payload-invalid',
  'magpie-payload-forbidden-fields',
  'magpie-payload-mismatch',
  'magpie-export-failed',
  'not-implemented',
] as const;

export type BlockedSourceReason = (typeof BLOCKED_SOURCE_REASONS)[number];

export class KnowledgeSelectionError extends Error {
  readonly code: KnowledgeErrorCode;
  readonly source?: KnowledgeSourceKind;
  readonly logicalId?: string;
  readonly relativePath?: string;

  constructor(
    code: KnowledgeErrorCode,
    details?: {
      message?: string;
      source?: KnowledgeSourceKind;
      logicalId?: string;
      relativePath?: string;
    },
  ) {
    super(details?.message ?? code);
    this.name = 'KnowledgeSelectionError';
    this.code = code;
    this.source = details?.source;
    this.logicalId = details?.logicalId;
    this.relativePath = details?.relativePath;
  }
}

export interface ManifestEntry {
  readonly id: string;
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly relativePath: string;
  readonly kind: PortableEntryKind;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly digest: string;
}

export interface PortableEntry extends ManifestEntry {
  readonly bytes: Uint8Array;
}

export interface DeduplicatedRecord {
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly relativePath: string;
  readonly digest: string;
  readonly occurrences: number;
}

export interface ExcludedItem {
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly relativePath: string;
  readonly reason: ExclusionReason;
}

export interface OversizedAttachment {
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly relativePath: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly maxBytes: number;
  readonly reason: 'attachment-too-large' | 'markdown-too-large';
}

export interface SelectionConflict {
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly reason: ConflictReason;
  readonly canonicalKey: string;
  readonly paths: readonly string[];
  readonly digests: readonly string[];
}

export interface BlockedSource {
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly reason: BlockedSourceReason;
}

export interface SourceSummary {
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly entryCount: number;
  readonly totalBytes: number;
  readonly mergeSemantics?: MagpieMergeSemantics;
  readonly mergeContractVerified?: boolean;
}

export interface Manifest {
  readonly schemaVersion: typeof KNOWLEDGE_SCHEMA_VERSION;
  readonly entries: readonly ManifestEntry[];
  readonly sourceSummaries: readonly SourceSummary[];
  readonly deduplicatedCount: number;
  readonly excluded: readonly ExcludedItem[];
  readonly oversizedAttachments: readonly OversizedAttachment[];
  readonly conflicts: readonly SelectionConflict[];
  readonly blockedSources: readonly BlockedSource[];
}

export interface PortableSet {
  readonly schemaVersion: typeof KNOWLEDGE_SCHEMA_VERSION;
  readonly status: 'ready' | 'blocked';
  readonly manifest: Manifest;
  readonly entries: readonly PortableEntry[];
  readonly deduplicated: readonly DeduplicatedRecord[];
  readonly excluded: readonly ExcludedItem[];
  readonly oversizedAttachments: readonly OversizedAttachment[];
  readonly conflicts: readonly SelectionConflict[];
  readonly blockedSources: readonly BlockedSource[];
}

export interface MarkdownMemorySelection {
  readonly logicalId: string;
  readonly rootPath: string;
  readonly subpaths?: readonly string[];
  readonly existingSync?: ExistingSyncProvider | null;
  readonly existingSyncRoots?: readonly string[];
}

export interface ObsidianVaultSelection {
  readonly binding: Binding;
  readonly mode: 'vault' | 'subpaths';
  readonly subpaths?: readonly string[];
}

export interface PortableConfigSelection {
  readonly logicalId: string;
  readonly relativePath?: string;
  readonly declaration?: unknown;
  readonly filePath?: string;
}

export interface SelectionLimits {
  readonly maxAttachmentBytes?: number;
  readonly maxMarkdownBytes?: number;
}

export interface Scope {
  readonly selectedSources: readonly KnowledgeSourceKind[];
  readonly personalMemory?: readonly MarkdownMemorySelection[];
  readonly projectMemory?: readonly MarkdownMemorySelection[];
  readonly obsidian?: readonly ObsidianVaultSelection[];
  readonly magpie?: MagpieMemorySelection;
  readonly portableConfig?: readonly PortableConfigSelection[];
  readonly limits?: SelectionLimits;
}

export const DEFAULT_MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const HARD_MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const DEFAULT_MAX_MARKDOWN_BYTES = 2 * 1024 * 1024;
export const HARD_MAX_MARKDOWN_BYTES = 10 * 1024 * 1024;

export const ALLOWED_ATTACHMENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
});

const ALLOWED_SCOPE_KEYS = new Set<string>([
  'selectedSources',
  'personalMemory',
  'projectMemory',
  'obsidian',
  'magpie',
  'portableConfig',
  'limits',
]);

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:/;

const OBSIDIAN_MACHINE_DIRS = new Set<string>(['.obsidian']);
const PLUGIN_DIRS = new Set<string>(['plugins', '.plugins']);
const CACHE_DIRS = new Set<string>([
  '.cache',
  'cache',
  'caches',
  '.trash',
  '.tmp',
  'tmp',
  'node_modules',
  '__pycache__',
]);
const PRIVATE_DIRS = new Set<string>([
  '.private',
  '.secrets',
  '.ssh',
  '.gnupg',
  '.aws',
  '.kube',
  '.keychain',
]);
const VCS_DIRS = new Set<string>(['.git', '.hg', '.svn']);
const CLI_PRIVATE_DIRS = new Set<string>([
  '.claude',
  '.codex',
  '.cursor',
  '.kiro',
  '.pi',
  '.gemini',
  '.agents',
  '.serena',
  '.baton',
  '.superpowers',
]);


const HIDDEN_MACHINE_FILES = new Set<string>([
  '.ds_store',
  'thumbs.db',
  'desktop.ini',
  '.env',
  'id_rsa',
  'id_ed25519',
  'credentials.json',
  'auth.json',
  'settings.json',
  'mcp.json',
  'history.jsonl',
  'transcript.jsonl',
  'transcript_full.jsonl',
  'registry.json',
  'exemptions.json',
]);

const HIDDEN_MACHINE_EXTENSIONS = new Set<string>(['.key', '.pem', '.p12', '.pfx', '.kdbx']);

interface CandidateEntry {
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly relativePath: string;
  readonly kind: PortableEntryKind;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
  readonly sizeBytes: number;
  readonly digest: string;
}

interface ResolvedLimits {
  readonly maxAttachmentBytes: number;
  readonly maxMarkdownBytes: number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sha256Digest(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function classifyExcludedDirectory(name: string): ExclusionReason | null {
  const lower = name.toLowerCase();
  if (OBSIDIAN_MACHINE_DIRS.has(lower)) return 'obsidian-machine-settings';
  if (PLUGIN_DIRS.has(lower)) return 'plugin-directory';
  if (CACHE_DIRS.has(lower)) return 'cache-directory';
  if (PRIVATE_DIRS.has(lower)) return 'private-directory';
  if (CLI_PRIVATE_DIRS.has(lower)) return 'cli-private-history';
  if (VCS_DIRS.has(lower)) return 'vcs-directory';
  return null;
}

function isHiddenMachineFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (HIDDEN_MACHINE_FILES.has(lower) || lower.startsWith('.env.')) return true;
  return HIDDEN_MACHINE_EXTENSIONS.has(extname(lower));
}

function resolveLimits(limits: SelectionLimits | undefined): ResolvedLimits {
  if (limits === undefined) {
    return {
      maxAttachmentBytes: DEFAULT_MAX_ATTACHMENT_BYTES,
      maxMarkdownBytes: DEFAULT_MAX_MARKDOWN_BYTES,
    };
  }
  if (!isPlainRecord(limits)) {
    throw new KnowledgeSelectionError('invalid-scope');
  }
  const maxAttachmentBytes = limits.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
  const maxMarkdownBytes = limits.maxMarkdownBytes ?? DEFAULT_MAX_MARKDOWN_BYTES;
  if (
    typeof maxAttachmentBytes !== 'number' ||
    !Number.isInteger(maxAttachmentBytes) ||
    maxAttachmentBytes <= 0 ||
    maxAttachmentBytes > HARD_MAX_ATTACHMENT_BYTES ||
    typeof maxMarkdownBytes !== 'number' ||
    !Number.isInteger(maxMarkdownBytes) ||
    maxMarkdownBytes <= 0 ||
    maxMarkdownBytes > HARD_MAX_MARKDOWN_BYTES
  ) {
    throw new KnowledgeSelectionError('invalid-scope');
  }
  return { maxAttachmentBytes, maxMarkdownBytes };
}

async function validateRootDirectory(
  rootPath: string,
  source: KnowledgeSourceKind,
  logicalId: string,
): Promise<string> {
  if (typeof rootPath !== 'string' || rootPath.length === 0 || CONTROL_CHAR_PATTERN.test(rootPath)) {
    throw new KnowledgeSelectionError('invalid-scope', { source, logicalId });
  }
  if (!isAbsolute(rootPath)) {
    throw new KnowledgeSelectionError('invalid-scope', { source, logicalId });
  }
  if (rootPath.includes('\\')) {
    throw new KnowledgeSelectionError('path-traversal', { source, logicalId });
  }
  const rawSegments = rootPath.split('/').filter(Boolean);
  if (rawSegments.some(s => s === '.' || s === '..')) {
    throw new KnowledgeSelectionError('path-traversal', { source, logicalId });
  }
  // 读取目录或 lstat 之前，先沿全祖先链检查禁区与 CLI 私有历史目录
  const ancestorKind = findForbiddenAncestorKind(rootPath);
  if (ancestorKind !== null) {
    throw new KnowledgeSelectionError(ancestorKind, { source, logicalId });
  }

  let info;
  try {
    info = await lstat(rootPath);
  } catch {
    throw new KnowledgeSelectionError('invalid-scope', { source, logicalId });
  }
  if (info.isSymbolicLink()) {
    throw new KnowledgeSelectionError('directory-alias', { source, logicalId });
  }
  if (!info.isDirectory()) {
    throw new KnowledgeSelectionError('invalid-scope', { source, logicalId });
  }

  const canonical = await realpath(rootPath);
  if (stripMacSystemPrivatePrefix(rootPath) !== stripMacSystemPrivatePrefix(canonical)) {
    throw new KnowledgeSelectionError('directory-alias', { source, logicalId });
  }
  const canonicalAncestorKind = findForbiddenAncestorKind(canonical);
  if (canonicalAncestorKind !== null) {
    throw new KnowledgeSelectionError(canonicalAncestorKind, { source, logicalId });
  }
  return canonical;
}

function validateExplicitSubpath(
  subpath: string,
  source: KnowledgeSourceKind,
  logicalId: string,
): string {
  if (typeof subpath !== 'string' || subpath.length === 0 || CONTROL_CHAR_PATTERN.test(subpath)) {
    throw new KnowledgeSelectionError('invalid-scope', { source, logicalId });
  }
  if (subpath.startsWith('/') || subpath.startsWith('\\') || WINDOWS_DRIVE_PATTERN.test(subpath)) {
    throw new KnowledgeSelectionError('absolute-path', { source, logicalId });
  }
  if (subpath.includes('\\')) {
    throw new KnowledgeSelectionError('path-traversal', { source, logicalId });
  }
  const segments = subpath.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new KnowledgeSelectionError('path-traversal', { source, logicalId });
    }
    const dirReason = classifyExcludedDirectory(segment);
    if (dirReason !== null) {
      throw new KnowledgeSelectionError(
        dirReason === 'cli-private-history' ? 'cli-private-history' : 'forbidden-directory',
        { source, logicalId, relativePath: subpath },
      );
    }
  }
  const last = segments[segments.length - 1]!;
  if (isHiddenMachineFile(last)) {
    throw new KnowledgeSelectionError('forbidden-directory', {
      source,
      logicalId,
      relativePath: subpath,
    });
  }
  return subpath;
}

const ALLOWED_MARKDOWN_SEL_KEYS = new Set<string>([
  'logicalId',
  'rootPath',
  'subpaths',
  'existingSync',
  'existingSyncRoots',
]);

const ALLOWED_OBSIDIAN_SEL_KEYS = new Set<string>(['binding', 'mode', 'subpaths']);

const ALLOWED_PORTABLE_CFG_KEYS = new Set<string>([
  'logicalId',
  'relativePath',
  'declaration',
  'filePath',
]);

const ALLOWED_MAGPIE_SEL_KEYS = new Set<string>(['logicalId', 'requestedScopes', 'adapter']);

const INLINE_SYNC_MARKERS = new Set<string>([
  '.stfolder',
  '.stignore',
  '.dropbox',
  '.dropbox.attr',
  '.baton-external-sync',
]);

function isInlineSyncMarkerName(name: string): boolean {
  const lower = name.toLowerCase();
  return INLINE_SYNC_MARKERS.has(lower) || lower.endsWith('.icloud');
}

function assertOnlyAllowedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  source: KnowledgeSourceKind,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new KnowledgeSelectionError('invalid-scope', { source });
    }
  }
}

function assertValidExistingSyncRoots(
  syncRoots: unknown,
  source: KnowledgeSourceKind,
  logicalId: string,
): readonly string[] | undefined {
  if (syncRoots === undefined) return undefined;
  if (!Array.isArray(syncRoots)) {
    throw new KnowledgeSelectionError('invalid-scope', { source, logicalId });
  }
  const validated: string[] = [];
  for (const syncRoot of syncRoots) {
    if (
      typeof syncRoot !== 'string' ||
      syncRoot.length === 0 ||
      CONTROL_CHAR_PATTERN.test(syncRoot) ||
      !isAbsolute(syncRoot)
    ) {
      throw new KnowledgeSelectionError('invalid-scope', { source, logicalId });
    }
    validated.push(syncRoot);
  }
  return validated;
}

function parseExistingSyncProvider(
  value: unknown,
  source: KnowledgeSourceKind,
  logicalId: string,
): ExistingSyncProvider | null | undefined {
  if (value === undefined || value === null) return value;
  if (
    typeof value !== 'string' ||
    !(EXISTING_SYNC_PROVIDERS as readonly string[]).includes(value)
  ) {
    throw new KnowledgeSelectionError('invalid-scope', { source, logicalId });
  }
  return value as ExistingSyncProvider;
}

function parseSubpathsArray(
  value: unknown,
  source: KnowledgeSourceKind,
  logicalId: string,
  requiredNonEmpty: boolean,
): readonly string[] | undefined {
  if (value === undefined) {
    if (requiredNonEmpty) {
      throw new KnowledgeSelectionError('invalid-scope', { source, logicalId });
    }
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new KnowledgeSelectionError('invalid-scope', { source, logicalId });
  }
  if (requiredNonEmpty && value.length === 0) {
    throw new KnowledgeSelectionError('invalid-scope', { source, logicalId });
  }
  const validated: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') {
      throw new KnowledgeSelectionError('invalid-scope', { source, logicalId });
    }
    validated.push(item);
  }
  return validated;
}

async function collectMarkdownMemories(
  selections: readonly PlannedRoot[],
  ctx: CollectContext,
): Promise<void> {
  for (const sel of selections) {
    const canonicalRoot = await validateRootDirectory(sel.rootPath, sel.source, sel.logicalId);
    if (existingSyncOverlap(canonicalRoot, sel.existingSync, sel.existingSyncRoots, sel.source, sel.logicalId)) {
      throw new KnowledgeSelectionError('duplicate-sync-conflict', {
        source: sel.source,
        logicalId: sel.logicalId,
      });
    }
    await collectScopedFilesystem(canonicalRoot, sel.subpaths, sel.source, sel.logicalId, ctx);
  }
}

interface PlannedRoot {
  readonly source: 'personal-memory' | 'project-memory' | 'obsidian';
  readonly logicalId: string;
  readonly rootPath: string;
  readonly existingSync: ExistingSyncProvider | null | undefined;
  readonly existingSyncRoots: readonly string[] | undefined;
  readonly subpaths: readonly string[] | undefined;
}

// 在首次读取前固定 Markdown 选区：复制绑定、同步范围与子路径，之后修改调用方对象不影响本次采集。
function planMarkdownMemories(
  selections: readonly MarkdownMemorySelection[] | undefined,
  source: 'personal-memory' | 'project-memory',
): readonly PlannedRoot[] {
  if (!Array.isArray(selections) || selections.length === 0) {
    throw new KnowledgeSelectionError('invalid-scope', { source });
  }
  return Object.freeze(
    [...selections].map(sel => {
      if (!isPlainRecord(sel) || !isValidLogicalId(sel.logicalId) || typeof sel.rootPath !== 'string') {
        throw new KnowledgeSelectionError('invalid-scope', { source });
      }
      assertOnlyAllowedKeys(sel, ALLOWED_MARKDOWN_SEL_KEYS, source);
      const logicalId = sel.logicalId;
      const subpaths = parseSubpathsArray(sel.subpaths, source, logicalId, false);
      return Object.freeze({
        source,
        logicalId,
        rootPath: sel.rootPath,
        existingSync: parseExistingSyncProvider(sel.existingSync, source, logicalId),
        existingSyncRoots: assertValidExistingSyncRoots(sel.existingSyncRoots, source, logicalId),
        subpaths: subpaths && Object.freeze(subpaths.map(sub => validateExplicitSubpath(sub, source, logicalId))),
      });
    }),
  );
}

async function readBoundedRegularFile(
  absPath: string,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly oversized: true; readonly sizeBytes: number }
  | {
      readonly ok: false;
      readonly oversized: false;
      readonly symlink: boolean;
      readonly hardlinkAlias: boolean;
    }
> {
  let fh;
  try {
    fh = await open(absPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    if (code === 'ELOOP') {
      return { ok: false, oversized: false, symlink: true, hardlinkAlias: false };
    }
    throw error;
  }

  try {
    const info = await fh.stat();
    if (!info.isFile()) {
      return { ok: false, oversized: false, symlink: false, hardlinkAlias: false };
    }
    if (info.nlink !== 1) {
      return { ok: false, oversized: false, symlink: false, hardlinkAlias: true };
    }
    if (info.size > maxBytes) {
      return { ok: false, oversized: true, sizeBytes: info.size };
    }

    const chunks: Buffer[] = [];
    let total = 0;
    const chunkSize = Math.min(65536, maxBytes + 1);
    while (true) {
      const remainingAllowance = maxBytes + 1 - total;
      const buf = Buffer.allocUnsafe(Math.min(chunkSize, remainingAllowance));
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        return { ok: false, oversized: true, sizeBytes: total };
      }
      chunks.push(buf.subarray(0, bytesRead));
    }
    return { ok: true, bytes: new Uint8Array(Buffer.concat(chunks, total)) };
  } finally {
    await fh.close();
  }
}

interface CollectContext {
  readonly limits: ResolvedLimits;
  readonly candidates: CandidateEntry[];
  readonly excluded: ExcludedItem[];
  readonly oversized: OversizedAttachment[];
}

const PRIVATE_FILE_REQUIRED_MODE = 0o600;
const DEFAULT_MAX_PORTABLE_CONFIG_BYTES = 256 * 1024;
const UTF8_STRICT_DECODER = new TextDecoder('utf-8', { fatal: true });

function hasPrefixBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix[i]) return false;
  }
  return true;
}

function hasAsciiAt(bytes: Uint8Array, offset: number, ascii: string): boolean {
  if (bytes.byteLength < offset + ascii.length) return false;
  for (let i = 0; i < ascii.length; i++) {
    if (bytes[offset + i] !== ascii.charCodeAt(i)) return false;
  }
  return true;
}

function isValidUtf8TextWithoutNul(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.byteLength; i++) {
    if (bytes[i] === 0x00) return false;
  }
  try {
    UTF8_STRICT_DECODER.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function matchesDeclaredMediaType(mediaType: string, bytes: Uint8Array): boolean {
  switch (mediaType) {
    case 'image/png':
      return hasPrefixBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/jpeg':
      return hasPrefixBytes(bytes, [0xff, 0xd8, 0xff]);
    case 'image/gif':
      return hasAsciiAt(bytes, 0, 'GIF87a') || hasAsciiAt(bytes, 0, 'GIF89a');
    case 'image/webp':
      return bytes.byteLength >= 12 && hasAsciiAt(bytes, 0, 'RIFF') && hasAsciiAt(bytes, 8, 'WEBP');
    case 'application/pdf':
      return hasAsciiAt(bytes, 0, '%PDF-');
    case 'audio/mpeg':
      return (
        hasAsciiAt(bytes, 0, 'ID3') ||
        (bytes.byteLength >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)
      );
    case 'audio/mp4':
      return bytes.byteLength >= 12 && hasAsciiAt(bytes, 4, 'ftyp');
    case 'audio/wav':
      return bytes.byteLength >= 12 && hasAsciiAt(bytes, 0, 'RIFF') && hasAsciiAt(bytes, 8, 'WAVE');
    case 'text/markdown':
    case 'text/plain':
    case 'text/csv':
      return isValidUtf8TextWithoutNul(bytes);
    default:
      return false;
  }
}

function assertPortableEntryName(
  name: string,
  source: 'personal-memory' | 'project-memory' | 'obsidian',
  logicalId: string,
  relativePath: string,
): void {
  if (
    name.length === 0 ||
    name === '.' ||
    name === '..' ||
    name.includes('\\') ||
    name.includes('/') ||
    CONTROL_CHAR_PATTERN.test(name) ||
    WINDOWS_DRIVE_PATTERN.test(name)
  ) {
    throw new KnowledgeSelectionError('path-traversal', { source, logicalId, relativePath });
  }
}

async function collectRegularFile(
  absPath: string,
  relPath: string,
  source: 'personal-memory' | 'project-memory' | 'obsidian',
  logicalId: string,
  ctx: CollectContext,
): Promise<void> {
  const fileName = relPath.split('/').pop() ?? relPath;
  assertPortableEntryName(fileName, source, logicalId, relPath);
  if (isInlineSyncMarkerName(fileName)) {
    throw new KnowledgeSelectionError('duplicate-sync-conflict', {
      source,
      logicalId,
      relativePath: relPath,
    });
  }
  if (isHiddenMachineFile(fileName)) {
    ctx.excluded.push({ source, logicalId, relativePath: relPath, reason: 'hidden-machine-file' });
    return;
  }

  const ext = extname(fileName).toLowerCase();
  const isMarkdown = ext === '.md';
  let kind: PortableEntryKind;
  let mediaType: string;
  let maxBytes: number;
  let oversizedReason: 'attachment-too-large' | 'markdown-too-large';

  if (isMarkdown) {
    kind = 'markdown';
    mediaType = 'text/markdown';
    maxBytes = ctx.limits.maxMarkdownBytes;
    oversizedReason = 'markdown-too-large';
  } else if (source === 'obsidian' && Object.prototype.hasOwnProperty.call(ALLOWED_ATTACHMENT_TYPES, ext)) {
    kind = 'attachment';
    mediaType = ALLOWED_ATTACHMENT_TYPES[ext]!;
    maxBytes = ctx.limits.maxAttachmentBytes;
    oversizedReason = 'attachment-too-large';
  } else {
    ctx.excluded.push({
      source,
      logicalId,
      relativePath: relPath,
      reason: 'unsupported-attachment-type',
    });
    return;
  }

  const readResult = await readBoundedRegularFile(absPath, maxBytes);
  if (!readResult.ok) {
    if (readResult.oversized) {
      ctx.oversized.push({
        source,
        logicalId,
        relativePath: relPath,
        mediaType,
        sizeBytes: readResult.sizeBytes,
        maxBytes,
        reason: oversizedReason,
      });
      ctx.excluded.push({
        source,
        logicalId,
        relativePath: relPath,
        reason: oversizedReason,
      });
      return;
    }
    if (readResult.symlink) {
      throw new KnowledgeSelectionError('symlink-escape', {
        source,
        logicalId,
        relativePath: relPath,
      });
    }
    if (readResult.hardlinkAlias) {
      throw new KnowledgeSelectionError('directory-alias', {
        source,
        logicalId,
        relativePath: relPath,
      });
    }
    return;
  }

  if (!matchesDeclaredMediaType(mediaType, readResult.bytes)) {
    ctx.excluded.push({
      source,
      logicalId,
      relativePath: relPath,
      reason: 'attachment-type-mismatch',
    });
    return;
  }

  ctx.candidates.push({
    source,
    logicalId,
    relativePath: relPath,
    kind,
    mediaType,
    bytes: readResult.bytes,
    sizeBytes: readResult.bytes.byteLength,
    digest: sha256Digest(readResult.bytes),
  });
}

function markerPresent(
  dirPath: string,
  source: KnowledgeSourceKind,
  logicalId: string,
  relativePath?: string,
): boolean {
  try {
    return hasDirectorySyncMarkerSync(dirPath);
  } catch (error) {
    if (error instanceof ObsidianLinkError && error.code === 'symlink-escape') {
      throw new KnowledgeSelectionError('symlink-escape', { source, logicalId, relativePath });
    }
    throw error;
  }
}

function existingSyncOverlap(
  canonicalRoot: string,
  existingSync: ExistingSyncProvider | null | undefined,
  existingSyncRoots: readonly string[] | undefined,
  source: KnowledgeSourceKind,
  logicalId: string,
): boolean {
  try {
    return detectExistingSyncOverlapSync(canonicalRoot, existingSync, existingSyncRoots) !== null;
  } catch (error) {
    if (error instanceof ObsidianLinkError && error.code === 'symlink-escape') {
      throw new KnowledgeSelectionError('symlink-escape', { source, logicalId });
    }
    throw error;
  }
}

async function walkDirectoryTree(
  dirAbs: string,
  dirRel: string,
  source: 'personal-memory' | 'project-memory' | 'obsidian',
  logicalId: string,
  ctx: CollectContext,
): Promise<void> {
  const entries = await readdir(dirAbs, { withFileTypes: true });
  entries.sort((a, b) => compareStrings(a.name, b.name));

  for (const entry of entries) {
    const childRel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
    const childAbs = join(dirAbs, entry.name);

    if (entry.isSymbolicLink()) {
      throw new KnowledgeSelectionError('symlink-escape', {
        source,
        logicalId,
        relativePath: childRel,
      });
    }

    assertPortableEntryName(entry.name, source, logicalId, childRel);

    if (isInlineSyncMarkerName(entry.name)) {
      throw new KnowledgeSelectionError('duplicate-sync-conflict', {
        source,
        logicalId,
        relativePath: childRel,
      });
    }

    if (entry.isDirectory()) {
      const excludedReason = classifyExcludedDirectory(entry.name);
      if (excludedReason !== null) {
        // 不进入禁区目录（零 readdir、零文件打开）
        ctx.excluded.push({
          source,
          logicalId,
          relativePath: childRel,
          reason: excludedReason,
        });
        continue;
      }
      const info = await lstat(childAbs);
      if (info.isSymbolicLink()) {
        throw new KnowledgeSelectionError('symlink-escape', {
          source,
          logicalId,
          relativePath: childRel,
        });
      }
      if (!info.isDirectory()) continue;
      if (markerPresent(childAbs, source, logicalId, childRel)) {
        throw new KnowledgeSelectionError('duplicate-sync-conflict', {
          source,
          logicalId,
          relativePath: childRel,
        });
      }
      await walkDirectoryTree(childAbs, childRel, source, logicalId, ctx);
      continue;
    }

    if (entry.isFile()) {
      await collectRegularFile(childAbs, childRel, source, logicalId, ctx);
      continue;
    }

    // 兜底检查（如未知 dirent 类型）：使用 lstat 确证，禁止软链
    const info = await lstat(childAbs);
    if (info.isSymbolicLink()) {
      throw new KnowledgeSelectionError('symlink-escape', {
        source,
        logicalId,
        relativePath: childRel,
      });
    }
    if (info.isDirectory()) {
      const excludedReason = classifyExcludedDirectory(entry.name);
      if (excludedReason !== null) {
        ctx.excluded.push({
          source,
          logicalId,
          relativePath: childRel,
          reason: excludedReason,
        });
        continue;
      }
      if (markerPresent(childAbs, source, logicalId, childRel)) {
        throw new KnowledgeSelectionError('duplicate-sync-conflict', {
          source,
          logicalId,
          relativePath: childRel,
        });
      }
      await walkDirectoryTree(childAbs, childRel, source, logicalId, ctx);
    } else if (info.isFile()) {
      await collectRegularFile(childAbs, childRel, source, logicalId, ctx);
    }
  }
}

async function collectScopedFilesystem(
  canonicalRoot: string,
  subpaths: readonly string[] | undefined,
  source: 'personal-memory' | 'project-memory' | 'obsidian',
  logicalId: string,
  ctx: CollectContext,
): Promise<void> {
  if (!subpaths) {
    await walkDirectoryTree(canonicalRoot, '', source, logicalId, ctx);
    return;
  }

  const validatedSubpaths = subpaths.map(sub => validateExplicitSubpath(sub, source, logicalId));

  for (const subpath of validatedSubpaths) {
    // 逐级 lstat 深入目标子路径：绝不 readdir 未选同级目录，先拒软链再查该目录级固定同步标记
    const segments = subpath.split('/');
    let cursorAbs = canonicalRoot;
    let cursorRel = '';
    let leafInfo;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      const isLast = i === segments.length - 1;
      cursorAbs = join(cursorAbs, seg);
      cursorRel = cursorRel ? `${cursorRel}/${seg}` : seg;
      try {
        leafInfo = await lstat(cursorAbs);
      } catch {
        throw new KnowledgeSelectionError('invalid-scope', {
          source,
          logicalId,
          relativePath: cursorRel,
        });
      }
      if (leafInfo.isSymbolicLink()) {
        throw new KnowledgeSelectionError('symlink-escape', {
          source,
          logicalId,
          relativePath: cursorRel,
        });
      }
      if (leafInfo.isDirectory()) {
        if (markerPresent(cursorAbs, source, logicalId, cursorRel)) {
          throw new KnowledgeSelectionError('duplicate-sync-conflict', {
            source,
            logicalId,
            relativePath: cursorRel,
          });
        }
      } else if (isLast && leafInfo.isFile()) {
        // 检查选中单文件同目录下对应的 iCloud 占位标记（仅单文件 lstat，绝不扫描兄弟）
        try {
          await lstat(join(dirname(cursorAbs), `.${seg}.icloud`));
          throw new KnowledgeSelectionError('duplicate-sync-conflict', {
            source,
            logicalId,
            relativePath: cursorRel,
          });
        } catch (error) {
          if (error instanceof KnowledgeSelectionError) throw error;
          const code =
            typeof error === 'object' && error !== null && 'code' in error
              ? String((error as { code?: unknown }).code)
              : '';
          if (code !== 'ENOENT' && code !== 'ENOTDIR') {
            throw new KnowledgeSelectionError('duplicate-sync-conflict', {
              source,
              logicalId,
              relativePath: cursorRel,
            });
          }
        }
      }
    }
    if (!leafInfo) continue;
    if (leafInfo.isDirectory()) {
      await walkDirectoryTree(cursorAbs, subpath, source, logicalId, ctx);
    } else if (leafInfo.isFile()) {
      await collectRegularFile(cursorAbs, subpath, source, logicalId, ctx);
    } else {
      throw new KnowledgeSelectionError('invalid-scope', {
        source,
        logicalId,
        relativePath: subpath,
      });
    }
  }
}

function canonicalJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalJsonValue);
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort(compareStrings)) {
      out[key] = canonicalJsonValue((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

async function readBoundedPrivateConfigFile(
  filePath: string,
  maxBytes: number,
): Promise<Buffer> {
  const fh = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await fh.stat();
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.uid !== process.getuid!() ||
      (info.mode & 0o777) !== PRIVATE_FILE_REQUIRED_MODE
    ) {
      throw new Error('unsafe-file');
    }
    if (info.size > maxBytes) {
      throw new Error('config-too-large');
    }
    const chunks: Buffer[] = [];
    let total = 0;
    const chunkSize = Math.min(65536, maxBytes + 1);
    while (true) {
      const remaining = maxBytes + 1 - total;
      const buf = Buffer.allocUnsafe(Math.min(chunkSize, remaining));
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        throw new Error('config-too-large');
      }
      chunks.push(buf.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, total);
  } finally {
    await fh.close();
  }
}

async function collectPortableConfigItem(
  item: PlannedPortable,
  ctx: CollectContext,
): Promise<void> {
  let rawDeclaration: unknown;
  if (item.filePath === undefined) {
    rawDeclaration = item.declaration;
  } else {
    const filePath = item.filePath;
    // 校验父目录非软链、无禁区祖先且无用户自建目录别名
    await validateRootDirectory(dirname(filePath), 'portable-config', item.logicalId);
    try {
      const fileBytes = await readBoundedPrivateConfigFile(
        filePath,
        Math.min(ctx.limits.maxMarkdownBytes, DEFAULT_MAX_PORTABLE_CONFIG_BYTES),
      );
      const text = fileBytes.toString('utf8');
      if (hasDuplicateJsonMembers(text)) {
        throw new Error('duplicate-json-member');
      }
      rawDeclaration = JSON.parse(text);
    } catch {
      throw new KnowledgeSelectionError('invalid-portable-config', {
        source: 'portable-config',
        logicalId: item.logicalId,
      });
    }
  }

  const parsed = portableDeclarationSchema.safeParse(rawDeclaration);
  if (!parsed.success) {
    throw new KnowledgeSelectionError('invalid-portable-config', {
      source: 'portable-config',
      logicalId: item.logicalId,
    });
  }

  if (parsed.data.resources.some(resource => resource.localOnly)) {
    throw new KnowledgeSelectionError('local-only-resource', {
      source: 'portable-config',
      logicalId: item.logicalId,
    });
  }

  const serialized = `${JSON.stringify(canonicalJsonValue(parsed.data), null, 2)}\n`;
  const bytes = new Uint8Array(Buffer.from(serialized, 'utf8'));
  ctx.candidates.push({
    source: 'portable-config',
    logicalId: item.logicalId,
    relativePath: item.relPath,
    kind: 'portable-config',
    mediaType: 'application/json',
    bytes,
    sizeBytes: bytes.byteLength,
    digest: sha256Digest(bytes),
  });
}

interface PlannedPortable {
  readonly logicalId: string;
  readonly relPath: string;
  readonly declaration?: unknown;
  readonly filePath?: string;
}

// 在首次读取前固定便携配置：内联声明立即复制为独立 JSON 快照，文件路径先完成全部同步校验。
function planPortableConfigItem(item: PortableConfigSelection): PlannedPortable {
  if (!isPlainRecord(item) || !isValidLogicalId(item.logicalId)) {
    throw new KnowledgeSelectionError('invalid-portable-config', { source: 'portable-config' });
  }
  assertOnlyAllowedKeys(item, ALLOWED_PORTABLE_CFG_KEYS, 'portable-config');
  const logicalId = item.logicalId;
  const hasDecl = item.declaration !== undefined;
  const hasFile = item.filePath !== undefined;
  if (hasDecl === hasFile) {
    throw new KnowledgeSelectionError('invalid-portable-config', { source: 'portable-config', logicalId });
  }

  let relPath = 'portable-config.json';
  if (item.relativePath !== undefined) {
    try {
      relPath = assertSafeRelativePath(item.relativePath, {
        requireMarkdown: false,
        rejectForbiddenSegments: true,
      });
    } catch (error) {
      if (error instanceof ObsidianLinkError) {
        const mapped: KnowledgeErrorCode =
          error.code === 'absolute-path'
            ? 'absolute-path'
            : error.code === 'path-traversal'
              ? 'path-traversal'
              : 'invalid-portable-config';
        throw new KnowledgeSelectionError(mapped, { source: 'portable-config', logicalId });
      }
      throw error;
    }
    if (extname(relPath).toLowerCase() !== '.json') {
      throw new KnowledgeSelectionError('invalid-portable-config', { source: 'portable-config', logicalId });
    }
  }

  if (hasDecl) {
    let declaration: unknown;
    try {
      declaration = JSON.parse(JSON.stringify(item.declaration));
    } catch {
      throw new KnowledgeSelectionError('invalid-portable-config', { source: 'portable-config', logicalId });
    }
    return Object.freeze({ logicalId, relPath, declaration });
  }

  const filePath = item.filePath;
  if (typeof filePath !== 'string' || !isAbsolute(filePath) || CONTROL_CHAR_PATTERN.test(filePath)) {
    throw new KnowledgeSelectionError('invalid-portable-config', { source: 'portable-config', logicalId });
  }
  if (filePath.includes('\\') || filePath.split('/').some(seg => seg === '.' || seg === '..')) {
    throw new KnowledgeSelectionError('path-traversal', { source: 'portable-config', logicalId });
  }
  const ancestorKind = findForbiddenAncestorKind(filePath);
  if (ancestorKind !== null) {
    throw new KnowledgeSelectionError(ancestorKind, { source: 'portable-config', logicalId });
  }
  if (isHiddenMachineFile(basename(filePath))) {
    throw new KnowledgeSelectionError('forbidden-directory', { source: 'portable-config', logicalId });
  }
  return Object.freeze({ logicalId, relPath, filePath });
}

function deduplicateExcluded(items: readonly ExcludedItem[]): readonly ExcludedItem[] {
  const seen = new Set<string>();
  const unique: ExcludedItem[] = [];
  for (const item of items) {
    const key = `${item.source}\0${item.logicalId}\0${item.relativePath}\0${item.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(Object.freeze({ ...item }));
  }
  unique.sort(
    (a, b) =>
      compareStrings(a.source, b.source) ||
      compareStrings(a.logicalId, b.logicalId) ||
      compareStrings(a.relativePath, b.relativePath) ||
      compareStrings(a.reason, b.reason),
  );
  return Object.freeze(unique);
}

function deduplicateOversized(
  items: readonly OversizedAttachment[],
): readonly OversizedAttachment[] {
  const seen = new Set<string>();
  const unique: OversizedAttachment[] = [];
  for (const item of items) {
    const key = `${item.source}\0${item.logicalId}\0${item.relativePath}\0${item.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(Object.freeze({ ...item }));
  }
  unique.sort(
    (a, b) =>
      compareStrings(a.source, b.source) ||
      compareStrings(a.logicalId, b.logicalId) ||
      compareStrings(a.relativePath, b.relativePath),
  );
  return Object.freeze(unique);
}

function assemblePortableSet(
  candidates: readonly CandidateEntry[],
  excluded: readonly ExcludedItem[],
  oversized: readonly OversizedAttachment[],
  blockedSources: readonly BlockedSource[],
  magpieMetaByGroup: ReadonlyMap<
    string,
    { readonly mergeSemantics: MagpieMergeSemantics; readonly mergeContractVerified: boolean }
  >,
): PortableSet {
  const groups = new Map<string, CandidateEntry[]>();
  for (const candidate of candidates) {
    const groupKey = `${candidate.source}\0${candidate.logicalId}`;
    const list = groups.get(groupKey) ?? [];
    list.push(candidate);
    groups.set(groupKey, list);
  }

  const finalEntries: PortableEntry[] = [];
  const deduplicated: DeduplicatedRecord[] = [];
  const conflicts: SelectionConflict[] = [];
  const summaries: SourceSummary[] = [];

  for (const groupKey of [...groups.keys()].sort(compareStrings)) {
    const list = groups.get(groupKey)!;
    const { source, logicalId } = list[0]!;
    const reconciled = reconcileLogicalGroup(source, logicalId, list);
    finalEntries.push(...reconciled.entries);
    deduplicated.push(...reconciled.deduplicated);
    conflicts.push(...reconciled.conflicts);

    const magpieMeta = magpieMetaByGroup.get(groupKey);
    summaries.push(
      Object.freeze(
        magpieMeta
          ? {
              source,
              logicalId,
              entryCount: reconciled.entries.length,
              totalBytes: reconciled.totalBytes,
              mergeSemantics: magpieMeta.mergeSemantics,
              mergeContractVerified: magpieMeta.mergeContractVerified,
            }
          : {
              source,
              logicalId,
              entryCount: reconciled.entries.length,
              totalBytes: reconciled.totalBytes,
            },
      ),
    );
  }

  finalEntries.sort(
    (a, b) =>
      compareStrings(a.source, b.source) ||
      compareStrings(a.logicalId, b.logicalId) ||
      compareStrings(a.relativePath, b.relativePath),
  );
  deduplicated.sort(
    (a, b) =>
      compareStrings(a.source, b.source) ||
      compareStrings(a.logicalId, b.logicalId) ||
      compareStrings(a.relativePath, b.relativePath),
  );
  conflicts.sort(
    (a, b) =>
      compareStrings(a.source, b.source) ||
      compareStrings(a.logicalId, b.logicalId) ||
      compareStrings(a.reason, b.reason) ||
      compareStrings(a.canonicalKey, b.canonicalKey),
  );

  const frozenExcluded = deduplicateExcluded(excluded);
  const frozenOversized = deduplicateOversized(oversized);
  const frozenConflicts = Object.freeze(conflicts);
  const frozenBlocked = Object.freeze(
    [...blockedSources]
      .sort(
        (a, b) =>
          compareStrings(a.source, b.source) ||
          compareStrings(a.logicalId, b.logicalId) ||
          compareStrings(a.reason, b.reason),
      )
      .map(b => Object.freeze({ ...b })),
  );
  const frozenDedup = Object.freeze(deduplicated);
  const manifestEntries = Object.freeze(
    finalEntries.map(({ bytes: _bytes, ...meta }) => Object.freeze(meta)),
  );
  const manifest: Manifest = Object.freeze({
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    entries: manifestEntries,
    sourceSummaries: Object.freeze(summaries),
    deduplicatedCount: frozenDedup.reduce((sum, rec) => sum + (rec.occurrences - 1), 0),
    excluded: frozenExcluded,
    oversizedAttachments: frozenOversized,
    conflicts: frozenConflicts,
    blockedSources: frozenBlocked,
  });

  return Object.freeze({
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    status: frozenConflicts.length === 0 && frozenBlocked.length === 0 ? 'ready' : 'blocked',
    manifest,
    entries: Object.freeze(finalEntries),
    deduplicated: frozenDedup,
    excluded: frozenExcluded,
    oversizedAttachments: frozenOversized,
    conflicts: frozenConflicts,
    blockedSources: frozenBlocked,
  });
}

export async function collectSelection(scope: Scope): Promise<PortableSet> {
  if (!isPlainRecord(scope)) {
    throw new KnowledgeSelectionError('invalid-scope');
  }
  for (const key of Object.keys(scope)) {
    if (!ALLOWED_SCOPE_KEYS.has(key)) {
      throw new KnowledgeSelectionError('forbidden-source');
    }
  }

  if (!Array.isArray(scope.selectedSources) || scope.selectedSources.length === 0) {
    throw new KnowledgeSelectionError('invalid-scope');
  }
  const selectedSet = new Set<KnowledgeSourceKind>();
  for (const source of scope.selectedSources) {
    if (
      typeof source !== 'string' ||
      !(KNOWLEDGE_SOURCES as readonly string[]).includes(source)
    ) {
      throw new KnowledgeSelectionError('forbidden-source');
    }
    selectedSet.add(source as KnowledgeSourceKind);
  }

  // 在任何文件系统或适配器访问之前，拦截未在 selectedSources 中勾选的来源
  if (scope.personalMemory !== undefined && !selectedSet.has('personal-memory')) {
    throw new KnowledgeSelectionError('unselected-source', { source: 'personal-memory' });
  }
  if (scope.projectMemory !== undefined && !selectedSet.has('project-memory')) {
    throw new KnowledgeSelectionError('unselected-source', { source: 'project-memory' });
  }
  if (scope.obsidian !== undefined && !selectedSet.has('obsidian')) {
    throw new KnowledgeSelectionError('unselected-source', { source: 'obsidian' });
  }
  if (scope.magpie !== undefined && !selectedSet.has('magpie-memory')) {
    throw new KnowledgeSelectionError('unselected-source', { source: 'magpie-memory' });
  }
  if (scope.portableConfig !== undefined && !selectedSet.has('portable-config')) {
    throw new KnowledgeSelectionError('unselected-source', { source: 'portable-config' });
  }

  // 首次 await 之前一次性校验并复制全部选区；之后只按此快照读取，调用方对象不被冻结也不再被读取。
  const limits = resolveLimits(scope.limits);
  const personal = selectedSet.has('personal-memory')
    ? planMarkdownMemories(scope.personalMemory, 'personal-memory')
    : [];
  const project = selectedSet.has('project-memory')
    ? planMarkdownMemories(scope.projectMemory, 'project-memory')
    : [];
  const vaults = selectedSet.has('obsidian') ? planObsidianVaults(scope.obsidian) : [];
  let magpieSelection: MagpieMemorySelection | undefined;
  if (selectedSet.has('magpie-memory') && scope.magpie !== undefined) {
    if (!isPlainRecord(scope.magpie)) {
      throw new KnowledgeSelectionError('invalid-scope', { source: 'magpie-memory' });
    }
    assertOnlyAllowedKeys(scope.magpie, ALLOWED_MAGPIE_SEL_KEYS, 'magpie-memory');
    magpieSelection = scope.magpie;
  }
  const magpieLock = lockMagpieSelection(magpieSelection);
  let portable: readonly PlannedPortable[] = [];
  if (selectedSet.has('portable-config')) {
    if (!Array.isArray(scope.portableConfig) || scope.portableConfig.length === 0) {
      throw new KnowledgeSelectionError('invalid-scope', { source: 'portable-config' });
    }
    portable = Object.freeze([...scope.portableConfig].map(planPortableConfigItem));
  }

  const ctx: CollectContext = {
    limits,
    candidates: [],
    excluded: [],
    oversized: [],
  };
  const blockedSources: BlockedSource[] = [];
  const magpieMetaByGroup = new Map<
    string,
    { readonly mergeSemantics: MagpieMergeSemantics; readonly mergeContractVerified: boolean }
  >();

  // 1–3. 个人记忆、项目记忆与 Obsidian 整库或选中子目录
  await collectMarkdownMemories(personal, ctx);
  await collectMarkdownMemories(project, ctx);
  await collectMarkdownMemories(vaults, ctx);

  // 4. Magpie 原生记忆（隔离合成能力契约，方法与选区快照由导出函数锁定并在每次等待后复核）
  if (selectedSet.has('magpie-memory')) {
    const outcome = await exportMagpieCandidates(
      magpieSelection,
      Math.min(limits.maxMarkdownBytes, DEFAULT_MAGPIE_MAX_ITEM_BYTES),
      () => scope.magpie,
      magpieLock,
    );
    if (!outcome.ok) {
      blockedSources.push(outcome.blocked);
    } else {
      magpieMetaByGroup.set(`magpie-memory\0${outcome.logicalId}`, {
        mergeSemantics: outcome.mergeSemantics,
        mergeContractVerified: outcome.mergeContractVerified,
      });
      for (const item of outcome.candidates) {
        ctx.candidates.push(item);
      }
    }
  }

  // 5. 可迁移便携配置（Task 15 严格声明）
  for (const cfg of portable) {
    await collectPortableConfigItem(cfg, ctx);
  }

  return assemblePortableSet(
    ctx.candidates,
    ctx.excluded,
    ctx.oversized,
    blockedSources,
    magpieMetaByGroup,
  );
}

// 在首次读取前固定 Obsidian 选区：复制库绑定、模式、子路径与同步范围。
function planObsidianVaults(
  selections: readonly ObsidianVaultSelection[] | undefined,
): readonly PlannedRoot[] {
  if (!Array.isArray(selections) || selections.length === 0) {
    throw new KnowledgeSelectionError('invalid-scope', { source: 'obsidian' });
  }
  return Object.freeze(
    [...selections].map(vaultSel => {
      if (!isPlainRecord(vaultSel)) {
        throw new KnowledgeSelectionError('invalid-scope', { source: 'obsidian' });
      }
      assertOnlyAllowedKeys(vaultSel, ALLOWED_OBSIDIAN_SEL_KEYS, 'obsidian');
      const parsedBinding = bindingSchema.safeParse(vaultSel.binding);
      if (
        !parsedBinding.success ||
        !isValidLogicalId(parsedBinding.data.vaultId) ||
        !isValidVaultName(parsedBinding.data.vaultName) ||
        !parsedBinding.data.rootPath
      ) {
        throw new KnowledgeSelectionError('invalid-scope', { source: 'obsidian' });
      }
      const binding = parsedBinding.data;
      const logicalId = binding.vaultId;
      const mode = vaultSel.mode;
      if (mode !== 'vault' && mode !== 'subpaths') {
        throw new KnowledgeSelectionError('invalid-scope', { source: 'obsidian', logicalId });
      }
      const subpaths = parseSubpathsArray(vaultSel.subpaths, 'obsidian', logicalId, mode === 'subpaths');
      if (mode === 'vault' && subpaths !== undefined && subpaths.length > 0) {
        throw new KnowledgeSelectionError('invalid-scope', { source: 'obsidian', logicalId });
      }
      return Object.freeze({
        source: 'obsidian' as const,
        logicalId,
        rootPath: binding.rootPath!,
        existingSync: binding.existingSync,
        existingSyncRoots: assertValidExistingSyncRoots(binding.existingSyncRoots, 'obsidian', logicalId),
        subpaths:
          mode === 'subpaths'
            ? Object.freeze(subpaths!.map(sub => validateExplicitSubpath(sub, 'obsidian', logicalId)))
            : undefined,
      });
    }),
  );
}
