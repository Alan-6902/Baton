import type { PortableSet, Scope } from './sources.js';

import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { assertSafeRelativePath, isValidLogicalId } from './obsidian.js';
export const MAGPIE_MERGE_SEMANTICS = [
  'scoped-non-destructive',
  'preserve-local-mark-conflict',
] as const;

export type MagpieMergeSemantics = (typeof MAGPIE_MERGE_SEMANTICS)[number];

export interface MagpieMergeProbe {
  readonly logicalId: string;
  readonly scenarios: readonly ['unchanged', 'localOnly', 'bothModified', 'remoteDeleted'];
}

export interface MagpieMemoryCapabilities {
  readonly isolated: boolean;
  readonly exportWithoutSecrets: boolean;
  readonly exportWithoutUsage: boolean;
  readonly exportWithoutSessionAuth: boolean;
  readonly splittableFromPublicLibrary: boolean;
  readonly importMergeSemantics: string;
  readonly supportedScopes?: readonly string[];
}

export interface MagpieMemoryExportRequest {
  readonly logicalId: string;
  readonly requestedScopes?: readonly string[];
}

export interface MagpieMemoryAdapter {
  describeCapabilities: () => Promise<unknown> | unknown;
  exportMemories: (request: MagpieMemoryExportRequest) => Promise<unknown> | unknown;
  verifyMergeSemantics?: (probe: MagpieMergeProbe) => Promise<unknown> | unknown;
}

export interface MagpieMemorySelection {
  readonly logicalId: string;
  readonly requestedScopes?: readonly string[];
  readonly adapter?: unknown;
}

export class MagpieScopeError extends Error {
  readonly code: 'invalid-scope' | 'forbidden-source';

  constructor(code: 'invalid-scope' | 'forbidden-source') {
    super(code);
    this.name = 'KnowledgeSelectionError';
    this.code = code;
  }
}

export const DEFAULT_MAGPIE_MAX_ITEM_BYTES = 2 * 1024 * 1024;
const MAX_JSON_INSPECT_DEPTH = 8;

const ALLOWED_CAPABILITY_KEYS = new Set<string>([
  'isolated',
  'exportWithoutSecrets',
  'exportWithoutUsage',
  'exportWithoutSessionAuth',
  'splittableFromPublicLibrary',
  'importMergeSemantics',
  'supportedScopes',
]);

const ALLOWED_PAYLOAD_KEYS = new Set<string>([
  'schemaVersion',
  'logicalId',
  'mergeSemantics',
  'items',
]);

const ALLOWED_ITEM_KEYS = new Set<string>(['relativePath', 'content', 'mediaType']);

const ALLOWED_MAGPIE_SELECTION_KEYS = new Set<string>([
  'logicalId',
  'requestedScopes',
  'adapter',
]);

const ALLOWED_STANDALONE_SCOPE_KEYS = new Set<string>([
  'selectedSources',
  'personalMemory',
  'projectMemory',
  'obsidian',
  'magpie',
  'portableConfig',
  'limits',
]);

// 可证明安全的合成记忆 JSON 字段白名单（非黑名单；任何未知或混合敏感键整体拒收，不猜测脱敏）
export const ALLOWED_SAFE_MEMORY_JSON_KEYS = new Set<string>([
  'lang',
  'locale',
  'style',
  'tone',
  'format',
  'theme',
  'timezone',
  'preferences',
  'title',
  'summary',
  'topic',
  'category',
  'tags',
  'notes',
  'facts',
  'entries',
  'items',
  'content',
  'description',
  'kind',
  'version',
  'schemaVersion',
  'createdAt',
  'updatedAt',
]);

const EXPECTED_MERGE_BEHAVIOR: Readonly<Record<string, string>> = Object.freeze({
  unchanged: 'update-from-remote',
  localOnly: 'preserve-local',
  bothModified: 'preserve-both-mark-conflict',
  remoteDeleted: 'preserve-local-mark-deleted',
});

const ABSOLUTE_PATH_VALUE_PATTERN =
  /^(\/Users\/|\/home\/|\/private\/|\/var\/|\/etc\/|\/opt\/|\/Applications\/|~\/|[A-Za-z]:\\)/;

const SECRET_VALUE_PREFIX_PATTERN =
  /^(sk-|ghp_|gho_|github_pat_|Bearer\s+|eyJ[A-Za-z0-9_-]+\.|-----BEGIN\s)/;

export interface MagpieCandidateRecord {
  readonly source: 'magpie-memory';
  readonly logicalId: string;
  readonly relativePath: string;
  readonly kind: 'memory-record';
  readonly mediaType: 'text/markdown' | 'application/json';
  readonly bytes: Uint8Array;
  readonly sizeBytes: number;
  readonly digest: string;
}

export type MagpieExportOutcome =
  | {
      readonly ok: true;
      readonly logicalId: string;
      readonly mergeSemantics: MagpieMergeSemantics;
      readonly mergeContractVerified: boolean;
      readonly candidates: readonly MagpieCandidateRecord[];
    }
  | {
      readonly ok: false;
      readonly blocked: {
        readonly source: 'magpie-memory';
        readonly logicalId: string;
        readonly reason:
          | 'magpie-source-unconfigured'
          | 'magpie-real-backend-unverified'
          | 'magpie-invalid-adapter'
          | 'magpie-capability-unsupported'
          | 'magpie-capability-unclean'
          | 'magpie-unsplittable'
          | 'magpie-merge-semantics-unverified'
          | 'magpie-scope-unsupported'
          | 'magpie-payload-scope-violation'
          | 'magpie-adapter-mutated'
          | 'magpie-payload-invalid'
          | 'magpie-payload-forbidden-fields'
          | 'magpie-payload-mismatch'
          | 'magpie-export-failed';
      };
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// 按 JSON 语法逐字符扫描，解码成员名后发现同一对象重复即拒绝；不回写、不重新序列化原文。
export function hasDuplicateJsonMembers(text: string, maxDepth = MAX_JSON_INSPECT_DEPTH): boolean {
  let i = 0;
  const skipWs = (): void => {
    while (i < text.length && ' \t\n\r'.includes(text[i]!)) i++;
  };
  const readString = (): string => {
    const start = i;
    i++;
    while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    if (i >= text.length) throw new SyntaxError('unterminated-string');
    i++;
    return JSON.parse(text.slice(start, i)) as string;
  };
  const visit = (depth: number): boolean => {
    if (depth > maxDepth) return true;
    skipWs();
    const ch = text[i];
    if (ch === '{') {
      i++;
      const seen = new Set<string>();
      skipWs();
      if (text[i] === '}') { i++; return false; }
      while (true) {
        skipWs();
        if (text[i] !== '"') throw new SyntaxError('expected-key');
        const key = readString();
        if (seen.has(key)) return true;
        seen.add(key);
        skipWs();
        if (text[i] !== ':') throw new SyntaxError('expected-colon');
        i++;
        if (visit(depth + 1)) return true;
        skipWs();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === '}') { i++; return false; }
        throw new SyntaxError('expected-object-end');
      }
    }
    if (ch === '[') {
      i++;
      skipWs();
      if (text[i] === ']') { i++; return false; }
      while (true) {
        if (visit(depth + 1)) return true;
        skipWs();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ']') { i++; return false; }
        throw new SyntaxError('expected-array-end');
      }
    }
    if (ch === '"') {
      readString();
      return false;
    }
    while (i < text.length && !',]} \t\n\r'.includes(text[i]!)) i++;
    return false;
  };
  try {
    const duplicate = visit(0);
    skipWs();
    return duplicate || i !== text.length;
  } catch {
    return true;
  }
}

function isSafeWhitelistedMemoryJson(value: unknown, depth = 0): boolean {
  if (depth > MAX_JSON_INSPECT_DEPTH) {
    return false;
  }
  if (value === null || typeof value === 'boolean') {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (typeof value === 'string') {
    if (ABSOLUTE_PATH_VALUE_PATTERN.test(value) || SECRET_VALUE_PREFIX_PATTERN.test(value)) {
      return false;
    }
    return true;
  }
  if (Array.isArray(value)) {
    return value.every(item => isSafeWhitelistedMemoryJson(item, depth + 1));
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (!ALLOWED_SAFE_MEMORY_JSON_KEYS.has(key)) {
        return false;
      }
      if (!isSafeWhitelistedMemoryJson(value[key], depth + 1)) {
        return false;
      }
    }
    return true;
  }
  return false;
}

export function containsForbiddenJsonData(value: unknown, depth = 0): boolean {
  return !isSafeWhitelistedMemoryJson(value, depth);
}

function isValidMergeSemantics(value: unknown): value is MagpieMergeSemantics {
  return (
    typeof value === 'string' &&
    (MAGPIE_MERGE_SEMANTICS as readonly string[]).includes(value)
  );
}

function parseScopePrefixList(raw: unknown): readonly string[] | null {
  if (!Array.isArray(raw) || raw.length === 0) {
    return null;
  }
  const normalized: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || item.length === 0) {
      return null;
    }
    try {
      const safe = assertSafeRelativePath(item, {
        requireMarkdown: false,
        rejectForbiddenSegments: true,
      });
      normalized.push(safe);
    } catch {
      return null;
    }
  }
  return Object.freeze(normalized);
}

function scopeMatchesPrefix(relativePath: string, prefix: string): boolean {
  return relativePath === prefix || relativePath.startsWith(`${prefix}/`);
}

function requestedScopesCoveredBy(
  requested: readonly string[],
  supported: readonly string[],
): boolean {
  return requested.every(req => supported.some(sup => scopeMatchesPrefix(req, sup)));
}

function validateCapabilities(
  raw: unknown,
):
  | {
      readonly ok: true;
      readonly mergeSemantics: MagpieMergeSemantics;
      readonly supportedScopes?: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason:
        | 'magpie-real-backend-unverified'
        | 'magpie-capability-unsupported'
        | 'magpie-capability-unclean'
        | 'magpie-unsplittable'
        | 'magpie-merge-semantics-unverified';
    } {
  if (!isPlainObject(raw)) {
    return { ok: false, reason: 'magpie-capability-unclean' };
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_CAPABILITY_KEYS.has(key)) {
      return { ok: false, reason: 'magpie-capability-unclean' };
    }
  }
  if (raw.isolated !== true) {
    return { ok: false, reason: 'magpie-real-backend-unverified' };
  }
  if (raw.splittableFromPublicLibrary !== true) {
    return { ok: false, reason: 'magpie-unsplittable' };
  }
  if (
    raw.exportWithoutSecrets !== true ||
    raw.exportWithoutUsage !== true ||
    raw.exportWithoutSessionAuth !== true
  ) {
    return { ok: false, reason: 'magpie-capability-unsupported' };
  }
  if (!isValidMergeSemantics(raw.importMergeSemantics)) {
    return { ok: false, reason: 'magpie-merge-semantics-unverified' };
  }
  let supportedScopes: readonly string[] | undefined;
  if (raw.supportedScopes !== undefined) {
    const parsedScopes = parseScopePrefixList(raw.supportedScopes);
    if (parsedScopes === null) {
      return { ok: false, reason: 'magpie-capability-unclean' };
    }
    supportedScopes = parsedScopes;
  }
  return { ok: true, mergeSemantics: raw.importMergeSemantics, supportedScopes };
}

function isValidMergeProbeOutcome(raw: unknown): boolean {
  if (!isPlainObject(raw)) return false;
  const keys = Object.keys(raw);
  const expectedKeys = Object.keys(EXPECTED_MERGE_BEHAVIOR);
  if (keys.length !== expectedKeys.length) return false;
  for (const key of expectedKeys) {
    if (raw[key] !== EXPECTED_MERGE_BEHAVIOR[key]) {
      return false;
    }
  }
  return true;
}

function isIsolatedMemoryAdapter(adapter: unknown): adapter is MagpieMemoryAdapter {
  if (typeof adapter !== 'object' || adapter === null) {
    return false;
  }
  const candidate = adapter as Record<string, unknown>;
  // 禁止将 Task 13 公共资源清单（discover）或 ConsensusStore（query）当作私人记忆来源
  if (typeof candidate.discover === 'function' || typeof candidate.query === 'function') {
    return false;
  }
  return (
    typeof candidate.describeCapabilities === 'function' &&
    typeof candidate.exportMemories === 'function'
  );
}

function digestBytes(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

// 调用方在首次等待前锁定的身份；导出只认这份身份，之后调用方对象变化即视为篡改。
export interface MagpieSelectionLock {
  readonly selection: MagpieMemorySelection | undefined;
  readonly logicalId: unknown;
  readonly adapter: unknown;
  readonly requestedScopes: unknown;
}

export function lockMagpieSelection(selection: MagpieMemorySelection | undefined): MagpieSelectionLock {
  return Object.freeze({
    selection,
    logicalId: selection?.logicalId,
    adapter: selection?.adapter,
    requestedScopes: Array.isArray(selection?.requestedScopes)
      ? Object.freeze([...selection.requestedScopes])
      : selection?.requestedScopes,
  });
}

function lockStillMatches(lock: MagpieSelectionLock): boolean {
  const current = lock.selection;
  if (current?.logicalId !== lock.logicalId || current?.adapter !== lock.adapter) return false;
  const now = current?.requestedScopes;
  const before = lock.requestedScopes;
  if (!Array.isArray(before) || !Array.isArray(now)) return now === before;
  return now.length === before.length && before.every((scope, i) => now[i] === scope);
}

export async function exportMagpieCandidates(
  selection: MagpieMemorySelection | undefined,
  maxItemBytes = DEFAULT_MAGPIE_MAX_ITEM_BYTES,
  getCurrentSelection?: () => unknown,
  lock?: MagpieSelectionLock,
): Promise<MagpieExportOutcome> {
  if (lock !== undefined && !lockStillMatches(lock)) {
    const lockedId = isValidLogicalId(lock.logicalId) ? lock.logicalId : 'magpie-unconfigured';
    return {
      ok: false,
      blocked: { source: 'magpie-memory', logicalId: lockedId, reason: 'magpie-adapter-mutated' },
    };
  }
  const safeLogicalId =
    selection && isValidLogicalId(selection.logicalId)
      ? selection.logicalId
      : 'magpie-unconfigured';

  if (!selection || !isPlainObject(selection) || selection.adapter === undefined || selection.adapter === null) {
    return {
      ok: false,
      blocked: {
        source: 'magpie-memory',
        logicalId: safeLogicalId,
        reason: 'magpie-source-unconfigured',
      },
    };
  }

  // 显式核验字符串类型与格式，避免 RegExp.test(undefined) 隐式转换放行
  if (!isValidLogicalId(selection.logicalId)) {
    return {
      ok: false,
      blocked: {
        source: 'magpie-memory',
        logicalId: safeLogicalId,
        reason: 'magpie-payload-invalid',
      },
    };
  }

  // 固定选择身份、适配器与方法句柄快照，防止异步检查前后篡改或替换未核验对象
  const logicalId = selection.logicalId;
  const rawAdapter = selection.adapter;
  if (!isIsolatedMemoryAdapter(rawAdapter)) {
    return {
      ok: false,
      blocked: {
        source: 'magpie-memory',
        logicalId,
        reason: 'magpie-invalid-adapter',
      },
    };
  }

  let frozenRequestedScopes: readonly string[] | undefined;
  const hadRequestedScopes = selection.requestedScopes !== undefined;
  if (hadRequestedScopes) {
    const parsedReqScopes = parseScopePrefixList(selection.requestedScopes);
    if (parsedReqScopes === null) {
      return {
        ok: false,
        blocked: {
          source: 'magpie-memory',
          logicalId,
          reason: 'magpie-scope-unsupported',
        },
      };
    }
    frozenRequestedScopes = parsedReqScopes;
  }

  const describeFn = rawAdapter.describeCapabilities;
  const exportFn = rawAdapter.exportMemories;
  const verifyMergeFn =
    typeof rawAdapter.verifyMergeSemantics === 'function'
      ? rawAdapter.verifyMergeSemantics
      : undefined;

  const isSnapshotIntact = (): boolean => {
    if (getCurrentSelection && getCurrentSelection() !== selection) return false;
    if (selection.adapter !== rawAdapter) return false;
    if (selection.logicalId !== logicalId) return false;
    if (rawAdapter.describeCapabilities !== describeFn) return false;
    if (rawAdapter.exportMemories !== exportFn) return false;
    if (
      (verifyMergeFn === undefined && rawAdapter.verifyMergeSemantics !== undefined) ||
      (verifyMergeFn !== undefined && rawAdapter.verifyMergeSemantics !== verifyMergeFn)
    ) {
      return false;
    }
    if (!hadRequestedScopes) {
      if (selection.requestedScopes !== undefined) return false;
    } else {
      const currentScopes = selection.requestedScopes;
      if (
        !Array.isArray(currentScopes) ||
        !frozenRequestedScopes ||
        currentScopes.length !== frozenRequestedScopes.length
      ) {
        return false;
      }
      for (let i = 0; i < frozenRequestedScopes.length; i++) {
        if (currentScopes[i] !== frozenRequestedScopes[i]) return false;
      }
    }
    return true;
  };

  let rawCapabilities: unknown;
  try {
    rawCapabilities = await describeFn.call(rawAdapter);
  } catch {
    return {
      ok: false,
      blocked: {
        source: 'magpie-memory',
        logicalId,
        reason: 'magpie-export-failed',
      },
    };
  }

  if (!isSnapshotIntact()) {
    return {
      ok: false,
      blocked: {
        source: 'magpie-memory',
        logicalId,
        reason: 'magpie-adapter-mutated',
      },
    };
  }

  const capCheck = validateCapabilities(rawCapabilities);
  if (!capCheck.ok) {
    return {
      ok: false,
      blocked: {
        source: 'magpie-memory',
        logicalId,
        reason: capCheck.reason,
      },
    };
  }

  // 若请求了子范围，能力契约必须明确声明支持且覆盖所选子范围，否则在导出前阻断
  if (frozenRequestedScopes !== undefined) {
    if (
      !capCheck.supportedScopes ||
      !requestedScopesCoveredBy(frozenRequestedScopes, capCheck.supportedScopes)
    ) {
      return {
        ok: false,
        blocked: {
          source: 'magpie-memory',
          logicalId,
          reason: 'magpie-scope-unsupported',
        },
      };
    }
  }

  // 能力声明不等于行为证明：必须先用受控探针证实非破坏性合并，缺失即在导出前阻断
  if (verifyMergeFn === undefined) {
    return {
      ok: false,
      blocked: {
        source: 'magpie-memory',
        logicalId,
        reason: 'magpie-merge-semantics-unverified',
      },
    };
  }
  let mergeContractVerified = false;
  {
    let probeResult: unknown;
    try {
      const probe: MagpieMergeProbe = Object.freeze({
        logicalId,
        scenarios: Object.freeze([
          'unchanged',
          'localOnly',
          'bothModified',
          'remoteDeleted',
        ] as const),
      });
      probeResult = await verifyMergeFn.call(rawAdapter, probe);
    } catch {
      return {
        ok: false,
        blocked: {
          source: 'magpie-memory',
          logicalId,
          reason: 'magpie-merge-semantics-unverified',
        },
      };
    }
    if (!isSnapshotIntact()) {
      return {
        ok: false,
        blocked: {
          source: 'magpie-memory',
          logicalId,
          reason: 'magpie-adapter-mutated',
        },
      };
    }
    if (!isValidMergeProbeOutcome(probeResult)) {
      return {
        ok: false,
        blocked: {
          source: 'magpie-memory',
          logicalId,
          reason: 'magpie-merge-semantics-unverified',
        },
      };
    }
    mergeContractVerified = true;
  }

  let rawPayload: unknown;
  try {
    rawPayload = await exportFn.call(
      rawAdapter,
      Object.freeze({
        logicalId,
        requestedScopes: frozenRequestedScopes,
      }),
    );
  } catch {
    return {
      ok: false,
      blocked: {
        source: 'magpie-memory',
        logicalId,
        reason: 'magpie-export-failed',
      },
    };
  }

  if (!isSnapshotIntact()) {
    return {
      ok: false,
      blocked: {
        source: 'magpie-memory',
        logicalId,
        reason: 'magpie-adapter-mutated',
      },
    };
  }

  if (!isPlainObject(rawPayload)) {
    return {
      ok: false,
      blocked: {
        source: 'magpie-memory',
        logicalId,
        reason: 'magpie-payload-invalid',
      },
    };
  }

  for (const key of Object.keys(rawPayload)) {
    if (!ALLOWED_PAYLOAD_KEYS.has(key)) {
      return {
        ok: false,
        blocked: {
          source: 'magpie-memory',
          logicalId,
          reason: 'magpie-payload-forbidden-fields',
        },
      };
    }
  }

  if (rawPayload.schemaVersion !== 1 || !Array.isArray(rawPayload.items)) {
    return {
      ok: false,
      blocked: {
        source: 'magpie-memory',
        logicalId,
        reason: 'magpie-payload-invalid',
      },
    };
  }

  if (
    rawPayload.logicalId !== logicalId ||
    rawPayload.mergeSemantics !== capCheck.mergeSemantics
  ) {
    return {
      ok: false,
      blocked: {
        source: 'magpie-memory',
        logicalId,
        reason: 'magpie-payload-mismatch',
      },
    };
  }

  const enforcedScopes = frozenRequestedScopes ?? capCheck.supportedScopes;
  const candidates: MagpieCandidateRecord[] = [];
  for (const item of rawPayload.items) {
    if (!isPlainObject(item)) {
      return {
        ok: false,
        blocked: {
          source: 'magpie-memory',
          logicalId,
          reason: 'magpie-payload-invalid',
        },
      };
    }
    for (const key of Object.keys(item)) {
      if (!ALLOWED_ITEM_KEYS.has(key)) {
        return {
          ok: false,
          blocked: {
            source: 'magpie-memory',
            logicalId,
            reason: 'magpie-payload-forbidden-fields',
          },
        };
      }
    }
    if (
      typeof item.relativePath !== 'string' ||
      typeof item.content !== 'string' ||
      (item.mediaType !== 'text/markdown' && item.mediaType !== 'application/json')
    ) {
      return {
        ok: false,
        blocked: {
          source: 'magpie-memory',
          logicalId,
          reason: 'magpie-payload-invalid',
        },
      };
    }

    let safePath: string;
    try {
      safePath = assertSafeRelativePath(item.relativePath, {
        requireMarkdown: false,
        rejectForbiddenSegments: true,
      });
    } catch {
      return {
        ok: false,
        blocked: {
          source: 'magpie-memory',
          logicalId,
          reason: 'magpie-payload-invalid',
        },
      };
    }

    if (
      enforcedScopes !== undefined &&
      !enforcedScopes.some(prefix => scopeMatchesPrefix(safePath, prefix))
    ) {
      return {
        ok: false,
        blocked: {
          source: 'magpie-memory',
          logicalId,
          reason: 'magpie-payload-scope-violation',
        },
      };
    }

    const ext = extname(safePath).toLowerCase();
    if (
      (item.mediaType === 'text/markdown' && ext !== '.md') ||
      (item.mediaType === 'application/json' && ext !== '.json')
    ) {
      return {
        ok: false,
        blocked: {
          source: 'magpie-memory',
          logicalId,
          reason: 'magpie-payload-invalid',
        },
      };
    }

    if (item.mediaType === 'application/json') {
      if (hasDuplicateJsonMembers(item.content)) {
        return {
          ok: false,
          blocked: {
            source: 'magpie-memory',
            logicalId,
            reason: 'magpie-payload-forbidden-fields',
          },
        };
      }
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(item.content);
      } catch {
        return {
          ok: false,
          blocked: {
            source: 'magpie-memory',
            logicalId,
            reason: 'magpie-payload-invalid',
          },
        };
      }
      if (!isSafeWhitelistedMemoryJson(parsedJson)) {
        return {
          ok: false,
          blocked: {
            source: 'magpie-memory',
            logicalId,
            reason: 'magpie-payload-forbidden-fields',
          },
        };
      }
    }

    const bytes = new Uint8Array(Buffer.from(item.content, 'utf8'));
    if (bytes.byteLength > maxItemBytes) {
      return {
        ok: false,
        blocked: {
          source: 'magpie-memory',
          logicalId,
          reason: 'magpie-payload-invalid',
        },
      };
    }

    candidates.push({
      source: 'magpie-memory',
      logicalId,
      relativePath: safePath,
      kind: 'memory-record',
      mediaType: item.mediaType,
      bytes,
      sizeBytes: bytes.byteLength,
      digest: digestBytes(bytes),
    });
  }

  return {
    ok: true,
    logicalId,
    mergeSemantics: capCheck.mergeSemantics,
    mergeContractVerified,
    candidates,
  };
}

export interface ReconcilableEntry {
  readonly source: 'personal-memory' | 'project-memory' | 'obsidian' | 'magpie-memory' | 'portable-config';
  readonly logicalId: string;
  readonly relativePath: string;
  readonly kind: 'markdown' | 'attachment' | 'memory-record' | 'portable-config';
  readonly mediaType: string;
  readonly bytes: Uint8Array;
  readonly sizeBytes: number;
  readonly digest: string;
}

export interface ReconciledGroupResult {
  readonly entries: readonly {
    readonly id: string;
    readonly source: ReconcilableEntry['source'];
    readonly logicalId: string;
    readonly relativePath: string;
    readonly kind: ReconcilableEntry['kind'];
    readonly mediaType: string;
    readonly sizeBytes: number;
    readonly digest: string;
    readonly bytes: Uint8Array;
  }[];
  readonly deduplicated: readonly {
    readonly source: ReconcilableEntry['source'];
    readonly logicalId: string;
    readonly relativePath: string;
    readonly digest: string;
    readonly occurrences: number;
  }[];
  readonly conflicts: readonly {
    readonly source: ReconcilableEntry['source'];
    readonly logicalId: string;
    readonly reason: 'content-mismatch' | 'case-collision' | 'unicode-collision';
    readonly canonicalKey: string;
    readonly paths: readonly string[];
    readonly digests: readonly string[];
  }[];
  readonly totalBytes: number;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function reconcileLogicalGroup(
  source: ReconcilableEntry['source'],
  logicalId: string,
  items: readonly ReconcilableEntry[],
): ReconciledGroupResult {
  const byExact = new Map<string, ReconcilableEntry[]>();
  for (const item of items) {
    const bucket = byExact.get(item.relativePath) ?? [];
    bucket.push(item);
    byExact.set(item.relativePath, bucket);
  }

  const conflicts: Array<{
    readonly source: ReconcilableEntry['source'];
    readonly logicalId: string;
    readonly reason: 'content-mismatch' | 'case-collision' | 'unicode-collision';
    readonly canonicalKey: string;
    readonly paths: readonly string[];
    readonly digests: readonly string[];
  }> = [];
  const deduplicated: Array<{
    readonly source: ReconcilableEntry['source'];
    readonly logicalId: string;
    readonly relativePath: string;
    readonly digest: string;
    readonly occurrences: number;
  }> = [];
  const conflictedPaths = new Set<string>();
  const uniqueByExact = new Map<string, ReconcilableEntry>();

  for (const path of [...byExact.keys()].sort(cmp)) {
    const bucket = byExact.get(path)!;
    const digests = [...new Set(bucket.map(r => r.digest))].sort(cmp);
    if (digests.length > 1) {
      conflictedPaths.add(path);
      conflicts.push(
        Object.freeze({
          source,
          logicalId,
          reason: 'content-mismatch' as const,
          canonicalKey: path.normalize('NFC'),
          paths: Object.freeze([path]),
          digests: Object.freeze(digests),
        }),
      );
      continue;
    }
    const kept = bucket[0]!;
    uniqueByExact.set(path, kept);
    if (bucket.length > 1) {
      deduplicated.push(
        Object.freeze({
          source,
          logicalId,
          relativePath: path,
          digest: kept.digest,
          occurrences: bucket.length,
        }),
      );
    }
  }

  // 检查 Unicode NFC/NFD 冲突
  const byNfc = new Map<string, ReconcilableEntry[]>();
  for (const item of uniqueByExact.values()) {
    const nfc = item.relativePath.normalize('NFC');
    const bucket = byNfc.get(nfc) ?? [];
    bucket.push(item);
    byNfc.set(nfc, bucket);
  }
  for (const nfc of [...byNfc.keys()].sort(cmp)) {
    const bucket = byNfc.get(nfc)!;
    if (bucket.length > 1) {
      for (const item of bucket) conflictedPaths.add(item.relativePath);
      conflicts.push(
        Object.freeze({
          source,
          logicalId,
          reason: 'unicode-collision' as const,
          canonicalKey: nfc,
          paths: Object.freeze(bucket.map(r => r.relativePath).sort(cmp)),
          digests: Object.freeze([...new Set(bucket.map(r => r.digest))].sort(cmp)),
        }),
      );
    }
  }

  // 检查大小写折叠冲突（跨平台安全）
  const byFolded = new Map<string, ReconcilableEntry[]>();
  for (const item of uniqueByExact.values()) {
    if (conflictedPaths.has(item.relativePath)) continue;
    const folded = item.relativePath.normalize('NFC').toLowerCase();
    const bucket = byFolded.get(folded) ?? [];
    bucket.push(item);
    byFolded.set(folded, bucket);
  }
  for (const folded of [...byFolded.keys()].sort(cmp)) {
    const bucket = byFolded.get(folded)!;
    if (bucket.length > 1) {
      for (const item of bucket) conflictedPaths.add(item.relativePath);
      conflicts.push(
        Object.freeze({
          source,
          logicalId,
          reason: 'case-collision' as const,
          canonicalKey: folded,
          paths: Object.freeze(bucket.map(r => r.relativePath).sort(cmp)),
          digests: Object.freeze([...new Set(bucket.map(r => r.digest))].sort(cmp)),
        }),
      );
    }
  }

  const entries = [...uniqueByExact.values()]
    .filter(item => !conflictedPaths.has(item.relativePath))
    .sort((a, b) => cmp(a.relativePath, b.relativePath))
    .map(item =>
      Object.freeze({
        id: `${item.source}:${item.logicalId}:${item.relativePath}`,
        source: item.source,
        logicalId: item.logicalId,
        relativePath: item.relativePath,
        kind: item.kind,
        mediaType: item.mediaType,
        sizeBytes: item.sizeBytes,
        digest: item.digest,
        bytes: item.bytes,
      }),
    );

  const totalBytes = entries.reduce((sum, entry) => sum + entry.sizeBytes, 0);
  return { entries, deduplicated, conflicts, totalBytes };
}

function buildStandaloneMagpieSet(outcome: MagpieExportOutcome): PortableSet {
  if (!outcome.ok) {
    const blockedSources = Object.freeze([Object.freeze(outcome.blocked)]);
    const manifest = Object.freeze({
      schemaVersion: 1 as const,
      entries: Object.freeze([]),
      sourceSummaries: Object.freeze([]),
      deduplicatedCount: 0,
      excluded: Object.freeze([]),
      oversizedAttachments: Object.freeze([]),
      conflicts: Object.freeze([]),
      blockedSources,
    });
    return Object.freeze({
      schemaVersion: 1 as const,
      status: 'blocked' as const,
      manifest,
      entries: Object.freeze([]),
      deduplicated: Object.freeze([]),
      excluded: Object.freeze([]),
      oversizedAttachments: Object.freeze([]),
      conflicts: Object.freeze([]),
      blockedSources,
    });
  }

  const reconciled = reconcileLogicalGroup('magpie-memory', outcome.logicalId, outcome.candidates);
  const manifestEntries = Object.freeze(
    reconciled.entries.map(({ bytes: _bytes, ...meta }) => Object.freeze(meta)),
  );
  const sourceSummaries = Object.freeze([
    Object.freeze({
      source: 'magpie-memory' as const,
      logicalId: outcome.logicalId,
      entryCount: reconciled.entries.length,
      totalBytes: reconciled.totalBytes,
      mergeSemantics: outcome.mergeSemantics,
      mergeContractVerified: outcome.mergeContractVerified,
    }),
  ]);
  const frozenConflicts = Object.freeze(reconciled.conflicts);
  const frozenDedup = Object.freeze(reconciled.deduplicated);
  const manifest = Object.freeze({
    schemaVersion: 1 as const,
    entries: manifestEntries,
    sourceSummaries,
    deduplicatedCount: frozenDedup.reduce((sum, d) => sum + (d.occurrences - 1), 0),
    excluded: Object.freeze([]),
    oversizedAttachments: Object.freeze([]),
    conflicts: frozenConflicts,
    blockedSources: Object.freeze([]),
  });

  return Object.freeze({
    schemaVersion: 1 as const,
    status: frozenConflicts.length === 0 ? ('ready' as const) : ('blocked' as const),
    manifest,
    entries: Object.freeze(reconciled.entries),
    deduplicated: frozenDedup,
    excluded: Object.freeze([]),
    oversizedAttachments: Object.freeze([]),
    conflicts: frozenConflicts,
    blockedSources: Object.freeze([]),
  });
}

export async function memoryExport(scope: Scope): Promise<PortableSet> {
  if (!isPlainObject(scope)) {
    throw new MagpieScopeError('invalid-scope');
  }
  for (const key of Object.keys(scope)) {
    if (!ALLOWED_STANDALONE_SCOPE_KEYS.has(key)) {
      throw new MagpieScopeError('forbidden-source');
    }
  }
  if (!Array.isArray(scope.selectedSources) || !scope.selectedSources.includes('magpie-memory')) {
    return buildStandaloneMagpieSet({
      ok: false,
      blocked: {
        source: 'magpie-memory',
        logicalId: 'magpie-unselected',
        reason: 'magpie-source-unconfigured',
      },
    });
  }
  if (scope.magpie !== undefined) {
    if (!isPlainObject(scope.magpie)) {
      throw new MagpieScopeError('invalid-scope');
    }
    for (const key of Object.keys(scope.magpie)) {
      if (!ALLOWED_MAGPIE_SELECTION_KEYS.has(key)) {
        throw new MagpieScopeError('invalid-scope');
      }
    }
  }
  const maxBytes =
    typeof scope.limits?.maxMarkdownBytes === 'number' &&
    Number.isInteger(scope.limits.maxMarkdownBytes) &&
    scope.limits.maxMarkdownBytes > 0
      ? scope.limits.maxMarkdownBytes
      : DEFAULT_MAGPIE_MAX_ITEM_BYTES;
  const outcome = await exportMagpieCandidates(scope.magpie, maxBytes, () => scope.magpie);
  return buildStandaloneMagpieSet(outcome);
}
