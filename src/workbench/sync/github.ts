import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Approval } from '../contracts.js';
import {
  SNAPSHOT_CIPHER,
  SNAPSHOT_FORMAT_VERSION,
  type SealedSnapshot,
} from './snapshot.js';

export const SYNC_SCHEMA_VERSION = 1 as const;
export const REAL_PUBLISH_VERIFIED_FLAG = false as const;

export const SYNC_REPO_MODES = ['receive-only', 'isolated-publish-drill'] as const;
export type SyncRepoMode = (typeof SYNC_REPO_MODES)[number];

export const REMOTE_VISIBILITIES = ['private', 'public'] as const;
export type RemoteVisibility = (typeof REMOTE_VISIBILITIES)[number];

export const REMOTE_OWNER_STATES = ['uninitialized', 'active', 'suspended'] as const;
export type RemoteOwnerState = (typeof REMOTE_OWNER_STATES)[number];

export const APPROVAL_ACTION_INIT_EMPTY = 'sync.init-empty-repo' as const;
export const APPROVAL_ACTION_TRANSFER_OWNER = 'sync.transfer-owner' as const;
export const APPROVAL_ACTION_SUSPEND_PUBLISHING = 'sync.suspend-publishing' as const;

export const SYNC_ERROR_CODES = [
  'real-publish-unverified',
  'publish-disabled',
  'receiver-write-forbidden',
  'public-repo-forbidden',
  'magpie-target-overlap',
  'uninitialized-repo',
  'already-initialized',
  'init-approval-required',
  'invalid-approval',
  'invalid-repo-ref',
  'invalid-device-id',
  'invalid-credential',
  'shared-credential-forbidden',
  'credential-not-revocable',
  'permissions-not-enumerable',
  'conditional-update-unsupported',
  'multiple-writers-detected',
  'unauthorized-writer',
  'stale-owner-epoch',
  'owner-suspended',
  'head-mismatch',
  'revocation-failed',
  'grant-failed',
  'invalid-owner-proof',
  'invalid-write-permit',
  'permit-already-used',
  'invalid-snapshot',
  'credential-leak-in-snapshot',
  'remote-response-uncertain',
  'uncertain-write-not-applied',
  'uncertain-write-conflict',
  'heartbeat-forbidden',
  'remote-unavailable',
] as const;
export type SyncErrorCode = (typeof SYNC_ERROR_CODES)[number];

export class SyncRepositoryError extends Error {
  readonly code: SyncErrorCode;

  constructor(code: SyncErrorCode) {
    // 严禁在错误消息中回显任何凭据、令牌、仓库 URL 密码或快照原文
    super(`sync error: ${code}`);
    this.name = 'SyncRepositoryError';
    this.code = code;
  }
}

export interface RepositoryTargetInput {
  readonly owner: string;
  readonly repo: string;
  readonly branch?: string;
}

export interface RepositoryTarget {
  readonly provider: 'github';
  readonly owner: string;
  readonly repo: string;
  readonly branch: string;
  readonly repoIdentity: string;
  readonly canonicalKey: string;
}

export interface RemoteWriterRecord {
  readonly deviceId: string;
  readonly credentialId: string;
  readonly scope: 'read' | 'write';
  readonly revocable: boolean;
  readonly shared: boolean;
  readonly revoked: boolean;
}

export interface PrivateStoreRepoMeta {
  readonly repoKey: string;
  readonly visibility: RemoteVisibility;
  readonly initialized: boolean;
  readonly permissionsEnumerable: boolean;
  readonly supportsConditionalUpdate: boolean;
  readonly activeWriters: readonly RemoteWriterRecord[];
  readonly ownerState: RemoteOwnerState;
  readonly ownerDeviceId: string | null;
  readonly ownerEpoch: number;
  readonly headOid: string | null;
  readonly snapshotId: string | null;
  readonly manifestDigest: string | null;
}

export interface RemoteHead {
  readonly schemaVersion: typeof SYNC_SCHEMA_VERSION;
  readonly repoKey: string;
  readonly visibility: RemoteVisibility;
  readonly initialized: boolean;
  readonly headOid: string | null;
  readonly snapshotId: string | null;
  readonly manifestDigest: string | null;
  readonly ownerState: RemoteOwnerState;
  readonly ownerDeviceId: string | null;
  readonly ownerEpoch: number;
  readonly activeWriterCount: number;
  readonly realPublishVerified: false;
  readonly publishMode: SyncRepoMode;
  readonly observedAt: string;
}

export interface RemotePreview {
  readonly head: RemoteHead;
  readonly canReceive: boolean;
  readonly canPublish: false;
  readonly realPublishVerified: false;
  readonly publishBlockedReason: 'remote-permission-unverified';
  readonly hasSnapshot: boolean;
}

export interface GitHubStoreStatus {
  readonly repoKey: string;
  readonly mode: SyncRepoMode;
  readonly realPublishVerified: false;
  readonly realPublishEnabled: false;
  readonly realPublishBlockedReason: 'remote-permission-unverified';
}

/** 仅存在本机的隔离设备写凭据句柄，绝不携带原始秘密，禁止随快照移动。 */
export interface DeviceWriteCredential {
  readonly kind: 'device-write-credential';
  readonly repoKey: string;
  readonly deviceId: string;
  readonly credentialId: string;
  readonly localOnly: true;
  readonly exportable: false;
}

export interface OwnerProof {
  readonly schemaVersion: typeof SYNC_SCHEMA_VERSION;
  readonly repoKey: string;
  readonly ownerDeviceId: string;
  readonly ownerEpoch: number;
  readonly credentialId: string;
  readonly previousOwnerRevoked: boolean;
  readonly activeWriterCount: 1;
  readonly isolatedDrillOnly: true;
  readonly verifiedAt: string;
  readonly proofDigest: string;
}

export interface WritePermit {
  readonly schemaVersion: typeof SYNC_SCHEMA_VERSION;
  readonly permitId: string;
  readonly repoKey: string;
  readonly ownerDeviceId: string;
  readonly ownerEpoch: number;
  readonly credentialId: string;
  readonly expectedHeadOid: string | null;
  readonly isolatedDrillOnly: true;
  readonly issuedAt: string;
  readonly permitDigest: string;
}

export interface StoredCommitRecord {
  readonly oid: string;
  readonly parentOid: string | null;
  readonly snapshotId: string;
  readonly manifestDigest: string;
  readonly ownerDeviceId: string;
  readonly ownerEpoch: number;
  readonly committedAt: string;
  readonly snapshot: SealedSnapshot;
}

export interface InitRepoRemoteRequest {
  readonly repoKey: string;
  readonly deviceId: string;
  readonly credentialId: string;
  readonly credentialSecret: string;
  readonly approvalFingerprint: string;
}

export interface RevokeDeviceRemoteRequest {
  readonly repoKey: string;
  readonly targetDeviceId: string;
  readonly credentialId: string;
  readonly adminCredential?: string;
}

export interface GrantDeviceRemoteRequest {
  readonly repoKey: string;
  readonly targetDeviceId: string;
  readonly expectedOwnerEpoch: number;
  readonly expectedHeadOid: string | null;
  readonly adminCredential?: string;
}

export interface SuspendRemoteRequest {
  readonly repoKey: string;
  readonly expectedOwnerEpoch: number;
  readonly expectedHeadOid: string | null;
  readonly adminCredential?: string;
}

export interface ConditionalPublishRemoteRequest {
  readonly repoKey: string;
  readonly deviceId: string;
  readonly credentialId: string;
  readonly credentialSecret: string;
  readonly ownerEpoch: number;
  readonly expectedHeadOid: string | null;
  readonly snapshot: SealedSnapshot;
  readonly manifestDigest: string;
}

export interface ConditionalPublishRemoteResult {
  readonly headOid: string;
  readonly snapshotId: string;
  readonly manifestDigest: string;
  readonly ownerDeviceId: string;
  readonly ownerEpoch: number;
}

/** 仅包含只读方法的私库视图；供 receive-only 及只读路径使用，绝不暴露任何写方法。 */
export interface ReadOnlyPrivateStore {
  readonly storeKind: 'isolated-test-double' | 'unverified-real-remote';
  getRepoMeta(): Promise<PrivateStoreRepoMeta>;
  readSnapshotByOid(oid: string): Promise<SealedSnapshot | null>;
  listHistory(): Promise<readonly StoredCommitRecord[]>;
}

/** 注入给 GitHubStore 的受控私库接口；默认隔离阶段仅使用独立内存测试替身，绝不内置真实网络或 git 传输。 */
export interface PrivateStore extends ReadOnlyPrivateStore {
  initializeRepository(req: InitRepoRemoteRequest): Promise<PrivateStoreRepoMeta>;
  revokeDeviceWrite(req: RevokeDeviceRemoteRequest): Promise<{ readonly revoked: boolean; readonly credentialId: string }>;
  grantDeviceWrite(req: GrantDeviceRemoteRequest): Promise<{ readonly credentialId: string; readonly ownerEpoch: number }>;
  suspendPublishing(req: SuspendRemoteRequest): Promise<PrivateStoreRepoMeta>;
  conditionalPublish(req: ConditionalPublishRemoteRequest): Promise<ConditionalPublishRemoteResult>;
}

export interface GitHubStoreOptions {
  readonly target: RepositoryTargetInput;
  readonly store?: PrivateStore;
  readonly mode?: SyncRepoMode;
  readonly magpieSyncTargets?: readonly string[];
  readonly deviceId?: string;
  readonly writeCredential?: DeviceWriteCredential;
}

interface InternalCredentialBinding {
  readonly repoKey: string;
  readonly deviceId: string;
  readonly credentialId: string;
  readonly secret: string;
}

interface InternalOwnerProofRecord {
  readonly repoKey: string;
  readonly ownerDeviceId: string;
  readonly ownerEpoch: number;
  readonly credentialId: string;
  readonly previousOwnerRevoked: boolean;
  readonly proofDigest: string;
}

interface InternalWritePermitRecord {
  readonly permitId: string;
  readonly repoKey: string;
  readonly ownerDeviceId: string;
  readonly ownerEpoch: number;
  readonly credentialId: string;
  readonly expectedHeadOid: string | null;
  readonly permitDigest: string;
  consumed: boolean;
}

const OWNER_SEGMENT_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_SEGMENT_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const OID_PATTERN = /^[0-9a-f]{40}$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const SNAPSHOT_ALLOWED_KEYS = [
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
] as const;
const FORBIDDEN_CREDENTIAL_KEY_PATTERN =
  /^(?:devicewrite|deviceauth|writecredential|credentialsecret|writetoken|publishpermit|pat|apikey|accesskey|privatekey|keyref|handleid|githubtoken|bearertoken)/i;
const FORBIDDEN_CREDENTIAL_VALUE_PATTERN =
  /(?:gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|baton-dev-secret-[0-9a-f]{16,}|baton-admin-[0-9a-f]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;

const CREDENTIAL_BINDINGS = new WeakMap<DeviceWriteCredential, InternalCredentialBinding>();
const OWNER_PROOF_REGISTRY = new WeakMap<OwnerProof, InternalOwnerProofRecord>();
const WRITE_PERMIT_REGISTRY = new WeakMap<WritePermit, InternalWritePermitRecord>();
const VERIFIED_SIMULATED_STORES = new WeakSet<PrivateStore>();
const SIMULATED_STORE_ADMIN_CREDENTIALS = new WeakMap<PrivateStore, string>();

interface IssuedApprovalRecord {
  readonly action: string;
  readonly target: string;
  readonly factDigest: string;
  consumed: boolean;
}

const PENDING_APPROVALS = new Map<string, IssuedApprovalRecord>();
const PENDING_APPROVAL_ORDER: string[] = [];
const CONSUMED_APPROVAL_RING = new Set<string>();
const CONSUMED_APPROVAL_ORDER: string[] = [];
const MAX_PENDING_APPROVALS = 128;
const MAX_CONSUMED_APPROVALS = 256;
const REPO_OPERATION_LOCKS = new Map<string, Promise<void>>();

export function canonicalJson(value: unknown): string {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === 'object' && v !== null) {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        const child = (v as Record<string, unknown>)[k];
        if (child !== undefined) out[k] = walk(child);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(walk(value));
}

export function sha256Digest(text: string): string {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

export function assertValidDeviceId(deviceId: unknown): string {
  if (
    typeof deviceId !== 'string' ||
    !DEVICE_ID_PATTERN.test(deviceId) ||
    deviceId.includes('..') ||
    CONTROL_CHAR_PATTERN.test(deviceId)
  ) {
    throw new SyncRepositoryError('invalid-device-id');
  }
  return deviceId;
}

export function normalizeRepositoryTarget(input: RepositoryTargetInput): RepositoryTarget {
  if (!input || typeof input !== 'object') {
    throw new SyncRepositoryError('invalid-repo-ref');
  }
  const owner = input.owner;
  const repo = input.repo;
  const branch = input.branch ?? 'main';
  if (
    typeof owner !== 'string' ||
    !OWNER_SEGMENT_PATTERN.test(owner) ||
    typeof repo !== 'string' ||
    !REPO_SEGMENT_PATTERN.test(repo) ||
    repo === '.' ||
    repo === '..' ||
    repo.includes('..') ||
    typeof branch !== 'string' ||
    !BRANCH_PATTERN.test(branch) ||
    branch.includes('..') ||
    branch.endsWith('/') ||
    branch.includes('//')
  ) {
    throw new SyncRepositoryError('invalid-repo-ref');
  }
  const repoClean = repo.endsWith('.git') ? repo.slice(0, -4) : repo;
  if (!repoClean || !REPO_SEGMENT_PATTERN.test(repoClean)) {
    throw new SyncRepositoryError('invalid-repo-ref');
  }
  const repoIdentity = `github.com/${owner.toLowerCase()}/${repoClean.toLowerCase()}`;
  return Object.freeze({
    provider: 'github' as const,
    owner,
    repo: repoClean,
    branch,
    repoIdentity,
    canonicalKey: `${repoIdentity}#${branch}`,
  });
}

/** 将不同写法的远端仓库地址规范化为可比对的 repoIdentity，防止与 Magpie 同步目标重叠。 */
export function normalizeExternalSyncTargetIdentity(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_PATTERN.test(trimmed)) return null;

  let cleaned = trimmed;
  // 去掉 #branch / ?query
  const hashIdx = cleaned.indexOf('#');
  if (hashIdx >= 0) cleaned = cleaned.slice(0, hashIdx);
  const queryIdx = cleaned.indexOf('?');
  if (queryIdx >= 0) cleaned = cleaned.slice(0, queryIdx);

  // git@github.com:owner/repo(.git)
  const scpMatch = /^(?:[A-Za-z0-9._-]+@)?github\.com:([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(cleaned);
  if (scpMatch) {
    return `github.com/${scpMatch[1]!.toLowerCase()}/${scpMatch[2]!.toLowerCase()}`;
  }
  // https://github.com/owner/repo(.git) 或 ssh://git@github.com/owner/repo(.git)
  const urlMatch = /^(?:https?|ssh|git):\/\/(?:[^/@]+@)?github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(cleaned);
  if (urlMatch) {
    return `github.com/${urlMatch[1]!.toLowerCase()}/${urlMatch[2]!.toLowerCase()}`;
  }
  // github.com/owner/repo(.git) 或 owner/repo
  const bareMatch = /^(?:github\.com\/)?([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(cleaned);
  if (bareMatch) {
    return `github.com/${bareMatch[1]!.toLowerCase()}/${bareMatch[2]!.toLowerCase()}`;
  }
  return null;
}

export function computeManifestDigest(snapshot: SealedSnapshot): string {
  return sha256Digest(canonicalJson(snapshot.encryptedManifest));
}

const SEALED_BOX_ALLOWED_KEYS = new Set<string>(['nonceBase64', 'tagBase64', 'ciphertextBase64']);
const SEALED_CHUNK_ALLOWED_KEYS = new Set<string>([
  'index',
  'section',
  'nonceBase64',
  'tagBase64',
  'ciphertextBase64',
]);

export function assertSnapshotNoCredentials(
  snapshot: SealedSnapshot,
  extraForbiddenTokens: readonly string[] = [],
): void {
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot)) {
    throw new SyncRepositoryError('invalid-snapshot');
  }
  const proto = Object.getPrototypeOf(snapshot);
  if (proto !== Object.prototype && proto !== null) {
    throw new SyncRepositoryError('invalid-snapshot');
  }

  const allowedSet = new Set<string>(SNAPSHOT_ALLOWED_KEYS);
  for (const key of Reflect.ownKeys(snapshot)) {
    if (typeof key !== 'string') {
      throw new SyncRepositoryError('invalid-snapshot');
    }
    if (!allowedSet.has(key)) {
      const normKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (FORBIDDEN_CREDENTIAL_KEY_PATTERN.test(normKey)) {
        throw new SyncRepositoryError('credential-leak-in-snapshot');
      }
      throw new SyncRepositoryError('invalid-snapshot');
    }
  }

  // 递归核验任意嵌套层均不得夹带设备写凭据键名或非标准扩展字段
  const scanNestedKeys = (node: unknown, depth: number): void => {
    if (depth > 16 || typeof node !== 'object' || node === null) return;
    if (Array.isArray(node)) {
      for (const item of node) scanNestedKeys(item, depth + 1);
      return;
    }
    for (const k of Reflect.ownKeys(node)) {
      if (typeof k !== 'string') throw new SyncRepositoryError('invalid-snapshot');
      const norm = k.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (FORBIDDEN_CREDENTIAL_KEY_PATTERN.test(norm)) {
        throw new SyncRepositoryError('credential-leak-in-snapshot');
      }
      scanNestedKeys((node as Record<string, unknown>)[k], depth + 1);
    }
  };
  scanNestedKeys(snapshot, 0);

  if (
    snapshot.formatVersion !== SNAPSHOT_FORMAT_VERSION ||
    snapshot.cipher !== SNAPSHOT_CIPHER ||
    typeof snapshot.snapshotId !== 'string' ||
    snapshot.snapshotId.length === 0 ||
    typeof snapshot.encryptedManifest !== 'object' ||
    snapshot.encryptedManifest === null ||
    !Array.isArray(snapshot.chunks) ||
    snapshot.chunks.length !== snapshot.chunkCount ||
    snapshot.contentChunkCount + snapshot.configChunkCount !== snapshot.chunkCount
  ) {
    throw new SyncRepositoryError('invalid-snapshot');
  }
  for (const k of Reflect.ownKeys(snapshot.encryptedManifest)) {
    if (typeof k !== 'string' || !SEALED_BOX_ALLOWED_KEYS.has(k)) {
      throw new SyncRepositoryError('invalid-snapshot');
    }
  }
  for (const chunk of snapshot.chunks) {
    if (typeof chunk !== 'object' || chunk === null) {
      throw new SyncRepositoryError('invalid-snapshot');
    }
    for (const k of Reflect.ownKeys(chunk)) {
      if (typeof k !== 'string' || !SEALED_CHUNK_ALLOWED_KEYS.has(k)) {
        throw new SyncRepositoryError('invalid-snapshot');
      }
    }
  }

  const serialized = canonicalJson(snapshot);
  if (FORBIDDEN_CREDENTIAL_VALUE_PATTERN.test(serialized)) {
    throw new SyncRepositoryError('credential-leak-in-snapshot');
  }
  for (const token of extraForbiddenTokens) {
    if (token.length >= 8 && serialized.includes(token)) {
      throw new SyncRepositoryError('credential-leak-in-snapshot');
    }
  }
}

export function bindLocalDeviceCredential(
  repoKey: string,
  deviceId: string,
  credentialId: string,
  secret: string,
): DeviceWriteCredential {
  const ref: DeviceWriteCredential = Object.freeze({
    kind: 'device-write-credential' as const,
    repoKey,
    deviceId,
    credentialId,
    localOnly: true as const,
    exportable: false as const,
  });
  CREDENTIAL_BINDINGS.set(ref, {
    repoKey,
    deviceId,
    credentialId,
    secret,
  });
  return ref;
}

export function resolveDeviceCredentialSecret(
  cred: DeviceWriteCredential | undefined,
  expectedRepoKey: string,
  expectedDeviceId: string,
): { readonly credentialId: string; readonly secret: string } {
  if (!cred || typeof cred !== 'object') {
    throw new SyncRepositoryError('unauthorized-writer');
  }
  if (cred.kind !== 'device-write-credential' || cred.localOnly !== true || cred.exportable !== false) {
    throw new SyncRepositoryError('invalid-credential');
  }
  const bound = CREDENTIAL_BINDINGS.get(cred);
  if (!bound) {
    throw new SyncRepositoryError('invalid-credential');
  }
  if (
    bound.repoKey !== expectedRepoKey ||
    bound.deviceId !== expectedDeviceId ||
    cred.repoKey !== expectedRepoKey ||
    cred.deviceId !== expectedDeviceId ||
    cred.credentialId !== bound.credentialId
  ) {
    throw new SyncRepositoryError('unauthorized-writer');
  }
  return { credentialId: bound.credentialId, secret: bound.secret };
}

export function registerVerifiedOwnerProof(params: {
  readonly repoKey: string;
  readonly ownerDeviceId: string;
  readonly ownerEpoch: number;
  readonly credentialId: string;
  readonly previousOwnerRevoked: boolean;
}): OwnerProof {
  const verifiedAt = new Date().toISOString();
  const proofDigest = sha256Digest(
    canonicalJson({
      domain: 'baton-owner-proof-v1',
      repoKey: params.repoKey,
      ownerDeviceId: params.ownerDeviceId,
      ownerEpoch: params.ownerEpoch,
      credentialId: params.credentialId,
      previousOwnerRevoked: params.previousOwnerRevoked,
      verifiedAt,
    }),
  );
  const proof: OwnerProof = Object.freeze({
    schemaVersion: SYNC_SCHEMA_VERSION,
    repoKey: params.repoKey,
    ownerDeviceId: params.ownerDeviceId,
    ownerEpoch: params.ownerEpoch,
    credentialId: params.credentialId,
    previousOwnerRevoked: params.previousOwnerRevoked,
    activeWriterCount: 1 as const,
    isolatedDrillOnly: true as const,
    verifiedAt,
    proofDigest,
  });
  OWNER_PROOF_REGISTRY.set(proof, {
    repoKey: params.repoKey,
    ownerDeviceId: params.ownerDeviceId,
    ownerEpoch: params.ownerEpoch,
    credentialId: params.credentialId,
    previousOwnerRevoked: params.previousOwnerRevoked,
    proofDigest,
  });
  return proof;
}

export function verifyOwnerProofAuthenticity(proof: OwnerProof): InternalOwnerProofRecord {
  if (!proof || typeof proof !== 'object') {
    throw new SyncRepositoryError('invalid-owner-proof');
  }
  const record = OWNER_PROOF_REGISTRY.get(proof);
  if (!record) {
    throw new SyncRepositoryError('invalid-owner-proof');
  }
  if (
    proof.schemaVersion !== SYNC_SCHEMA_VERSION ||
    proof.isolatedDrillOnly !== true ||
    proof.activeWriterCount !== 1 ||
    proof.repoKey !== record.repoKey ||
    proof.ownerDeviceId !== record.ownerDeviceId ||
    proof.ownerEpoch !== record.ownerEpoch ||
    proof.credentialId !== record.credentialId ||
    proof.proofDigest !== record.proofDigest
  ) {
    throw new SyncRepositoryError('invalid-owner-proof');
  }
  return record;
}

export function registerIssuedWritePermit(params: {
  readonly repoKey: string;
  readonly ownerDeviceId: string;
  readonly ownerEpoch: number;
  readonly credentialId: string;
  readonly expectedHeadOid: string | null;
}): WritePermit {
  const permitId = `permit-${randomUUID()}`;
  const issuedAt = new Date().toISOString();
  const permitDigest = sha256Digest(
    canonicalJson({
      domain: 'baton-write-permit-v1',
      permitId,
      repoKey: params.repoKey,
      ownerDeviceId: params.ownerDeviceId,
      ownerEpoch: params.ownerEpoch,
      credentialId: params.credentialId,
      expectedHeadOid: params.expectedHeadOid,
      issuedAt,
    }),
  );
  const permit: WritePermit = Object.freeze({
    schemaVersion: SYNC_SCHEMA_VERSION,
    permitId,
    repoKey: params.repoKey,
    ownerDeviceId: params.ownerDeviceId,
    ownerEpoch: params.ownerEpoch,
    credentialId: params.credentialId,
    expectedHeadOid: params.expectedHeadOid,
    isolatedDrillOnly: true as const,
    issuedAt,
    permitDigest,
  });
  WRITE_PERMIT_REGISTRY.set(permit, {
    permitId,
    repoKey: params.repoKey,
    ownerDeviceId: params.ownerDeviceId,
    ownerEpoch: params.ownerEpoch,
    credentialId: params.credentialId,
    expectedHeadOid: params.expectedHeadOid,
    permitDigest,
    consumed: false,
  });
  return permit;
}

export function consumeWritePermit(
  permit: WritePermit,
  expectedRepoKey: string,
  expectedDeviceId: string,
  expectedCredentialId: string,
): InternalWritePermitRecord {
  if (!permit || typeof permit !== 'object') {
    throw new SyncRepositoryError('invalid-write-permit');
  }
  const record = WRITE_PERMIT_REGISTRY.get(permit);
  if (!record) {
    throw new SyncRepositoryError('invalid-write-permit');
  }
  if (record.consumed) {
    throw new SyncRepositoryError('permit-already-used');
  }
  if (
    permit.schemaVersion !== SYNC_SCHEMA_VERSION ||
    permit.isolatedDrillOnly !== true ||
    permit.permitId !== record.permitId ||
    permit.permitDigest !== record.permitDigest ||
    record.repoKey !== expectedRepoKey ||
    record.ownerDeviceId !== expectedDeviceId ||
    record.credentialId !== expectedCredentialId
  ) {
    throw new SyncRepositoryError('invalid-write-permit');
  }
  record.consumed = true;
  return record;
}

export function computeApprovalFactDigest(payload: Record<string, unknown>): string {
  return sha256Digest(canonicalJson(payload));
}

/** 为单次预览签发有界一次性 Approval 令牌，将实例唯一令牌与稳定事实摘要分离。 */
export function issueOneTimeApproval(
  action: string,
  target: string,
  factPayload: Record<string, unknown>,
): Approval {
  const factDigest = computeApprovalFactDigest(factPayload);
  const nonce = randomBytes(16).toString('hex');
  const fingerprint = sha256Digest(`${action}\0${target}\0${factDigest}\0${nonce}`);
  PENDING_APPROVALS.set(fingerprint, {
    action,
    target,
    factDigest,
    consumed: false,
  });
  PENDING_APPROVAL_ORDER.push(fingerprint);
  while (PENDING_APPROVAL_ORDER.length > MAX_PENDING_APPROVALS) {
    const oldest = PENDING_APPROVAL_ORDER.shift()!;
    PENDING_APPROVALS.delete(oldest);
  }
  return Object.freeze({ action, target, fingerprint });
}

export function verifyAndConsumeApproval(
  approval: Approval | undefined,
  expectedAction: string,
  expectedTarget: string,
  currentFactDigest: string,
): void {
  if (!approval || typeof approval !== 'object') {
    throw new SyncRepositoryError('invalid-approval');
  }
  if (
    typeof approval.action !== 'string' ||
    typeof approval.target !== 'string' ||
    typeof approval.fingerprint !== 'string' ||
    approval.action !== expectedAction ||
    approval.target !== expectedTarget
  ) {
    throw new SyncRepositoryError('invalid-approval');
  }
  if (CONSUMED_APPROVAL_RING.has(approval.fingerprint)) {
    throw new SyncRepositoryError('invalid-approval');
  }
  const issued = PENDING_APPROVALS.get(approval.fingerprint);
  if (!issued || issued.consumed) {
    throw new SyncRepositoryError('invalid-approval');
  }
  if (
    issued.action !== expectedAction ||
    issued.target !== expectedTarget ||
    issued.factDigest !== currentFactDigest
  ) {
    throw new SyncRepositoryError('invalid-approval');
  }
  issued.consumed = true;
  PENDING_APPROVALS.delete(approval.fingerprint);
  CONSUMED_APPROVAL_RING.add(approval.fingerprint);
  CONSUMED_APPROVAL_ORDER.push(approval.fingerprint);
  while (CONSUMED_APPROVAL_ORDER.length > MAX_CONSUMED_APPROVALS) {
    const oldest = CONSUMED_APPROVAL_ORDER.shift()!;
    CONSUMED_APPROVAL_RING.delete(oldest);
  }
}

export async function withRepoLock<T>(repoKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = REPO_OPERATION_LOCKS.get(repoKey) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  REPO_OPERATION_LOCKS.set(repoKey, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (REPO_OPERATION_LOCKS.get(repoKey) === chained) {
      REPO_OPERATION_LOCKS.delete(repoKey);
    }
  }
}

function projectRemoteHead(meta: PrivateStoreRepoMeta, publishMode: SyncRepoMode): RemoteHead {
  const activeWriteCount = meta.activeWriters.filter(w => w.scope === 'write' && !w.revoked).length;
  return Object.freeze({
    schemaVersion: SYNC_SCHEMA_VERSION,
    repoKey: meta.repoKey,
    visibility: meta.visibility,
    initialized: meta.initialized,
    headOid: meta.headOid,
    snapshotId: meta.snapshotId,
    manifestDigest: meta.manifestDigest,
    ownerState: meta.ownerState,
    ownerDeviceId: meta.ownerDeviceId,
    ownerEpoch: meta.ownerEpoch,
    activeWriterCount: activeWriteCount,
    realPublishVerified: REAL_PUBLISH_VERIFIED_FLAG,
    publishMode,
    observedAt: new Date().toISOString(),
  });
}

/**
 * 私有仓库同步客户端：
 * - 默认为 receive-only，仅允许接收与预览，零写入、零心跳；
 * - 不内置任何真实网络或 git 远程传输；真实发布权限未经实证前固定禁用；
 * - 仅在显式注入隔离 PrivateStore 替身时支持受控单发布端演练。
 */
export class GitHubStore {
  readonly target: RepositoryTarget;
  readonly mode: SyncRepoMode;
  readonly deviceId: string | undefined;
  readonly #store: PrivateStore | undefined;
  readonly #writeCredential: DeviceWriteCredential | undefined;
  readonly #magpieIdentities: ReadonlySet<string>;

  constructor(options: GitHubStoreOptions) {
    this.target = normalizeRepositoryTarget(options.target);
    this.mode = options.mode ?? 'receive-only';
    if (this.mode !== 'receive-only' && this.mode !== 'isolated-publish-drill') {
      throw new SyncRepositoryError('publish-disabled');
    }

    const magpieIds = new Set<string>();
    for (const rawTarget of options.magpieSyncTargets ?? []) {
      const normalized = normalizeExternalSyncTargetIdentity(rawTarget);
      if (normalized) {
        magpieIds.add(normalized);
      }
    }
    if (magpieIds.has(this.target.repoIdentity)) {
      throw new SyncRepositoryError('magpie-target-overlap');
    }
    this.#magpieIdentities = magpieIds;

    // 接收端严禁持有设备写凭据
    if (this.mode === 'receive-only' && options.writeCredential !== undefined) {
      throw new SyncRepositoryError('receiver-write-forbidden');
    }
    if (options.deviceId !== undefined) {
      this.deviceId = assertValidDeviceId(options.deviceId);
    }
    this.#store = options.store;
    this.#writeCredential = options.writeCredential;
  }

  getStatus(): GitHubStoreStatus {
    return Object.freeze({
      repoKey: this.target.canonicalKey,
      mode: this.mode,
      realPublishVerified: REAL_PUBLISH_VERIFIED_FLAG,
      realPublishEnabled: false as const,
      realPublishBlockedReason: 'remote-permission-unverified' as const,
    });
  }

  /** 仅返回冻结的只读视图，不含任何写方法；绝不通过只读句柄暴露底层可写对象。 */
  getInjectedStoreForReadOnly(): ReadOnlyPrivateStore {
    if (!this.#store) {
      throw new SyncRepositoryError('remote-unavailable');
    }
    const raw = this.#store;
    return Object.freeze({
      storeKind: raw.storeKind,
      getRepoMeta: () => raw.getRepoMeta(),
      readSnapshotByOid: (oid: string) => raw.readSnapshotByOid(oid),
      listHistory: () => raw.listHistory(),
    });
  }

  getInjectedStoreForIsolatedWrite(): PrivateStore {
    if (this.mode === 'receive-only') {
      throw new SyncRepositoryError('receiver-write-forbidden');
    }
    const realPublishAllowed: boolean = Boolean(REAL_PUBLISH_VERIFIED_FLAG);
    if (!this.#store || (!VERIFIED_SIMULATED_STORES.has(this.#store) && !realPublishAllowed)) {
      throw new SyncRepositoryError('real-publish-unverified');
    }
    const raw = this.#store;
    const adminCredential = SIMULATED_STORE_ADMIN_CREDENTIALS.get(raw);
    if (!adminCredential) {
      return raw;
    }
    // 账户级管理凭据只在模块私有登记内由演练模式 GitHubStore 注入，绝不向外暴露原文。
    return Object.freeze({
      storeKind: raw.storeKind,
      getRepoMeta: () => raw.getRepoMeta(),
      readSnapshotByOid: (oid: string) => raw.readSnapshotByOid(oid),
      listHistory: () => raw.listHistory(),
      initializeRepository: (req: InitRepoRemoteRequest) => raw.initializeRepository(req),
      revokeDeviceWrite: (req: RevokeDeviceRemoteRequest) =>
        raw.revokeDeviceWrite({ ...req, adminCredential }),
      grantDeviceWrite: (req: GrantDeviceRemoteRequest) =>
        raw.grantDeviceWrite({ ...req, adminCredential }),
      suspendPublishing: (req: SuspendRemoteRequest) =>
        raw.suspendPublishing({ ...req, adminCredential }),
      conditionalPublish: (req: ConditionalPublishRemoteRequest) => raw.conditionalPublish(req),
    });
  }

  assertNotOverlappingMagpie(): void {
    if (this.#magpieIdentities.has(this.target.repoIdentity)) {
      throw new SyncRepositoryError('magpie-target-overlap');
    }
  }

  async fetchRawMeta(): Promise<PrivateStoreRepoMeta> {
    this.assertNotOverlappingMagpie();
    const store = this.getInjectedStoreForReadOnly();
    const meta = await store.getRepoMeta();
    if (meta.repoKey !== this.target.canonicalKey) {
      throw new SyncRepositoryError('invalid-repo-ref');
    }
    if (meta.visibility !== 'private') {
      throw new SyncRepositoryError('public-repo-forbidden');
    }
    return meta;
  }

  async fetchHead(): Promise<RemoteHead> {
    const meta = await this.fetchRawMeta();
    return projectRemoteHead(meta, this.mode);
  }

  async previewReceive(): Promise<RemotePreview> {
    const head = await this.fetchHead();
    return Object.freeze({
      head,
      canReceive: head.visibility === 'private',
      canPublish: false as const,
      realPublishVerified: REAL_PUBLISH_VERIFIED_FLAG,
      publishBlockedReason: 'remote-permission-unverified' as const,
      hasSnapshot: head.headOid !== null,
    });
  }

  async receiveSnapshot(expectedOid?: string): Promise<{
    readonly head: RemoteHead;
    readonly snapshot: SealedSnapshot | null;
  }> {
    const head = await this.fetchHead();
    const targetOid = expectedOid ?? head.headOid;
    if (targetOid === null) {
      return Object.freeze({ head, snapshot: null });
    }
    if (!OID_PATTERN.test(targetOid)) {
      throw new SyncRepositoryError('invalid-snapshot');
    }
    const store = this.getInjectedStoreForReadOnly();
    const snapshot = await store.readSnapshotByOid(targetOid);
    if (snapshot !== null) {
      assertSnapshotNoCredentials(snapshot);
    }
    return Object.freeze({ head, snapshot });
  }

  async initializeEmptyRepo(
    approval: Approval,
    actor: { readonly deviceId: string; readonly credential: DeviceWriteCredential },
  ): Promise<RemoteHead> {
    this.assertNotOverlappingMagpie();
    const store = this.getInjectedStoreForIsolatedWrite();
    const deviceId = assertValidDeviceId(actor.deviceId);
    if (this.deviceId !== undefined && this.deviceId !== deviceId) {
      throw new SyncRepositoryError('unauthorized-writer');
    }
    const cred = resolveDeviceCredentialSecret(actor.credential, this.target.canonicalKey, deviceId);

    return withRepoLock(this.target.canonicalKey, async () => {
      const meta = await this.fetchRawMeta();
      const currentFactDigest = computeApprovalFactDigest({
        action: APPROVAL_ACTION_INIT_EMPTY,
        repoKey: meta.repoKey,
        visibility: meta.visibility,
        initialized: meta.initialized,
        ownerState: meta.ownerState,
        ownerEpoch: meta.ownerEpoch,
        headOid: meta.headOid,
        targetDeviceId: deviceId,
      });
      // 先核验一次性审批，防重放已消费的旧初始化审批
      verifyAndConsumeApproval(approval, APPROVAL_ACTION_INIT_EMPTY, meta.repoKey, currentFactDigest);
      if (meta.initialized || meta.headOid !== null) {
        throw new SyncRepositoryError('already-initialized');
      }

      const updated = await store.initializeRepository({
        repoKey: meta.repoKey,
        deviceId,
        credentialId: cred.credentialId,
        credentialSecret: cred.secret,
        approvalFingerprint: approval.fingerprint,
      });
      return projectRemoteHead(updated, this.mode);
    });
  }

  async publish(snapshot: SealedSnapshot, permit: WritePermit): Promise<RemoteHead> {
    this.assertNotOverlappingMagpie();
    // 硬门禁：接收端零写入，真实未验远端固定拒绝
    const store = this.getInjectedStoreForIsolatedWrite();
    if (!this.deviceId) {
      throw new SyncRepositoryError('unauthorized-writer');
    }
    const cred = resolveDeviceCredentialSecret(this.#writeCredential, this.target.canonicalKey, this.deviceId);

    // 校验快照纯洁性，绝不允许夹带设备写凭据进入密文或外层头
    assertSnapshotNoCredentials(snapshot, [cred.credentialId, cred.secret]);
    const manifestDigest = computeManifestDigest(snapshot);

    // 单次消费并核验 WritePermit 绑定关系
    const verifiedPermit = consumeWritePermit(
      permit,
      this.target.canonicalKey,
      this.deviceId,
      cred.credentialId,
    );

    try {
      await store.conditionalPublish({
        repoKey: this.target.canonicalKey,
        deviceId: this.deviceId,
        credentialId: cred.credentialId,
        credentialSecret: cred.secret,
        ownerEpoch: verifiedPermit.ownerEpoch,
        expectedHeadOid: verifiedPermit.expectedHeadOid,
        snapshot,
        manifestDigest,
      });
      return await this.fetchHead();
    } catch (err) {
      if (err instanceof SyncRepositoryError && err.code === 'remote-response-uncertain') {
        // 响应不确定时严禁盲重试：只读回远端当前版本核实是否已实际生效
        const observed = await this.fetchHead();
        if (
          observed.headOid !== verifiedPermit.expectedHeadOid &&
          observed.snapshotId === snapshot.snapshotId &&
          observed.manifestDigest === manifestDigest &&
          observed.ownerDeviceId === verifiedPermit.ownerDeviceId &&
          observed.ownerEpoch === verifiedPermit.ownerEpoch
        ) {
          return observed;
        }
        if (observed.headOid === verifiedPermit.expectedHeadOid) {
          throw new SyncRepositoryError('uncertain-write-not-applied');
        }
        throw new SyncRepositoryError('uncertain-write-conflict');
      }
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// 独立于客户端的隔离模拟私库替身（仅供隔离验证 RF5，绝不发起任何真实网络操作）
// ---------------------------------------------------------------------------

export interface SimulatedPrivateStoreConfig {
  readonly owner: string;
  readonly repo: string;
  readonly branch?: string;
  readonly visibility: RemoteVisibility;
  readonly initialized: boolean;
  readonly initialOwnerDeviceId?: string;
  readonly permissionsEnumerable?: boolean;
  readonly supportsConditionalUpdate?: boolean;
  readonly credentialFlags?: { readonly shared?: boolean; readonly revocable?: boolean };
  readonly asyncDelayMs?: number;
}

export interface SimulatedWriteCallCounts {
  readonly initialize: number;
  readonly revoke: number;
  readonly grant: number;
  readonly suspend: number;
  readonly publish: number;
  readonly total: number;
}

export interface SimulatedOperationEntry {
  readonly op: 'initialize' | 'revoke' | 'grant' | 'suspend' | 'publish';
  readonly deviceId?: string;
  readonly epoch: number;
}

export type SimulatedUncertainMode = 'applied' | 'not-applied' | 'conflict-other';

export interface SimulatedPrivateStoreHarness {
  readonly store: PrivateStore;
  readonly repoKey: string;
  getDeviceCredential(deviceId: string): DeviceWriteCredential;
  hasActiveWriteCredential(deviceId: string): boolean;
  getWriteCallCounts(): SimulatedWriteCallCounts;
  resetWriteCallCounts(): void;
  getOperationLog(): readonly SimulatedOperationEntry[];
  clearOperationLog(): void;
  injectNextRevokeFailure(): void;
  injectNextPublishUncertain(mode: SimulatedUncertainMode): void;
  /** 仅限隔离测试验证服务端独立防御和凭据防泄露，严禁生产代码调用。 */
  unsafeRevealSecretForTestOnly(deviceId: string): string;
}

interface SimDeviceEntry {
  readonly deviceId: string;
  readonly credentialId: string;
  readonly secret: string;
  readonly handle: DeviceWriteCredential;
  scope: 'read' | 'write';
  revocable: boolean;
  shared: boolean;
  revoked: boolean;
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.byteLength !== bufB.byteLength) return false;
  return timingSafeEqual(bufA, bufB);
}

function nextSimulatedOid(parentOid: string | null, snapshotId: string, epoch: number): string {
  return createHash('sha1')
    .update(`${parentOid ?? 'root'}:${snapshotId}:${epoch}:${randomBytes(8).toString('hex')}`)
    .digest('hex');
}

function sleepMs(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function createSimulatedPrivateStore(
  config: SimulatedPrivateStoreConfig,
): SimulatedPrivateStoreHarness {
  const target = normalizeRepositoryTarget({
    owner: config.owner,
    repo: config.repo,
    branch: config.branch,
  });
  const repoKey = target.canonicalKey;
  const visibility: RemoteVisibility = config.visibility;
  let initialized = config.initialized;
  const permissionsEnumerable = config.permissionsEnumerable ?? true;
  const supportsConditionalUpdate = config.supportsConditionalUpdate ?? true;
  const defaultShared = config.credentialFlags?.shared ?? false;
  const defaultRevocable = config.credentialFlags?.revocable ?? true;
  const asyncDelayMs = config.asyncDelayMs ?? 0;

  let ownerState: RemoteOwnerState = initialized
    ? config.initialOwnerDeviceId
      ? 'active'
      : 'suspended'
    : 'uninitialized';
  let ownerDeviceId: string | null = initialized && config.initialOwnerDeviceId ? config.initialOwnerDeviceId : null;
  let ownerEpoch = initialized && ownerDeviceId ? 1 : 0;
  let headOid: string | null = null;
  let headSnapshotId: string | null = null;
  let headManifestDigest: string | null = null;

  const devices = new Map<string, SimDeviceEntry>();
  const commitsByOid = new Map<string, StoredCommitRecord>();
  const commitHistory: StoredCommitRecord[] = [];
  const opLog: SimulatedOperationEntry[] = [];

  const counts = {
    initialize: 0,
    revoke: 0,
    grant: 0,
    suspend: 0,
    publish: 0,
  };

  let failNextRevoke = false;
  let uncertainNextPublish: SimulatedUncertainMode | null = null;

  const createDeviceEntry = (
    deviceId: string,
    scope: 'read' | 'write',
    revoked: boolean,
  ): SimDeviceEntry => {
    const validId = assertValidDeviceId(deviceId);
    const credentialId = `cred-${validId}-${randomBytes(8).toString('hex')}`;
    const secret = `baton-dev-secret-${randomBytes(24).toString('hex')}`;
    const handle = bindLocalDeviceCredential(repoKey, validId, credentialId, secret);
    const entry: SimDeviceEntry = {
      deviceId: validId,
      credentialId,
      secret,
      handle,
      scope,
      revocable: defaultRevocable,
      shared: defaultShared,
      revoked,
    };
    devices.set(validId, entry);
    return entry;
  };

  // 每个模拟私库生成独立的账户级管理凭据（不绑定单台设备，旧机丢失仍可经演练模式转移）。
  const adminCredential = `baton-admin-${randomBytes(24).toString('hex')}`;

  if (config.initialOwnerDeviceId) {
    createDeviceEntry(config.initialOwnerDeviceId, 'write', false);
  }

  const allSecretsList = (): string[] => {
    const list: string[] = [adminCredential];
    for (const d of devices.values()) {
      list.push(d.secret, d.credentialId);
    }
    return list;
  };

  const verifyAdminAuthOnServer = (provided: string | undefined): void => {
    if (typeof provided !== 'string' || !constantTimeStringEqual(adminCredential, provided)) {
      throw new SyncRepositoryError('unauthorized-writer');
    }
  };

  const buildMeta = (): PrivateStoreRepoMeta => {
    const writers: RemoteWriterRecord[] = [];
    for (const d of devices.values()) {
      writers.push(
        Object.freeze({
          deviceId: d.deviceId,
          credentialId: d.credentialId,
          scope: d.scope,
          revocable: d.revocable,
          shared: d.shared,
          revoked: d.revoked,
        }),
      );
    }
    return Object.freeze({
      repoKey,
      visibility,
      initialized,
      permissionsEnumerable,
      supportsConditionalUpdate,
      activeWriters: Object.freeze(writers),
      ownerState,
      ownerDeviceId,
      ownerEpoch,
      headOid,
      snapshotId: headSnapshotId,
      manifestDigest: headManifestDigest,
    });
  };

  const activeWriteDevices = (): SimDeviceEntry[] => {
    const active: SimDeviceEntry[] = [];
    for (const d of devices.values()) {
      if (d.scope === 'write' && !d.revoked) active.push(d);
    }
    return active;
  };

  const verifyWriterAuthOnServer = (
    deviceId: string,
    credentialId: string,
    credentialSecret: string,
  ): SimDeviceEntry => {
    if (visibility !== 'private') throw new SyncRepositoryError('public-repo-forbidden');
    if (!permissionsEnumerable) throw new SyncRepositoryError('permissions-not-enumerable');
    if (!supportsConditionalUpdate) throw new SyncRepositoryError('conditional-update-unsupported');

    const entry = devices.get(deviceId);
    if (
      !entry ||
      entry.revoked ||
      entry.scope !== 'write' ||
      entry.credentialId !== credentialId ||
      !constantTimeStringEqual(entry.secret, credentialSecret)
    ) {
      throw new SyncRepositoryError('unauthorized-writer');
    }
    if (entry.shared) throw new SyncRepositoryError('shared-credential-forbidden');
    if (!entry.revocable) throw new SyncRepositoryError('credential-not-revocable');

    const writers = activeWriteDevices();
    if (writers.length !== 1 || writers[0]!.deviceId !== deviceId) {
      throw new SyncRepositoryError('multiple-writers-detected');
    }
    return entry;
  };

  const store: PrivateStore = {
    storeKind: 'isolated-test-double',

    async getRepoMeta(): Promise<PrivateStoreRepoMeta> {
      return buildMeta();
    },

    async readSnapshotByOid(oid: string): Promise<SealedSnapshot | null> {
      if (visibility !== 'private') throw new SyncRepositoryError('public-repo-forbidden');
      const rec = commitsByOid.get(oid);
      return rec ? rec.snapshot : null;
    },

    async listHistory(): Promise<readonly StoredCommitRecord[]> {
      return Object.freeze([...commitHistory]);
    },

    async initializeRepository(req: InitRepoRemoteRequest): Promise<PrivateStoreRepoMeta> {
      counts.initialize++;
      if (req.repoKey !== repoKey) throw new SyncRepositoryError('invalid-repo-ref');
      if (visibility !== 'private') throw new SyncRepositoryError('public-repo-forbidden');
      if (initialized || headOid !== null) throw new SyncRepositoryError('already-initialized');
      if (!req.approvalFingerprint) throw new SyncRepositoryError('init-approval-required');
      verifyWriterAuthOnServer(req.deviceId, req.credentialId, req.credentialSecret);

      initialized = true;
      ownerState = 'active';
      ownerDeviceId = req.deviceId;
      ownerEpoch = Math.max(1, ownerEpoch + 1);
      opLog.push({ op: 'initialize', deviceId: req.deviceId, epoch: ownerEpoch });
      return buildMeta();
    },

    async revokeDeviceWrite(
      req: RevokeDeviceRemoteRequest,
    ): Promise<{ readonly revoked: boolean; readonly credentialId: string }> {
      verifyAdminAuthOnServer(req.adminCredential);
      counts.revoke++;
      if (asyncDelayMs > 0) await sleepMs(asyncDelayMs);
      if (req.repoKey !== repoKey) throw new SyncRepositoryError('invalid-repo-ref');
      if (visibility !== 'private') throw new SyncRepositoryError('public-repo-forbidden');
      if (!permissionsEnumerable) throw new SyncRepositoryError('permissions-not-enumerable');
      if (failNextRevoke) {
        failNextRevoke = false;
        throw new SyncRepositoryError('revocation-failed');
      }
      const entry = devices.get(req.targetDeviceId);
      if (!entry || entry.credentialId !== req.credentialId) {
        throw new SyncRepositoryError('revocation-failed');
      }
      if (entry.shared) throw new SyncRepositoryError('shared-credential-forbidden');
      if (!entry.revocable) throw new SyncRepositoryError('credential-not-revocable');

      entry.revoked = true;
      opLog.push({ op: 'revoke', deviceId: entry.deviceId, epoch: ownerEpoch });
      return Object.freeze({ revoked: true, credentialId: entry.credentialId });
    },

    async grantDeviceWrite(
      req: GrantDeviceRemoteRequest,
    ): Promise<{ readonly credentialId: string; readonly ownerEpoch: number }> {
      verifyAdminAuthOnServer(req.adminCredential);
      counts.grant++;
      if (asyncDelayMs > 0) await sleepMs(asyncDelayMs);
      if (req.repoKey !== repoKey) throw new SyncRepositoryError('invalid-repo-ref');
      if (visibility !== 'private') throw new SyncRepositoryError('public-repo-forbidden');
      if (!initialized) throw new SyncRepositoryError('uninitialized-repo');
      if (!permissionsEnumerable) throw new SyncRepositoryError('permissions-not-enumerable');
      if (!supportsConditionalUpdate) throw new SyncRepositoryError('conditional-update-unsupported');

      // 服务端独立强制「先撤旧再授新」：只要还存在任何未撤销写凭据，绝不允许授新！
      if (activeWriteDevices().length > 0) {
        throw new SyncRepositoryError('multiple-writers-detected');
      }
      if (req.expectedOwnerEpoch !== ownerEpoch) {
        throw new SyncRepositoryError('stale-owner-epoch');
      }
      if (req.expectedHeadOid !== headOid) {
        throw new SyncRepositoryError('head-mismatch');
      }

      const nextEntry = createDeviceEntry(req.targetDeviceId, 'write', false);
      ownerEpoch += 1;
      ownerDeviceId = nextEntry.deviceId;
      ownerState = 'active';
      opLog.push({ op: 'grant', deviceId: nextEntry.deviceId, epoch: ownerEpoch });
      return Object.freeze({ credentialId: nextEntry.credentialId, ownerEpoch });
    },

    async suspendPublishing(req: SuspendRemoteRequest): Promise<PrivateStoreRepoMeta> {
      verifyAdminAuthOnServer(req.adminCredential);
      counts.suspend++;
      if (req.repoKey !== repoKey) throw new SyncRepositoryError('invalid-repo-ref');
      if (visibility !== 'private') throw new SyncRepositoryError('public-repo-forbidden');
      if (!initialized) throw new SyncRepositoryError('uninitialized-repo');
      if (activeWriteDevices().length > 0) {
        throw new SyncRepositoryError('multiple-writers-detected');
      }
      if (req.expectedOwnerEpoch !== ownerEpoch) {
        throw new SyncRepositoryError('stale-owner-epoch');
      }
      if (req.expectedHeadOid !== headOid) {
        throw new SyncRepositoryError('head-mismatch');
      }
      ownerEpoch += 1;
      ownerDeviceId = null;
      ownerState = 'suspended';
      opLog.push({ op: 'suspend', epoch: ownerEpoch });
      return buildMeta();
    },

    async conditionalPublish(req: ConditionalPublishRemoteRequest): Promise<ConditionalPublishRemoteResult> {
      counts.publish++;
      if (asyncDelayMs > 0) await sleepMs(asyncDelayMs);
      if (req.repoKey !== repoKey) throw new SyncRepositoryError('invalid-repo-ref');
      if (!initialized) throw new SyncRepositoryError('uninitialized-repo');
      if (ownerState === 'suspended' || ownerDeviceId === null) {
        throw new SyncRepositoryError('owner-suspended');
      }

      // 服务端独立校验写入者唯一身份、凭据有效性与不可回退代次
      verifyWriterAuthOnServer(req.deviceId, req.credentialId, req.credentialSecret);
      if (ownerDeviceId !== req.deviceId) {
        throw new SyncRepositoryError('unauthorized-writer');
      }
      if (req.ownerEpoch !== ownerEpoch) {
        throw new SyncRepositoryError('stale-owner-epoch');
      }

      // 服务端独立核验快照不包含任何设备写凭据
      assertSnapshotNoCredentials(req.snapshot, allSecretsList());
      const actualDigest = computeManifestDigest(req.snapshot);
      if (actualDigest !== req.manifestDigest) {
        throw new SyncRepositoryError('invalid-snapshot');
      }

      // 原子条件比较 expectedHeadOid
      if (req.expectedHeadOid !== headOid) {
        throw new SyncRepositoryError('head-mismatch');
      }

      const mode = uncertainNextPublish;
      uncertainNextPublish = null;

      if (mode === 'not-applied') {
        throw new SyncRepositoryError('remote-response-uncertain');
      }
      if (mode === 'conflict-other') {
        const otherSnapshotId = randomUUID();
        const otherSnapshot: SealedSnapshot = Object.freeze({
          ...req.snapshot,
          snapshotId: otherSnapshotId,
        });
        const otherManifestDigest = computeManifestDigest(otherSnapshot);
        const otherOid = nextSimulatedOid(headOid, otherSnapshotId, ownerEpoch);
        const otherRecord: StoredCommitRecord = Object.freeze({
          oid: otherOid,
          parentOid: headOid,
          snapshotId: otherSnapshotId,
          manifestDigest: otherManifestDigest,
          ownerDeviceId: req.deviceId,
          ownerEpoch,
          committedAt: new Date().toISOString(),
          snapshot: otherSnapshot,
        });
        commitsByOid.set(otherOid, otherRecord);
        commitHistory.push(otherRecord);
        headOid = otherOid;
        headSnapshotId = otherSnapshotId;
        headManifestDigest = otherManifestDigest;
        throw new SyncRepositoryError('remote-response-uncertain');
      }

      const newOid = nextSimulatedOid(headOid, req.snapshot.snapshotId, ownerEpoch);
      const record: StoredCommitRecord = Object.freeze({
        oid: newOid,
        parentOid: headOid,
        snapshotId: req.snapshot.snapshotId,
        manifestDigest: actualDigest,
        ownerDeviceId: req.deviceId,
        ownerEpoch,
        committedAt: new Date().toISOString(),
        snapshot: req.snapshot,
      });
      commitsByOid.set(newOid, record);
      commitHistory.push(record);
      headOid = newOid;
      headSnapshotId = req.snapshot.snapshotId;
      headManifestDigest = actualDigest;
      opLog.push({ op: 'publish', deviceId: req.deviceId, epoch: ownerEpoch });

      if (mode === 'applied') {
        throw new SyncRepositoryError('remote-response-uncertain');
      }

      return Object.freeze({
        headOid: newOid,
        snapshotId: req.snapshot.snapshotId,
        manifestDigest: actualDigest,
        ownerDeviceId: req.deviceId,
        ownerEpoch,
      });
    },
  };

  VERIFIED_SIMULATED_STORES.add(store);
  SIMULATED_STORE_ADMIN_CREDENTIALS.set(store, adminCredential);

  return {
    store,
    repoKey,
    getDeviceCredential(deviceId: string): DeviceWriteCredential {
      const entry = devices.get(deviceId);
      if (!entry) {
        throw new SyncRepositoryError('invalid-credential');
      }
      return entry.handle;
    },
    hasActiveWriteCredential(deviceId: string): boolean {
      const entry = devices.get(deviceId);
      return Boolean(entry && entry.scope === 'write' && !entry.revoked);
    },
    getWriteCallCounts(): SimulatedWriteCallCounts {
      const total = counts.initialize + counts.revoke + counts.grant + counts.suspend + counts.publish;
      return Object.freeze({ ...counts, total });
    },
    resetWriteCallCounts(): void {
      counts.initialize = 0;
      counts.revoke = 0;
      counts.grant = 0;
      counts.suspend = 0;
      counts.publish = 0;
    },
    getOperationLog(): readonly SimulatedOperationEntry[] {
      return Object.freeze([...opLog]);
    },
    clearOperationLog(): void {
      opLog.length = 0;
    },
    injectNextRevokeFailure(): void {
      failNextRevoke = true;
    },
    injectNextPublishUncertain(mode: SimulatedUncertainMode): void {
      uncertainNextPublish = mode;
    },
    unsafeRevealSecretForTestOnly(deviceId: string): string {
      const entry = devices.get(deviceId);
      if (!entry) {
        throw new SyncRepositoryError('invalid-credential');
      }
      return entry.secret;
    },
  };
}
