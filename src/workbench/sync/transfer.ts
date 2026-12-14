import type { Approval } from '../contracts.js';
import {
  APPROVAL_ACTION_INIT_EMPTY,
  APPROVAL_ACTION_SUSPEND_PUBLISHING,
  APPROVAL_ACTION_TRANSFER_OWNER,
  assertValidDeviceId,
  computeApprovalFactDigest,
  GitHubStore,
  issueOneTimeApproval,
  REAL_PUBLISH_VERIFIED_FLAG,
  registerVerifiedOwnerProof,
  SYNC_SCHEMA_VERSION,
  SyncRepositoryError,
  verifyAndConsumeApproval,
  withRepoLock,
  type OwnerProof,
  type RemoteHead,
} from './github.js';

export interface EmptyRepoInitPreview {
  readonly repoKey: string;
  readonly targetDeviceId: string;
  readonly initialized: false;
  readonly realPublishVerified: false;
  readonly requiredApproval: Approval;
}

export interface TransferPreview {
  readonly action: 'transfer' | 'suspend';
  readonly repoKey: string;
  readonly currentOwnerDeviceId: string | null;
  readonly currentOwnerEpoch: number;
  readonly currentHeadOid: string | null;
  readonly targetDeviceId: string | null;
  readonly activeWriterIds: readonly string[];
  readonly realPublishVerified: false;
  readonly requiredApproval: Approval;
}

export interface TransferRequest {
  readonly store: GitHubStore;
  readonly targetDeviceId: string;
  readonly expectedOwnerEpoch: number;
  readonly expectedHeadOid: string | null;
  readonly approval: Approval;
}

export interface SuspendRequest {
  readonly store: GitHubStore;
  readonly expectedOwnerEpoch: number;
  readonly expectedHeadOid: string | null;
  readonly approval: Approval;
}

function buildTransferFactPayload(params: {
  readonly action: typeof APPROVAL_ACTION_TRANSFER_OWNER | typeof APPROVAL_ACTION_SUSPEND_PUBLISHING;
  readonly repoKey: string;
  readonly ownerState: string;
  readonly ownerDeviceId: string | null;
  readonly ownerEpoch: number;
  readonly headOid: string | null;
  readonly activeWriterIds: readonly string[];
  readonly targetDeviceId: string | null;
}): Record<string, unknown> {
  return {
    action: params.action,
    repoKey: params.repoKey,
    ownerState: params.ownerState,
    ownerDeviceId: params.ownerDeviceId,
    ownerEpoch: params.ownerEpoch,
    headOid: params.headOid,
    activeWriterIds: [...params.activeWriterIds].sort(),
    targetDeviceId: params.targetDeviceId,
  };
}

/** 纯只读预览空库初始化，生成供显式单次确认的 Approval 令牌，零远端写入。 */
export async function previewEmptyRepoInit(
  store: GitHubStore,
  targetDeviceId: string,
): Promise<EmptyRepoInitPreview> {
  const validDeviceId = assertValidDeviceId(targetDeviceId);
  const meta = await store.fetchRawMeta();
  if (meta.initialized || meta.headOid !== null) {
    throw new SyncRepositoryError('already-initialized');
  }
  const requiredApproval = issueOneTimeApproval(APPROVAL_ACTION_INIT_EMPTY, meta.repoKey, {
    action: APPROVAL_ACTION_INIT_EMPTY,
    repoKey: meta.repoKey,
    visibility: meta.visibility,
    initialized: meta.initialized,
    ownerState: meta.ownerState,
    ownerEpoch: meta.ownerEpoch,
    headOid: meta.headOid,
    targetDeviceId: validDeviceId,
  });
  return Object.freeze({
    repoKey: meta.repoKey,
    targetDeviceId: validDeviceId,
    initialized: false as const,
    realPublishVerified: REAL_PUBLISH_VERIFIED_FLAG,
    requiredApproval,
  });
}

/** 纯只读预览发布权转移或停发，返回精确绑定当前远端状态的一次性确认令牌，零远端写入。 */
export async function previewTransfer(
  store: GitHubStore,
  options: { readonly action?: 'transfer' | 'suspend'; readonly targetDeviceId?: string },
): Promise<TransferPreview> {
  const action = options.action ?? 'transfer';
  let targetDeviceId: string | null = null;
  if (action === 'transfer') {
    targetDeviceId = assertValidDeviceId(options.targetDeviceId);
  } else if (options.targetDeviceId !== undefined) {
    throw new SyncRepositoryError('invalid-device-id');
  }

  const meta = await store.fetchRawMeta();
  if (!meta.initialized) {
    throw new SyncRepositoryError('uninitialized-repo');
  }
  const activeWriterIds = meta.activeWriters
    .filter(w => w.scope === 'write' && !w.revoked)
    .map(w => w.deviceId)
    .sort();

  const approvalAction =
    action === 'transfer' ? APPROVAL_ACTION_TRANSFER_OWNER : APPROVAL_ACTION_SUSPEND_PUBLISHING;
  const requiredApproval = issueOneTimeApproval(
    approvalAction,
    meta.repoKey,
    buildTransferFactPayload({
      action: approvalAction,
      repoKey: meta.repoKey,
      ownerState: meta.ownerState,
      ownerDeviceId: meta.ownerDeviceId,
      ownerEpoch: meta.ownerEpoch,
      headOid: meta.headOid,
      activeWriterIds,
      targetDeviceId,
    }),
  );

  return Object.freeze({
    action,
    repoKey: meta.repoKey,
    currentOwnerDeviceId: meta.ownerDeviceId,
    currentOwnerEpoch: meta.ownerEpoch,
    currentHeadOid: meta.headOid,
    targetDeviceId,
    activeWriterIds: Object.freeze(activeWriterIds),
    realPublishVerified: REAL_PUBLISH_VERIFIED_FLAG,
    requiredApproval,
  });
}

/**
 * 唯一发布端转移（严格顺序：先撤旧 → 远端复核零活跃写者 → 后授新并递增不可回退代次 → 远端复核唯一写者）。
 * 任意一步撤销失败立即中止，严禁授予新设备，绝不出现双发布者。
 */
export async function transferOwner(request: TransferRequest): Promise<OwnerProof> {
  if (!request || typeof request !== 'object' || !(request.store instanceof GitHubStore)) {
    throw new SyncRepositoryError('invalid-repo-ref');
  }
  const targetDeviceId = assertValidDeviceId(request.targetDeviceId);
  const injectedStore = request.store.getInjectedStoreForIsolatedWrite();
  request.store.assertNotOverlappingMagpie();

  return withRepoLock(request.store.target.canonicalKey, async () => {
    const meta = await request.store.fetchRawMeta();
    if (!meta.initialized) {
      throw new SyncRepositoryError('uninitialized-repo');
    }
    if (!meta.permissionsEnumerable) {
      throw new SyncRepositoryError('permissions-not-enumerable');
    }
    if (!meta.supportsConditionalUpdate) {
      throw new SyncRepositoryError('conditional-update-unsupported');
    }
    if (request.expectedOwnerEpoch !== meta.ownerEpoch) {
      throw new SyncRepositoryError('stale-owner-epoch');
    }
    if (request.expectedHeadOid !== meta.headOid) {
      throw new SyncRepositoryError('head-mismatch');
    }

    const activeWriters = meta.activeWriters.filter(w => w.scope === 'write' && !w.revoked);
    const activeWriterIds = activeWriters.map(w => w.deviceId).sort();
    const currentFactDigest = computeApprovalFactDigest(
      buildTransferFactPayload({
        action: APPROVAL_ACTION_TRANSFER_OWNER,
        repoKey: meta.repoKey,
        ownerState: meta.ownerState,
        ownerDeviceId: meta.ownerDeviceId,
        ownerEpoch: meta.ownerEpoch,
        headOid: meta.headOid,
        activeWriterIds,
        targetDeviceId,
      }),
    );
    verifyAndConsumeApproval(
      request.approval,
      APPROVAL_ACTION_TRANSFER_OWNER,
      meta.repoKey,
      currentFactDigest,
    );

    // 预检所有现有写凭据均非共享且可独立撤销，发现不可撤即刻中止，绝不授新
    for (const writer of activeWriters) {
      if (writer.shared) {
        throw new SyncRepositoryError('shared-credential-forbidden');
      }
      if (!writer.revocable) {
        throw new SyncRepositoryError('credential-not-revocable');
      }
    }

    // 第一步：严格先撤销全部旧写凭据
    for (const writer of activeWriters) {
      const revoked = await injectedStore.revokeDeviceWrite({
        repoKey: meta.repoKey,
        targetDeviceId: writer.deviceId,
        credentialId: writer.credentialId,
      });
      if (!revoked.revoked) {
        throw new SyncRepositoryError('revocation-failed');
      }
    }

    // 第二步：远端独立复核旧写权限确已清零（活跃写者必须严格为 0 才允许授新）
    const afterRevokeMeta = await request.store.fetchRawMeta();
    const remainingWriters = afterRevokeMeta.activeWriters.filter(w => w.scope === 'write' && !w.revoked);
    if (remainingWriters.length > 0) {
      throw new SyncRepositoryError('revocation-failed');
    }

    // 第三步：仅在旧权已实证清零后授予唯一新写者并推进不可回退代次
    const granted = await injectedStore.grantDeviceWrite({
      repoKey: meta.repoKey,
      targetDeviceId,
      expectedOwnerEpoch: meta.ownerEpoch,
      expectedHeadOid: meta.headOid,
    });

    // 第四步：远端复核唯一写入者与递增后的代次
    const afterGrantMeta = await request.store.fetchRawMeta();
    const finalWriters = afterGrantMeta.activeWriters.filter(w => w.scope === 'write' && !w.revoked);
    if (
      finalWriters.length !== 1 ||
      finalWriters[0]!.deviceId !== targetDeviceId ||
      finalWriters[0]!.credentialId !== granted.credentialId ||
      afterGrantMeta.ownerDeviceId !== targetDeviceId ||
      afterGrantMeta.ownerEpoch !== meta.ownerEpoch + 1 ||
      afterGrantMeta.ownerState !== 'active'
    ) {
      throw new SyncRepositoryError('grant-failed');
    }

    return registerVerifiedOwnerProof({
      repoKey: afterGrantMeta.repoKey,
      ownerDeviceId: targetDeviceId,
      ownerEpoch: afterGrantMeta.ownerEpoch,
      credentialId: granted.credentialId,
      previousOwnerRevoked: true,
    });
  });
}

/** 停发至无发布者：先撤销所有活跃写凭据并复核归零，再推进代次将仓库切为 suspended。 */
export async function suspendPublishing(request: SuspendRequest): Promise<RemoteHead> {
  if (!request || typeof request !== 'object' || !(request.store instanceof GitHubStore)) {
    throw new SyncRepositoryError('invalid-repo-ref');
  }
  const injectedStore = request.store.getInjectedStoreForIsolatedWrite();
  request.store.assertNotOverlappingMagpie();

  return withRepoLock(request.store.target.canonicalKey, async () => {
    const meta = await request.store.fetchRawMeta();
    if (!meta.initialized) {
      throw new SyncRepositoryError('uninitialized-repo');
    }
    if (!meta.permissionsEnumerable) {
      throw new SyncRepositoryError('permissions-not-enumerable');
    }
    if (request.expectedOwnerEpoch !== meta.ownerEpoch) {
      throw new SyncRepositoryError('stale-owner-epoch');
    }
    if (request.expectedHeadOid !== meta.headOid) {
      throw new SyncRepositoryError('head-mismatch');
    }

    const activeWriters = meta.activeWriters.filter(w => w.scope === 'write' && !w.revoked);
    const activeWriterIds = activeWriters.map(w => w.deviceId).sort();
    const currentFactDigest = computeApprovalFactDigest(
      buildTransferFactPayload({
        action: APPROVAL_ACTION_SUSPEND_PUBLISHING,
        repoKey: meta.repoKey,
        ownerState: meta.ownerState,
        ownerDeviceId: meta.ownerDeviceId,
        ownerEpoch: meta.ownerEpoch,
        headOid: meta.headOid,
        activeWriterIds,
        targetDeviceId: null,
      }),
    );
    verifyAndConsumeApproval(
      request.approval,
      APPROVAL_ACTION_SUSPEND_PUBLISHING,
      meta.repoKey,
      currentFactDigest,
    );

    for (const writer of activeWriters) {
      if (writer.shared) throw new SyncRepositoryError('shared-credential-forbidden');
      if (!writer.revocable) throw new SyncRepositoryError('credential-not-revocable');
      const revoked = await injectedStore.revokeDeviceWrite({
        repoKey: meta.repoKey,
        targetDeviceId: writer.deviceId,
        credentialId: writer.credentialId,
      });
      if (!revoked.revoked) {
        throw new SyncRepositoryError('revocation-failed');
      }
    }

    const afterRevokeMeta = await request.store.fetchRawMeta();
    if (afterRevokeMeta.activeWriters.some(w => w.scope === 'write' && !w.revoked)) {
      throw new SyncRepositoryError('revocation-failed');
    }

    const suspendedMeta = await injectedStore.suspendPublishing({
      repoKey: meta.repoKey,
      expectedOwnerEpoch: meta.ownerEpoch,
      expectedHeadOid: meta.headOid,
    });

    return Object.freeze({
      schemaVersion: SYNC_SCHEMA_VERSION,
      repoKey: suspendedMeta.repoKey,
      visibility: suspendedMeta.visibility,
      initialized: suspendedMeta.initialized,
      headOid: suspendedMeta.headOid,
      snapshotId: suspendedMeta.snapshotId,
      manifestDigest: suspendedMeta.manifestDigest,
      ownerState: suspendedMeta.ownerState,
      ownerDeviceId: suspendedMeta.ownerDeviceId,
      ownerEpoch: suspendedMeta.ownerEpoch,
      activeWriterCount: suspendedMeta.activeWriters.filter(w => w.scope === 'write' && !w.revoked).length,
      realPublishVerified: REAL_PUBLISH_VERIFIED_FLAG,
      publishMode: request.store.mode,
      observedAt: new Date().toISOString(),
    });
  });
}
