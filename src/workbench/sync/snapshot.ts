import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  randomUUID,
  scrypt,
} from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { lstat, mkdir, open, readdir, readlink, realpath, rename, rm } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { hasDuplicateJsonMembers, MAGPIE_MERGE_SEMANTICS } from '../knowledge/magpie.js';
import {
  BLOCKED_SOURCE_REASONS,
  CONFLICT_REASONS,
  EXCLUSION_REASONS,
  KNOWLEDGE_SCHEMA_VERSION,
  KNOWLEDGE_SOURCES,
  PORTABLE_ENTRY_KINDS,
  type BlockedSource,
  type DeduplicatedRecord,
  type ExcludedItem,
  type KnowledgeSourceKind,
  type Manifest,
  type ManifestEntry,
  type OversizedAttachment,
  type PortableEntry,
  type PortableEntryKind,
  type PortableSet,
  type SelectionConflict,
  type SourceSummary,
} from '../knowledge/sources.js';
import {
  checkPrivateDirectory,
  PRIVATE_FILE_MODE,
  writePrivateFileAtomic,
} from '../storage.js';
import { parsePortableConfigBytes } from './portable.js';

const SNAPSHOT_PRIVATE_DIR_MODE = 0o700;

export const SNAPSHOT_FORMAT_VERSION = 1 as const;
export const SNAPSHOT_CIPHER = 'aes-256-gcm' as const;
export const SNAPSHOT_KDF_ALGORITHMS = ['scrypt', 'hkdf-sha256'] as const;
export type SnapshotKdfAlgorithm = (typeof SNAPSHOT_KDF_ALGORITHMS)[number];

export const SNAPSHOT_SECTIONS = ['content', 'config'] as const;
export type SnapshotSection = (typeof SNAPSHOT_SECTIONS)[number];

export const KEY_REF_KINDS = ['snapshot-key', 'device-auth'] as const;
export type KeyRefKind = (typeof KEY_REF_KINDS)[number];

export const KEY_REF_DERIVATIONS = ['raw-key', 'passphrase'] as const;
export type KeyRefDerivation = (typeof KEY_REF_DERIVATIONS)[number];

export const NONCE_BYTES = 12;
export const AUTH_TAG_BYTES = 16;
export const SALT_BYTES = 16;
export const KEY_BYTES = 32;

export const DEFAULT_SCRYPT_N = 16_384;
export const MIN_SCRYPT_N = 16_384;
export const MAX_SCRYPT_N = 131_072;
export const DEFAULT_SCRYPT_R = 8;
export const MAX_SCRYPT_R = 16;
export const DEFAULT_SCRYPT_P = 1;
export const MAX_SCRYPT_P = 4;
export const SCRYPT_MAXMEM = 64 * 1024 * 1024;

export const DEFAULT_CHUNK_SIZE_BYTES = 64 * 1024;
export const MIN_CHUNK_SIZE_BYTES = 256;
export const DEFAULT_MAX_CHUNKS = 4096;
export const HARD_MAX_CHUNKS = 8192;
export const DEFAULT_MAX_CHUNK_BYTES = 1024 * 1024;
export const HARD_MAX_CHUNK_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
export const HARD_MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
export const DEFAULT_MAX_TOTAL_PLAINTEXT_BYTES = 32 * 1024 * 1024;
export const HARD_MAX_TOTAL_PLAINTEXT_BYTES = 64 * 1024 * 1024;
export const DEFAULT_MAX_ENTRIES = 10_000;
export const HARD_MAX_ENTRIES = 20_000;
export const ACTIVE_RECORD_SCHEMA_VERSION = 1 as const;

export const SNAPSHOT_ERROR_CODES = [
  'invalid-key-ref',
  'wrong-key-kind',
  'unregistered-key-ref',
  'invalid-portable-set',
  'portable-set-not-ready',
  'unsafe-portable-config',
  'invalid-snapshot-format',
  'unsupported-format-version',
  'unsafe-kdf-params',
  'resource-limit-exceeded',
  'duplicate-nonce',
  'chunk-count-mismatch',
  'chunk-order-mismatch',
  'decryption-failed',
  'integrity-mismatch',
  'unsafe-storage-directory',
  'snapshot-not-found',
  'snapshot-conflict',
] as const;
export type SnapshotErrorCode = (typeof SNAPSHOT_ERROR_CODES)[number];

export class SnapshotError extends Error {
  readonly code: SnapshotErrorCode;

  constructor(code: SnapshotErrorCode) {
    // 错误消息只含固定枚举码，严禁回显口令、密钥、路径、文件名或正文标记
    super(`snapshot error: ${code}`);
    this.name = 'SnapshotError';
    this.code = code;
  }
}

/** 只存在本机的不透明密钥句柄，不包含原始密钥或口令，禁止随包导出。 */
export interface KeyRef {
  readonly kind: KeyRefKind;
  readonly keyId: string;
  readonly handleId: string;
  readonly derivation: KeyRefDerivation;
  readonly localOnly: true;
  readonly exportable: false;
}

export interface LocalKeyStore {
  registerRawKey(keyId: string, rawKey: Uint8Array): KeyRef;
  registerPassphrase(keyId: string, passphrase: string | Uint8Array): KeyRef;
  registerDeviceAuth(keyId: string, credential: Uint8Array): KeyRef;
  revoke(ref: KeyRef): void;
  has(ref: KeyRef): boolean;
  clear(): void;
}

export interface SnapshotKdfHeader {
  readonly algorithm: SnapshotKdfAlgorithm;
  readonly saltBase64: string;
  readonly keyLength: typeof KEY_BYTES;
  readonly n?: number;
  readonly r?: number;
  readonly p?: number;
}

export interface SnapshotDeclaredLimits {
  readonly maxChunkBytes: number;
  readonly totalPlaintextBytes: number;
}

export interface SealedBox {
  readonly nonceBase64: string;
  readonly tagBase64: string;
  readonly ciphertextBase64: string;
}

export interface SealedChunk extends SealedBox {
  readonly index: number;
  readonly section: SnapshotSection;
}

/**
 * 加密快照的独立分层结构：
 * - 顶层结构版本与非敏感公开头
 * - 独立认证加密的清单 encryptedManifest
 * - 独立认证分块数组 chunks（内容块与可携带配置块严格分离）
 */
export interface SealedSnapshot {
  readonly formatVersion: typeof SNAPSHOT_FORMAT_VERSION;
  readonly snapshotId: string;
  readonly cipher: typeof SNAPSHOT_CIPHER;
  readonly kdf: SnapshotKdfHeader;
  readonly chunkCount: number;
  readonly contentChunkCount: number;
  readonly configChunkCount: number;
  readonly limits: SnapshotDeclaredLimits;
  readonly encryptedManifest: SealedBox;
  readonly chunks: readonly SealedChunk[];
}

export interface SealSnapshotOptions {
  readonly chunkSizeBytes?: number;
  readonly scryptN?: number;
  readonly scryptR?: number;
  readonly scryptP?: number;
}

export interface OpenSnapshotOptions {
  readonly maxChunks?: number;
  readonly maxChunkBytes?: number;
  readonly maxManifestBytes?: number;
  readonly maxTotalPlaintextBytes?: number;
  readonly maxEntries?: number;
}

export interface SnapshotActivationRecord {
  readonly schemaVersion: typeof ACTIVE_RECORD_SCHEMA_VERSION;
  readonly activeSnapshotId: string;
  readonly previousSnapshotId?: string;
  readonly activeManifestDigest: string;
  readonly previousManifestDigest?: string;
  readonly committedAt: string;
}

export interface SnapshotStore {
  commitVerifiedSnapshot(
    blob: SealedSnapshot,
    key: KeyRef,
    options?: OpenSnapshotOptions,
  ): Promise<SnapshotActivationRecord>;
  loadActiveSnapshot(key: KeyRef, options?: OpenSnapshotOptions): Promise<PortableSet>;
  loadPreviousSnapshot(key: KeyRef, options?: OpenSnapshotOptions): Promise<PortableSet | null>;
  readActiveRecord(): Promise<SnapshotActivationRecord | null>;
}

interface LocalSecretRecord {
  readonly storeToken: symbol;
  readonly kind: KeyRefKind;
  readonly derivation: KeyRefDerivation;
  readonly secret: Buffer;
  revoked: boolean;
}

interface ChunkDescriptor {
  readonly index: number;
  readonly section: SnapshotSection;
  readonly plaintextSize: number;
  readonly plaintextSha256: string;
  readonly ciphertextSha256: string;
  readonly nonceBase64: string;
  readonly tagBase64: string;
}

interface EntrySpan {
  readonly entryIndex: number;
  readonly id: string;
  readonly section: SnapshotSection;
  readonly offset: number;
  readonly byteLength: number;
  readonly digest: string;
}

interface InnerManifestPayload {
  readonly schemaVersion: typeof SNAPSHOT_FORMAT_VERSION;
  readonly snapshotId: string;
  readonly portableMeta: {
    readonly schemaVersion: typeof KNOWLEDGE_SCHEMA_VERSION;
    readonly status: 'ready';
    readonly manifest: Manifest;
    readonly deduplicated: readonly DeduplicatedRecord[];
    readonly excluded: readonly ExcludedItem[];
    readonly oversizedAttachments: readonly OversizedAttachment[];
    readonly conflicts: readonly SelectionConflict[];
    readonly blockedSources: readonly BlockedSource[];
  };
  readonly entrySpans: readonly EntrySpan[];
  readonly chunkDescriptors: readonly ChunkDescriptor[];
}

const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HANDLE_ID_PATTERN = /^local-key-[0-9a-f]{32}$/;
const SNAPSHOT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STRICT_BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;
const SHA256_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const UTF8_STRICT_DECODER = new TextDecoder('utf-8', { fatal: true });

const SOURCE_SET = new Set<string>(KNOWLEDGE_SOURCES);
const KIND_SET = new Set<string>(PORTABLE_ENTRY_KINDS);
const EXCLUSION_REASON_SET = new Set<string>(EXCLUSION_REASONS);
const CONFLICT_REASON_SET = new Set<string>(CONFLICT_REASONS);
const BLOCKED_REASON_SET = new Set<string>(BLOCKED_SOURCE_REASONS);
const MAGPIE_MERGE_SET = new Set<string>(MAGPIE_MERGE_SEMANTICS);

// 仅允许当前进程内由 createLocalKeyStore 签发的真实 KeyRef 实例解析本机密钥材料
const LOCAL_KEY_BINDINGS = new WeakMap<KeyRef, LocalSecretRecord>();
const STORE_LOCKS = new Map<string, Promise<void>>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertStrictPlainKeys(
  value: unknown,
  allowed: readonly string[],
  errorCode: SnapshotErrorCode,
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new SnapshotError(errorCode);
  }
  const allowedSet = new Set<string>(allowed);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowedSet.has(key)) {
      throw new SnapshotError(errorCode);
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || desc.get !== undefined || desc.set !== undefined) {
      throw new SnapshotError(errorCode);
    }
  }
  return value;
}

function canonicalJson(value: unknown): string {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      return v.map(walk);
    }
    if (typeof v === 'object' && v !== null) {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        const child = (v as Record<string, unknown>)[k];
        if (child !== undefined) {
          out[k] = walk(child);
        }
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(walk(value));
}

function sha256Hex(data: Uint8Array | Buffer): string {
  return `sha256:${createHash('sha256').update(data).digest('hex')}`;
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

function decodedBase64Length(encoded: string, errorCode: SnapshotErrorCode): number {
  if (typeof encoded !== 'string' || encoded.length % 4 !== 0 || !STRICT_BASE64_PATTERN.test(encoded)) {
    throw new SnapshotError(errorCode);
  }
  if (encoded.length === 0) return 0;
  let padding = 0;
  if (encoded.endsWith('==')) padding = 2;
  else if (encoded.endsWith('=')) padding = 1;
  return (encoded.length / 4) * 3 - padding;
}

function decodeStrictBase64(
  encoded: string,
  errorCode: SnapshotErrorCode,
  expectedBytes?: number,
): Buffer {
  const expectedLen = decodedBase64Length(encoded, errorCode);
  if (expectedBytes !== undefined && expectedLen !== expectedBytes) {
    throw new SnapshotError(errorCode);
  }
  const buf = Buffer.from(encoded, 'base64');
  if (buf.byteLength !== expectedLen || buf.toString('base64') !== encoded) {
    throw new SnapshotError(errorCode);
  }
  return buf;
}

function assertSafeRelativeMetaPath(rel: unknown, errorCode: SnapshotErrorCode): string {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > 1024) {
    throw new SnapshotError(errorCode);
  }
  if (
    CONTROL_CHAR_PATTERN.test(rel) ||
    rel.includes('\\') ||
    rel.startsWith('/') ||
    rel.startsWith('~/') ||
    /^[A-Za-z]:/.test(rel)
  ) {
    throw new SnapshotError(errorCode);
  }
  const parts = rel.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') {
      throw new SnapshotError(errorCode);
    }
  }
  return rel;
}

function assertSafeLogicalMetaString(val: unknown, errorCode: SnapshotErrorCode): string {
  if (typeof val !== 'string' || val.length === 0 || val.length > 256 || CONTROL_CHAR_PATTERN.test(val)) {
    throw new SnapshotError(errorCode);
  }
  if (val.startsWith('/') || val.startsWith('~/') || /^[A-Za-z]:[\\/]/.test(val) || val.includes('..')) {
    throw new SnapshotError(errorCode);
  }
  return val;
}

function isAllZeroBytes(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.byteLength; i++) {
    if (bytes[i] !== 0) return false;
  }
  return true;
}

function assertValidKeyId(keyId: string): void {
  if (typeof keyId !== 'string' || !KEY_ID_PATTERN.test(keyId) || keyId.includes('..')) {
    throw new SnapshotError('invalid-key-ref');
  }
}

/** 创建仅存于内存的隔离本机密钥存储替身，不访问真实系统钥匙串。 */
export function createLocalKeyStore(): LocalKeyStore {
  const storeToken = Symbol('baton-local-key-store');
  const activeRefs = new Set<KeyRef>();

  const register = (
    kind: KeyRefKind,
    keyId: string,
    derivation: KeyRefDerivation,
    secretBytes: Buffer,
  ): KeyRef => {
    const ref: KeyRef = Object.freeze({
      kind,
      keyId,
      handleId: `local-key-${randomBytes(16).toString('hex')}`,
      derivation,
      localOnly: true as const,
      exportable: false as const,
    });
    LOCAL_KEY_BINDINGS.set(ref, {
      storeToken,
      kind,
      derivation,
      secret: secretBytes,
      revoked: false,
    });
    activeRefs.add(ref);
    return ref;
  };

  return {
    registerRawKey(keyId: string, rawKey: Uint8Array): KeyRef {
      assertValidKeyId(keyId);
      if (!(rawKey instanceof Uint8Array) || rawKey.byteLength !== KEY_BYTES || isAllZeroBytes(rawKey)) {
        throw new SnapshotError('invalid-key-ref');
      }
      return register('snapshot-key', keyId, 'raw-key', Buffer.from(rawKey));
    },
    registerPassphrase(keyId: string, passphrase: string | Uint8Array): KeyRef {
      assertValidKeyId(keyId);
      const buf =
        typeof passphrase === 'string'
          ? Buffer.from(passphrase, 'utf8')
          : passphrase instanceof Uint8Array
            ? Buffer.from(passphrase)
            : null;
      if (!buf || buf.byteLength < 8 || buf.byteLength > 1024) {
        if (buf) buf.fill(0);
        throw new SnapshotError('invalid-key-ref');
      }
      return register('snapshot-key', keyId, 'passphrase', buf);
    },
    registerDeviceAuth(keyId: string, credential: Uint8Array): KeyRef {
      assertValidKeyId(keyId);
      if (!(credential instanceof Uint8Array) || credential.byteLength === 0 || credential.byteLength > 4096) {
        throw new SnapshotError('invalid-key-ref');
      }
      return register('device-auth', keyId, 'raw-key', Buffer.from(credential));
    },
    revoke(ref: KeyRef): void {
      const rec = LOCAL_KEY_BINDINGS.get(ref);
      if (!rec || rec.storeToken !== storeToken) {
        return;
      }
      rec.revoked = true;
      rec.secret.fill(0);
      LOCAL_KEY_BINDINGS.delete(ref);
      activeRefs.delete(ref);
    },
    has(ref: KeyRef): boolean {
      const rec = LOCAL_KEY_BINDINGS.get(ref);
      return Boolean(rec && rec.storeToken === storeToken && !rec.revoked);
    },
    clear(): void {
      for (const ref of activeRefs) {
        const rec = LOCAL_KEY_BINDINGS.get(ref);
        if (rec) {
          rec.revoked = true;
          rec.secret.fill(0);
          LOCAL_KEY_BINDINGS.delete(ref);
        }
      }
      activeRefs.clear();
    },
  };
}

function resolveSnapshotKey(key: KeyRef): { derivation: KeyRefDerivation; secretCopy: Buffer } {
  if (!isPlainObject(key)) {
    throw new SnapshotError('invalid-key-ref');
  }
  if (key.localOnly !== true || key.exportable !== false) {
    throw new SnapshotError('invalid-key-ref');
  }
  if (typeof key.handleId !== 'string' || !HANDLE_ID_PATTERN.test(key.handleId)) {
    throw new SnapshotError('invalid-key-ref');
  }
  if (typeof key.keyId !== 'string' || !KEY_ID_PATTERN.test(key.keyId)) {
    throw new SnapshotError('invalid-key-ref');
  }
  if (key.kind === 'device-auth') {
    throw new SnapshotError('wrong-key-kind');
  }
  if (key.kind !== 'snapshot-key') {
    throw new SnapshotError('invalid-key-ref');
  }
  const rec = LOCAL_KEY_BINDINGS.get(key);
  if (!rec || rec.revoked) {
    throw new SnapshotError('unregistered-key-ref');
  }
  if (rec.kind !== 'snapshot-key') {
    throw new SnapshotError('wrong-key-kind');
  }
  if (rec.derivation !== key.derivation) {
    throw new SnapshotError('invalid-key-ref');
  }
  return {
    derivation: rec.derivation,
    secretCopy: Buffer.from(rec.secret),
  };
}

function deriveScryptKey(
  passphrase: Buffer,
  salt: Buffer,
  n: number,
  r: number,
  p: number,
): Promise<Buffer> {
  return new Promise((resolvePromise, rejectPromise) => {
    scrypt(passphrase, salt, KEY_BYTES, { N: n, r, p, maxmem: SCRYPT_MAXMEM }, (err, derived) => {
      if (err) {
        rejectPromise(new SnapshotError('decryption-failed'));
        return;
      }
      resolvePromise(derived);
    });
  });
}

function deriveSubkey(rootKey: Buffer, salt: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', rootKey, salt, Buffer.from(info, 'utf8'), KEY_BYTES));
}

function validateScryptParams(n: number, r: number, p: number): void {
  if (
    !Number.isInteger(n) ||
    !isPowerOfTwo(n) ||
    n < MIN_SCRYPT_N ||
    n > MAX_SCRYPT_N ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > MAX_SCRYPT_R ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > MAX_SCRYPT_P
  ) {
    throw new SnapshotError('unsafe-kdf-params');
  }
  // Node OpenSSL scrypt 内存公式约为 128 * N * r
  if (128 * n * r > SCRYPT_MAXMEM) {
    throw new SnapshotError('unsafe-kdf-params');
  }
}

function validateManifestEntryMeta(raw: unknown, errorCode: SnapshotErrorCode): ManifestEntry {
  const obj = assertStrictPlainKeys(
    raw,
    ['id', 'source', 'logicalId', 'relativePath', 'kind', 'mediaType', 'sizeBytes', 'digest'],
    errorCode,
  );
  const id = assertSafeLogicalMetaString(obj.id, errorCode);
  if (typeof obj.source !== 'string' || !SOURCE_SET.has(obj.source)) {
    throw new SnapshotError(errorCode);
  }
  const source = obj.source as KnowledgeSourceKind;
  const logicalId = assertSafeLogicalMetaString(obj.logicalId, errorCode);
  const relativePath = assertSafeRelativeMetaPath(obj.relativePath, errorCode);
  if (typeof obj.kind !== 'string' || !KIND_SET.has(obj.kind)) {
    throw new SnapshotError(errorCode);
  }
  const kind = obj.kind as PortableEntryKind;
  // 便携配置与笔记内容分类必须一致，禁止伪装互混
  if ((source === 'portable-config') !== (kind === 'portable-config')) {
    throw new SnapshotError(errorCode);
  }
  if (
    typeof obj.mediaType !== 'string' ||
    !/^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i.test(obj.mediaType)
  ) {
    throw new SnapshotError(errorCode);
  }
  if (
    typeof obj.sizeBytes !== 'number' ||
    !Number.isInteger(obj.sizeBytes) ||
    obj.sizeBytes < 0 ||
    obj.sizeBytes > HARD_MAX_TOTAL_PLAINTEXT_BYTES
  ) {
    throw new SnapshotError(errorCode);
  }
  if (typeof obj.digest !== 'string' || !SHA256_DIGEST_PATTERN.test(obj.digest)) {
    throw new SnapshotError(errorCode);
  }
  return Object.freeze({
    id,
    source,
    logicalId,
    relativePath,
    kind,
    mediaType: obj.mediaType,
    sizeBytes: obj.sizeBytes,
    digest: obj.digest,
  });
}

function validateSourceSummary(raw: unknown, errorCode: SnapshotErrorCode): SourceSummary {
  const obj = assertStrictPlainKeys(
    raw,
    ['source', 'logicalId', 'entryCount', 'totalBytes', 'mergeSemantics', 'mergeContractVerified'],
    errorCode,
  );
  if (typeof obj.source !== 'string' || !SOURCE_SET.has(obj.source)) {
    throw new SnapshotError(errorCode);
  }
  const logicalId = assertSafeLogicalMetaString(obj.logicalId, errorCode);
  if (
    typeof obj.entryCount !== 'number' ||
    !Number.isInteger(obj.entryCount) ||
    obj.entryCount < 0 ||
    typeof obj.totalBytes !== 'number' ||
    !Number.isInteger(obj.totalBytes) ||
    obj.totalBytes < 0
  ) {
    throw new SnapshotError(errorCode);
  }
  let mergeSemantics: SourceSummary['mergeSemantics'];
  if (obj.mergeSemantics !== undefined) {
    if (typeof obj.mergeSemantics !== 'string' || !MAGPIE_MERGE_SET.has(obj.mergeSemantics)) {
      throw new SnapshotError(errorCode);
    }
    mergeSemantics = obj.mergeSemantics as SourceSummary['mergeSemantics'];
  }
  let mergeContractVerified: boolean | undefined;
  if (obj.mergeContractVerified !== undefined) {
    if (typeof obj.mergeContractVerified !== 'boolean') {
      throw new SnapshotError(errorCode);
    }
    mergeContractVerified = obj.mergeContractVerified;
  }
  return Object.freeze({
    source: obj.source as KnowledgeSourceKind,
    logicalId,
    entryCount: obj.entryCount,
    totalBytes: obj.totalBytes,
    ...(mergeSemantics !== undefined ? { mergeSemantics } : {}),
    ...(mergeContractVerified !== undefined ? { mergeContractVerified } : {}),
  });
}

function validateDeduplicatedRecord(raw: unknown, errorCode: SnapshotErrorCode): DeduplicatedRecord {
  const obj = assertStrictPlainKeys(
    raw,
    ['source', 'logicalId', 'relativePath', 'digest', 'occurrences'],
    errorCode,
  );
  if (typeof obj.source !== 'string' || !SOURCE_SET.has(obj.source)) {
    throw new SnapshotError(errorCode);
  }
  const logicalId = assertSafeLogicalMetaString(obj.logicalId, errorCode);
  const relativePath = assertSafeRelativeMetaPath(obj.relativePath, errorCode);
  if (typeof obj.digest !== 'string' || !SHA256_DIGEST_PATTERN.test(obj.digest)) {
    throw new SnapshotError(errorCode);
  }
  if (typeof obj.occurrences !== 'number' || !Number.isInteger(obj.occurrences) || obj.occurrences < 2) {
    throw new SnapshotError(errorCode);
  }
  return Object.freeze({
    source: obj.source as KnowledgeSourceKind,
    logicalId,
    relativePath,
    digest: obj.digest,
    occurrences: obj.occurrences,
  });
}

function validateExcludedItem(raw: unknown, errorCode: SnapshotErrorCode): ExcludedItem {
  const obj = assertStrictPlainKeys(raw, ['source', 'logicalId', 'relativePath', 'reason'], errorCode);
  if (typeof obj.source !== 'string' || !SOURCE_SET.has(obj.source)) {
    throw new SnapshotError(errorCode);
  }
  const logicalId = assertSafeLogicalMetaString(obj.logicalId, errorCode);
  const relativePath = assertSafeRelativeMetaPath(obj.relativePath, errorCode);
  if (typeof obj.reason !== 'string' || !EXCLUSION_REASON_SET.has(obj.reason)) {
    throw new SnapshotError(errorCode);
  }
  return Object.freeze({
    source: obj.source as KnowledgeSourceKind,
    logicalId,
    relativePath,
    reason: obj.reason as ExcludedItem['reason'],
  });
}

function validateOversizedAttachment(raw: unknown, errorCode: SnapshotErrorCode): OversizedAttachment {
  const obj = assertStrictPlainKeys(
    raw,
    ['source', 'logicalId', 'relativePath', 'mediaType', 'sizeBytes', 'maxBytes', 'reason'],
    errorCode,
  );
  if (typeof obj.source !== 'string' || !SOURCE_SET.has(obj.source)) {
    throw new SnapshotError(errorCode);
  }
  const logicalId = assertSafeLogicalMetaString(obj.logicalId, errorCode);
  const relativePath = assertSafeRelativeMetaPath(obj.relativePath, errorCode);
  if (
    typeof obj.mediaType !== 'string' ||
    !/^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i.test(obj.mediaType)
  ) {
    throw new SnapshotError(errorCode);
  }
  if (
    typeof obj.sizeBytes !== 'number' ||
    !Number.isInteger(obj.sizeBytes) ||
    obj.sizeBytes < 0 ||
    typeof obj.maxBytes !== 'number' ||
    !Number.isInteger(obj.maxBytes) ||
    obj.maxBytes < 0
  ) {
    throw new SnapshotError(errorCode);
  }
  if (obj.reason !== 'attachment-too-large' && obj.reason !== 'markdown-too-large') {
    throw new SnapshotError(errorCode);
  }
  return Object.freeze({
    source: obj.source as KnowledgeSourceKind,
    logicalId,
    relativePath,
    mediaType: obj.mediaType,
    sizeBytes: obj.sizeBytes,
    maxBytes: obj.maxBytes,
    reason: obj.reason,
  });
}

function validateConflict(raw: unknown, errorCode: SnapshotErrorCode): SelectionConflict {
  const obj = assertStrictPlainKeys(
    raw,
    ['source', 'logicalId', 'reason', 'canonicalKey', 'paths', 'digests'],
    errorCode,
  );
  if (typeof obj.source !== 'string' || !SOURCE_SET.has(obj.source)) {
    throw new SnapshotError(errorCode);
  }
  if (typeof obj.reason !== 'string' || !CONFLICT_REASON_SET.has(obj.reason)) {
    throw new SnapshotError(errorCode);
  }
  if (!Array.isArray(obj.paths) || !Array.isArray(obj.digests)) {
    throw new SnapshotError(errorCode);
  }
  return Object.freeze({
    source: obj.source as KnowledgeSourceKind,
    logicalId: assertSafeLogicalMetaString(obj.logicalId, errorCode),
    reason: obj.reason as SelectionConflict['reason'],
    canonicalKey: assertSafeLogicalMetaString(obj.canonicalKey, errorCode),
    paths: Object.freeze(obj.paths.map(p => assertSafeRelativeMetaPath(p, errorCode))),
    digests: Object.freeze(
      obj.digests.map(d => {
        if (typeof d !== 'string' || !SHA256_DIGEST_PATTERN.test(d)) {
          throw new SnapshotError(errorCode);
        }
        return d;
      }),
    ),
  });
}

function validateBlockedSource(raw: unknown, errorCode: SnapshotErrorCode): BlockedSource {
  const obj = assertStrictPlainKeys(raw, ['source', 'logicalId', 'reason'], errorCode);
  if (typeof obj.source !== 'string' || !SOURCE_SET.has(obj.source)) {
    throw new SnapshotError(errorCode);
  }
  if (typeof obj.reason !== 'string' || !BLOCKED_REASON_SET.has(obj.reason)) {
    throw new SnapshotError(errorCode);
  }
  return Object.freeze({
    source: obj.source as KnowledgeSourceKind,
    logicalId: assertSafeLogicalMetaString(obj.logicalId, errorCode),
    reason: obj.reason as BlockedSource['reason'],
  });
}

function validateManifestObject(raw: unknown, errorCode: SnapshotErrorCode, maxEntries: number): Manifest {
  const obj = assertStrictPlainKeys(
    raw,
    [
      'schemaVersion',
      'entries',
      'sourceSummaries',
      'deduplicatedCount',
      'excluded',
      'oversizedAttachments',
      'conflicts',
      'blockedSources',
    ],
    errorCode,
  );
  if (obj.schemaVersion !== KNOWLEDGE_SCHEMA_VERSION) {
    throw new SnapshotError(errorCode);
  }
  if (
    !Array.isArray(obj.entries) ||
    !Array.isArray(obj.sourceSummaries) ||
    !Array.isArray(obj.excluded) ||
    !Array.isArray(obj.oversizedAttachments) ||
    !Array.isArray(obj.conflicts) ||
    !Array.isArray(obj.blockedSources)
  ) {
    throw new SnapshotError(errorCode);
  }
  if (obj.entries.length > maxEntries) {
    throw new SnapshotError('resource-limit-exceeded');
  }
  if (typeof obj.deduplicatedCount !== 'number' || !Number.isInteger(obj.deduplicatedCount) || obj.deduplicatedCount < 0) {
    throw new SnapshotError(errorCode);
  }
  const entries = Object.freeze(obj.entries.map(e => validateManifestEntryMeta(e, errorCode)));
  const seenIds = new Set<string>();
  for (const e of entries) {
    if (seenIds.has(e.id)) {
      throw new SnapshotError(errorCode);
    }
    seenIds.add(e.id);
  }
  const sourceSummaries = Object.freeze(obj.sourceSummaries.map(s => validateSourceSummary(s, errorCode)));
  const excluded = Object.freeze(obj.excluded.map(x => validateExcludedItem(x, errorCode)));
  const oversizedAttachments = Object.freeze(
    obj.oversizedAttachments.map(x => validateOversizedAttachment(x, errorCode)),
  );
  const conflicts = Object.freeze(obj.conflicts.map(c => validateConflict(c, errorCode)));
  const blockedSources = Object.freeze(obj.blockedSources.map(b => validateBlockedSource(b, errorCode)));

  return Object.freeze({
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    entries,
    sourceSummaries,
    deduplicatedCount: obj.deduplicatedCount,
    excluded,
    oversizedAttachments,
    conflicts,
    blockedSources,
  });
}

function validatePortableSetForSeal(set: PortableSet): {
  readonly manifest: Manifest;
  readonly entries: readonly PortableEntry[];
  readonly deduplicated: readonly DeduplicatedRecord[];
  readonly excluded: readonly ExcludedItem[];
  readonly oversizedAttachments: readonly OversizedAttachment[];
} {
  const obj = assertStrictPlainKeys(
    set,
    [
      'schemaVersion',
      'status',
      'manifest',
      'entries',
      'deduplicated',
      'excluded',
      'oversizedAttachments',
      'conflicts',
      'blockedSources',
    ],
    'invalid-portable-set',
  );
  if (obj.schemaVersion !== KNOWLEDGE_SCHEMA_VERSION) {
    throw new SnapshotError('invalid-portable-set');
  }
  if (obj.status !== 'ready') {
    throw new SnapshotError('portable-set-not-ready');
  }
  if (
    !Array.isArray(obj.entries) ||
    !Array.isArray(obj.deduplicated) ||
    !Array.isArray(obj.excluded) ||
    !Array.isArray(obj.oversizedAttachments) ||
    !Array.isArray(obj.conflicts) ||
    !Array.isArray(obj.blockedSources)
  ) {
    throw new SnapshotError('invalid-portable-set');
  }
  if (obj.conflicts.length > 0 || obj.blockedSources.length > 0) {
    throw new SnapshotError('portable-set-not-ready');
  }

  const manifest = validateManifestObject(obj.manifest, 'invalid-portable-set', DEFAULT_MAX_ENTRIES);
  if (manifest.conflicts.length > 0 || manifest.blockedSources.length > 0) {
    throw new SnapshotError('portable-set-not-ready');
  }
  if (obj.entries.length !== manifest.entries.length) {
    throw new SnapshotError('invalid-portable-set');
  }

  let totalBytes = 0;
  const cleanEntries: PortableEntry[] = [];
  for (let i = 0; i < obj.entries.length; i++) {
    const rawEntry = obj.entries[i];
    const entryObj = assertStrictPlainKeys(
      rawEntry,
      ['id', 'source', 'logicalId', 'relativePath', 'kind', 'mediaType', 'sizeBytes', 'digest', 'bytes'],
      'invalid-portable-set',
    );
    const bytesRaw = entryObj.bytes;
    if (!(bytesRaw instanceof Uint8Array)) {
      throw new SnapshotError('invalid-portable-set');
    }
    const { bytes: _omit, ...metaPart } = entryObj;
    const meta = validateManifestEntryMeta(metaPart, 'invalid-portable-set');
    const manifestMeta = manifest.entries[i]!;
    if (canonicalJson(meta) !== canonicalJson(manifestMeta)) {
      throw new SnapshotError('invalid-portable-set');
    }
    if (bytesRaw.byteLength !== meta.sizeBytes) {
      throw new SnapshotError('integrity-mismatch');
    }
    const bytesCopy = new Uint8Array(bytesRaw.byteLength);
    bytesCopy.set(bytesRaw);
    const actualDigest = sha256Hex(bytesCopy);
    if (actualDigest !== meta.digest) {
      throw new SnapshotError('integrity-mismatch');
    }

    // 对可携带配置条目在封存边界执行严格枚举白名单与 RF3 敏感数据校验
    if (meta.source === 'portable-config' || meta.kind === 'portable-config') {
      try {
        parsePortableConfigBytes(bytesCopy);
      } catch {
        throw new SnapshotError('unsafe-portable-config');
      }
    }

    totalBytes += bytesCopy.byteLength;
    if (totalBytes > DEFAULT_MAX_TOTAL_PLAINTEXT_BYTES) {
      throw new SnapshotError('resource-limit-exceeded');
    }
    cleanEntries.push(Object.freeze({ ...meta, bytes: bytesCopy }));
  }

  const deduplicated = Object.freeze(
    obj.deduplicated.map(r => validateDeduplicatedRecord(r, 'invalid-portable-set')),
  );
  const excluded = Object.freeze(obj.excluded.map(x => validateExcludedItem(x, 'invalid-portable-set')));
  const oversizedAttachments = Object.freeze(
    obj.oversizedAttachments.map(x => validateOversizedAttachment(x, 'invalid-portable-set')),
  );

  return {
    manifest,
    entries: Object.freeze(cleanEntries),
    deduplicated,
    excluded,
    oversizedAttachments,
  };
}

function buildManifestAad(header: {
  readonly formatVersion: typeof SNAPSHOT_FORMAT_VERSION;
  readonly snapshotId: string;
  readonly cipher: typeof SNAPSHOT_CIPHER;
  readonly kdf: SnapshotKdfHeader;
  readonly chunkCount: number;
  readonly contentChunkCount: number;
  readonly configChunkCount: number;
  readonly limits: SnapshotDeclaredLimits;
}): Buffer {
  return Buffer.from(
    canonicalJson({
      domain: 'baton-snapshot-manifest-v1',
      ...header,
    }),
    'utf8',
  );
}

function buildChunkAad(params: {
  readonly formatVersion: typeof SNAPSHOT_FORMAT_VERSION;
  readonly snapshotId: string;
  readonly cipher: typeof SNAPSHOT_CIPHER;
  readonly kdf: SnapshotKdfHeader;
  readonly section: SnapshotSection;
  readonly index: number;
  readonly chunkCount: number;
  readonly contentChunkCount: number;
  readonly configChunkCount: number;
}): Buffer {
  return Buffer.from(
    canonicalJson({
      domain: 'baton-snapshot-chunk-v1',
      ...params,
    }),
    'utf8',
  );
}

function encryptAesGcm(key: Buffer, nonce: Buffer, plaintext: Uint8Array | Buffer, aad: Buffer): {
  ciphertext: Buffer;
  tag: Buffer;
} {
  const cipher = createCipheriv(SNAPSHOT_CIPHER, key, nonce, { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { ciphertext, tag };
}

function decryptAesGcm(key: Buffer, nonce: Buffer, ciphertext: Buffer, tag: Buffer, aad: Buffer): Buffer {
  try {
    const decipher = createDecipheriv(SNAPSHOT_CIPHER, key, nonce, { authTagLength: AUTH_TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new SnapshotError('decryption-failed');
  }
}

function allocateUniqueNonce(usedNonces: Set<string>): { nonce: Buffer; nonceBase64: string } {
  for (let attempt = 0; attempt < 8; attempt++) {
    const nonce = randomBytes(NONCE_BYTES);
    const nonceBase64 = nonce.toString('base64');
    if (!usedNonces.has(nonceBase64)) {
      usedNonces.add(nonceBase64);
      return { nonce, nonceBase64 };
    }
  }
  throw new SnapshotError('duplicate-nonce');
}

function resolveChunkSize(raw?: number): number {
  if (raw === undefined) {
    return DEFAULT_CHUNK_SIZE_BYTES;
  }
  if (!Number.isInteger(raw) || raw < MIN_CHUNK_SIZE_BYTES || raw > HARD_MAX_CHUNK_BYTES) {
    throw new SnapshotError('resource-limit-exceeded');
  }
  return raw;
}

function resolveOpenLimits(options?: OpenSnapshotOptions): {
  readonly maxChunks: number;
  readonly maxChunkBytes: number;
  readonly maxManifestBytes: number;
  readonly maxTotalPlaintextBytes: number;
  readonly maxEntries: number;
} {
  const pick = (val: number | undefined, def: number, hard: number): number => {
    if (val === undefined) return def;
    if (!Number.isInteger(val) || val < 0) {
      throw new SnapshotError('resource-limit-exceeded');
    }
    return Math.min(val, hard);
  };
  return {
    maxChunks: pick(options?.maxChunks, DEFAULT_MAX_CHUNKS, HARD_MAX_CHUNKS),
    maxChunkBytes: pick(options?.maxChunkBytes, DEFAULT_MAX_CHUNK_BYTES, HARD_MAX_CHUNK_BYTES),
    maxManifestBytes: pick(options?.maxManifestBytes, DEFAULT_MAX_MANIFEST_BYTES, HARD_MAX_MANIFEST_BYTES),
    maxTotalPlaintextBytes: pick(
      options?.maxTotalPlaintextBytes,
      DEFAULT_MAX_TOTAL_PLAINTEXT_BYTES,
      HARD_MAX_TOTAL_PLAINTEXT_BYTES,
    ),
    maxEntries: pick(options?.maxEntries, DEFAULT_MAX_ENTRIES, HARD_MAX_ENTRIES),
  };
}

/**
 * 将已就绪且通过校验的 PortableSet 封存为认证加密快照。
 * 用户选定的笔记内容与可携带配置分块严格分离，每块使用独立随机数与次序/版本 AAD 绑定。
 */
export async function sealSnapshot(
  set: PortableSet,
  key: KeyRef,
  options?: SealSnapshotOptions,
): Promise<SealedSnapshot> {
  const resolvedKey = resolveSnapshotKey(key);
  let rootKey: Buffer | null = null;
  try {
    const validated = validatePortableSetForSeal(set);
    const chunkSizeBytes = resolveChunkSize(options?.chunkSizeBytes);

    const contentParts: Buffer[] = [];
    const configParts: Buffer[] = [];
    let contentOffset = 0;
    let configOffset = 0;
    const entrySpans: EntrySpan[] = [];

    for (let i = 0; i < validated.entries.length; i++) {
      const entry = validated.entries[i]!;
      const section: SnapshotSection =
        entry.source === 'portable-config' && entry.kind === 'portable-config' ? 'config' : 'content';
      const buf = Buffer.from(entry.bytes);
      if (section === 'content') {
        entrySpans.push(
          Object.freeze({
            entryIndex: i,
            id: entry.id,
            section,
            offset: contentOffset,
            byteLength: buf.byteLength,
            digest: entry.digest,
          }),
        );
        contentParts.push(buf);
        contentOffset += buf.byteLength;
      } else {
        entrySpans.push(
          Object.freeze({
            entryIndex: i,
            id: entry.id,
            section,
            offset: configOffset,
            byteLength: buf.byteLength,
            digest: entry.digest,
          }),
        );
        configParts.push(buf);
        configOffset += buf.byteLength;
      }
    }

    const contentPayload = contentParts.length > 0 ? Buffer.concat(contentParts, contentOffset) : Buffer.alloc(0);
    const configPayload = configParts.length > 0 ? Buffer.concat(configParts, configOffset) : Buffer.alloc(0);

    const sliceIntoRawChunks = (
      payload: Buffer,
      section: SnapshotSection,
    ): Array<{ section: SnapshotSection; bytes: Buffer }> => {
      if (payload.byteLength === 0) return [];
      const out: Array<{ section: SnapshotSection; bytes: Buffer }> = [];
      for (let pos = 0; pos < payload.byteLength; pos += chunkSizeBytes) {
        out.push({ section, bytes: payload.subarray(pos, Math.min(pos + chunkSizeBytes, payload.byteLength)) });
      }
      return out;
    };

    const rawContentChunks = sliceIntoRawChunks(contentPayload, 'content');
    const rawConfigChunks = sliceIntoRawChunks(configPayload, 'config');
    const allRawChunks = [...rawContentChunks, ...rawConfigChunks];
    if (allRawChunks.length > DEFAULT_MAX_CHUNKS) {
      throw new SnapshotError('resource-limit-exceeded');
    }

    const snapshotId = randomUUID();
    const salt = randomBytes(SALT_BYTES);
    const saltBase64 = salt.toString('base64');

    let kdf: SnapshotKdfHeader;
    if (resolvedKey.derivation === 'passphrase') {
      const n = options?.scryptN ?? DEFAULT_SCRYPT_N;
      const r = options?.scryptR ?? DEFAULT_SCRYPT_R;
      const p = options?.scryptP ?? DEFAULT_SCRYPT_P;
      validateScryptParams(n, r, p);
      rootKey = await deriveScryptKey(resolvedKey.secretCopy, salt, n, r, p);
      kdf = Object.freeze({
        algorithm: 'scrypt' as const,
        saltBase64,
        keyLength: KEY_BYTES,
        n,
        r,
        p,
      });
    } else {
      rootKey = Buffer.from(resolvedKey.secretCopy);
      kdf = Object.freeze({
        algorithm: 'hkdf-sha256' as const,
        saltBase64,
        keyLength: KEY_BYTES,
      });
    }

    const contentChunkCount = rawContentChunks.length;
    const configChunkCount = rawConfigChunks.length;
    const chunkCount = allRawChunks.length;
    const limits: SnapshotDeclaredLimits = Object.freeze({
      maxChunkBytes: chunkSizeBytes,
      totalPlaintextBytes: contentPayload.byteLength + configPayload.byteLength,
    });

    const usedNonces = new Set<string>();
    const sealedChunks: SealedChunk[] = [];
    const chunkDescriptors: ChunkDescriptor[] = [];

    for (let index = 0; index < allRawChunks.length; index++) {
      const rawChunk = allRawChunks[index]!;
      const { nonce, nonceBase64 } = allocateUniqueNonce(usedNonces);
      const chunkKey = deriveSubkey(
        rootKey,
        salt,
        `baton-snapshot-v1/chunk/${snapshotId}/${rawChunk.section}/${index}`,
      );
      try {
        const aad = buildChunkAad({
          formatVersion: SNAPSHOT_FORMAT_VERSION,
          snapshotId,
          cipher: SNAPSHOT_CIPHER,
          kdf,
          section: rawChunk.section,
          index,
          chunkCount,
          contentChunkCount,
          configChunkCount,
        });
        const { ciphertext, tag } = encryptAesGcm(chunkKey, nonce, rawChunk.bytes, aad);
        const tagBase64 = tag.toString('base64');
        const ciphertextBase64 = ciphertext.toString('base64');

        sealedChunks.push(
          Object.freeze({
            index,
            section: rawChunk.section,
            nonceBase64,
            tagBase64,
            ciphertextBase64,
          }),
        );
        chunkDescriptors.push(
          Object.freeze({
            index,
            section: rawChunk.section,
            plaintextSize: rawChunk.bytes.byteLength,
            plaintextSha256: sha256Hex(rawChunk.bytes),
            ciphertextSha256: sha256Hex(ciphertext),
            nonceBase64,
            tagBase64,
          }),
        );
      } finally {
        chunkKey.fill(0);
      }
    }

    const innerManifest: InnerManifestPayload = {
      schemaVersion: SNAPSHOT_FORMAT_VERSION,
      snapshotId,
      portableMeta: {
        schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
        status: 'ready',
        manifest: validated.manifest,
        deduplicated: validated.deduplicated,
        excluded: validated.excluded,
        oversizedAttachments: validated.oversizedAttachments,
        conflicts: [],
        blockedSources: [],
      },
      entrySpans,
      chunkDescriptors,
    };

    const manifestPlainBytes = Buffer.from(canonicalJson(innerManifest), 'utf8');
    if (manifestPlainBytes.byteLength > DEFAULT_MAX_MANIFEST_BYTES) {
      throw new SnapshotError('resource-limit-exceeded');
    }

    const { nonce: manifestNonce, nonceBase64: manifestNonceBase64 } = allocateUniqueNonce(usedNonces);
    const manifestKey = deriveSubkey(rootKey, salt, `baton-snapshot-v1/manifest/${snapshotId}`);
    let encryptedManifest: SealedBox;
    try {
      const manifestAad = buildManifestAad({
        formatVersion: SNAPSHOT_FORMAT_VERSION,
        snapshotId,
        cipher: SNAPSHOT_CIPHER,
        kdf,
        chunkCount,
        contentChunkCount,
        configChunkCount,
        limits,
      });
      const { ciphertext, tag } = encryptAesGcm(manifestKey, manifestNonce, manifestPlainBytes, manifestAad);
      encryptedManifest = Object.freeze({
        nonceBase64: manifestNonceBase64,
        tagBase64: tag.toString('base64'),
        ciphertextBase64: ciphertext.toString('base64'),
      });
    } finally {
      manifestKey.fill(0);
      manifestPlainBytes.fill(0);
    }

    return Object.freeze({
      formatVersion: SNAPSHOT_FORMAT_VERSION,
      snapshotId,
      cipher: SNAPSHOT_CIPHER,
      kdf,
      chunkCount,
      contentChunkCount,
      configChunkCount,
      limits,
      encryptedManifest,
      chunks: Object.freeze(sealedChunks),
    });
  } finally {
    resolvedKey.secretCopy.fill(0);
    if (rootKey) {
      rootKey.fill(0);
    }
  }
}

function parseSealedBoxShape(raw: unknown, maxCipherBytes: number): {
  readonly box: SealedBox;
  readonly nonce: Buffer;
  readonly tag: Buffer;
  readonly ciphertextLen: number;
} {
  const obj = assertStrictPlainKeys(
    raw,
    ['nonceBase64', 'tagBase64', 'ciphertextBase64'],
    'invalid-snapshot-format',
  );
  if (
    typeof obj.nonceBase64 !== 'string' ||
    typeof obj.tagBase64 !== 'string' ||
    typeof obj.ciphertextBase64 !== 'string'
  ) {
    throw new SnapshotError('invalid-snapshot-format');
  }
  const nonce = decodeStrictBase64(obj.nonceBase64, 'invalid-snapshot-format', NONCE_BYTES);
  const tag = decodeStrictBase64(obj.tagBase64, 'invalid-snapshot-format', AUTH_TAG_BYTES);
  const ciphertextLen = decodedBase64Length(obj.ciphertextBase64, 'invalid-snapshot-format');
  if (ciphertextLen > maxCipherBytes) {
    throw new SnapshotError('resource-limit-exceeded');
  }
  return {
    box: Object.freeze({
      nonceBase64: obj.nonceBase64,
      tagBase64: obj.tagBase64,
      ciphertextBase64: obj.ciphertextBase64,
    }),
    nonce,
    tag,
    ciphertextLen,
  };
}

function validateOuterSnapshot(
  blob: SealedSnapshot,
  limits: ReturnType<typeof resolveOpenLimits>,
): {
  readonly snapshotId: string;
  readonly kdf: SnapshotKdfHeader;
  readonly salt: Buffer;
  readonly chunkCount: number;
  readonly contentChunkCount: number;
  readonly configChunkCount: number;
  readonly declaredLimits: SnapshotDeclaredLimits;
  readonly manifestBox: { readonly box: SealedBox; readonly nonce: Buffer; readonly tag: Buffer };
  readonly chunkBoxes: readonly {
    readonly index: number;
    readonly section: SnapshotSection;
    readonly box: SealedBox;
    readonly nonce: Buffer;
    readonly tag: Buffer;
    readonly ciphertextLen: number;
  }[];
} {
  const obj = assertStrictPlainKeys(
    blob,
    [
      'formatVersion',
      'snapshotId',
      'cipher',
      'kdf',
      'chunkCount',
      'contentChunkCount',
      'configChunkCount',
      'limits',
      'encryptedManifest',
      'chunks',
    ],
    'invalid-snapshot-format',
  );

  if (obj.formatVersion !== SNAPSHOT_FORMAT_VERSION) {
    throw new SnapshotError('unsupported-format-version');
  }
  if (typeof obj.snapshotId !== 'string' || !SNAPSHOT_ID_PATTERN.test(obj.snapshotId)) {
    throw new SnapshotError('invalid-snapshot-format');
  }
  if (obj.cipher !== SNAPSHOT_CIPHER) {
    throw new SnapshotError('invalid-snapshot-format');
  }

  const kdfObj = assertStrictPlainKeys(
    obj.kdf,
    ['algorithm', 'saltBase64', 'keyLength', 'n', 'r', 'p'],
    'invalid-snapshot-format',
  );
  if (kdfObj.keyLength !== KEY_BYTES || typeof kdfObj.saltBase64 !== 'string') {
    throw new SnapshotError('unsafe-kdf-params');
  }
  const salt = decodeStrictBase64(kdfObj.saltBase64, 'unsafe-kdf-params', SALT_BYTES);

  let kdf: SnapshotKdfHeader;
  if (kdfObj.algorithm === 'scrypt') {
    if (typeof kdfObj.n !== 'number' || typeof kdfObj.r !== 'number' || typeof kdfObj.p !== 'number') {
      throw new SnapshotError('unsafe-kdf-params');
    }
    validateScryptParams(kdfObj.n, kdfObj.r, kdfObj.p);
    kdf = Object.freeze({
      algorithm: 'scrypt' as const,
      saltBase64: kdfObj.saltBase64,
      keyLength: KEY_BYTES,
      n: kdfObj.n,
      r: kdfObj.r,
      p: kdfObj.p,
    });
  } else if (kdfObj.algorithm === 'hkdf-sha256') {
    if (kdfObj.n !== undefined || kdfObj.r !== undefined || kdfObj.p !== undefined) {
      throw new SnapshotError('unsafe-kdf-params');
    }
    kdf = Object.freeze({
      algorithm: 'hkdf-sha256' as const,
      saltBase64: kdfObj.saltBase64,
      keyLength: KEY_BYTES,
    });
  } else {
    throw new SnapshotError('unsafe-kdf-params');
  }

  if (
    typeof obj.chunkCount !== 'number' ||
    !Number.isInteger(obj.chunkCount) ||
    obj.chunkCount < 0 ||
    typeof obj.contentChunkCount !== 'number' ||
    !Number.isInteger(obj.contentChunkCount) ||
    obj.contentChunkCount < 0 ||
    typeof obj.configChunkCount !== 'number' ||
    !Number.isInteger(obj.configChunkCount) ||
    obj.configChunkCount < 0
  ) {
    throw new SnapshotError('invalid-snapshot-format');
  }
  if (obj.contentChunkCount + obj.configChunkCount !== obj.chunkCount) {
    throw new SnapshotError('chunk-count-mismatch');
  }
  if (!Array.isArray(obj.chunks)) {
    throw new SnapshotError('invalid-snapshot-format');
  }
  if (obj.chunks.length !== obj.chunkCount) {
    throw new SnapshotError('chunk-count-mismatch');
  }
  if (obj.chunkCount > limits.maxChunks) {
    throw new SnapshotError('resource-limit-exceeded');
  }

  const limitsObj = assertStrictPlainKeys(
    obj.limits,
    ['maxChunkBytes', 'totalPlaintextBytes'],
    'invalid-snapshot-format',
  );
  if (
    typeof limitsObj.maxChunkBytes !== 'number' ||
    !Number.isInteger(limitsObj.maxChunkBytes) ||
    limitsObj.maxChunkBytes < MIN_CHUNK_SIZE_BYTES ||
    limitsObj.maxChunkBytes > HARD_MAX_CHUNK_BYTES ||
    typeof limitsObj.totalPlaintextBytes !== 'number' ||
    !Number.isInteger(limitsObj.totalPlaintextBytes) ||
    limitsObj.totalPlaintextBytes < 0
  ) {
    throw new SnapshotError('invalid-snapshot-format');
  }
  if (limitsObj.totalPlaintextBytes > limits.maxTotalPlaintextBytes) {
    throw new SnapshotError('resource-limit-exceeded');
  }
  const declaredLimits: SnapshotDeclaredLimits = Object.freeze({
    maxChunkBytes: limitsObj.maxChunkBytes,
    totalPlaintextBytes: limitsObj.totalPlaintextBytes,
  });

  const manifestBox = parseSealedBoxShape(obj.encryptedManifest, limits.maxManifestBytes);
  const seenNonces = new Set<string>([manifestBox.box.nonceBase64]);

  const chunkBoxes: Array<{
    readonly index: number;
    readonly section: SnapshotSection;
    readonly box: SealedBox;
    readonly nonce: Buffer;
    readonly tag: Buffer;
    readonly ciphertextLen: number;
  }> = [];
  let totalCipherBytes = 0;

  for (let i = 0; i < obj.chunks.length; i++) {
    const rawChunk = assertStrictPlainKeys(
      obj.chunks[i],
      ['index', 'section', 'nonceBase64', 'tagBase64', 'ciphertextBase64'],
      'invalid-snapshot-format',
    );
    if (rawChunk.index !== i) {
      throw new SnapshotError('chunk-order-mismatch');
    }
    const expectedSection: SnapshotSection = i < obj.contentChunkCount ? 'content' : 'config';
    if (rawChunk.section !== expectedSection) {
      throw new SnapshotError('chunk-order-mismatch');
    }
    const { index: _idx, section: _sec, ...boxPart } = rawChunk;
    const parsedBox = parseSealedBoxShape(boxPart, limits.maxChunkBytes);
    if (seenNonces.has(parsedBox.box.nonceBase64)) {
      throw new SnapshotError('duplicate-nonce');
    }
    seenNonces.add(parsedBox.box.nonceBase64);
    totalCipherBytes += parsedBox.ciphertextLen;
    if (totalCipherBytes > limits.maxTotalPlaintextBytes) {
      throw new SnapshotError('resource-limit-exceeded');
    }
    chunkBoxes.push({
      index: i,
      section: expectedSection,
      box: parsedBox.box,
      nonce: parsedBox.nonce,
      tag: parsedBox.tag,
      ciphertextLen: parsedBox.ciphertextLen,
    });
  }

  return {
    snapshotId: obj.snapshotId,
    kdf,
    salt,
    chunkCount: obj.chunkCount,
    contentChunkCount: obj.contentChunkCount,
    configChunkCount: obj.configChunkCount,
    declaredLimits,
    manifestBox,
    chunkBoxes,
  };
}

function validateInnerManifestPayload(
  raw: unknown,
  expectedSnapshotId: string,
  expectedChunkCount: number,
  limits: ReturnType<typeof resolveOpenLimits>,
): InnerManifestPayload {
  const obj = assertStrictPlainKeys(
    raw,
    ['schemaVersion', 'snapshotId', 'portableMeta', 'entrySpans', 'chunkDescriptors'],
    'integrity-mismatch',
  );
  if (obj.schemaVersion !== SNAPSHOT_FORMAT_VERSION || obj.snapshotId !== expectedSnapshotId) {
    throw new SnapshotError('integrity-mismatch');
  }
  const metaObj = assertStrictPlainKeys(
    obj.portableMeta,
    [
      'schemaVersion',
      'status',
      'manifest',
      'deduplicated',
      'excluded',
      'oversizedAttachments',
      'conflicts',
      'blockedSources',
    ],
    'integrity-mismatch',
  );
  if (metaObj.schemaVersion !== KNOWLEDGE_SCHEMA_VERSION || metaObj.status !== 'ready') {
    throw new SnapshotError('integrity-mismatch');
  }
  if (
    !Array.isArray(metaObj.deduplicated) ||
    !Array.isArray(metaObj.excluded) ||
    !Array.isArray(metaObj.oversizedAttachments) ||
    !Array.isArray(metaObj.conflicts) ||
    !Array.isArray(metaObj.blockedSources) ||
    metaObj.conflicts.length !== 0 ||
    metaObj.blockedSources.length !== 0
  ) {
    throw new SnapshotError('integrity-mismatch');
  }
  const manifest = validateManifestObject(metaObj.manifest, 'integrity-mismatch', limits.maxEntries);
  if (manifest.conflicts.length !== 0 || manifest.blockedSources.length !== 0) {
    throw new SnapshotError('integrity-mismatch');
  }

  if (!Array.isArray(obj.entrySpans) || obj.entrySpans.length !== manifest.entries.length) {
    throw new SnapshotError('integrity-mismatch');
  }
  const entrySpans: EntrySpan[] = [];
  for (let i = 0; i < obj.entrySpans.length; i++) {
    const spanObj = assertStrictPlainKeys(
      obj.entrySpans[i],
      ['entryIndex', 'id', 'section', 'offset', 'byteLength', 'digest'],
      'integrity-mismatch',
    );
    if (
      spanObj.entryIndex !== i ||
      typeof spanObj.id !== 'string' ||
      (spanObj.section !== 'content' && spanObj.section !== 'config') ||
      typeof spanObj.offset !== 'number' ||
      !Number.isInteger(spanObj.offset) ||
      spanObj.offset < 0 ||
      typeof spanObj.byteLength !== 'number' ||
      !Number.isInteger(spanObj.byteLength) ||
      spanObj.byteLength < 0 ||
      typeof spanObj.digest !== 'string' ||
      !SHA256_DIGEST_PATTERN.test(spanObj.digest)
    ) {
      throw new SnapshotError('integrity-mismatch');
    }
    const manifestEntry = manifest.entries[i]!;
    const expectedSection: SnapshotSection =
      manifestEntry.source === 'portable-config' && manifestEntry.kind === 'portable-config'
        ? 'config'
        : 'content';
    if (
      spanObj.id !== manifestEntry.id ||
      spanObj.section !== expectedSection ||
      spanObj.byteLength !== manifestEntry.sizeBytes ||
      spanObj.digest !== manifestEntry.digest
    ) {
      throw new SnapshotError('integrity-mismatch');
    }
    entrySpans.push(
      Object.freeze({
        entryIndex: i,
        id: spanObj.id,
        section: spanObj.section,
        offset: spanObj.offset,
        byteLength: spanObj.byteLength,
        digest: spanObj.digest,
      }),
    );
  }

  if (!Array.isArray(obj.chunkDescriptors) || obj.chunkDescriptors.length !== expectedChunkCount) {
    throw new SnapshotError('chunk-count-mismatch');
  }
  const chunkDescriptors: ChunkDescriptor[] = [];
  let sumPlain = 0;
  for (let i = 0; i < obj.chunkDescriptors.length; i++) {
    const descObj = assertStrictPlainKeys(
      obj.chunkDescriptors[i],
      ['index', 'section', 'plaintextSize', 'plaintextSha256', 'ciphertextSha256', 'nonceBase64', 'tagBase64'],
      'integrity-mismatch',
    );
    if (
      descObj.index !== i ||
      (descObj.section !== 'content' && descObj.section !== 'config') ||
      typeof descObj.plaintextSize !== 'number' ||
      !Number.isInteger(descObj.plaintextSize) ||
      descObj.plaintextSize <= 0 ||
      descObj.plaintextSize > limits.maxChunkBytes ||
      typeof descObj.plaintextSha256 !== 'string' ||
      !SHA256_DIGEST_PATTERN.test(descObj.plaintextSha256) ||
      typeof descObj.ciphertextSha256 !== 'string' ||
      !SHA256_DIGEST_PATTERN.test(descObj.ciphertextSha256) ||
      typeof descObj.nonceBase64 !== 'string' ||
      typeof descObj.tagBase64 !== 'string'
    ) {
      throw new SnapshotError('integrity-mismatch');
    }
    sumPlain += descObj.plaintextSize;
    if (sumPlain > limits.maxTotalPlaintextBytes) {
      throw new SnapshotError('resource-limit-exceeded');
    }
    chunkDescriptors.push(
      Object.freeze({
        index: i,
        section: descObj.section,
        plaintextSize: descObj.plaintextSize,
        plaintextSha256: descObj.plaintextSha256,
        ciphertextSha256: descObj.ciphertextSha256,
        nonceBase64: descObj.nonceBase64,
        tagBase64: descObj.tagBase64,
      }),
    );
  }

  return {
    schemaVersion: SNAPSHOT_FORMAT_VERSION,
    snapshotId: expectedSnapshotId,
    portableMeta: {
      schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
      status: 'ready',
      manifest,
      deduplicated: Object.freeze(
        metaObj.deduplicated.map(r => validateDeduplicatedRecord(r, 'integrity-mismatch')),
      ),
      excluded: Object.freeze(metaObj.excluded.map(x => validateExcludedItem(x, 'integrity-mismatch'))),
      oversizedAttachments: Object.freeze(
        metaObj.oversizedAttachments.map(x => validateOversizedAttachment(x, 'integrity-mismatch')),
      ),
      conflicts: Object.freeze([]),
      blockedSources: Object.freeze([]),
    },
    entrySpans: Object.freeze(entrySpans),
    chunkDescriptors: Object.freeze(chunkDescriptors),
  };
}

/**
 * 校验并解封加密快照，验证版本、KDF、资源上限、加密清单、全部认证分块次序与摘要，
 * 复核可携带配置 RF3 安全边界，返回逐字节一致的 PortableSet。
 */
export async function openSnapshot(
  blob: SealedSnapshot,
  key: KeyRef,
  options?: OpenSnapshotOptions,
): Promise<PortableSet> {
  const resolvedKey = resolveSnapshotKey(key);
  let rootKey: Buffer | null = null;
  try {
    const limits = resolveOpenLimits(options);
    const outer = validateOuterSnapshot(blob, limits);

    const expectedAlg: SnapshotKdfAlgorithm =
      resolvedKey.derivation === 'passphrase' ? 'scrypt' : 'hkdf-sha256';
    if (outer.kdf.algorithm !== expectedAlg) {
      throw new SnapshotError('decryption-failed');
    }

    if (outer.kdf.algorithm === 'scrypt') {
      rootKey = await deriveScryptKey(
        resolvedKey.secretCopy,
        outer.salt,
        outer.kdf.n!,
        outer.kdf.r!,
        outer.kdf.p!,
      );
    } else {
      rootKey = Buffer.from(resolvedKey.secretCopy);
    }

    const manifestCiphertext = decodeStrictBase64(
      outer.manifestBox.box.ciphertextBase64,
      'invalid-snapshot-format',
    );
    const manifestKey = deriveSubkey(rootKey, outer.salt, `baton-snapshot-v1/manifest/${outer.snapshotId}`);
    let manifestPlain: Buffer;
    try {
      const manifestAad = buildManifestAad({
        formatVersion: SNAPSHOT_FORMAT_VERSION,
        snapshotId: outer.snapshotId,
        cipher: SNAPSHOT_CIPHER,
        kdf: outer.kdf,
        chunkCount: outer.chunkCount,
        contentChunkCount: outer.contentChunkCount,
        configChunkCount: outer.configChunkCount,
        limits: outer.declaredLimits,
      });
      manifestPlain = decryptAesGcm(
        manifestKey,
        outer.manifestBox.nonce,
        manifestCiphertext,
        outer.manifestBox.tag,
        manifestAad,
      );
    } finally {
      manifestKey.fill(0);
    }

    if (manifestPlain.byteLength > limits.maxManifestBytes) {
      manifestPlain.fill(0);
      throw new SnapshotError('resource-limit-exceeded');
    }

    let parsedManifestJson: unknown;
    try {
      const text = UTF8_STRICT_DECODER.decode(manifestPlain);
      if (hasDuplicateJsonMembers(text, 24)) {
        throw new SnapshotError('integrity-mismatch');
      }
      parsedManifestJson = JSON.parse(text);
    } catch (err) {
      if (err instanceof SnapshotError) throw err;
      throw new SnapshotError('integrity-mismatch');
    } finally {
      manifestPlain.fill(0);
    }

    const inner = validateInnerManifestPayload(
      parsedManifestJson,
      outer.snapshotId,
      outer.chunkCount,
      limits,
    );

    const contentPlainParts: Buffer[] = [];
    const configPlainParts: Buffer[] = [];
    let totalPlainBytes = 0;

    for (let i = 0; i < outer.chunkBoxes.length; i++) {
      const chunkBox = outer.chunkBoxes[i]!;
      const desc = inner.chunkDescriptors[i]!;
      if (
        chunkBox.index !== desc.index ||
        chunkBox.section !== desc.section ||
        chunkBox.box.nonceBase64 !== desc.nonceBase64 ||
        chunkBox.box.tagBase64 !== desc.tagBase64
      ) {
        throw new SnapshotError('chunk-order-mismatch');
      }
      const ciphertext = decodeStrictBase64(chunkBox.box.ciphertextBase64, 'invalid-snapshot-format');
      if (sha256Hex(ciphertext) !== desc.ciphertextSha256) {
        throw new SnapshotError('integrity-mismatch');
      }

      const chunkKey = deriveSubkey(
        rootKey,
        outer.salt,
        `baton-snapshot-v1/chunk/${outer.snapshotId}/${chunkBox.section}/${chunkBox.index}`,
      );
      let plain: Buffer;
      try {
        const aad = buildChunkAad({
          formatVersion: SNAPSHOT_FORMAT_VERSION,
          snapshotId: outer.snapshotId,
          cipher: SNAPSHOT_CIPHER,
          kdf: outer.kdf,
          section: chunkBox.section,
          index: chunkBox.index,
          chunkCount: outer.chunkCount,
          contentChunkCount: outer.contentChunkCount,
          configChunkCount: outer.configChunkCount,
        });
        plain = decryptAesGcm(chunkKey, chunkBox.nonce, ciphertext, chunkBox.tag, aad);
      } finally {
        chunkKey.fill(0);
      }

      if (plain.byteLength !== desc.plaintextSize || sha256Hex(plain) !== desc.plaintextSha256) {
        throw new SnapshotError('integrity-mismatch');
      }
      totalPlainBytes += plain.byteLength;
      if (totalPlainBytes > limits.maxTotalPlaintextBytes) {
        throw new SnapshotError('resource-limit-exceeded');
      }
      if (chunkBox.section === 'content') {
        contentPlainParts.push(plain);
      } else {
        configPlainParts.push(plain);
      }
    }

    if (totalPlainBytes !== outer.declaredLimits.totalPlaintextBytes) {
      throw new SnapshotError('integrity-mismatch');
    }

    const contentStream = contentPlainParts.length > 0 ? Buffer.concat(contentPlainParts) : Buffer.alloc(0);
    const configStream = configPlainParts.length > 0 ? Buffer.concat(configPlainParts) : Buffer.alloc(0);

    let expectedContentPos = 0;
    let expectedConfigPos = 0;
    const restoredEntries: PortableEntry[] = [];

    for (let i = 0; i < inner.entrySpans.length; i++) {
      const span = inner.entrySpans[i]!;
      const meta = inner.portableMeta.manifest.entries[i]!;
      let slice: Buffer;
      if (span.section === 'content') {
        if (span.offset !== expectedContentPos || span.offset + span.byteLength > contentStream.byteLength) {
          throw new SnapshotError('integrity-mismatch');
        }
        slice = contentStream.subarray(span.offset, span.offset + span.byteLength);
        expectedContentPos += span.byteLength;
      } else {
        if (span.offset !== expectedConfigPos || span.offset + span.byteLength > configStream.byteLength) {
          throw new SnapshotError('integrity-mismatch');
        }
        slice = configStream.subarray(span.offset, span.offset + span.byteLength);
        expectedConfigPos += span.byteLength;
      }

      const bytesCopy = new Uint8Array(slice.byteLength);
      bytesCopy.set(slice);
      if (bytesCopy.byteLength !== meta.sizeBytes || sha256Hex(bytesCopy) !== meta.digest) {
        throw new SnapshotError('integrity-mismatch');
      }
      if (span.section === 'config') {
        try {
          parsePortableConfigBytes(bytesCopy);
        } catch {
          throw new SnapshotError('unsafe-portable-config');
        }
      }
      restoredEntries.push(Object.freeze({ ...meta, bytes: bytesCopy }));
    }

    if (expectedContentPos !== contentStream.byteLength || expectedConfigPos !== configStream.byteLength) {
      throw new SnapshotError('integrity-mismatch');
    }

    return Object.freeze({
      schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
      status: 'ready',
      manifest: inner.portableMeta.manifest,
      entries: Object.freeze(restoredEntries),
      deduplicated: inner.portableMeta.deduplicated,
      excluded: inner.portableMeta.excluded,
      oversizedAttachments: inner.portableMeta.oversizedAttachments,
      conflicts: inner.portableMeta.conflicts,
      blockedSources: inner.portableMeta.blockedSources,
    });
  } finally {
    resolvedKey.secretCopy.fill(0);
    if (rootKey) {
      rootKey.fill(0);
    }
  }
}

const MACOS_SYSTEM_ROOT_SYMLINKS: Readonly<Record<string, string>> = Object.freeze({
  '/var': 'private/var',
  '/tmp': 'private/tmp',
  '/etc': 'private/etc',
});

async function assertNoSymlinkPath(targetDir: string): Promise<string> {
  if (!isAbsolute(targetDir) || CONTROL_CHAR_PATTERN.test(targetDir)) {
    throw new SnapshotError('unsafe-storage-directory');
  }
  const normalized = resolve(targetDir);
  try {
    // 自顶向下逐级核查祖先分量，除 macOS 根下标准系统符号链接外禁止任何软链
    const parts = normalized.split('/').filter(Boolean);
    let current = '/';
    for (const part of parts) {
      current = current === '/' ? `/${part}` : `${current}/${part}`;
      const segInfo = await lstat(current);
      if (segInfo.isSymbolicLink()) {
        const expectedSystemTarget = MACOS_SYSTEM_ROOT_SYMLINKS[current];
        if (!expectedSystemTarget) {
          throw new SnapshotError('unsafe-storage-directory');
        }
        const linkTarget = await readlink(current);
        if (linkTarget !== expectedSystemTarget && linkTarget !== `/${expectedSystemTarget}`) {
          throw new SnapshotError('unsafe-storage-directory');
        }
      }
    }

    const info = await lstat(normalized);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new SnapshotError('unsafe-storage-directory');
    }
    await checkPrivateDirectory(normalized);
    return await realpath(normalized);
  } catch (err) {
    if (err instanceof SnapshotError) throw err;
    throw new SnapshotError('unsafe-storage-directory');
  }
}

async function readStrictPrivateFile(filePath: string, maxBytes: number): Promise<string> {
  let fh;
  try {
    fh = await open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  } catch {
    throw new SnapshotError('snapshot-not-found');
  }
  try {
    const info = await fh.stat();
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.uid !== process.getuid!() ||
      (info.mode & 0o777) !== PRIVATE_FILE_MODE
    ) {
      throw new SnapshotError('unsafe-storage-directory');
    }
    if (info.size > maxBytes) {
      throw new SnapshotError('resource-limit-exceeded');
    }
    const buf = await fh.readFile();
    if (buf.byteLength > maxBytes) {
      throw new SnapshotError('resource-limit-exceeded');
    }
    return UTF8_STRICT_DECODER.decode(buf);
  } catch (err) {
    if (err instanceof SnapshotError) throw err;
    throw new SnapshotError('invalid-snapshot-format');
  } finally {
    await fh.close();
  }
}

async function writeStrictPrivateNewFile(filePath: string, content: string): Promise<void> {
  const fh = await open(filePath, 'wx', PRIVATE_FILE_MODE);
  try {
    await fh.writeFile(content, 'utf8');
    await fh.sync();
  } finally {
    await fh.close();
  }
}

async function syncDirectory(dirPath: string): Promise<void> {
  const dh = await open(dirPath, 'r');
  try {
    await dh.sync();
  } finally {
    await dh.close();
  }
}

function chunkFileName(section: SnapshotSection, index: number): string {
  return `${section}-${String(index).padStart(6, '0')}.enc`;
}

async function withStoreLock<T>(lockKey: string, task: () => Promise<T>): Promise<T> {
  const previous = STORE_LOCKS.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolvePromise => {
    release = resolvePromise;
  });
  const chained = previous.then(() => current);
  STORE_LOCKS.set(lockKey, chained);
  await previous;
  try {
    return await task();
  } finally {
    release();
    if (STORE_LOCKS.get(lockKey) === chained) {
      STORE_LOCKS.delete(lockKey);
    }
  }
}

function parseActiveRecordJson(text: string): SnapshotActivationRecord {
  if (hasDuplicateJsonMembers(text, 8)) {
    throw new SnapshotError('integrity-mismatch');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SnapshotError('integrity-mismatch');
  }
  const obj = assertStrictPlainKeys(
    parsed,
    [
      'schemaVersion',
      'activeSnapshotId',
      'previousSnapshotId',
      'activeManifestDigest',
      'previousManifestDigest',
      'committedAt',
    ],
    'integrity-mismatch',
  );
  if (
    obj.schemaVersion !== ACTIVE_RECORD_SCHEMA_VERSION ||
    typeof obj.activeSnapshotId !== 'string' ||
    !SNAPSHOT_ID_PATTERN.test(obj.activeSnapshotId) ||
    typeof obj.activeManifestDigest !== 'string' ||
    !SHA256_DIGEST_PATTERN.test(obj.activeManifestDigest) ||
    typeof obj.committedAt !== 'string'
  ) {
    throw new SnapshotError('integrity-mismatch');
  }
  let previousSnapshotId: string | undefined;
  let previousManifestDigest: string | undefined;
  if (obj.previousSnapshotId !== undefined || obj.previousManifestDigest !== undefined) {
    if (
      typeof obj.previousSnapshotId !== 'string' ||
      !SNAPSHOT_ID_PATTERN.test(obj.previousSnapshotId) ||
      typeof obj.previousManifestDigest !== 'string' ||
      !SHA256_DIGEST_PATTERN.test(obj.previousManifestDigest)
    ) {
      throw new SnapshotError('integrity-mismatch');
    }
    previousSnapshotId = obj.previousSnapshotId;
    previousManifestDigest = obj.previousManifestDigest;
  }
  return Object.freeze({
    schemaVersion: ACTIVE_RECORD_SCHEMA_VERSION,
    activeSnapshotId: obj.activeSnapshotId,
    ...(previousSnapshotId !== undefined ? { previousSnapshotId } : {}),
    activeManifestDigest: obj.activeManifestDigest,
    ...(previousManifestDigest !== undefined ? { previousManifestDigest } : {}),
    committedAt: obj.committedAt,
  });
}

async function readSeparatedSnapshot(
  storeRealDir: string,
  snapshotId: string,
  options?: OpenSnapshotOptions,
): Promise<SealedSnapshot> {
  if (!SNAPSHOT_ID_PATTERN.test(snapshotId)) {
    throw new SnapshotError('invalid-snapshot-format');
  }
  const limits = resolveOpenLimits(options);
  const snapDir = join(storeRealDir, 'snapshots', snapshotId);
  const chunksDir = join(snapDir, 'chunks');
  await assertNoSymlinkPath(snapDir);
  await assertNoSymlinkPath(chunksDir);

  const metaText = await readStrictPrivateFile(join(snapDir, 'meta.json'), 64 * 1024);
  const manifestText = await readStrictPrivateFile(
    join(snapDir, 'manifest.enc'),
    Math.ceil(limits.maxManifestBytes * 1.5) + 4096,
  );
  if (hasDuplicateJsonMembers(metaText, 8) || hasDuplicateJsonMembers(manifestText, 8)) {
    throw new SnapshotError('invalid-snapshot-format');
  }
  let metaRaw: unknown;
  let manifestRaw: unknown;
  try {
    metaRaw = JSON.parse(metaText);
    manifestRaw = JSON.parse(manifestText);
  } catch {
    throw new SnapshotError('invalid-snapshot-format');
  }

  const meta = assertStrictPlainKeys(
    metaRaw,
    ['formatVersion', 'snapshotId', 'cipher', 'kdf', 'chunkCount', 'contentChunkCount', 'configChunkCount', 'limits'],
    'invalid-snapshot-format',
  );
  if (
    meta.snapshotId !== snapshotId ||
    typeof meta.chunkCount !== 'number' ||
    !Number.isInteger(meta.chunkCount) ||
    meta.chunkCount < 0 ||
    meta.chunkCount > limits.maxChunks ||
    typeof meta.contentChunkCount !== 'number' ||
    !Number.isInteger(meta.contentChunkCount) ||
    meta.contentChunkCount < 0
  ) {
    throw new SnapshotError('invalid-snapshot-format');
  }

  const expectedFiles: string[] = [];
  for (let i = 0; i < meta.chunkCount; i++) {
    const section: SnapshotSection = i < meta.contentChunkCount ? 'content' : 'config';
    expectedFiles.push(chunkFileName(section, i));
  }
  const actualFiles = (await readdir(chunksDir)).sort();
  const sortedExpected = [...expectedFiles].sort();
  if (
    actualFiles.length !== sortedExpected.length ||
    actualFiles.some((name, idx) => name !== sortedExpected[idx])
  ) {
    throw new SnapshotError('chunk-count-mismatch');
  }

  const maxChunkEncoded = Math.ceil(limits.maxChunkBytes * 1.5) + 4096;
  const chunks: SealedChunk[] = [];
  for (let i = 0; i < meta.chunkCount; i++) {
    const section: SnapshotSection = i < meta.contentChunkCount ? 'content' : 'config';
    const chunkText = await readStrictPrivateFile(join(chunksDir, chunkFileName(section, i)), maxChunkEncoded);
    if (hasDuplicateJsonMembers(chunkText, 8)) {
      throw new SnapshotError('invalid-snapshot-format');
    }
    let chunkRaw: unknown;
    try {
      chunkRaw = JSON.parse(chunkText);
    } catch {
      throw new SnapshotError('invalid-snapshot-format');
    }
    chunks.push(chunkRaw as SealedChunk);
  }

  return {
    formatVersion: meta.formatVersion as typeof SNAPSHOT_FORMAT_VERSION,
    snapshotId: meta.snapshotId,
    cipher: meta.cipher as typeof SNAPSHOT_CIPHER,
    kdf: meta.kdf as SnapshotKdfHeader,
    chunkCount: meta.chunkCount,
    contentChunkCount: meta.contentChunkCount,
    configChunkCount: meta.configChunkCount as number,
    limits: meta.limits as SnapshotDeclaredLimits,
    encryptedManifest: manifestRaw as SealedBox,
    chunks,
  };
}

/**
 * 本地受控快照仓库：
 * - 结构版本(meta.json)、加密清单(manifest.enc)、认证分块(chunks/*.enc)与上一份有效快照物理分离
 * - 写入前先完成整份认证解密与 RF3 复核，任何失败零文件落地且保留上一份有效快照
 */
export function createSnapshotStore(storeDir: string): SnapshotStore {
  const readActiveRecordInternal = async (realDir: string): Promise<SnapshotActivationRecord | null> => {
    const activePath = join(realDir, 'active.json');
    try {
      const text = await readStrictPrivateFile(activePath, 16 * 1024);
      return parseActiveRecordJson(text);
    } catch (err) {
      if (err instanceof SnapshotError && err.code === 'snapshot-not-found') {
        return null;
      }
      throw err;
    }
  };

  return {
    async readActiveRecord(): Promise<SnapshotActivationRecord | null> {
      const realDir = await assertNoSymlinkPath(storeDir);
      return readActiveRecordInternal(realDir);
    },

    async commitVerifiedSnapshot(
      blob: SealedSnapshot,
      key: KeyRef,
      options?: OpenSnapshotOptions,
    ): Promise<SnapshotActivationRecord> {
      const realDir = await assertNoSymlinkPath(storeDir);
      return withStoreLock(realDir, async () => {
        // 先完成整份解密、认证、次序与 RF3 复核：失败则零文件落地，旧版纹丝不动
        await openSnapshot(blob, key, options);

        const snapshotsRoot = join(realDir, 'snapshots');
        await mkdir(snapshotsRoot, { mode: SNAPSHOT_PRIVATE_DIR_MODE, recursive: true });
        await assertNoSymlinkPath(snapshotsRoot);

        const targetSnapDir = join(snapshotsRoot, blob.snapshotId);
        let targetExists = false;
        try {
          await lstat(targetSnapDir);
          targetExists = true;
        } catch {
          targetExists = false;
        }
        if (targetExists) {
          throw new SnapshotError('snapshot-conflict');
        }

        const stageDir = join(snapshotsRoot, `.stage-${randomUUID()}`);
        const stageChunksDir = join(stageDir, 'chunks');
        try {
          await mkdir(stageDir, { mode: SNAPSHOT_PRIVATE_DIR_MODE });
          await mkdir(stageChunksDir, { mode: SNAPSHOT_PRIVATE_DIR_MODE });

          for (const chunk of blob.chunks) {
            await writeStrictPrivateNewFile(
              join(stageChunksDir, chunkFileName(chunk.section, chunk.index)),
              canonicalJson(chunk),
            );
          }
          await syncDirectory(stageChunksDir);

          await writeStrictPrivateNewFile(
            join(stageDir, 'manifest.enc'),
            canonicalJson(blob.encryptedManifest),
          );
          await writeStrictPrivateNewFile(
            join(stageDir, 'meta.json'),
            canonicalJson({
              formatVersion: blob.formatVersion,
              snapshotId: blob.snapshotId,
              cipher: blob.cipher,
              kdf: blob.kdf,
              chunkCount: blob.chunkCount,
              contentChunkCount: blob.contentChunkCount,
              configChunkCount: blob.configChunkCount,
              limits: blob.limits,
            }),
          );
          await syncDirectory(stageDir);

          await rename(stageDir, targetSnapDir);
          await syncDirectory(snapshotsRoot);
        } catch (err) {
          await rm(stageDir, { recursive: true, force: true });
          if (err instanceof SnapshotError) throw err;
          throw new SnapshotError('unsafe-storage-directory');
        }

        const existingActive = await readActiveRecordInternal(realDir);
        const nextRecord: SnapshotActivationRecord = Object.freeze({
          schemaVersion: ACTIVE_RECORD_SCHEMA_VERSION,
          activeSnapshotId: blob.snapshotId,
          ...(existingActive
            ? {
                previousSnapshotId: existingActive.activeSnapshotId,
                previousManifestDigest: existingActive.activeManifestDigest,
              }
            : {}),
          activeManifestDigest: sha256Hex(Buffer.from(canonicalJson(blob.encryptedManifest), 'utf8')),
          committedAt: new Date().toISOString(),
        });

        await writePrivateFileAtomic(join(realDir, 'active.json'), canonicalJson(nextRecord));
        return nextRecord;
      });
    },

    async loadActiveSnapshot(key: KeyRef, options?: OpenSnapshotOptions): Promise<PortableSet> {
      const realDir = await assertNoSymlinkPath(storeDir);
      const record = await readActiveRecordInternal(realDir);
      if (!record) {
        throw new SnapshotError('snapshot-not-found');
      }
      const sealed = await readSeparatedSnapshot(realDir, record.activeSnapshotId, options);
      const actualManifestDigest = sha256Hex(Buffer.from(canonicalJson(sealed.encryptedManifest), 'utf8'));
      if (actualManifestDigest !== record.activeManifestDigest) {
        throw new SnapshotError('integrity-mismatch');
      }
      return openSnapshot(sealed, key, options);
    },

    async loadPreviousSnapshot(key: KeyRef, options?: OpenSnapshotOptions): Promise<PortableSet | null> {
      const realDir = await assertNoSymlinkPath(storeDir);
      const record = await readActiveRecordInternal(realDir);
      if (!record || !record.previousSnapshotId || !record.previousManifestDigest) {
        return null;
      }
      const sealed = await readSeparatedSnapshot(realDir, record.previousSnapshotId, options);
      const actualManifestDigest = sha256Hex(Buffer.from(canonicalJson(sealed.encryptedManifest), 'utf8'));
      if (actualManifestDigest !== record.previousManifestDigest) {
        throw new SnapshotError('integrity-mismatch');
      }
      return openSnapshot(sealed, key, options);
    },
  };
}
