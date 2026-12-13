// Serena 新机运行时准备（无来源指引分支）：仅读内置固定资源与纯内存校验，严禁读取任意路径、复制本机运行时或预留未授权安装逻辑。
import { constants as fsConstants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { Approval } from '../contracts.js';
import type { InstallPreview } from '../tools/install.js';

export const RUNTIME_REQUIREMENT_KEYS = [
  'managementSource',
  'python313',
  'serena',
  'certificates',
  'arm64Dependencies',
  'hostCompatibility',
] as const;
export type RuntimeRequirementKey = (typeof RUNTIME_REQUIREMENT_KEYS)[number];
export type RuntimeRequirementStatus = 'verified' | 'unverified';

const MAX_LOCK_BYTES = 256 * 1024;
const HEX64_PATTERN = /^[0-9a-f]{64}$/;
const UNIFORM_HEX_PATTERN = /^([0-9a-f])\1{63}$/;
const FORBIDDEN_TEXT_PATTERN = /(placeholder|deadbeef|\btodo\b|\btbd\b|\/Users\/|~\/)/i;
const DEFAULT_LOCK_FILE = resolve(fileURLToPath(new URL('../../../resources/workbench/serena/runtime.lock.json', import.meta.url)));

const requirementStatusSchema = z.enum(['verified', 'unverified']);
const safeString = z.string().min(1).max(240).refine(text => !/[\r\n\0]/.test(text) && !FORBIDDEN_TEXT_PATTERN.test(text));
const safeHash = z.string().regex(HEX64_PATTERN).refine(hash => !UNIFORM_HEX_PATTERN.test(hash) && !/deadbeef/i.test(hash));

const artifactSchema = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  version: safeString,
  sha256: safeHash,
  license: safeString.optional(),
});

const lockSchema = z.strictObject({
  schemaVersion: z.literal(1),
  status: z.enum(['guidance-only', 'verified']),
  installable: z.boolean(),
  architecture: z.literal('arm64'),
  requirements: z.strictObject({
    managementSource: requirementStatusSchema,
    python313: requirementStatusSchema,
    serena: requirementStatusSchema,
    certificates: requirementStatusSchema,
    arm64Dependencies: requirementStatusSchema,
    hostCompatibility: requirementStatusSchema,
  }),
  artifacts: z.array(artifactSchema),
  policy: z.strictObject({
    allowLocalRuntimeCopy: z.literal(false),
    allowPlaceholderHashes: z.literal(false),
    allowImplicitInstall: z.literal(false),
  }),
  guidance: z.array(safeString).min(1),
});

const previewSchema = z.strictObject({
  id: z.literal('serena'),
  guidance: z.string().min(1).max(500),
  requiresApproval: z.literal(true),
  state: z.literal('preview'),
});

const approvalSchema = z.strictObject({
  action: z.string().min(1).max(128),
  target: z.string().min(1).max(256),
  fingerprint: z.string().regex(HEX64_PATTERN),
});

export interface RuntimeLockArtifact {
  readonly id: string;
  readonly version: string;
  readonly sha256: string;
  readonly license?: string;
}

export interface RuntimeLockDescriptor {
  readonly schemaVersion: 1;
  readonly status: 'guidance-only';
  readonly installable: false;
  readonly architecture: 'arm64';
  readonly requirements: Readonly<Record<RuntimeRequirementKey, RuntimeRequirementStatus>>;
  readonly artifacts: readonly [];
  readonly policy: {
    readonly allowLocalRuntimeCopy: false;
    readonly allowPlaceholderHashes: false;
    readonly allowImplicitInstall: false;
  };
  readonly guidance: readonly string[];
}

export type RuntimeLockValidationResult =
  | { readonly ok: true; readonly lock: RuntimeLockDescriptor }
  | { readonly ok: false; readonly reasonCode: 'invalid-runtime-lock' | 'unverified-runtime-source' };

export interface SerenaInstallGuidance {
  readonly installable: false;
  readonly lockStatus: 'guidance-only' | 'invalid';
  readonly missingSources: readonly RuntimeRequirementKey[];
  readonly guidance: readonly string[];
}

export interface RuntimeCheck {
  readonly state: 'guidance-only' | 'rejected';
  readonly installable: false;
  readonly installed: false;
  readonly preservedPreviousVersion: true;
  readonly reasonCode:
    | 'unverified-runtime-source'
    | 'invalid-preview'
    | 'invalid-approval'
    | 'invalid-runtime-lock';
  readonly lockStatus: 'guidance-only' | 'invalid';
  readonly missingSources: readonly RuntimeRequirementKey[];
  readonly guidance: readonly string[];
  readonly executedSteps: readonly [];
}

const FALLBACK_GUIDANCE: readonly string[] = Object.freeze([
  '当前未获准独立的 Serena 运行时来源清单，仅提供只读检查与安全安装指引。',
  '禁止复制当前机器的运行时或秘密，禁止依据未核实来源或伪造批准执行安装。',
]);

function collectMissingSources(requirements: Readonly<Record<RuntimeRequirementKey, RuntimeRequirementStatus>>): readonly RuntimeRequirementKey[] {
  return Object.freeze(RUNTIME_REQUIREMENT_KEYS.filter(key => requirements[key] !== 'verified'));
}

async function verifyBuiltinChainNoSymlinks(filePath: string): Promise<boolean> {
  if (!isAbsolute(filePath) || filePath.includes('\0') || resolve(filePath) !== filePath) return false;
  const parts = filePath.split(sep).filter(Boolean);
  let cursor: string = sep;
  for (let i = 0; i < parts.length; i++) {
    cursor = join(cursor, parts[i]!);
    try {
      const info = await lstat(cursor, { bigint: true });
      if (info.isSymbolicLink()) return false;
      if (i < parts.length - 1 && !info.isDirectory()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * 纯内存校验运行时锁结构：拒绝占位哈希、本机路径、自相矛盾字段以及在无来源分支中伪造的可安装声明。
 */
export function validateRuntimeLock(raw: unknown): RuntimeLockValidationResult {
  const checked = lockSchema.safeParse(raw);
  if (!checked.success) return { ok: false, reasonCode: 'invalid-runtime-lock' };

  const data = checked.data;
  const missing = collectMissingSources(data.requirements);

  // 无来源分支下，严禁任何数据声称 status=verified 或 installable=true，也不允许非空制品占位
  if (data.status !== 'guidance-only' || data.installable !== false) {
    if (missing.length > 0 || data.artifacts.length === 0) {
      return { ok: false, reasonCode: 'invalid-runtime-lock' };
    }
    return { ok: false, reasonCode: 'unverified-runtime-source' };
  }
  if (data.artifacts.length > 0 || missing.length !== RUNTIME_REQUIREMENT_KEYS.length) {
    return { ok: false, reasonCode: 'invalid-runtime-lock' };
  }

  return {
    ok: true,
    lock: Object.freeze({
      schemaVersion: data.schemaVersion,
      status: 'guidance-only',
      installable: false,
      architecture: data.architecture,
      requirements: Object.freeze({ ...data.requirements }),
      artifacts: Object.freeze([]) as readonly [],
      policy: Object.freeze({ ...data.policy }),
      guidance: Object.freeze([...data.guidance]),
    }),
  };
}

/**
 * 仅读取仓库内置固定资源 `resources/workbench/serena/runtime.lock.json`，绝不接受外部任意路径。
 */
export async function loadRuntimeLock(): Promise<RuntimeLockDescriptor> {
  if (!await verifyBuiltinChainNoSymlinks(DEFAULT_LOCK_FILE)) {
    throw new Error('invalid-runtime-lock');
  }
  let preInfo;
  try {
    preInfo = await lstat(DEFAULT_LOCK_FILE, { bigint: true });
  } catch {
    throw new Error('invalid-runtime-lock');
  }
  if (preInfo.isSymbolicLink() || !preInfo.isFile() || preInfo.nlink !== 1n || preInfo.size > BigInt(MAX_LOCK_BYTES)) {
    throw new Error('invalid-runtime-lock');
  }

  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await open(DEFAULT_LOCK_FILE, openFlags);
  } catch {
    throw new Error('invalid-runtime-lock');
  }
  let rawText: string;
  let fdStamp: string;
  try {
    const fdInfo = await handle.stat({ bigint: true });
    if (!fdInfo.isFile() || fdInfo.nlink !== 1n || fdInfo.size > BigInt(MAX_LOCK_BYTES)
      || fdInfo.dev !== preInfo.dev || fdInfo.ino !== preInfo.ino) {
      throw new Error('invalid-runtime-lock');
    }
    fdStamp = `${fdInfo.dev}:${fdInfo.ino}:${fdInfo.size}:${fdInfo.mtimeNs}:${fdInfo.ctimeNs}`;
    rawText = await handle.readFile({ encoding: 'utf8' });
  } finally {
    await handle.close().catch(() => {});
  }

  // 读后复核内置锁文件印记与祖先链未发生漂移
  if (!await verifyBuiltinChainNoSymlinks(DEFAULT_LOCK_FILE)) {
    throw new Error('invalid-runtime-lock');
  }
  try {
    const postInfo = await lstat(DEFAULT_LOCK_FILE, { bigint: true });
    const postStamp = `${postInfo.dev}:${postInfo.ino}:${postInfo.size}:${postInfo.mtimeNs}:${postInfo.ctimeNs}`;
    if (postInfo.isSymbolicLink() || !postInfo.isFile() || postStamp !== fdStamp) {
      throw new Error('invalid-runtime-lock');
    }
  } catch {
    throw new Error('invalid-runtime-lock');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new Error('invalid-runtime-lock');
  }
  const validated = validateRuntimeLock(parsedJson);
  if (!validated.ok) throw new Error(validated.reasonCode);
  return validated.lock;
}

export function describeSerenaRuntimeGuidance(lock?: RuntimeLockDescriptor): SerenaInstallGuidance {
  if (!lock) {
    return Object.freeze({
      installable: false,
      lockStatus: 'invalid',
      missingSources: Object.freeze([...RUNTIME_REQUIREMENT_KEYS]),
      guidance: FALLBACK_GUIDANCE,
    });
  }
  return Object.freeze({
    installable: false,
    lockStatus: 'guidance-only',
    missingSources: collectMissingSources(lock.requirements),
    guidance: lock.guidance,
  });
}

/**
 * 无来源指引分支：仅核验预览、批准格式与内置固定锁文件，只返回安全安装指引，绝不执行任何安装或预留未授权安装分支。
 */
export async function prepareRuntime(
  preview: InstallPreview,
  approval: Approval,
): Promise<RuntimeCheck> {
  if (!previewSchema.safeParse(preview).success) {
    return Object.freeze({
      state: 'rejected',
      installable: false,
      installed: false,
      preservedPreviousVersion: true,
      reasonCode: 'invalid-preview',
      lockStatus: 'invalid',
      missingSources: Object.freeze([...RUNTIME_REQUIREMENT_KEYS]),
      guidance: FALLBACK_GUIDANCE,
      executedSteps: Object.freeze([]) as readonly [],
    });
  }

  if (!approvalSchema.safeParse(approval).success) {
    return Object.freeze({
      state: 'rejected',
      installable: false,
      installed: false,
      preservedPreviousVersion: true,
      reasonCode: 'invalid-approval',
      lockStatus: 'invalid',
      missingSources: Object.freeze([...RUNTIME_REQUIREMENT_KEYS]),
      guidance: FALLBACK_GUIDANCE,
      executedSteps: Object.freeze([]) as readonly [],
    });
  }

  let lock: RuntimeLockDescriptor;
  try {
    lock = await loadRuntimeLock();
  } catch {
    return Object.freeze({
      state: 'rejected',
      installable: false,
      installed: false,
      preservedPreviousVersion: true,
      reasonCode: 'invalid-runtime-lock',
      lockStatus: 'invalid',
      missingSources: Object.freeze([...RUNTIME_REQUIREMENT_KEYS]),
      guidance: FALLBACK_GUIDANCE,
      executedSteps: Object.freeze([]) as readonly [],
    });
  }

  return Object.freeze({
    state: 'guidance-only',
    installable: false,
    installed: false,
    preservedPreviousVersion: true,
    reasonCode: 'unverified-runtime-source',
    lockStatus: 'guidance-only',
    missingSources: collectMissingSources(lock.requirements),
    guidance: lock.guidance,
    executedSteps: Object.freeze([]) as readonly [],
  });
}
