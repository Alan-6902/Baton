import type { SealedSnapshot } from './snapshot.js';
import {
  assertValidDeviceId,
  GitHubStore,
  REAL_PUBLISH_VERIFIED_FLAG,
  registerIssuedWritePermit,
  registerVerifiedOwnerProof,
  resolveDeviceCredentialSecret,
  SYNC_SCHEMA_VERSION,
  SyncRepositoryError,
  verifyOwnerProofAuthenticity,
  type DeviceWriteCredential,
  type OwnerProof,
  type RemoteHead,
  type SyncRepoMode,
  type WritePermit,
} from './github.js';

export const REAL_PUBLISH_VERIFIED = REAL_PUBLISH_VERIFIED_FLAG;
export const DEFAULT_SYNC_MODE: SyncRepoMode = 'receive-only';

export interface PublishReadinessReport {
  readonly repoKey: string;
  readonly mode: SyncRepoMode;
  readonly realPublishVerified: false;
  readonly realPublishEnabled: false;
  readonly canReceive: boolean;
  readonly canPreview: boolean;
  readonly blockers: readonly string[];
}

export async function fetchHead(store: GitHubStore): Promise<RemoteHead> {
  return store.fetchHead();
}

export async function getPublishReadiness(store: GitHubStore): Promise<PublishReadinessReport> {
  const head = await store.fetchHead();
  const blockers: string[] = ['remote-permission-unverified'];
  if (!head.initialized) {
    blockers.push('uninitialized-repo');
  }
  if (head.ownerState === 'suspended') {
    blockers.push('owner-suspended');
  }
  if (head.activeWriterCount > 1) {
    blockers.push('multiple-writers-detected');
  }
  return Object.freeze({
    repoKey: head.repoKey,
    mode: store.mode,
    realPublishVerified: REAL_PUBLISH_VERIFIED,
    realPublishEnabled: false as const,
    canReceive: head.visibility === 'private',
    canPreview: head.visibility === 'private',
    blockers: Object.freeze(blockers),
  });
}

/**
 * 从远端只读核验唯一发布者身份、不可回退代次及唯一可撤销非共享写凭据，
 * 核验全部满足才签发经进程真品登记的 OwnerProof。
 */
export async function verifyOwnerFromRemote(
  store: GitHubStore,
  deviceId: string,
  credential: DeviceWriteCredential,
): Promise<OwnerProof> {
  const validDeviceId = assertValidDeviceId(deviceId);
  const injected = store.getInjectedStoreForIsolatedWrite();
  const resolved = resolveDeviceCredentialSecret(credential, store.target.canonicalKey, validDeviceId);
  const meta = await store.fetchRawMeta();
  if (injected.storeKind !== 'isolated-test-double') {
    throw new SyncRepositoryError('real-publish-unverified');
  }
  if (!meta.initialized) {
    throw new SyncRepositoryError('uninitialized-repo');
  }
  if (!meta.permissionsEnumerable) {
    throw new SyncRepositoryError('permissions-not-enumerable');
  }
  if (!meta.supportsConditionalUpdate) {
    throw new SyncRepositoryError('conditional-update-unsupported');
  }
  if (meta.ownerState === 'suspended' || meta.ownerDeviceId === null) {
    throw new SyncRepositoryError('owner-suspended');
  }

  const activeWriters = meta.activeWriters.filter(w => w.scope === 'write' && !w.revoked);
  if (activeWriters.length === 0) {
    throw new SyncRepositoryError('unauthorized-writer');
  }
  if (activeWriters.length > 1) {
    throw new SyncRepositoryError('multiple-writers-detected');
  }
  const sole = activeWriters[0]!;
  if (sole.shared) {
    throw new SyncRepositoryError('shared-credential-forbidden');
  }
  if (!sole.revocable) {
    throw new SyncRepositoryError('credential-not-revocable');
  }
  if (
    sole.deviceId !== validDeviceId ||
    sole.credentialId !== resolved.credentialId ||
    meta.ownerDeviceId !== validDeviceId
  ) {
    throw new SyncRepositoryError('unauthorized-writer');
  }

  return registerVerifiedOwnerProof({
    repoKey: meta.repoKey,
    ownerDeviceId: validDeviceId,
    ownerEpoch: meta.ownerEpoch,
    credentialId: sole.credentialId,
    previousOwnerRevoked: true,
  });
}

/**
 * 基于经核验的 OwnerProof 与预期 RemoteHead 签发一次性条件写许可 WritePermit。
 * 接收端模式、未初始化、停发态、公共库、伪造证明或旧代次一律拒绝。
 */
export function authorizePublish(owner: OwnerProof, expected: RemoteHead): WritePermit {
  const verifiedOwner = verifyOwnerProofAuthenticity(owner);
  if (!expected || typeof expected !== 'object' || expected.schemaVersion !== SYNC_SCHEMA_VERSION) {
    throw new SyncRepositoryError('invalid-repo-ref');
  }
  if (expected.visibility !== 'private') {
    throw new SyncRepositoryError('public-repo-forbidden');
  }
  if (expected.publishMode !== 'isolated-publish-drill') {
    throw new SyncRepositoryError('publish-disabled');
  }
  if (!expected.initialized) {
    throw new SyncRepositoryError('uninitialized-repo');
  }
  if (expected.ownerState === 'suspended' || expected.ownerDeviceId === null) {
    throw new SyncRepositoryError('owner-suspended');
  }
  if (expected.activeWriterCount !== 1) {
    throw new SyncRepositoryError('multiple-writers-detected');
  }
  if (expected.repoKey !== verifiedOwner.repoKey) {
    throw new SyncRepositoryError('invalid-owner-proof');
  }
  if (expected.ownerDeviceId !== verifiedOwner.ownerDeviceId) {
    throw new SyncRepositoryError('unauthorized-writer');
  }
  if (expected.ownerEpoch !== verifiedOwner.ownerEpoch) {
    throw new SyncRepositoryError('stale-owner-epoch');
  }
  if (!verifiedOwner.previousOwnerRevoked) {
    throw new SyncRepositoryError('revocation-failed');
  }

  return registerIssuedWritePermit({
    repoKey: verifiedOwner.repoKey,
    ownerDeviceId: verifiedOwner.ownerDeviceId,
    ownerEpoch: verifiedOwner.ownerEpoch,
    credentialId: verifiedOwner.credentialId,
    expectedHeadOid: expected.headOid,
  });
}

/**
 * 条件发布认证加密快照。
 * 未传入受控隔离 GitHubStore 时，真实发布默认禁用并固定拒绝 real-publish-unverified。
 */
export async function publish(
  snapshot: SealedSnapshot,
  permit: WritePermit,
  store?: GitHubStore,
): Promise<RemoteHead> {
  if (!store) {
    throw new SyncRepositoryError('real-publish-unverified');
  }
  return store.publish(snapshot, permit);
}
