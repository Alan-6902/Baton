import type { Binding, ExistingSyncProvider } from './obsidian.js';
import type { MagpieMemorySelection, MagpieMergeSemantics } from './magpie.js';

import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join } from 'node:path';
import { declaration as portableDeclarationSchema } from '../config/discover.js';
import { readPrivateFile } from '../storage.js';
import {
  DEFAULT_MAGPIE_MAX_ITEM_BYTES,
  exportMagpieCandidates,
  reconcileLogicalGroup,
} from './magpie.js';
import {
  assertSafeRelativePath,
  bindingSchema,
  detectExistingSyncOverlapSync,
  EXISTING_SYNC_PROVIDERS,
  isValidVaultName,
  LOGICAL_ID_PATTERN,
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

const CLI_PRIVATE_MULTI_SEGMENTS: readonly (readonly string[])[] = [
  ['.local', 'state', 'baton'],
  ['.config', 'baton'],
  ['.config', 'magpie'],
  ['.local', 'share', 'serena-native'],
];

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

function isCliPrivateHistoryPath(absPath: string): boolean {
  const segments = absPath
    .split('/')
    .filter(Boolean)
    .map(s => s.toLowerCase());
  for (const seg of segments) {
    if (CLI_PRIVATE_DIRS.has(seg)) return true;
  }
  for (const pattern of CLI_PRIVATE_MULTI_SEGMENTS) {
    for (let i = 0; i <= segments.length - pattern.length; i++) {
      let matched = true;
      for (let j = 0; j < pattern.length; j++) {
        if (segments[i + j] !== pattern[j]) {
          matched = false;
          break;
        }
      }
      if (matched) return true;
    }
  }
  return false;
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
  const rawSegments = rootPath.split('/').filter(Boolean);
  if (rawSegments.some(s => s === '.' || s === '..')) {
    throw new KnowledgeSelectionError('path-traversal', { source, logicalId });
  }
  if (isCliPrivateHistoryPath(rootPath)) {
    throw new KnowledgeSelectionError('cli-private-history', { source, logicalId });
  }
  const leaf = rawSegments[rawSegments.length - 1];
  if (leaf && classifyExcludedDirectory(leaf) !== null) {
    const reason = classifyExcludedDirectory(leaf);
    throw new KnowledgeSelectionError(
      reason === 'cli-private-history' ? 'cli-private-history' : 'forbidden-directory',
      { source, logicalId },
    );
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
  if (isCliPrivateHistoryPath(canonical)) {
    throw new KnowledgeSelectionError('cli-private-history', { source, logicalId });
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
  selections: readonly MarkdownMemorySelection[] | undefined,
  source: 'personal-memory' | 'project-memory',
  ctx: CollectContext,
): Promise<void> {
  if (!Array.isArray(selections) || selections.length === 0) {
    throw new KnowledgeSelectionError('invalid-scope', { source });
  }
  for (const sel of selections) {
    if (
      !isPlainRecord(sel) ||
      typeof sel.logicalId !== 'string' ||
      !LOGICAL_ID_PATTERN.test(sel.logicalId) ||
      typeof sel.rootPath !== 'string'
    ) {
      throw new KnowledgeSelectionError('invalid-scope', { source });
    }
    assertOnlyAllowedKeys(sel, ALLOWED_MARKDOWN_SEL_KEYS, source);
    const logicalId = sel.logicalId;
    const existingSync = parseExistingSyncProvider(sel.existingSync, source, logicalId);
    const existingSyncRoots = assertValidExistingSyncRoots(sel.existingSyncRoots, source, logicalId);
    const subpaths = parseSubpathsArray(sel.subpaths, source, logicalId, false);
    const canonicalRoot = await validateRootDirectory(sel.rootPath, source, logicalId);
    if (detectExistingSyncOverlapSync(canonicalRoot, existingSync, existingSyncRoots) !== null) {
      throw new KnowledgeSelectionError('duplicate-sync-conflict', { source, logicalId });
    }
    await collectScopedFilesystem(canonicalRoot, subpaths, source, logicalId, ctx);
  }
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

async function collectRegularFile(
  absPath: string,
  relPath: string,
  source: 'personal-memory' | 'project-memory' | 'obsidian',
  logicalId: string,
  ctx: CollectContext,
): Promise<void> {
  const fileName = relPath.split('/').pop() ?? relPath;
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
    // 逐级 lstat 深入目标子路径，绝不 readdir 未选同级目录，拦截任何中间或末段软链
    const segments = subpath.split('/');
    let cursorAbs = canonicalRoot;
    let cursorRel = '';
    let leafInfo;
    for (const seg of segments) {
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

async function collectPortableConfigItem(
  item: PortableConfigSelection,
  ctx: CollectContext,
): Promise<void> {
  if (!isPlainRecord(item) || typeof item.logicalId !== 'string' || !LOGICAL_ID_PATTERN.test(item.logicalId)) {
    throw new KnowledgeSelectionError('invalid-portable-config', { source: 'portable-config' });
  }
  assertOnlyAllowedKeys(item, ALLOWED_PORTABLE_CFG_KEYS, 'portable-config');
  const hasDecl = item.declaration !== undefined;
  const hasFile = item.filePath !== undefined;
  if (hasDecl === hasFile) {
    throw new KnowledgeSelectionError('invalid-portable-config', {
      source: 'portable-config',
      logicalId: item.logicalId,
    });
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
        throw new KnowledgeSelectionError(mapped, {
          source: 'portable-config',
          logicalId: item.logicalId,
        });
      }
      throw error;
    }
    if (extname(relPath).toLowerCase() !== '.json') {
      throw new KnowledgeSelectionError('invalid-portable-config', {
        source: 'portable-config',
        logicalId: item.logicalId,
      });
    }
  }

  let rawDeclaration: unknown;
  if (hasDecl) {
    rawDeclaration = item.declaration;
  } else {
    const filePath = item.filePath!;
    if (typeof filePath !== 'string' || !isAbsolute(filePath) || CONTROL_CHAR_PATTERN.test(filePath)) {
      throw new KnowledgeSelectionError('invalid-portable-config', {
        source: 'portable-config',
        logicalId: item.logicalId,
      });
    }
    if (filePath.split('/').some(seg => seg === '.' || seg === '..')) {
      throw new KnowledgeSelectionError('path-traversal', {
        source: 'portable-config',
        logicalId: item.logicalId,
      });
    }
    if (isCliPrivateHistoryPath(filePath)) {
      throw new KnowledgeSelectionError('cli-private-history', {
        source: 'portable-config',
        logicalId: item.logicalId,
      });
    }
    // 校验父目录非软链且无用户自建目录别名
    await validateRootDirectory(dirname(filePath), 'portable-config', item.logicalId);
    try {
      const fileBytes = await readPrivateFile(filePath);
      rawDeclaration = JSON.parse(fileBytes.toString('utf8'));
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
    relativePath: relPath,
    kind: 'portable-config',
    mediaType: 'application/json',
    bytes,
    sizeBytes: bytes.byteLength,
    digest: sha256Digest(bytes),
  });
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
  mergeSemanticsByGroup: ReadonlyMap<string, MagpieMergeSemantics>,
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

    const mergeSemantics = mergeSemanticsByGroup.get(groupKey);
    summaries.push(
      Object.freeze(
        mergeSemantics
          ? {
              source,
              logicalId,
              entryCount: reconciled.entries.length,
              totalBytes: reconciled.totalBytes,
              mergeSemantics,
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

  const limits = resolveLimits(scope.limits);
  const ctx: CollectContext = {
    limits,
    candidates: [],
    excluded: [],
    oversized: [],
  };
  const blockedSources: BlockedSource[] = [];
  const mergeSemanticsByGroup = new Map<string, MagpieMergeSemantics>();

  // 1. 个人 Markdown 记忆
  if (selectedSet.has('personal-memory')) {
    await collectMarkdownMemories(scope.personalMemory, 'personal-memory', ctx);
  }

  // 2. 项目 Markdown 记忆
  if (selectedSet.has('project-memory')) {
    await collectMarkdownMemories(scope.projectMemory, 'project-memory', ctx);
  }

  // 3. Obsidian 整库或选中子目录
  if (selectedSet.has('obsidian')) {
    if (!Array.isArray(scope.obsidian) || scope.obsidian.length === 0) {
      throw new KnowledgeSelectionError('invalid-scope', { source: 'obsidian' });
    }
    for (const vaultSel of scope.obsidian) {
      if (!isPlainRecord(vaultSel)) {
        throw new KnowledgeSelectionError('invalid-scope', { source: 'obsidian' });
      }
      assertOnlyAllowedKeys(vaultSel, ALLOWED_OBSIDIAN_SEL_KEYS, 'obsidian');
      const parsedBinding = bindingSchema.safeParse(vaultSel.binding);
      if (
        !parsedBinding.success ||
        !LOGICAL_ID_PATTERN.test(parsedBinding.data.vaultId) ||
        !isValidVaultName(parsedBinding.data.vaultName) ||
        !parsedBinding.data.rootPath
      ) {
        throw new KnowledgeSelectionError('invalid-scope', { source: 'obsidian' });
      }
      const binding = parsedBinding.data;
      const bindingRoot = binding.rootPath;
      if (!bindingRoot) {
        throw new KnowledgeSelectionError('invalid-scope', { source: 'obsidian' });
      }
      const logicalId = binding.vaultId;
      const existingSyncRoots = assertValidExistingSyncRoots(
        binding.existingSyncRoots,
        'obsidian',
        logicalId,
      );
      if (vaultSel.mode !== 'vault' && vaultSel.mode !== 'subpaths') {
        throw new KnowledgeSelectionError('invalid-scope', { source: 'obsidian', logicalId });
      }
      const subpaths = parseSubpathsArray(
        vaultSel.subpaths,
        'obsidian',
        logicalId,
        vaultSel.mode === 'subpaths',
      );
      if (vaultSel.mode === 'vault' && subpaths !== undefined && subpaths.length > 0) {
        throw new KnowledgeSelectionError('invalid-scope', { source: 'obsidian', logicalId });
      }

      const canonicalRoot = await validateRootDirectory(bindingRoot, 'obsidian', logicalId);
      if (
        detectExistingSyncOverlapSync(canonicalRoot, binding.existingSync, existingSyncRoots) !==
        null
      ) {
        throw new KnowledgeSelectionError('duplicate-sync-conflict', {
          source: 'obsidian',
          logicalId,
        });
      }
      await collectScopedFilesystem(
        canonicalRoot,
        vaultSel.mode === 'subpaths' ? subpaths : undefined,
        'obsidian',
        logicalId,
        ctx,
      );
    }
  }

  // 4. Magpie 原生记忆（隔离合成能力契约）
  if (selectedSet.has('magpie-memory')) {
    if (scope.magpie !== undefined) {
      if (!isPlainRecord(scope.magpie)) {
        throw new KnowledgeSelectionError('invalid-scope', { source: 'magpie-memory' });
      }
      assertOnlyAllowedKeys(scope.magpie, ALLOWED_MAGPIE_SEL_KEYS, 'magpie-memory');
    }
    const outcome = await exportMagpieCandidates(
      scope.magpie,
      Math.min(limits.maxMarkdownBytes, DEFAULT_MAGPIE_MAX_ITEM_BYTES),
    );
    if (!outcome.ok) {
      blockedSources.push(outcome.blocked);
    } else {
      mergeSemanticsByGroup.set(`magpie-memory\0${outcome.logicalId}`, outcome.mergeSemantics);
      for (const item of outcome.candidates) {
        ctx.candidates.push(item);
      }
    }
  }

  // 5. 可迁移便携配置（Task 15 严格声明）
  if (selectedSet.has('portable-config')) {
    if (!Array.isArray(scope.portableConfig) || scope.portableConfig.length === 0) {
      throw new KnowledgeSelectionError('invalid-scope', { source: 'portable-config' });
    }
    for (const cfg of scope.portableConfig) {
      await collectPortableConfigItem(cfg, ctx);
    }
  }

  return assemblePortableSet(
    ctx.candidates,
    ctx.excluded,
    ctx.oversized,
    blockedSources,
    mergeSemanticsByGroup,
  );
}
