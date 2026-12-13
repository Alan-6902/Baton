// Serena 新机运行时准备（无来源指引分支）：仅提供只读锁校验与安全安装指引，严禁复制本机运行时或凭伪批准执行安装。
import { constants as fsConstants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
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
const DEFAULT_LOCK_FILE = fileURLToPath(new URL('../../../resources/workbench/serena/runtime.lock.json', import.meta.url));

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
  readonly status: 'guidance-only' | 'verified';
  readonly installable: boolean;
  readonly architecture: 'arm64';
  readonly requirements: Readonly<Record<RuntimeRequirementKey, RuntimeRequirementStatus>>;
  readonly artifacts: readonly RuntimeLockArtifact[];
  readonly policy: {
    readonly allowLocalRuntimeCopy: false;
    readonly allowPlaceholderHashes: false;
    readonly allowImplicitInstall: false;
  };
  readonly guidance: readonly string[];
}

export interface SerenaInstallGuidance {
  readonly installable: false;
  readonly lockStatus: 'guidance-only' | 'invalid';
  readonly missingSources: readonly RuntimeRequirementKey[];
  readonly guidance: readonly string[];
}

export interface PrepareRuntimeOptions {
  readonly lockFile?: string;
}

export interface RuntimeCheck {
  readonly state: 'guidance-only' | 'blocked' | 'rejected' | 'verified';
  readonly installable: false;
  readonly installed: false;
  readonly preservedPreviousVersion: true;
  readonly reasonCode:
    | 'unverified-runtime-source'
    | 'invalid-preview'
    | 'invalid-approval'
    | 'invalid-runtime-lock'
    | 'unapproved-or-unverified-source';
  readonly lockStatus: 'guidance-only' | 'verified' | 'invalid';
  readonly missingSources: readonly RuntimeRequirementKey[];
  readonly guidance: readonly string[];
  readonly executedSteps: readonly string[];
}

const FALLBACK_GUIDANCE: readonly string[] = Object.freeze([
  '当前未获准独立的 Serena 运行时来源清单，仅提供只读检查与安全安装指引。',
  '禁止复制当前机器的运行时或秘密，禁止依据未核实来源或伪造批准执行安装。',
]);

// 仅允许由本进程在未来获准来源后签发的受信审批句柄；无来源分支不暴露任何签发入口。
const trustedInstallGrants = new WeakSet<Approval>();

function collectMissingSources(lock: RuntimeLockDescriptor): readonly RuntimeRequirementKey[] {
  return Object.freeze(RUNTIME_REQUIREMENT_KEYS.filter(key => lock.requirements[key] !== 'verified'));
}

export async function loadRuntimeLock(lockFile = DEFAULT_LOCK_FILE): Promise<RuntimeLockDescriptor> {
  if (typeof lockFile !== 'string' || !lockFile || lockFile.includes('\0') || !isAbsolute(lockFile)) {
    throw new Error('invalid-runtime-lock');
  }
  const target = resolve(lockFile);
  let info;
  try {
    info = await lstat(target, { bigint: true });
  } catch {
    throw new Error('invalid-runtime-lock');
  }
  if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1n || info.size > BigInt(MAX_LOCK_BYTES)) {
    throw new Error('invalid-runtime-lock');
  }
  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await open(target, openFlags);
  } catch {
    throw new Error('invalid-runtime-lock');
  }
  let rawText: string;
  try {
    const fdInfo = await handle.stat({ bigint: true });
    if (!fdInfo.isFile() || fdInfo.nlink !== 1n || fdInfo.size > BigInt(MAX_LOCK_BYTES)
      || fdInfo.dev !== info.dev || fdInfo.ino !== info.ino) {
      throw new Error('invalid-runtime-lock');
    }
    rawText = await handle.readFile({ encoding: 'utf8' });
  } finally {
    await handle.close().catch(() => {});
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new Error('invalid-runtime-lock');
  }
  const checked = lockSchema.safeParse(parsedJson);
  if (!checked.success) throw new Error('invalid-runtime-lock');

  const data = checked.data;
  const missing = RUNTIME_REQUIREMENT_KEYS.filter(key => data.requirements[key] !== 'verified');
  if (data.status === 'guidance-only' && (data.installable || data.artifacts.length > 0)) {
    throw new Error('invalid-runtime-lock');
  }
  if ((data.status === 'verified' || data.installable) && (missing.length > 0 || data.artifacts.length === 0)) {
    throw new Error('invalid-runtime-lock');
  }

  return Object.freeze({
    schemaVersion: data.schemaVersion,
    status: data.status,
    installable: data.installable,
    architecture: data.architecture,
    requirements: Object.freeze({ ...data.requirements }),
    artifacts: Object.freeze(data.artifacts.map(item => Object.freeze({ ...item }))),
    policy: Object.freeze({ ...data.policy }),
    guidance: Object.freeze([...data.guidance]),
  });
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
    lockStatus: lock.status === 'guidance-only' ? 'guidance-only' : 'invalid',
    missingSources: collectMissingSources(lock),
    guidance: lock.guidance,
  });
}

export async function prepareRuntime(
  preview: InstallPreview,
  approval: Approval,
  options?: PrepareRuntimeOptions,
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
      executedSteps: Object.freeze([]),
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
      executedSteps: Object.freeze([]),
    });
  }

  let lock: RuntimeLockDescriptor;
  try {
    lock = await loadRuntimeLock(options?.lockFile);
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
      executedSteps: Object.freeze([]),
    });
  }

  const missingSources = collectMissingSources(lock);
  if (lock.status === 'guidance-only' || !lock.installable || missingSources.length > 0) {
    return Object.freeze({
      state: 'guidance-only',
      installable: false,
      installed: false,
      preservedPreviousVersion: true,
      reasonCode: 'unverified-runtime-source',
      lockStatus: 'guidance-only',
      missingSources,
      guidance: lock.guidance,
      executedSteps: Object.freeze([]),
    });
  }

  // 无来源分支下，任何外部传入或伪造的 Approval / 自定义锁文件均不得启用安装、下载或复制运行时。
  if (!trustedInstallGrants.has(approval)) {
    return Object.freeze({
      state: 'blocked',
      installable: false,
      installed: false,
      preservedPreviousVersion: true,
      reasonCode: 'unapproved-or-unverified-source',
      lockStatus: lock.status,
      missingSources: Object.freeze([]),
      guidance: FALLBACK_GUIDANCE,
      executedSteps: Object.freeze([]),
    });
  }

  return Object.freeze({
    state: 'blocked',
    installable: false,
    installed: false,
    preservedPreviousVersion: true,
    reasonCode: 'unapproved-or-unverified-source',
    lockStatus: lock.status,
    missingSources: Object.freeze([]),
    guidance: FALLBACK_GUIDANCE,
    executedSteps: Object.freeze([]),
  });
}
