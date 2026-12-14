import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { Approval } from '../../src/workbench/contracts.js';
import {
  KNOWLEDGE_SCHEMA_VERSION,
  type PortableEntry,
  type PortableSet,
} from '../../src/workbench/knowledge/sources.js';
import {
  createLocalKeyStore,
  openSnapshot,
  sealSnapshot,
  type KeyRef,
  type SealedSnapshot,
} from '../../src/workbench/sync/snapshot.js';
import {
  createSimulatedPrivateStore,
  GitHubStore,
  SyncRepositoryError,
  type OwnerProof,
  type PrivateStore,
  type WritePermit,
} from '../../src/workbench/sync/github.js';
import {
  authorizePublish,
  fetchHead,
  getPublishReadiness,
  publish,
  REAL_PUBLISH_VERIFIED,
  verifyOwnerFromRemote,
} from '../../src/workbench/sync/publisher.js';
import {
  previewEmptyRepoInit,
  previewTransfer,
  suspendPublishing,
  transferOwner,
} from '../../src/workbench/sync/transfer.js';

function makeSyntheticPortableSet(label: string, text: string): PortableSet {
  const bytes = new Uint8Array(Buffer.from(`# ${label}\n${text}\n`, 'utf8'));
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const entry: PortableEntry = {
    id: `personal-memory:synth:${label}.md`,
    source: 'personal-memory',
    logicalId: 'synth',
    relativePath: `${label}.md`,
    kind: 'markdown',
    mediaType: 'text/markdown',
    sizeBytes: bytes.byteLength,
    digest,
    bytes,
  };
  const { bytes: _b, ...meta } = entry;
  return {
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    status: 'ready',
    manifest: {
      schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
      entries: [meta],
      sourceSummaries: [
        {
          source: 'personal-memory',
          logicalId: 'synth',
          entryCount: 1,
          totalBytes: bytes.byteLength,
        },
      ],
      deduplicatedCount: 0,
      excluded: [],
      oversizedAttachments: [],
      conflicts: [],
      blockedSources: [],
    },
    entries: [entry],
    deduplicated: [],
    excluded: [],
    oversizedAttachments: [],
    conflicts: [],
    blockedSources: [],
  };
}

async function sealSynthetic(
  keyRef: KeyRef,
  label: string,
  text: string,
): Promise<{ set: PortableSet; sealed: SealedSnapshot }> {
  const set = makeSyntheticPortableSet(label, text);
  const sealed = await sealSnapshot(set, keyRef, { chunkSizeBytes: 512 });
  return { set, sealed };
}

function expectNoSecretLeak(err: unknown, secret: string): void {
  const rendered =
    err instanceof Error
      ? `${err.name} ${err.message} ${JSON.stringify(err)}`
      : String(err);
  expect(rendered).not.toContain(secret);
}

describe('stalePublisher', () => {
  it('默认仅接收与预览且真实发布固定禁用，接收端所有写方法调用次数严格为 0', async () => {
    expect(REAL_PUBLISH_VERIFIED).toBe(false);

    const keyStore = createLocalKeyStore();
    const snapKey = keyStore.registerRawKey('snap-key-1', new Uint8Array(32).fill(0x31));
    const { set: setV1, sealed: sealedV1 } = await sealSynthetic(snapKey, 'note-v1', 'hello receiver');

    const sim = createSimulatedPrivateStore({
      owner: 'alice-synth',
      repo: 'baton-private-sync',
      branch: 'main',
      visibility: 'private',
      initialized: true,
      initialOwnerDeviceId: 'device-a',
    });
    const devACred = sim.getDeviceCredential('device-a');
    expect(devACred.localOnly).toBe(true);
    expect(devACred.exportable).toBe(false);

    // 先由隔离发布端写入一份合法密文快照供接收端验证拉取与解密
    const drillPublisher = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'baton-private-sync', branch: 'main' },
      store: sim.store,
      mode: 'isolated-publish-drill',
      deviceId: 'device-a',
      writeCredential: devACred,
    });
    const headBefore = await fetchHead(drillPublisher);
    const ownerA = await verifyOwnerFromRemote(drillPublisher, 'device-a', devACred);
    const permitV1 = authorizePublish(ownerA, headBefore);
    const headV1 = await publish(sealedV1, permitV1, drillPublisher);
    expect(headV1.headOid).not.toBeNull();

    // 重置计数，创建默认接收端（不传 mode，默认 receive-only）
    sim.resetWriteCallCounts();
    const receiver = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'baton-private-sync', branch: 'main' },
      store: sim.store,
    });

    const status = receiver.getStatus();
    expect(status.mode).toBe('receive-only');
    expect(status.realPublishVerified).toBe(false);
    expect(status.realPublishEnabled).toBe(false);

    const readiness = await getPublishReadiness(receiver);
    expect(readiness.realPublishVerified).toBe(false);
    expect(readiness.realPublishEnabled).toBe(false);
    expect(readiness.canReceive).toBe(true);
    expect(readiness.canPreview).toBe(true);
    expect(readiness.blockers).toContain('remote-permission-unverified');

    // 接收端可读 HEAD、可预览、可拉取密文并本地解密还原
    const rxHead = await fetchHead(receiver);
    expect(rxHead.headOid).toBe(headV1.headOid);
    expect(rxHead.realPublishVerified).toBe(false);

    const preview = await receiver.previewReceive();
    expect(preview.canReceive).toBe(true);
    expect(preview.canPublish).toBe(false);
    expect(preview.realPublishVerified).toBe(false);

    const received = await receiver.receiveSnapshot();
    expect(received.snapshot).not.toBeNull();
    const restored = await openSnapshot(received.snapshot!, snapKey);
    expect(restored.manifest).toEqual(setV1.manifest);
    expect(Buffer.compare(Buffer.from(restored.entries[0]!.bytes), Buffer.from(setV1.entries[0]!.bytes))).toBe(0);

    // 接收端尝试发布、初始化、转移、停发全部拒绝
    const { sealed: sealedV2 } = await sealSynthetic(snapKey, 'note-v2', 'receiver must not write');
    await expect(receiver.publish(sealedV2, permitV1)).rejects.toMatchObject({
      code: 'receiver-write-forbidden',
    });
    await expect(publish(sealedV2, permitV1)).rejects.toMatchObject({
      code: 'real-publish-unverified',
    });
    await expect(
      transferOwner({
        store: receiver,
        targetDeviceId: 'device-b',
        expectedOwnerEpoch: rxHead.ownerEpoch,
        expectedHeadOid: rxHead.headOid,
        approval: { action: 'sync.transfer-owner', target: rxHead.repoKey, fingerprint: 'any' },
      }),
    ).rejects.toMatchObject({ code: 'receiver-write-forbidden' });
    await expect(
      suspendPublishing({
        store: receiver,
        expectedOwnerEpoch: rxHead.ownerEpoch,
        expectedHeadOid: rxHead.headOid,
        approval: { action: 'sync.suspend-publishing', target: rxHead.repoKey, fingerprint: 'any' },
      }),
    ).rejects.toMatchObject({ code: 'receiver-write-forbidden' });
    await expect(verifyOwnerFromRemote(receiver, 'device-a', devACred)).rejects.toMatchObject({
      code: 'receiver-write-forbidden',
    });

    // 未注入隔离替身的默认 GitHubStore 固定拒绝所有发布与转移操作
    const noStoreDefault = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'baton-private-sync', branch: 'main' },
      mode: 'isolated-publish-drill',
      deviceId: 'device-a',
      writeCredential: devACred,
    });
    await expect(noStoreDefault.publish(sealedV2, permitV1)).rejects.toMatchObject({
      code: 'real-publish-unverified',
    });

    // 接收端严禁携带写凭据构造
    expect(
      () =>
        new GitHubStore({
          target: { owner: 'alice-synth', repo: 'baton-private-sync', branch: 'main' },
          store: sim.store,
          mode: 'receive-only',
          deviceId: 'device-a',
          writeCredential: devACred,
        }),
    ).toThrow(SyncRepositoryError);

    // 关键 RF5 断言：接收端所有写方法调用次数严格为 0，且零心跳
    const counts = sim.getWriteCallCounts();
    expect(counts.initialize).toBe(0);
    expect(counts.revoke).toBe(0);
    expect(counts.grant).toBe(0);
    expect(counts.suspend).toBe(0);
    expect(counts.publish).toBe(0);
    expect(counts.total).toBe(0);

    // 未验证的真实远端实现固定拒绝发布
    const unverifiedRealStore: PrivateStore = {
      ...sim.store,
      storeKind: 'unverified-real-remote',
    };
    const realGuard = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'baton-private-sync', branch: 'main' },
      store: unverifiedRealStore,
      mode: 'isolated-publish-drill',
      deviceId: 'device-a',
      writeCredential: devACred,
    });
    await expect(realGuard.publish(sealedV2, permitV1)).rejects.toMatchObject({
      code: 'real-publish-unverified',
    });
  });

  it('公共库、与 Magpie 同步目标重叠、空库未单独确认及未授权/共享PAT/不可枚举权限均拒绝', async () => {
    const keyStore = createLocalKeyStore();
    const snapKey = keyStore.registerRawKey('snap-key-2', new Uint8Array(32).fill(0x42));
    const { sealed } = await sealSynthetic(snapKey, 'guard', 'guard test');

    // 1. 公共库一律拒绝（读与写均拒，写计数 0）
    const pubSim = createSimulatedPrivateStore({
      owner: 'alice-synth',
      repo: 'public-leak-repo',
      branch: 'main',
      visibility: 'public',
      initialized: true,
      initialOwnerDeviceId: 'device-a',
    });
    const pubStore = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'public-leak-repo', branch: 'main' },
      store: pubSim.store,
      mode: 'isolated-publish-drill',
      deviceId: 'device-a',
      writeCredential: pubSim.getDeviceCredential('device-a'),
    });
    await expect(fetchHead(pubStore)).rejects.toMatchObject({ code: 'public-repo-forbidden' });
    await expect(verifyOwnerFromRemote(pubStore, 'device-a', pubSim.getDeviceCredential('device-a'))).rejects.toMatchObject({
      code: 'public-repo-forbidden',
    });
    expect(pubSim.getWriteCallCounts().total).toBe(0);

    // 2. 与 Magpie 同步目标重叠（不区分大小写、.git、SSH/HTTPS 形式）一律拒绝
    const overlapSim = createSimulatedPrivateStore({
      owner: 'Alice-Synth',
      repo: 'shared-sync',
      branch: 'main',
      visibility: 'private',
      initialized: true,
      initialOwnerDeviceId: 'device-a',
    });
    const secretUrlToken = 'ghp_MAGPIEURLSECRET9988776655';
    for (const magpieTarget of [
      'https://github.com/alice-synth/shared-sync.git',
      'git@github.com:ALICE-SYNTH/SHARED-SYNC.git',
      'github.com/alice-synth/shared-sync#main',
      `https://alice:${secretUrlToken}@github.com/alice-synth/shared-sync.git`,
    ]) {
      let overlapErr: unknown;
      try {
        new GitHubStore({
          target: { owner: 'Alice-Synth', repo: 'shared-sync', branch: 'main' },
          store: overlapSim.store,
          magpieSyncTargets: [magpieTarget],
        });
      } catch (e) {
        overlapErr = e;
      }
      expect(overlapErr).toBeInstanceOf(SyncRepositoryError);
      expect((overlapErr as SyncRepositoryError).code).toBe('magpie-target-overlap');
      expectNoSecretLeak(overlapErr, secretUrlToken);
    }
    expect(overlapSim.getWriteCallCounts().total).toBe(0);

    // 3. 空库初始化必须单独确认，未经确认禁止初始化与发布，审批不可重放
    const emptySim = createSimulatedPrivateStore({
      owner: 'alice-synth',
      repo: 'empty-private',
      branch: 'main',
      visibility: 'private',
      initialized: false,
      initialOwnerDeviceId: 'device-a',
    });
    const emptyCred = emptySim.getDeviceCredential('device-a');
    const emptyPublisher = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'empty-private', branch: 'main' },
      store: emptySim.store,
      mode: 'isolated-publish-drill',
      deviceId: 'device-a',
      writeCredential: emptyCred,
    });
    const emptyHead = await fetchHead(emptyPublisher);
    expect(emptyHead.initialized).toBe(false);
    expect(emptyHead.headOid).toBeNull();
    await expect(verifyOwnerFromRemote(emptyPublisher, 'device-a', emptyCred)).rejects.toMatchObject({
      code: 'uninitialized-repo',
    });

    // 伪造审批/错动作审批拒绝
    await expect(
      emptyPublisher.initializeEmptyRepo(
        { action: 'wrong-action', target: emptyHead.repoKey, fingerprint: 'bad' },
        { deviceId: 'device-a', credential: emptyCred },
      ),
    ).rejects.toMatchObject({ code: 'invalid-approval' });

    // 先只读预览取得指纹，再提供匹配的一次性 Approval 完成空库初始化
    const initPreview = await previewEmptyRepoInit(emptyPublisher, 'device-a');
    expect(emptySim.getWriteCallCounts().total).toBe(0);
    const initApproval: Approval = {
      action: initPreview.requiredApproval.action,
      target: initPreview.requiredApproval.target,
      fingerprint: initPreview.requiredApproval.fingerprint,
    };
    const initializedHead = await emptyPublisher.initializeEmptyRepo(initApproval, {
      deviceId: 'device-a',
      credential: emptyCred,
    });
    expect(initializedHead.initialized).toBe(true);
    expect(initializedHead.ownerDeviceId).toBe('device-a');
    expect(initializedHead.ownerEpoch).toBe(1);

    // 同一初始化审批禁止重放
    await expect(
      emptyPublisher.initializeEmptyRepo(initApproval, { deviceId: 'device-a', credential: emptyCred }),
    ).rejects.toMatchObject({ code: 'invalid-approval' });

    // 4. 共享 PAT、不可撤销凭据、不可枚举权限均拒绝授权发布
    const sharedPatSim = createSimulatedPrivateStore({
      owner: 'alice-synth',
      repo: 'shared-pat-repo',
      branch: 'main',
      visibility: 'private',
      initialized: true,
      initialOwnerDeviceId: 'device-a',
      credentialFlags: { shared: true },
    });
    const sharedPatStore = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'shared-pat-repo', branch: 'main' },
      store: sharedPatSim.store,
      mode: 'isolated-publish-drill',
      deviceId: 'device-a',
      writeCredential: sharedPatSim.getDeviceCredential('device-a'),
    });
    await expect(
      verifyOwnerFromRemote(sharedPatStore, 'device-a', sharedPatSim.getDeviceCredential('device-a')),
    ).rejects.toMatchObject({ code: 'shared-credential-forbidden' });

    const nonRevocableSim = createSimulatedPrivateStore({
      owner: 'alice-synth',
      repo: 'non-revocable-repo',
      branch: 'main',
      visibility: 'private',
      initialized: true,
      initialOwnerDeviceId: 'device-a',
      credentialFlags: { revocable: false },
    });
    const nonRevocableStore = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'non-revocable-repo', branch: 'main' },
      store: nonRevocableSim.store,
      mode: 'isolated-publish-drill',
      deviceId: 'device-a',
      writeCredential: nonRevocableSim.getDeviceCredential('device-a'),
    });
    await expect(
      verifyOwnerFromRemote(nonRevocableStore, 'device-a', nonRevocableSim.getDeviceCredential('device-a')),
    ).rejects.toMatchObject({ code: 'credential-not-revocable' });

    const nonEnumSim = createSimulatedPrivateStore({
      owner: 'alice-synth',
      repo: 'non-enum-repo',
      branch: 'main',
      visibility: 'private',
      initialized: true,
      initialOwnerDeviceId: 'device-a',
      permissionsEnumerable: false,
    });
    const nonEnumStore = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'non-enum-repo', branch: 'main' },
      store: nonEnumSim.store,
      mode: 'isolated-publish-drill',
      deviceId: 'device-a',
      writeCredential: nonEnumSim.getDeviceCredential('device-a'),
    });
    await expect(
      verifyOwnerFromRemote(nonEnumStore, 'device-a', nonEnumSim.getDeviceCredential('device-a')),
    ).rejects.toMatchObject({ code: 'permissions-not-enumerable' });

    // 5. 客户端手拼伪造 OwnerProof 与伪造 WritePermit 一律拒绝
    const forgedOwner: OwnerProof = {
      schemaVersion: 1,
      repoKey: initializedHead.repoKey,
      ownerDeviceId: 'device-a',
      ownerEpoch: initializedHead.ownerEpoch,
      credentialId: emptyCred.credentialId,
      previousOwnerRevoked: true,
      activeWriterCount: 1,
      isolatedDrillOnly: true,
      verifiedAt: new Date().toISOString(),
      proofDigest: 'sha256:' + '0'.repeat(64),
    };
    expect(() => authorizePublish(forgedOwner, initializedHead)).toThrow(SyncRepositoryError);

    const forgedPermit: WritePermit = {
      schemaVersion: 1,
      permitId: 'permit-forged',
      repoKey: initializedHead.repoKey,
      ownerDeviceId: 'device-a',
      ownerEpoch: initializedHead.ownerEpoch,
      credentialId: emptyCred.credentialId,
      expectedHeadOid: initializedHead.headOid,
      isolatedDrillOnly: true,
      issuedAt: new Date().toISOString(),
      permitDigest: 'sha256:' + '1'.repeat(64),
    };
    await expect(emptyPublisher.publish(sealed, forgedPermit)).rejects.toMatchObject({
      code: 'invalid-write-permit',
    });
  });

  it('RF5 先撤旧再授新、旧授权撤销失败阻断授新、离线旧端回归与条件版本变化均不能误写', async () => {
    const keyStore = createLocalKeyStore();
    const snapKey = keyStore.registerRawKey('snap-key-3', new Uint8Array(32).fill(0x55));
    const { sealed: snap1 } = await sealSynthetic(snapKey, 's1', 'from device A');
    const { sealed: snap2 } = await sealSynthetic(snapKey, 's2', 'from device B after transfer');
    const { sealed: snapStaleA } = await sealSynthetic(snapKey, 'stale-a', 'offline device A returns');
    const { sealed: snapStaleHead } = await sealSynthetic(snapKey, 'stale-head', 'stale expectedHeadOid');

    const sim = createSimulatedPrivateStore({
      owner: 'alice-synth',
      repo: 'transfer-private',
      branch: 'main',
      visibility: 'private',
      initialized: true,
      initialOwnerDeviceId: 'device-a',
    });
    const credA = sim.getDeviceCredential('device-a');

    const pubA = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'transfer-private', branch: 'main' },
      store: sim.store,
      mode: 'isolated-publish-drill',
      deviceId: 'device-a',
      writeCredential: credA,
    });

    // 设备 A 正常发布版本 1
    const head0 = await fetchHead(pubA);
    const ownerA = await verifyOwnerFromRemote(pubA, 'device-a', credA);
    const permitA1 = authorizePublish(ownerA, head0);
    const head1 = await publish(snap1, permitA1, pubA);
    expect(head1.headOid).not.toBeNull();
    expect(head1.ownerEpoch).toBe(1);

    // 同一 WritePermit 禁止二次重放
    await expect(publish(snap1, permitA1, pubA)).rejects.toMatchObject({ code: 'permit-already-used' });

    // 设备 A 离线前预先签发了一张基于 head1 的 WritePermit（模拟离线旧机带着旧许可与旧代次）
    const offlinePermitA = authorizePublish(ownerA, head1);

    // 1. 先测试「旧授权撤销失败」：严禁授予设备 B，绝不能出现双发布者
    sim.injectNextRevokeFailure();
    const failPreview = await previewTransfer(pubA, { targetDeviceId: 'device-b' });
    await expect(
      transferOwner({
        store: pubA,
        targetDeviceId: 'device-b',
        expectedOwnerEpoch: head1.ownerEpoch,
        expectedHeadOid: head1.headOid,
        approval: failPreview.requiredApproval,
      }),
    ).rejects.toMatchObject({ code: 'revocation-failed' });
    expect(sim.getWriteCallCounts().grant).toBe(0);
    expect(sim.hasActiveWriteCredential('device-b')).toBe(false);
    expect(sim.hasActiveWriteCredential('device-a')).toBe(true);

    // 2. 正常转移 A -> B：独立验证严格先撤 A 再授 B，代次不可回退递增至 2
    sim.clearOperationLog();
    const okPreview = await previewTransfer(pubA, { targetDeviceId: 'device-b' });
    const ownerB = await transferOwner({
      store: pubA,
      targetDeviceId: 'device-b',
      expectedOwnerEpoch: head1.ownerEpoch,
      expectedHeadOid: head1.headOid,
      approval: okPreview.requiredApproval,
    });
    expect(ownerB.ownerDeviceId).toBe('device-b');
    expect(ownerB.ownerEpoch).toBe(2);
    expect(ownerB.previousOwnerRevoked).toBe(true);
    expect(ownerB.activeWriterCount).toBe(1);

    // 验证服务端日志顺序：revoke(device-a) 严格先于 grant(device-b)
    const opLog = sim.getOperationLog();
    const revokeIdx = opLog.findIndex(e => e.op === 'revoke' && e.deviceId === 'device-a');
    const grantIdx = opLog.findIndex(e => e.op === 'grant' && e.deviceId === 'device-b');
    expect(revokeIdx).toBeGreaterThanOrEqual(0);
    expect(grantIdx).toBeGreaterThan(revokeIdx);
    expect(sim.hasActiveWriteCredential('device-a')).toBe(false);
    expect(sim.hasActiveWriteCredential('device-b')).toBe(true);

    // 设备 B 正常发布版本 2
    const credB = sim.getDeviceCredential('device-b');
    const pubB = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'transfer-private', branch: 'main' },
      store: sim.store,
      mode: 'isolated-publish-drill',
      deviceId: 'device-b',
      writeCredential: credB,
    });
    const headAfterTransfer = await fetchHead(pubB);
    expect(headAfterTransfer.ownerDeviceId).toBe('device-b');
    expect(headAfterTransfer.ownerEpoch).toBe(2);

    // 在推进到 head2 前，先基于 headAfterTransfer 给 B 预签一张将变过时的许可（用于测条件版本变化）
    const permitBStaleHead = authorizePublish(ownerB, headAfterTransfer);
    const permitB2 = authorizePublish(ownerB, headAfterTransfer);
    const head2 = await publish(snap2, permitB2, pubB);
    expect(head2.headOid).not.toBe(head1.headOid);

    // 3. 离线旧机 A 携旧许可回归尝试发布：必须被独立服务端拒绝，绝不覆盖 head2
    await expect(publish(snapStaleA, offlinePermitA, pubA)).rejects.toBeInstanceOf(SyncRepositoryError);
    // 旧机 A 试图用旧 OwnerProof 对新 head2 重新 authorizePublish 也必须因代次/所有者错配被拒绝
    expect(() => authorizePublish(ownerA, head2)).toThrow(SyncRepositoryError);
    // 甚至绕过客户端直接向独立替身提交旧凭据与旧代次也必须被服务端拒绝
    await expect(
      sim.store.conditionalPublish({
        repoKey: head2.repoKey,
        deviceId: 'device-a',
        credentialId: credA.credentialId,
        credentialSecret: sim.unsafeRevealSecretForTestOnly('device-a'),
        ownerEpoch: 1,
        expectedHeadOid: head1.headOid,
        snapshot: snapStaleA,
        manifestDigest: 'sha256:' + 'a'.repeat(64),
      }),
    ).rejects.toMatchObject({ code: 'unauthorized-writer' });

    // 4. 设备 B 用过时的 expectedHeadOid 许可提交：服务端条件更新拒绝 head-mismatch
    await expect(publish(snapStaleHead, permitBStaleHead, pubB)).rejects.toMatchObject({
      code: 'head-mismatch',
    });

    // 确认远端 HEAD 仍然保持 head2，历史提交数仍只有 2 次有效发布
    const finalHead = await fetchHead(pubB);
    expect(finalHead.headOid).toBe(head2.headOid);
    expect(finalHead.snapshotId).toBe(snap2.snapshotId);
    const history = await sim.store.listHistory();
    expect(history).toHaveLength(2);
  });

  it('RF5 双端并发竞争（发布竞争与转移竞争）仅允许唯一胜出者，绝不出现双写', async () => {
    const keyStore = createLocalKeyStore();
    const snapKey = keyStore.registerRawKey('snap-key-4', new Uint8Array(32).fill(0x66));
    const { sealed: raceSnap1 } = await sealSynthetic(snapKey, 'race-1', 'race payload one');
    const { sealed: raceSnap2 } = await sealSynthetic(snapKey, 'race-2', 'race payload two');

    const sim = createSimulatedPrivateStore({
      owner: 'alice-synth',
      repo: 'race-private',
      branch: 'main',
      visibility: 'private',
      initialized: true,
      initialOwnerDeviceId: 'device-a',
      asyncDelayMs: 15,
    });
    const credA = sim.getDeviceCredential('device-a');
    const pubA = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'race-private', branch: 'main' },
      store: sim.store,
      mode: 'isolated-publish-drill',
      deviceId: 'device-a',
      writeCredential: credA,
    });

    // 1. 双端并发申请将发布权分别转移给 device-b 与 device-c
    const head0 = await fetchHead(pubA);
    const previewToB = await previewTransfer(pubA, { targetDeviceId: 'device-b' });
    const previewToC = await previewTransfer(pubA, { targetDeviceId: 'device-c' });

    const [resB, resC] = await Promise.allSettled([
      transferOwner({
        store: pubA,
        targetDeviceId: 'device-b',
        expectedOwnerEpoch: head0.ownerEpoch,
        expectedHeadOid: head0.headOid,
        approval: previewToB.requiredApproval,
      }),
      transferOwner({
        store: pubA,
        targetDeviceId: 'device-c',
        expectedOwnerEpoch: head0.ownerEpoch,
        expectedHeadOid: head0.headOid,
        approval: previewToC.requiredApproval,
      }),
    ]);

    const succeededTransfers = [resB, resC].filter(r => r.status === 'fulfilled');
    const failedTransfers = [resB, resC].filter(r => r.status === 'rejected');
    expect(succeededTransfers).toHaveLength(1);
    expect(failedTransfers).toHaveLength(1);

    const winnerProof = (succeededTransfers[0] as PromiseFulfilledResult<OwnerProof>).value;
    const winnerId = winnerProof.ownerDeviceId;
    const loserId = winnerId === 'device-b' ? 'device-c' : 'device-b';
    expect(sim.hasActiveWriteCredential(winnerId)).toBe(true);
    expect(sim.hasActiveWriteCredential(loserId)).toBe(false);
    expect(sim.hasActiveWriteCredential('device-a')).toBe(false);

    // 2. 同一有效发布端并发双发两张基于同一 expectedHeadOid 的 WritePermit：仅 1 次成功，无双写
    const winnerStore = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'race-private', branch: 'main' },
      store: sim.store,
      mode: 'isolated-publish-drill',
      deviceId: winnerId,
      writeCredential: sim.getDeviceCredential(winnerId),
    });
    const headWinner = await fetchHead(winnerStore);
    const p1 = authorizePublish(winnerProof, headWinner);
    const p2 = authorizePublish(winnerProof, headWinner);

    const [pubRes1, pubRes2] = await Promise.allSettled([
      publish(raceSnap1, p1, winnerStore),
      publish(raceSnap2, p2, winnerStore),
    ]);
    expect([pubRes1, pubRes2].filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect([pubRes1, pubRes2].filter(r => r.status === 'rejected')).toHaveLength(1);
    expect(await sim.store.listHistory()).toHaveLength(1);
  });

  it('响应不确定时先读回不盲重试、可停发至无发布者且历史快照绝不含设备写凭据', async () => {
    const keyStore = createLocalKeyStore();
    const snapKey = keyStore.registerRawKey('snap-key-5', new Uint8Array(32).fill(0x77));
    const { sealed: snapApplied } = await sealSynthetic(snapKey, 'uncertain-ok', 'applied then lost ack');
    const { sealed: snapNotApplied } = await sealSynthetic(snapKey, 'uncertain-miss', 'dropped before apply');
    const { sealed: snapConflict } = await sealSynthetic(snapKey, 'uncertain-conflict', 'remote advanced');

    const sim = createSimulatedPrivateStore({
      owner: 'alice-synth',
      repo: 'uncertain-private',
      branch: 'main',
      visibility: 'private',
      initialized: true,
      initialOwnerDeviceId: 'device-a',
    });
    const credA = sim.getDeviceCredential('device-a');
    const secretMarkerA = sim.unsafeRevealSecretForTestOnly('device-a');
    const pubA = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'uncertain-private', branch: 'main' },
      store: sim.store,
      mode: 'isolated-publish-drill',
      deviceId: 'device-a',
      writeCredential: credA,
    });

    // 1. 响应不确定但远端实际已落盘：只读回确认生效，绝不二次写
    sim.resetWriteCallCounts();
    sim.injectNextPublishUncertain('applied');
    const head0 = await fetchHead(pubA);
    const ownerA = await verifyOwnerFromRemote(pubA, 'device-a', credA);
    const permit1 = authorizePublish(ownerA, head0);
    const confirmedHead = await publish(snapApplied, permit1, pubA);
    expect(confirmedHead.snapshotId).toBe(snapApplied.snapshotId);
    expect(sim.getWriteCallCounts().publish).toBe(1);

    // 2. 响应不确定且远端实际未落盘：读回发现仍为旧 HEAD，报错且不盲重试
    sim.resetWriteCallCounts();
    sim.injectNextPublishUncertain('not-applied');
    const permit2 = authorizePublish(ownerA, confirmedHead);
    await expect(publish(snapNotApplied, permit2, pubA)).rejects.toMatchObject({
      code: 'uncertain-write-not-applied',
    });
    expect(sim.getWriteCallCounts().publish).toBe(1);
    expect((await fetchHead(pubA)).headOid).toBe(confirmedHead.headOid);

    // 3. 响应不确定且远端已被推进至其他快照：读回发现冲突，停止上传
    sim.resetWriteCallCounts();
    sim.injectNextPublishUncertain('conflict-other');
    const permit3 = authorizePublish(ownerA, confirmedHead);
    await expect(publish(snapConflict, permit3, pubA)).rejects.toMatchObject({
      code: 'uncertain-write-conflict',
    });
    expect(sim.getWriteCallCounts().publish).toBe(1);

    // 4. 拒绝夹带设备写凭据的快照，且报错零回显凭据原文；验证历史快照零凭据残留
    const latestBeforeLeak = await fetchHead(pubA);
    const permitLeak = authorizePublish(ownerA, latestBeforeLeak);
    const taintedSnapshot = {
      ...snapNotApplied,
      deviceWriteToken: secretMarkerA,
    } as unknown as SealedSnapshot;
    let leakErr: unknown;
    try {
      await publish(taintedSnapshot, permitLeak, pubA);
    } catch (e) {
      leakErr = e;
    }
    expect(leakErr).toBeInstanceOf(SyncRepositoryError);
    expectNoSecretLeak(leakErr, secretMarkerA);

    const taintedNested = {
      ...snapNotApplied,
      chunks: snapNotApplied.chunks.map((c, idx) =>
        idx === 0 ? { ...c, writeToken: secretMarkerA } : c,
      ),
    } as unknown as SealedSnapshot;
    const permitNestedLeak = authorizePublish(ownerA, latestBeforeLeak);
    let nestedLeakErr: unknown;
    try {
      await publish(taintedNested, permitNestedLeak, pubA);
    } catch (e) {
      nestedLeakErr = e;
    }
    expect(nestedLeakErr).toBeInstanceOf(SyncRepositoryError);
    expect((nestedLeakErr as SyncRepositoryError).code).toBe('credential-leak-in-snapshot');
    expectNoSecretLeak(nestedLeakErr, secretMarkerA);

    const extraChunkField = {
      ...snapNotApplied,
      chunks: snapNotApplied.chunks.map((c, idx) =>
        idx === 0 ? { ...c, unexpectedMeta: 'junk' } : c,
      ),
    } as unknown as SealedSnapshot;
    const permitExtraField = authorizePublish(ownerA, latestBeforeLeak);
    await expect(publish(extraChunkField, permitExtraField, pubA)).rejects.toMatchObject({
      code: 'invalid-snapshot',
    });

    const historyDump = JSON.stringify(await sim.store.listHistory());
    expect(historyDump).not.toContain(secretMarkerA);
    expect(historyDump).not.toContain(credA.credentialId);

    // 5. 停发至无发布者：停发后任何设备不能发布，但接收端仍可正常只读拉取历史快照
    const suspendPreview = await previewTransfer(pubA, { action: 'suspend' });
    const suspendedHead = await suspendPublishing({
      store: pubA,
      expectedOwnerEpoch: latestBeforeLeak.ownerEpoch,
      expectedHeadOid: latestBeforeLeak.headOid,
      approval: suspendPreview.requiredApproval,
    });
    expect(suspendedHead.ownerState).toBe('suspended');
    expect(suspendedHead.ownerDeviceId).toBeNull();
    expect(suspendedHead.activeWriterCount).toBe(0);
    expect(suspendedHead.ownerEpoch).toBe(latestBeforeLeak.ownerEpoch + 1);
    expect(sim.hasActiveWriteCredential('device-a')).toBe(false);

    // 停发后原发布者无法再授权或发布
    expect(() => authorizePublish(ownerA, suspendedHead)).toThrow(SyncRepositoryError);
    await expect(verifyOwnerFromRemote(pubA, 'device-a', credA)).rejects.toMatchObject({
      code: 'owner-suspended',
    });

    // 停发后接收端依然可以只读接收历史快照，且零写调用
    sim.resetWriteCallCounts();
    const receiver = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'uncertain-private', branch: 'main' },
      store: sim.store,
    });
    const rxAfterSuspend = await receiver.receiveSnapshot();
    expect(rxAfterSuspend.head.ownerState).toBe('suspended');
    expect(rxAfterSuspend.snapshot).not.toBeNull();
    expect(sim.getWriteCallCounts().total).toBe(0);

    // 停发后即使重新授回原设备 device-a，代次仍单调递增且停发前的旧凭据与旧证明彻底失效
    const regrantPreview = await previewTransfer(pubA, { targetDeviceId: 'device-a' });
    const regrantedOwnerA = await transferOwner({
      store: pubA,
      targetDeviceId: 'device-a',
      expectedOwnerEpoch: suspendedHead.ownerEpoch,
      expectedHeadOid: suspendedHead.headOid,
      approval: regrantPreview.requiredApproval,
    });
    expect(regrantedOwnerA.ownerEpoch).toBe(suspendedHead.ownerEpoch + 1);
    expect(regrantedOwnerA.credentialId).not.toBe(credA.credentialId);
    const headRegranted = await fetchHead(pubA);
    expect(() => authorizePublish(ownerA, headRegranted)).toThrow(SyncRepositoryError);
  });
});

describe('F3 终审修复：私库写入门禁只认模块私有登记，不认自报 storeKind', () => {
  it('RED：手工拼装自报 isolated-test-double 的普通对象注入演练模式，初始化、发布、转移、停发及核验全部被 real-publish-unverified 拒绝', async () => {
    const keyStore = createLocalKeyStore();
    const snapKey = keyStore.registerRawKey('snap-key-f3', new Uint8Array(32).fill(0x77));
    const { sealed } = await sealSynthetic(snapKey, 'f3', 'forged storeKind must be rejected');

    // 先借真品模拟私库签一张真实合法的凭据与许可，用来证明被拦截的一定是写入门禁而非其他校验
    const realSim = createSimulatedPrivateStore({
      owner: 'alice-synth',
      repo: 'forged-kind-repo',
      branch: 'main',
      visibility: 'private',
      initialized: true,
      initialOwnerDeviceId: 'device-a',
    });
    const credA = realSim.getDeviceCredential('device-a');
    const realPub = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'forged-kind-repo', branch: 'main' },
      store: realSim.store,
      mode: 'isolated-publish-drill',
      deviceId: 'device-a',
      writeCredential: credA,
    });
    const realHead = await fetchHead(realPub);
    const ownerA = await verifyOwnerFromRemote(realPub, 'device-a', credA);
    const permitA = authorizePublish(ownerA, realHead);

    let forgedWriteCalls = 0;
    const forgedStore: PrivateStore = {
      storeKind: 'isolated-test-double',
      getRepoMeta: () => realSim.store.getRepoMeta(),
      readSnapshotByOid: oid => realSim.store.readSnapshotByOid(oid),
      listHistory: () => realSim.store.listHistory(),
      async initializeRepository(req) {
        forgedWriteCalls++;
        return realSim.store.initializeRepository(req);
      },
      async revokeDeviceWrite(req) {
        forgedWriteCalls++;
        return realSim.store.revokeDeviceWrite(req);
      },
      async grantDeviceWrite(req) {
        forgedWriteCalls++;
        return realSim.store.grantDeviceWrite(req);
      },
      async suspendPublishing(req) {
        forgedWriteCalls++;
        return realSim.store.suspendPublishing(req);
      },
      async conditionalPublish(req) {
        forgedWriteCalls++;
        return realSim.store.conditionalPublish(req);
      },
    };

    const forgedDrillStore = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'forged-kind-repo', branch: 'main' },
      store: forgedStore,
      mode: 'isolated-publish-drill',
      deviceId: 'device-a',
      writeCredential: credA,
    });

    // 只读读取仍然可用
    const forgedHead = await fetchHead(forgedDrillStore);
    expect(forgedHead.repoKey).toBe(realHead.repoKey);

    // 初始化、发布、转移、停发与远端核验全部固定报 real-publish-unverified
    await expect(
      forgedDrillStore.initializeEmptyRepo(
        { action: 'sync.init-empty-repo', target: realHead.repoKey, fingerprint: 'any' },
        { deviceId: 'device-a', credential: credA },
      ),
    ).rejects.toMatchObject({ code: 'real-publish-unverified' });

    await expect(
      forgedDrillStore.publish(sealed, permitA),
    ).rejects.toMatchObject({ code: 'real-publish-unverified' });

    await expect(
      verifyOwnerFromRemote(forgedDrillStore, 'device-a', credA),
    ).rejects.toMatchObject({ code: 'real-publish-unverified' });

    const transferPrev = await previewTransfer(forgedDrillStore, { targetDeviceId: 'device-b' });
    await expect(
      transferOwner({
        store: forgedDrillStore,
        targetDeviceId: 'device-b',
        expectedOwnerEpoch: forgedHead.ownerEpoch,
        expectedHeadOid: forgedHead.headOid,
        approval: transferPrev.requiredApproval,
      }),
    ).rejects.toMatchObject({ code: 'real-publish-unverified' });

    const suspendPrev = await previewTransfer(forgedDrillStore, { action: 'suspend' });
    await expect(
      suspendPublishing({
        store: forgedDrillStore,
        expectedOwnerEpoch: forgedHead.ownerEpoch,
        expectedHeadOid: forgedHead.headOid,
        approval: suspendPrev.requiredApproval,
      }),
    ).rejects.toMatchObject({ code: 'real-publish-unverified' });

    expect(forgedWriteCalls).toBe(0);
  });
});

describe('F4 终审修复：只读句柄零写方法与模拟私库管理权限服务端核验', () => {
  it('RED①：receive-only GitHubStore 的 getInjectedStoreForReadOnly 返回冻结只读视图，不含任何写方法', async () => {
    const sim = createSimulatedPrivateStore({
      owner: 'alice-synth',
      repo: 'readonly-view-repo',
      branch: 'main',
      visibility: 'private',
      initialized: true,
      initialOwnerDeviceId: 'device-a',
    });
    const receiver = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'readonly-view-repo', branch: 'main' },
      store: sim.store,
      mode: 'receive-only',
    });

    const roView = receiver.getInjectedStoreForReadOnly() as unknown as Record<string, unknown>;
    expect(Object.isFrozen(roView)).toBe(true);
    expect(roView.storeKind).toBe('isolated-test-double');
    expect(typeof roView.getRepoMeta).toBe('function');
    expect(typeof roView.readSnapshotByOid).toBe('function');
    expect(typeof roView.listHistory).toBe('function');

    expect('revokeDeviceWrite' in roView).toBe(false);
    expect('grantDeviceWrite' in roView).toBe(false);
    expect('suspendPublishing' in roView).toBe(false);
    expect('initializeRepository' in roView).toBe(false);
    expect('conditionalPublish' in roView).toBe(false);
  });

  it('RED②：不带或带错误管理凭据直接调用原始模拟 store 的撤销、授权、停发一律被 unauthorized-writer 拒绝且元数据不变；演练模式 GitHubStore 转移与停发照常成功', async () => {
    const sim = createSimulatedPrivateStore({
      owner: 'alice-synth',
      repo: 'admin-auth-repo',
      branch: 'main',
      visibility: 'private',
      initialized: true,
      initialOwnerDeviceId: 'device-a',
    });
    const metaBefore = await sim.store.getRepoMeta();
    const activeWriter = metaBefore.activeWriters[0]!;

    // 1. 不带管理凭据直接调用 revoke / grant / suspend -> unauthorized-writer
    await expect(
      sim.store.revokeDeviceWrite({
        repoKey: metaBefore.repoKey,
        targetDeviceId: activeWriter.deviceId,
        credentialId: activeWriter.credentialId,
      }),
    ).rejects.toMatchObject({ code: 'unauthorized-writer' });

    await expect(
      sim.store.grantDeviceWrite({
        repoKey: metaBefore.repoKey,
        targetDeviceId: 'device-evil',
        expectedOwnerEpoch: metaBefore.ownerEpoch,
        expectedHeadOid: metaBefore.headOid,
      }),
    ).rejects.toMatchObject({ code: 'unauthorized-writer' });

    await expect(
      sim.store.suspendPublishing({
        repoKey: metaBefore.repoKey,
        expectedOwnerEpoch: metaBefore.ownerEpoch,
        expectedHeadOid: metaBefore.headOid,
      }),
    ).rejects.toMatchObject({ code: 'unauthorized-writer' });

    // 2. 携带伪造管理凭据同样被 unauthorized-writer 拒绝
    await expect(
      sim.store.revokeDeviceWrite({
        repoKey: metaBefore.repoKey,
        targetDeviceId: activeWriter.deviceId,
        credentialId: activeWriter.credentialId,
        adminCredential: 'baton-admin-forged-secret',
      } as Parameters<PrivateStore['revokeDeviceWrite']>[0]),
    ).rejects.toMatchObject({ code: 'unauthorized-writer' });

    // 3. 元数据（设备清单、所有者、代次、状态）前后完全一致
    const metaAfter = await sim.store.getRepoMeta();
    expect(metaAfter).toEqual(metaBefore);

    // 4. 兼容：经演练模式 GitHubStore（甚至不持有旧设备写凭据，模拟旧机丢失）的 transferOwner 与 suspendPublishing 照常成功
    const drillAdminStore = new GitHubStore({
      target: { owner: 'alice-synth', repo: 'admin-auth-repo', branch: 'main' },
      store: sim.store,
      mode: 'isolated-publish-drill',
    });
    const transferPrev = await previewTransfer(drillAdminStore, { targetDeviceId: 'device-b' });
    const ownerB = await transferOwner({
      store: drillAdminStore,
      targetDeviceId: 'device-b',
      expectedOwnerEpoch: metaBefore.ownerEpoch,
      expectedHeadOid: metaBefore.headOid,
      approval: transferPrev.requiredApproval,
    });
    expect(ownerB.ownerDeviceId).toBe('device-b');
    expect(ownerB.ownerEpoch).toBe(metaBefore.ownerEpoch + 1);

    const headAfterTransfer = await fetchHead(drillAdminStore);
    const suspendPrev = await previewTransfer(drillAdminStore, { action: 'suspend' });
    const suspended = await suspendPublishing({
      store: drillAdminStore,
      expectedOwnerEpoch: headAfterTransfer.ownerEpoch,
      expectedHeadOid: headAfterTransfer.headOid,
      approval: suspendPrev.requiredApproval,
    });
    expect(suspended.ownerState).toBe('suspended');
    expect(suspended.ownerDeviceId).toBeNull();
    expect(suspended.ownerEpoch).toBe(ownerB.ownerEpoch + 1);
  });
});
