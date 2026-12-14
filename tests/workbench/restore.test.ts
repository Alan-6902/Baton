import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  KNOWLEDGE_SCHEMA_VERSION,
  type KnowledgeSourceKind,
  type Manifest,
  type ManifestEntry,
  type PortableEntry,
  type PortableSet,
  type SourceSummary,
} from '../../src/workbench/knowledge/sources.js';
import {
  createLocalKeyStore,
  sealSnapshot,
  type KeyRef,
  type SealedSnapshot,
} from '../../src/workbench/sync/snapshot.js';
import {
  createSimulatedPrivateStore,
  GitHubStore,
  SyncRepositoryError,
  type PrivateStore,
} from '../../src/workbench/sync/github.js';
import {
  authorizePublish,
  publish,
  verifyOwnerFromRemote,
} from '../../src/workbench/sync/publisher.js';
import {
  bindDestination,
  BindingError,
  createBindingStore,
  resolveDestinationBinding,
  verifyBindingIdentity,
  type Binding,
  type DestinationCandidate,
} from '../../src/workbench/sync/bindings.js';
import {
  createRestoreStore,
  emptyManifest,
  planRestore,
  RestoreError,
  type RestoreFaultInjector,
} from '../../src/workbench/sync/restore.js';
import {
  createAutoSyncController,
  syncOnce,
  type SyncPolicy,
} from '../../src/workbench/sync/auto.js';

const tempDirs: string[] = [];

function createTempSandbox(prefix = 'baton-task25-'): string {
  const raw = mkdtempSync(join(tmpdir(), prefix));
  const real = realpathSync(raw);
  tempDirs.push(real);
  return real;
}

function createPrivateDir(parent: string, name: string): string {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

interface SyntheticItemInput {
  readonly source: KnowledgeSourceKind;
  readonly logicalId: string;
  readonly relativePath: string;
  readonly content: string;
  readonly kind?: 'markdown' | 'portable-config';
}

function sha256Digest(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

function buildManifestFromItems(items: readonly SyntheticItemInput[]): Manifest {
  const entries: ManifestEntry[] = items
    .map(item => {
      const bytes = new Uint8Array(Buffer.from(item.content, 'utf8'));
      const kind = item.kind ?? (item.source === 'portable-config' ? 'portable-config' : 'markdown');
      return {
        id: `${item.source}:${item.logicalId}:${item.relativePath}`,
        source: item.source,
        logicalId: item.logicalId,
        relativePath: item.relativePath,
        kind,
        mediaType: kind === 'portable-config' ? 'application/json' : 'text/markdown',
        sizeBytes: bytes.byteLength,
        digest: sha256Digest(bytes),
      } satisfies ManifestEntry;
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const groupMap = new Map<string, { source: KnowledgeSourceKind; logicalId: string; count: number; bytes: number }>();
  for (const e of entries) {
    const key = `${e.source}:${e.logicalId}`;
    const prev = groupMap.get(key);
    if (prev) {
      prev.count += 1;
      prev.bytes += e.sizeBytes;
    } else {
      groupMap.set(key, { source: e.source, logicalId: e.logicalId, count: 1, bytes: e.sizeBytes });
    }
  }

  const sourceSummaries: SourceSummary[] = [...groupMap.values()]
    .sort((a, b) => `${a.source}:${a.logicalId}`.localeCompare(`${b.source}:${b.logicalId}`))
    .map(g => ({
      source: g.source,
      logicalId: g.logicalId,
      entryCount: g.count,
      totalBytes: g.bytes,
    }));

  return {
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    entries,
    sourceSummaries,
    deduplicatedCount: 0,
    excluded: [],
    oversizedAttachments: [],
    conflicts: [],
    blockedSources: [],
  };
}

function buildPortableSetFromItems(items: readonly SyntheticItemInput[]): PortableSet {
  const entries: PortableEntry[] = items
    .map(item => {
      const bytes = new Uint8Array(Buffer.from(item.content, 'utf8'));
      const kind = item.kind ?? (item.source === 'portable-config' ? 'portable-config' : 'markdown');
      return {
        id: `${item.source}:${item.logicalId}:${item.relativePath}`,
        source: item.source,
        logicalId: item.logicalId,
        relativePath: item.relativePath,
        kind,
        mediaType: kind === 'portable-config' ? 'application/json' : 'text/markdown',
        sizeBytes: bytes.byteLength,
        digest: sha256Digest(bytes),
        bytes,
      } satisfies PortableEntry;
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const manifest = buildManifestFromItems(items);
  return {
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    status: 'ready',
    manifest,
    entries,
    deduplicated: [],
    excluded: [],
    oversizedAttachments: [],
    conflicts: [],
    blockedSources: [],
  };
}

async function setupIsolatedRemoteWithPublishedSnapshots(
  snapshotsInput: readonly (readonly SyntheticItemInput[])[],
): Promise<{
  readonly harness: ReturnType<typeof createSimulatedPrivateStore>;
  readonly key: KeyRef;
  readonly wrongKey: KeyRef;
  readonly receiverStore: GitHubStore;
  readonly publisherStore: GitHubStore;
  readonly sealedHistory: readonly SealedSnapshot[];
}> {
  const keyStore = createLocalKeyStore();
  const key = keyStore.registerRawKey('restore-test-key', Buffer.alloc(32, 0x3a));
  const wrongKey = keyStore.registerRawKey('restore-wrong-key', Buffer.alloc(32, 0x7c));

  const harness = createSimulatedPrivateStore({
    owner: 'isolated-org',
    repo: 'baton-private-restore',
    visibility: 'private',
    initialized: true,
    initialOwnerDeviceId: 'publisher-mac',
  });

  const publisherCred = harness.getDeviceCredential('publisher-mac');
  const publisherStore = new GitHubStore({
    target: { owner: 'isolated-org', repo: 'baton-private-restore' },
    store: harness.store,
    mode: 'isolated-publish-drill',
    deviceId: 'publisher-mac',
    writeCredential: publisherCred,
  });

  const sealedHistory: SealedSnapshot[] = [];
  for (let i = 0; i < snapshotsInput.length; i++) {
    const portableSet = buildPortableSetFromItems(snapshotsInput[i]!);
    const sealed = await sealSnapshot(portableSet, key);
    const proof = await verifyOwnerFromRemote(publisherStore, 'publisher-mac', publisherCred);
    const head = await publisherStore.fetchHead();
    const permit = authorizePublish(proof, head);
    await publish(sealed, permit, publisherStore);
    sealedHistory.push(sealed);
  }

  // 清零发布准备阶段的写计数，后续严格断言接收端零远端写入
  harness.resetWriteCallCounts();

  const receiverStore = new GitHubStore({
    target: { owner: 'isolated-org', repo: 'baton-private-restore' },
    store: harness.store,
    mode: 'receive-only',
  });

  return { harness, key, wrongKey, receiverStore, publisherStore, sealedHistory };
}

describe('preserveLocal', () => {
  it('三方规划覆盖未改直接接收、本地新增、双改、远端删除、本地删除与大小写/Unicode碰撞且不静默覆盖', () => {
    const base = buildManifestFromItems([
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'unchanged-remote-updated.md', content: 'v1' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'local-only-edited.md', content: 'v1' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'both-modified.md', content: 'v1' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'remote-deleted-unchanged.md', content: 'v1' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'remote-deleted-local-edited.md', content: 'v1' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'local-deleted-remote-unchanged.md', content: 'v1' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'local-deleted-remote-edited.md', content: 'v1' },
    ]);

    const local = buildManifestFromItems([
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'unchanged-remote-updated.md', content: 'v1' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'local-only-edited.md', content: 'local-v2' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'both-modified.md', content: 'local-conflict' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'remote-deleted-unchanged.md', content: 'v1' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'remote-deleted-local-edited.md', content: 'local-kept' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'local-added.md', content: 'brand-new-local' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'Notes.md', content: 'local-upper' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'cafe\u0301.md', content: 'local-nfd' },
    ]);

    const remote = buildManifestFromItems([
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'unchanged-remote-updated.md', content: 'remote-v2' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'local-only-edited.md', content: 'v1' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'both-modified.md', content: 'remote-conflict' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'remote-added.md', content: 'remote-brand-new' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'local-deleted-remote-unchanged.md', content: 'v1' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'local-deleted-remote-edited.md', content: 'remote-resurrect' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'notes.md', content: 'remote-lower' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'caf\u00e9.md', content: 'remote-nfc' },
    ]);

    const plan = planRestore(base, local, remote);
    const byPath = new Map(plan.actions.map(a => [a.relativePath, a]));

    expect(byPath.get('unchanged-remote-updated.md')?.action).toBe('accept-remote');
    expect(byPath.get('remote-added.md')?.action).toBe('accept-remote');
    expect(byPath.get('local-added.md')?.action).toBe('keep-local');
    expect(byPath.get('local-only-edited.md')?.action).toBe('keep-local');
    expect(byPath.get('both-modified.md')?.action).toBe('conflict-both-modified');
    expect(byPath.get('remote-deleted-unchanged.md')?.action).toBe('conflict-remote-deleted');
    expect(byPath.get('remote-deleted-local-edited.md')?.action).toBe('conflict-remote-deleted');
    expect(byPath.get('local-deleted-remote-unchanged.md')?.action).toBe('keep-local-deletion');
    expect(byPath.get('local-deleted-remote-edited.md')?.action).toBe('conflict-local-deleted-remote-modified');
    expect(byPath.get('notes.md')?.action).toBe('conflict-path-collision');
    expect(byPath.get('caf\u00e9.md')?.action).toBe('conflict-path-collision');

    expect(plan.hasConflicts).toBe(true);
    expect(plan.conflicts.length).toBe(6);
    // 绝不出现静默删除本地文件的动作
    expect(plan.actions.some(a => (a.action as string) === 'delete-local')).toBe(false);
  });

  it('未绑定、同一仓多个检出与同名 Vault 绝不猜测绑定，只暂存且接收端零远端写入', async () => {
    const sandbox = createTempSandbox();
    const stateDir = createPrivateDir(sandbox, 'state');

    // 构造同一远端仓库的两个检出目录
    const checkoutA = join(sandbox, 'checkouts', 'checkout-a');
    const checkoutB = join(sandbox, 'checkouts', 'checkout-b');
    mkdirSync(checkoutA, { recursive: true });
    mkdirSync(checkoutB, { recursive: true });
    writeFileSync(join(checkoutA, 'existing.md'), 'checkout-a-local', 'utf8');
    writeFileSync(join(checkoutB, 'existing.md'), 'checkout-b-local', 'utf8');

    // 构造两个同名的 Obsidian Vault 目录
    const vaultOne = join(sandbox, 'area-1', 'WorkNotes');
    const vaultTwo = join(sandbox, 'area-2', 'WorkNotes');
    mkdirSync(vaultOne, { recursive: true });
    mkdirSync(vaultTwo, { recursive: true });
    writeFileSync(join(vaultOne, 'local.md'), 'vault-1-local', 'utf8');
    writeFileSync(join(vaultTwo, 'local.md'), 'vault-2-local', 'utf8');

    const { harness, key, receiverStore } = await setupIsolatedRemoteWithPublishedSnapshots([
      [
        { source: 'project-memory', logicalId: 'repo-alpha', relativePath: 'arch.md', content: '# Alpha Architecture' },
        { source: 'obsidian', logicalId: 'vault-work', relativePath: 'daily.md', content: '# Work Daily' },
      ],
    ]);

    const bindingStore = createBindingStore(createPrivateDir(stateDir, 'bindings'));
    const restoreStore = createRestoreStore(createPrivateDir(stateDir, 'restore'));

    const candidatesBySource = new Map<string, readonly DestinationCandidate[]>([
      [
        'project-memory:repo-alpha',
        [
          { root: checkoutA, name: 'repo-alpha', source: 'project-memory', gitRemote: 'git@example.com:org/alpha.git' },
          { root: checkoutB, name: 'repo-alpha', source: 'project-memory', gitRemote: 'git@example.com:org/alpha.git' },
        ],
      ],
      [
        'obsidian:vault-work',
        [
          { root: vaultOne, name: 'WorkNotes', source: 'obsidian', vaultName: 'WorkNotes' },
          { root: vaultTwo, name: 'WorkNotes', source: 'obsidian', vaultName: 'WorkNotes' },
        ],
      ],
    ]);

    // 验证候选存在时 resolveDestinationBinding 绝不自动猜测
    const projRes = resolveDestinationBinding(
      'project-memory',
      'repo-alpha',
      [],
      candidatesBySource.get('project-memory:repo-alpha'),
    );
    expect(projRes.status).toBe('ambiguous');
    expect(projRes.reason).toBe('ambiguous-multiple-checkouts');
    expect(projRes.binding).toBeUndefined();

    const vaultRes = resolveDestinationBinding(
      'obsidian',
      'vault-work',
      [],
      candidatesBySource.get('obsidian:vault-work'),
    );
    expect(vaultRes.status).toBe('ambiguous');
    expect(vaultRes.reason).toBe('same-name-vault-not-guessed');
    expect(vaultRes.binding).toBeUndefined();

    // 执行 syncOnce：两个来源均未绑定 → 只能暂存，四个候选目录零写入
    const firstSync = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: receiverStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
      candidatesBySource,
    });

    expect(firstSync.status).toBe('staged');
    expect(firstSync.executed).toBe(true);
    expect(firstSync.sources).toHaveLength(2);
    for (const src of firstSync.sources) {
      expect(src.status).toBe('staged-awaiting-binding');
      expect(src.baselineAdvanced).toBe(false);
    }

    // 所有候选目录均未被猜测写入
    expect(existsSync(join(checkoutA, 'arch.md'))).toBe(false);
    expect(existsSync(join(checkoutB, 'arch.md'))).toBe(false);
    expect(existsSync(join(vaultOne, 'daily.md'))).toBe(false);
    expect(existsSync(join(vaultTwo, 'daily.md'))).toBe(false);

    // 接收端严禁任何远端写调用
    expect(harness.getWriteCallCounts().total).toBe(0);

    // 用户显式确认仅绑定 checkoutB 与 vaultTwo
    const bProj = bindDestination('project-memory:repo-alpha', checkoutB, { confirmed: true });
    const bVault = bindDestination('obsidian:vault-work', vaultTwo, { confirmed: true });
    await bindingStore.save(bProj);
    await bindingStore.save(bVault);

    const secondSync = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: receiverStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
      candidatesBySource,
    });

    expect(secondSync.status).toBe('succeeded');
    expect(readFileSync(join(checkoutB, 'arch.md'), 'utf8')).toBe('# Alpha Architecture');
    expect(readFileSync(join(checkoutB, 'existing.md'), 'utf8')).toBe('checkout-b-local');
    expect(readFileSync(join(vaultTwo, 'daily.md'), 'utf8')).toBe('# Work Daily');
    expect(readFileSync(join(vaultTwo, 'local.md'), 'utf8')).toBe('vault-2-local');

    // 未被选中的同仓另一检出与同名另一 Vault 零触碰
    expect(existsSync(join(checkoutA, 'arch.md'))).toBe(false);
    expect(readFileSync(join(checkoutA, 'existing.md'), 'utf8')).toBe('checkout-a-local');
    expect(existsSync(join(vaultOne, 'daily.md'))).toBe(false);
    expect(readFileSync(join(vaultOne, 'local.md'), 'utf8')).toBe('vault-1-local');
    expect(harness.getWriteCallCounts().total).toBe(0);
  });

  it('已绑定目标在多版本迭代中保留本地新增、双改两份副本与远端删除标记', async () => {
    const sandbox = createTempSandbox();
    const stateDir = createPrivateDir(sandbox, 'state');
    const vaultDir = join(sandbox, 'notes-vault');
    mkdirSync(vaultDir, { recursive: true });

    const { harness, key, receiverStore, publisherStore } = await setupIsolatedRemoteWithPublishedSnapshots([
      [
        { source: 'obsidian', logicalId: 'vault-main', relativePath: 'clean.md', content: 'v1-clean' },
        { source: 'obsidian', logicalId: 'vault-main', relativePath: 'shared.md', content: 'v1-shared' },
        { source: 'obsidian', logicalId: 'vault-main', relativePath: 'will-delete.md', content: 'v1-delete' },
      ],
    ]);

    const bindingStore = createBindingStore(createPrivateDir(stateDir, 'bindings'));
    const restoreStore = createRestoreStore(createPrivateDir(stateDir, 'restore'));
    await bindingStore.save(bindDestination('obsidian:vault-main', vaultDir, { confirmed: true }));

    // 首次同步落地 v1
    const r1 = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: receiverStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
    });
    expect(r1.status).toBe('succeeded');
    expect(readFileSync(join(vaultDir, 'clean.md'), 'utf8')).toBe('v1-clean');

    // 本机在 v1 之后产生本地新增与本地修改
    writeFileSync(join(vaultDir, 'local-added.md'), 'only-on-new-mac', 'utf8');
    writeFileSync(join(vaultDir, 'shared.md'), 'local-edited-shared', 'utf8');
    writeFileSync(join(vaultDir, 'will-delete.md'), 'local-edited-before-remote-delete', 'utf8');

    // 发布端发布 v2：更新 clean.md、修改 shared.md、删除 will-delete.md
    const v2Set = buildPortableSetFromItems([
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'clean.md', content: 'v2-clean' },
      { source: 'obsidian', logicalId: 'vault-main', relativePath: 'shared.md', content: 'remote-edited-shared' },
    ]);
    const sealedV2 = await sealSnapshot(v2Set, key);
    const proof = await verifyOwnerFromRemote(
      publisherStore,
      'publisher-mac',
      harness.getDeviceCredential('publisher-mac'),
    );
    const head = await publisherStore.fetchHead();
    await publish(sealedV2, authorizePublish(proof, head), publisherStore);
    harness.resetWriteCallCounts();

    // 接收端同步 v2
    const r2 = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: receiverStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
    });

    expect(r2.status).toBe('conflict');
    expect(r2.conflicts.length).toBe(2);
    // 1. 未改直接接收
    expect(readFileSync(join(vaultDir, 'clean.md'), 'utf8')).toBe('v2-clean');
    // 2. 本地新增保留
    expect(readFileSync(join(vaultDir, 'local-added.md'), 'utf8')).toBe('only-on-new-mac');
    // 3. 双改保留原本地文件 + 写出远端冲突副本
    expect(readFileSync(join(vaultDir, 'shared.md'), 'utf8')).toBe('local-edited-shared');
    const sharedConflict = r2.conflicts.find(c => c.relativePath === 'shared.md');
    expect(sharedConflict?.artifactPath).toBeTruthy();
    expect(readFileSync(sharedConflict!.artifactPath!, 'utf8')).toBe('remote-edited-shared');
    // 4. 远端删除保留原本地文件 + 写出远端删除标记
    expect(readFileSync(join(vaultDir, 'will-delete.md'), 'utf8')).toBe('local-edited-before-remote-delete');
    const deleteConflict = r2.conflicts.find(c => c.relativePath === 'will-delete.md');
    expect(deleteConflict?.reason).toBe('remote-deleted');
    expect(deleteConflict?.artifactPath).toBeTruthy();
    const deleteMarker = JSON.parse(readFileSync(deleteConflict!.artifactPath!, 'utf8')) as {
      relativePath: string;
      reason: string;
    };
    expect(deleteMarker.relativePath).toBe('will-delete.md');
    expect(deleteMarker.reason).toBe('remote-deleted');
    // 接收端零远端写入
    expect(harness.getWriteCallCounts().total).toBe(0);
  });

  it('目标目录改名、改根或同路径替换为新目录（身份变化）时阻断自动恢复，重绑后恢复且不丢文件', async () => {
    const sandbox = createTempSandbox();
    const stateDir = createPrivateDir(sandbox, 'state');
    const origDir = join(sandbox, 'vault-original');
    const renamedDir = join(sandbox, 'vault-renamed');
    mkdirSync(origDir, { recursive: true });

    const { key, receiverStore } = await setupIsolatedRemoteWithPublishedSnapshots([
      [{ source: 'personal-memory', logicalId: 'my-mem', relativePath: 'pref.md', content: '# Personal Pref' }],
    ]);

    const bindingStore = createBindingStore(createPrivateDir(stateDir, 'bindings'));
    const restoreStore = createRestoreStore(createPrivateDir(stateDir, 'restore'));

    const originalBinding = bindDestination('personal-memory:my-mem', origDir, {
      confirmed: true,
      identityMarker: 'vault-token-1',
    });
    await bindingStore.save(originalBinding);

    // 场景 A：把已绑定目录改名移走，并在原路径新建一个冒牌目录（不同 inode）
    renameSync(origDir, renamedDir);
    writeFileSync(join(renamedDir, 'precious.md'), 'do-not-lose', 'utf8');
    mkdirSync(origDir, { recursive: true });
    writeFileSync(join(origDir, 'other-user.md'), 'wrong-target', 'utf8');

    const check = verifyBindingIdentity(originalBinding);
    expect(check.ok).toBe(false);
    expect(check.reason).toBe('target-identity-changed');

    const blockedSync = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: receiverStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
    });

    expect(blockedSync.status).toBe('partial');
    expect(blockedSync.sources[0]?.status).toBe('blocked-identity-changed');
    expect(blockedSync.sources[0]?.baselineAdvanced).toBe(false);
    // 冒牌原路径目录零写入
    expect(existsSync(join(origDir, 'pref.md'))).toBe(false);
    expect(readFileSync(join(origDir, 'other-user.md'), 'utf8')).toBe('wrong-target');

    // 用户显式重新绑定到改名后的目录
    await bindingStore.save(bindDestination('personal-memory:my-mem', renamedDir, { confirmed: true }));
    const retryRes = await restoreStore.retrySource('personal-memory:my-mem', { bindingStore });
    expect(retryRes.status).toBe('applied');
    expect(retryRes.baselineAdvanced).toBe(true);
    expect(readFileSync(join(renamedDir, 'pref.md'), 'utf8')).toBe('# Personal Pref');
    expect(readFileSync(join(renamedDir, 'precious.md'), 'utf8')).toBe('do-not-lose');
  });

  it('整份认证失败（错密钥、密文篡改、缺块）与下载中断均不应用，保留旧快照和基线，断网恢复后继续成功', async () => {
    const sandbox = createTempSandbox();
    const stateDir = createPrivateDir(sandbox, 'state');
    const targetDir = join(sandbox, 'personal-notes');
    mkdirSync(targetDir, { recursive: true });

    const { harness, key, wrongKey, receiverStore, publisherStore } =
      await setupIsolatedRemoteWithPublishedSnapshots([
        [{ source: 'personal-memory', logicalId: 'home-mem', relativePath: 'doc.md', content: 'stable-v1' }],
      ]);

    const bindingStore = createBindingStore(createPrivateDir(stateDir, 'bindings'));
    const restoreStore = createRestoreStore(createPrivateDir(stateDir, 'restore'));
    await bindingStore.save(bindDestination('personal-memory:home-mem', targetDir, { confirmed: true }));

    // 先成功应用 v1
    const ok1 = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: receiverStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
    });
    expect(ok1.status).toBe('succeeded');
    expect(readFileSync(join(targetDir, 'doc.md'), 'utf8')).toBe('stable-v1');
    const baselineBeforeFailures = await restoreStore.readBaseline('personal-memory:home-mem');

    // 发布 v2
    const v2Set = buildPortableSetFromItems([
      { source: 'personal-memory', logicalId: 'home-mem', relativePath: 'doc.md', content: 'updated-v2' },
    ]);
    const sealedV2 = await sealSnapshot(v2Set, key);
    const proof = await verifyOwnerFromRemote(
      publisherStore,
      'publisher-mac',
      harness.getDeviceCredential('publisher-mac'),
    );
    const head = await publisherStore.fetchHead();
    await publish(sealedV2, authorizePublish(proof, head), publisherStore);
    harness.resetWriteCallCounts();

    // 1. 错密钥：整份解密失败，零应用，基线与本地文件纹丝不动
    const wrongKeySync = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: receiverStore,
      decryptKey: wrongKey,
      bindingStore,
      restoreStore,
    });
    expect(wrongKeySync.status).toBe('failed');
    expect(wrongKeySync.stage).toBe('verify-decrypt');
    expect(wrongKeySync.preservedPreviousState).toBe(true);
    expect(readFileSync(join(targetDir, 'doc.md'), 'utf8')).toBe('stable-v1');
    expect(await restoreStore.readBaseline('personal-memory:home-mem')).toEqual(baselineBeforeFailures);

    // 2. 密文块篡改、缺块截断与深度 AAD 缺块篡改：直接模拟损坏的 PrivateStore 传输
    let faultMode: 'tamper' | 'truncate' | 'deep-truncate' | 'interrupt' | 'ok' = 'tamper';
    const flakyUnderlying: PrivateStore = {
      ...harness.store,
      async readSnapshotByOid(oid: string): Promise<SealedSnapshot | null> {
        const real = await harness.store.readSnapshotByOid(oid);
        if (!real) return null;
        if (faultMode === 'interrupt') {
          throw new SyncRepositoryError('remote-unavailable');
        }
        if (faultMode === 'tamper') {
          const tampered = structuredClone(real) as unknown as {
            chunks: Array<{ ciphertextBase64: string }>;
          };
          const rawBuf = Buffer.from(tampered.chunks[0]!.ciphertextBase64, 'base64');
          rawBuf[0] = rawBuf[0]! ^ 0xff;
          tampered.chunks[0]!.ciphertextBase64 = rawBuf.toString('base64');
          return tampered as unknown as SealedSnapshot;
        }
        if (faultMode === 'truncate') {
          return {
            ...real,
            chunks: [],
          };
        }
        if (faultMode === 'deep-truncate') {
          return {
            ...real,
            chunkCount: 0,
            contentChunkCount: 0,
            configChunkCount: 0,
            chunks: [],
          };
        }
        return real;
      },
    };
    const flakyStore = new GitHubStore({
      target: { owner: 'isolated-org', repo: 'baton-private-restore' },
      store: flakyUnderlying,
      mode: 'receive-only',
    });

    const tamperedRes = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: flakyStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
    });
    expect(tamperedRes.status).toBe('failed');
    expect(tamperedRes.stage).toBe('verify-decrypt');
    expect(tamperedRes.preservedPreviousState).toBe(true);
    expect(readFileSync(join(targetDir, 'doc.md'), 'utf8')).toBe('stable-v1');

    faultMode = 'truncate';
    const truncatedRes = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: flakyStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
    });
    expect(truncatedRes.status).toBe('failed');
    expect(truncatedRes.stage).toBe('verify-decrypt');
    expect(readFileSync(join(targetDir, 'doc.md'), 'utf8')).toBe('stable-v1');

    faultMode = 'deep-truncate';
    const deepTruncatedRes = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: flakyStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
    });
    expect(deepTruncatedRes.status).toBe('failed');
    expect(deepTruncatedRes.stage).toBe('verify-decrypt');
    expect(readFileSync(join(targetDir, 'doc.md'), 'utf8')).toBe('stable-v1');

    // 3. 下载中断：保留先前状态且不丢文件
    faultMode = 'interrupt';
    const interruptedRes = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: flakyStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
    });
    expect(interruptedRes.status).toBe('failed');
    expect(interruptedRes.stage).toBe('fetch');
    expect(interruptedRes.preservedPreviousState).toBe(true);
    expect(readFileSync(join(targetDir, 'doc.md'), 'utf8')).toBe('stable-v1');
    expect(await restoreStore.readBaseline('personal-memory:home-mem')).toEqual(baselineBeforeFailures);

    // 4. 断网恢复后再次同步成功应用 v2
    faultMode = 'ok';
    const recoveredRes = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: flakyStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
    });
    expect(recoveredRes.status).toBe('succeeded');
    expect(readFileSync(join(targetDir, 'doc.md'), 'utf8')).toBe('updated-v2');
    expect(harness.getWriteCallCounts().total).toBe(0);
  });

  it('阻断路径穿越、绝对路径、越界软链及新机准入配置写入', async () => {
    const sandbox = createTempSandbox();
    const stateDir = createPrivateDir(sandbox, 'state');
    const outsideDir = join(sandbox, 'outside-secret');
    const admissionDir = join(sandbox, 'fake-new-machine-home', '.serena');
    const targetDir = join(sandbox, 'safe-target');
    mkdirSync(outsideDir, { recursive: true });
    mkdirSync(admissionDir, { recursive: true });
    mkdirSync(targetDir, { recursive: true });
    writeFileSync(join(admissionDir, 'project.yml'), 'original-admission: true\n', 'utf8');

    // 1. planRestore 拒绝路径穿越、绝对路径与新机准入配置路径
    const traversalRemote = buildManifestFromItems([
      { source: 'obsidian', logicalId: 'vault-a', relativePath: '../outside-secret/pwn.md', content: 'bad' },
    ]);
    expect(() => planRestore(emptyManifest(), emptyManifest(), traversalRemote)).toThrow(RestoreError);

    const absoluteRemote = buildManifestFromItems([
      { source: 'obsidian', logicalId: 'vault-a', relativePath: '/tmp/pwn.md', content: 'bad' },
    ]);
    expect(() => planRestore(emptyManifest(), emptyManifest(), absoluteRemote)).toThrow(RestoreError);

    const admissionRemote = buildManifestFromItems([
      { source: 'project-memory', logicalId: 'proj-a', relativePath: '.serena/project.yml', content: 'hijack: true' },
    ]);
    expect(() => planRestore(emptyManifest(), emptyManifest(), admissionRemote)).toThrow(RestoreError);

    const mcpRemote = buildManifestFromItems([
      { source: 'project-memory', logicalId: 'proj-a', relativePath: '.mcp.json', content: '{}' },
    ]);
    expect(() => planRestore(emptyManifest(), emptyManifest(), mcpRemote)).toThrow(RestoreError);

    // 2. bindDestination 拒绝绑定到新机准入目录或软链根目录
    expect(() => bindDestination('project-memory:proj-a', admissionDir)).toThrow(BindingError);
    const rootSymlink = join(sandbox, 'symlink-to-target');
    symlinkSync(targetDir, rootSymlink);
    expect(() => bindDestination('obsidian:vault-a', rootSymlink)).toThrow(BindingError);

    // 3. 目标目录内部预先埋设越界子目录软链与文件软链：应用阶段必须阻断且外部目录零写入
    const escapeSubdir = join(targetDir, 'sub');
    symlinkSync(outsideDir, escapeSubdir);
    symlinkSync(join(admissionDir, 'project.yml'), join(targetDir, 'innocent.md'));

    const { key, receiverStore } = await setupIsolatedRemoteWithPublishedSnapshots([
      [
        { source: 'obsidian', logicalId: 'vault-safe', relativePath: 'sub/note.md', content: 'must-not-escape' },
        { source: 'obsidian', logicalId: 'vault-safe', relativePath: 'innocent.md', content: 'must-not-overwrite-admission' },
      ],
    ]);

    const bindingStore = createBindingStore(createPrivateDir(stateDir, 'bindings'));
    const restoreStore = createRestoreStore(createPrivateDir(stateDir, 'restore'));
    await bindingStore.save(bindDestination('obsidian:vault-safe', targetDir, { confirmed: true }));

    const res = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: receiverStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
    });

    expect(res.status).toBe('partial');
    expect(res.sources[0]?.status).toBe('failed');
    expect(res.sources[0]?.errorCode).toBe('symlink-escape');
    expect(res.sources[0]?.baselineAdvanced).toBe(false);
    // 外部目录与模拟准入配置文件毫发无损
    expect(existsSync(join(outsideDir, 'note.md'))).toBe(false);
    expect(readFileSync(join(admissionDir, 'project.yml'), 'utf8')).toBe('original-admission: true\n');
  });

  it('部分来源失败不推进该基线、可按来源重试，且冲突重试幂等不丢文件', async () => {
    const sandbox = createTempSandbox();
    const stateDir = createPrivateDir(sandbox, 'state');
    const dirA = join(sandbox, 'source-a');
    const dirB = join(sandbox, 'source-b');
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });

    // 给 source-b 预先放一个冲突文件（首次基线为空，但本地已存在不同内容的同路径文件）
    writeFileSync(join(dirB, 'guide.md'), 'local-b-version', 'utf8');

    const { key, receiverStore } = await setupIsolatedRemoteWithPublishedSnapshots([
      [
        { source: 'personal-memory', logicalId: 'src-a', relativePath: 'a.md', content: 'remote-a' },
        { source: 'obsidian', logicalId: 'src-b', relativePath: 'guide.md', content: 'remote-b-version' },
      ],
    ]);

    const bindingStore = createBindingStore(createPrivateDir(stateDir, 'bindings'));
    const restoreStore = createRestoreStore(createPrivateDir(stateDir, 'restore'));
    await bindingStore.save(bindDestination('personal-memory:src-a', dirA, { confirmed: true }));
    await bindingStore.save(bindDestination('obsidian:src-b', dirB, { confirmed: true }));

    // 注入仅针对 obsidian:src-b 的写盘故障
    let failSourceB = true;
    const faultInjector: RestoreFaultInjector = {
      beforeWrite(sourceKey) {
        if (failSourceB && sourceKey === 'obsidian:src-b') {
          throw new Error('simulated-disk-full');
        }
      },
    };

    const partialRes = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: receiverStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
      faultInjector,
    });

    expect(partialRes.status).toBe('partial');
    const resA = partialRes.sources.find(s => s.sourceKey === 'personal-memory:src-a');
    const resB = partialRes.sources.find(s => s.sourceKey === 'obsidian:src-b');
    expect(resA?.status).toBe('applied');
    expect(resA?.baselineAdvanced).toBe(true);
    expect(resB?.status).toBe('failed');
    expect(resB?.baselineAdvanced).toBe(false);
    expect(partialRes.retryableSourceKeys).toEqual(['obsidian:src-b']);

    // src-a 基线已推进，src-b 基线未推进且本地文件安全保留
    expect((await restoreStore.readBaseline('personal-memory:src-a')).entries).toHaveLength(1);
    expect((await restoreStore.readBaseline('obsidian:src-b')).entries).toHaveLength(0);
    expect(readFileSync(join(dirB, 'guide.md'), 'utf8')).toBe('local-b-version');

    // 解除故障后仅按来源重试 obsidian:src-b（不重跑 src-a）
    failSourceB = false;
    const retriedB = await restoreStore.retrySource('obsidian:src-b', { bindingStore });
    expect(retriedB.status).toBe('applied-with-conflicts');
    expect(retriedB.conflicts).toHaveLength(1);
    expect(readFileSync(join(dirB, 'guide.md'), 'utf8')).toBe('local-b-version');
    expect(readFileSync(retriedB.conflicts[0]!.artifactPath!, 'utf8')).toBe('remote-b-version');

    // 对冲突来源再次重试：幂等、不丢本地文件、不覆盖或重复制造垃圾冲突副本
    const filesBeforeRetry = readdirSync(dirB).sort();
    const retriedAgain = await restoreStore.retrySource('obsidian:src-b', { bindingStore });
    const filesAfterRetry = readdirSync(dirB).sort();
    expect(retriedAgain.status).toBe('applied-with-conflicts');
    expect(readFileSync(join(dirB, 'guide.md'), 'utf8')).toBe('local-b-version');
    expect(filesAfterRetry).toEqual(filesBeforeRetry);
  });

  it('切换发布端先预览并列出历史私有差异，绝不自动发布旧私有差异', async () => {
    const sandbox = createTempSandbox();
    const stateDir = createPrivateDir(sandbox, 'state');
    const vaultDir = join(sandbox, 'vault-switch');
    mkdirSync(vaultDir, { recursive: true });

    const { harness, key, receiverStore } = await setupIsolatedRemoteWithPublishedSnapshots([
      [{ source: 'obsidian', logicalId: 'vault-switch', relativePath: 'base.md', content: 'from-remote' }],
    ]);

    const bindingStore = createBindingStore(createPrivateDir(stateDir, 'bindings'));
    const restoreStore = createRestoreStore(createPrivateDir(stateDir, 'restore'));
    const binding = bindDestination('obsidian:vault-switch', vaultDir, { confirmed: true });
    await bindingStore.save(binding);

    await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: receiverStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
    });

    // 本机产生历史私有差异（新增 + 本地修改）
    writeFileSync(join(vaultDir, 'private-draft.md'), 'secret-local-draft', 'utf8');
    writeFileSync(join(vaultDir, 'base.md'), 'locally-modified-base', 'utf8');

    const preview = await restoreStore.previewSwitchToPublisher({
      store: receiverStore,
      targetDeviceId: 'new-mac',
      bindings: [binding],
    });

    expect(preview.willAutoPublishLocalDiffs).toBe(false);
    expect(preview.requiresExplicitPreviewConfirmation).toBe(true);
    expect(preview.realPublishVerified).toBe(false);
    expect(preview.transferPreview.targetDeviceId).toBe('new-mac');
    expect(preview.privateLocalDiffs.map(d => `${d.kind}:${d.relativePath}`).sort()).toEqual([
      'local-added:private-draft.md',
      'local-modified:base.md',
    ]);
    expect(preview.privateLocalDiffs.every(d => d.autoPublish === false)).toBe(true);

    // 即使在 syncOnce 中请求发布但未完成显式预览确认，也绝不自动上传历史私有差异
    const res = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: receiverStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
      publishRequested: true,
      publishPreviewConfirmed: false,
    });
    expect(res.publishBlockedReason).toBe('preview-required-before-publish');
    expect(harness.getWriteCallCounts().total).toBe(0);
  });

  it('定时同步在无账号时不启动、支持暂停/恢复且并发操作严格互斥', async () => {
    const sandbox = createTempSandbox();
    const stateDir = createPrivateDir(sandbox, 'state');
    const targetDir = join(sandbox, 'auto-target');
    mkdirSync(targetDir, { recursive: true });

    // 1. 无账号时不启动定时器且 syncOnce 直接跳过
    let scheduledCallbacks: Array<() => void> = [];
    let clearedCount = 0;
    const fakeScheduler = {
      setInterval(fn: () => void, _ms: number) {
        scheduledCallbacks.push(fn);
        return scheduledCallbacks.length;
      },
      clearInterval(_handle: unknown) {
        clearedCount += 1;
      },
    };

    const noAccountPolicy: SyncPolicy = {
      accountConnected: false,
      mode: 'receive-only',
      stateDir,
      intervalMs: 1_000,
    };

    const noAccountSync = await syncOnce(noAccountPolicy);
    expect(noAccountSync.status).toBe('skipped');
    expect(noAccountSync.reason).toBe('no-account');
    expect(noAccountSync.executed).toBe(false);

    const noAccountCtrl = createAutoSyncController(noAccountPolicy, { scheduler: fakeScheduler });
    expect(noAccountCtrl.start()).toBe(false);
    expect(noAccountCtrl.getStatus().running).toBe(false);
    expect(noAccountCtrl.getStatus().timerActive).toBe(false);
    expect(scheduledCallbacks).toHaveLength(0);

    // 2. 有账号时验证并发互斥与暂停/恢复
    const { harness, key } = await setupIsolatedRemoteWithPublishedSnapshots([
      [{ source: 'personal-memory', logicalId: 'auto-mem', relativePath: 'sync.md', content: 'auto-v1' }],
    ]);

    let releaseFetch!: () => void;
    let fetchEnterCount = 0;
    let activeFetchCount = 0;
    let maxConcurrentFetches = 0;

    const slowUnderlying: PrivateStore = {
      ...harness.store,
      async readSnapshotByOid(oid: string): Promise<SealedSnapshot | null> {
        fetchEnterCount += 1;
        activeFetchCount += 1;
        maxConcurrentFetches = Math.max(maxConcurrentFetches, activeFetchCount);
        try {
          if (fetchEnterCount === 1) {
            await new Promise<void>(resolve => {
              releaseFetch = resolve;
            });
          }
          return await harness.store.readSnapshotByOid(oid);
        } finally {
          activeFetchCount -= 1;
        }
      },
    };
    const slowStore = new GitHubStore({
      target: { owner: 'isolated-org', repo: 'baton-private-restore' },
      store: slowUnderlying,
      mode: 'receive-only',
    });

    const bindingStore = createBindingStore(createPrivateDir(stateDir, 'bindings'));
    const restoreStore = createRestoreStore(createPrivateDir(stateDir, 'restore'));
    await bindingStore.save(bindDestination('personal-memory:auto-mem', targetDir, { confirmed: true }));

    const activePolicy: SyncPolicy = {
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: slowStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
      intervalMs: 1_000,
    };

    const ctrl = createAutoSyncController(activePolicy, { scheduler: fakeScheduler });
    expect(ctrl.start()).toBe(true);
    expect(ctrl.getStatus().running).toBe(true);
    expect(ctrl.getStatus().timerActive).toBe(true);
    expect(scheduledCallbacks).toHaveLength(1);

    // 并发触发：定时 tick 回调 + 手动 triggerNow + 直接 syncOnce 三方同时争抢互斥锁
    const p1 = ctrl.triggerNow();
    // 等第一个真正进入 slow readSnapshotByOid
    await new Promise(resolve => setTimeout(resolve, 25));
    // 模拟真实定时器 tick 触发（不阻塞、自动被互斥跳过）
    scheduledCallbacks[0]!();
    const p2 = ctrl.triggerNow();
    const p3 = syncOnce(activePolicy);

    const [r2, r3] = await Promise.all([p2, p3]);
    expect(r2.status).toBe('skipped');
    expect(r2.reason).toBe('already-running');
    expect(r2.mutexContended).toBe(true);
    expect(r3.status).toBe('skipped');
    expect(r3.reason).toBe('already-running');
    expect(r3.mutexContended).toBe(true);

    releaseFetch();
    const r1 = await p1;
    expect(r1.status).toBe('succeeded');
    expect(maxConcurrentFetches).toBe(1);
    expect(readFileSync(join(targetDir, 'sync.md'), 'utf8')).toBe('auto-v1');

    // 暂停后定时器清除且触发返回 paused
    ctrl.pause();
    expect(ctrl.getStatus().paused).toBe(true);
    expect(ctrl.getStatus().timerActive).toBe(false);
    expect(clearedCount).toBeGreaterThanOrEqual(1);

    const pausedRes = await ctrl.triggerNow();
    expect(pausedRes.status).toBe('paused');
    expect(pausedRes.executed).toBe(false);

    // 恢复后可再次执行
    expect(ctrl.resume()).toBe(true);
    expect(ctrl.getStatus().paused).toBe(false);
    expect(ctrl.getStatus().timerActive).toBe(true);
    const resumedRes = await ctrl.triggerNow();
    expect(resumedRes.status).toBe('succeeded');
    ctrl.stop();
    expect(harness.getWriteCallCounts().total).toBe(0);
  });

  it('绑定表拒收原型污染键、重叠根目录、私密祖先目录及现有云同步重叠目录', async () => {
    const sandbox = createTempSandbox();
    const stateDir = createPrivateDir(sandbox, 'state');
    const parentDir = join(sandbox, 'parent-vault');
    const nestedDir = join(parentDir, 'sub-vault');
    const icloudDir = join(sandbox, 'Mobile Documents', 'iCloud~md~obsidian', 'Vault');
    const sshDir = join(sandbox, '.ssh', 'notes');
    mkdirSync(nestedDir, { recursive: true });
    mkdirSync(icloudDir, { recursive: true });
    mkdirSync(sshDir, { recursive: true });

    // 原型污染键拒绝
    expect(() => bindDestination('obsidian:__proto__', parentDir)).toThrow(BindingError);
    expect(() => bindDestination('constructor', parentDir)).toThrow(BindingError);
    // 禁止祖先与云同步重叠拒绝
    expect(() => bindDestination('obsidian:ssh-vault', sshDir)).toThrow(BindingError);
    expect(() => bindDestination('obsidian:icloud-vault', icloudDir)).toThrow(BindingError);

    // 绑定表禁止不同逻辑来源重叠到同一或嵌套物理目录
    const bindingStore = createBindingStore(createPrivateDir(stateDir, 'bindings'));
    const b1: Binding = bindDestination('obsidian:vault-parent', parentDir, { confirmed: true });
    await bindingStore.save(b1);
    const b2: Binding = bindDestination('obsidian:vault-nested', nestedDir, { confirmed: true });
    await expect(bindingStore.save(b2)).rejects.toThrow(BindingError);

    // 双参 bindDestination(id, root) 兼容契约验证
    const standaloneDir = join(sandbox, 'standalone-vault');
    mkdirSync(standaloneDir, { recursive: true });
    const twoArgBinding = bindDestination('vault-two-arg', standaloneDir);
    expect(twoArgBinding.logicalId).toBe('vault-two-arg');
    expect(twoArgBinding.canonicalRoot).toBe(realpathSync(standaloneDir));
    expect(twoArgBinding.confirmed).toBe(true);
  });

  it('远端删光来源最后一个文件时仍保留本地文件并写删除标记；同 snapshotId 篡改替换与阻塞来源均安全隔离', async () => {
    const sandbox = createTempSandbox();
    const stateDir = createPrivateDir(sandbox, 'state');
    const vaultDir = join(sandbox, 'last-file-vault');
    mkdirSync(vaultDir, { recursive: true });

    const { harness, key, receiverStore, publisherStore, sealedHistory } =
      await setupIsolatedRemoteWithPublishedSnapshots([
        [{ source: 'obsidian', logicalId: 'sole-vault', relativePath: 'only.md', content: 'v1-only' }],
      ]);

    const bindingStore = createBindingStore(createPrivateDir(stateDir, 'bindings'));
    const restoreStore = createRestoreStore(createPrivateDir(stateDir, 'restore'));
    await bindingStore.save(bindDestination('obsidian:sole-vault', vaultDir, { confirmed: true }));

    // 同步 v1 落地 only.md
    const r1 = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: receiverStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
    });
    expect(r1.status).toBe('succeeded');
    expect(readFileSync(join(vaultDir, 'only.md'), 'utf8')).toBe('v1-only');

    // 尝试用已激活的同一 snapshotId 偷换不同密文内容：必须被完整性校验拒绝
    const forgedSameIdSet = buildPortableSetFromItems([
      { source: 'obsidian', logicalId: 'sole-vault', relativePath: 'only.md', content: 'forged-same-id' },
    ]);
    const freshSealed = await sealSnapshot(forgedSameIdSet, key);
    const forgedSealed: SealedSnapshot = {
      ...freshSealed,
      snapshotId: sealedHistory[0]!.snapshotId,
    };
    await expect(restoreStore.stageVerifiedSnapshot(forgedSealed, key)).rejects.toThrow(RestoreError);
    expect(readFileSync(join(vaultDir, 'only.md'), 'utf8')).toBe('v1-only');

    // 若来源在 blockedSources 中（不可导出），Task 23 拒绝封包，不会导致接收端误判远端删除
    const blockedV2Base = buildPortableSetFromItems([
      { source: 'personal-memory', logicalId: 'other-src', relativePath: 'keep.md', content: 'other' },
    ]);
    const blockedV2: PortableSet = {
      ...blockedV2Base,
      manifest: {
        ...blockedV2Base.manifest,
        blockedSources: [
          {
            source: 'obsidian',
            logicalId: 'sole-vault',
            reason: 'magpie-export-failed',
          },
        ],
      },
      blockedSources: [
        {
          source: 'obsidian',
          logicalId: 'sole-vault',
          reason: 'magpie-export-failed',
        },
      ],
    };
    await expect(sealSnapshot(blockedV2, key)).rejects.toThrow();
    expect(readFileSync(join(vaultDir, 'only.md'), 'utf8')).toBe('v1-only');

    // 本地新增大小写冲突预置文件 Notes.md，同时发布 v2：删除 sole-vault 最后一个文件并新增与另一来源大小写碰撞的 notes.md
    const caseDir = join(sandbox, 'case-vault');
    mkdirSync(caseDir, { recursive: true });
    writeFileSync(join(caseDir, 'Notes.md'), 'local-upper-precious', 'utf8');
    await bindingStore.save(bindDestination('obsidian:case-vault', caseDir, { confirmed: true }));

    const v2Set = buildPortableSetFromItems([
      { source: 'obsidian', logicalId: 'case-vault', relativePath: 'notes.md', content: 'remote-lower-incoming' },
    ]);
    const sealedV2 = await sealSnapshot(v2Set, key);
    const proof = await verifyOwnerFromRemote(
      publisherStore,
      'publisher-mac',
      harness.getDeviceCredential('publisher-mac'),
    );
    const head = await publisherStore.fetchHead();
    await publish(sealedV2, authorizePublish(proof, head), publisherStore);
    harness.resetWriteCallCounts();

    const r2 = await syncOnce({
      accountConnected: true,
      mode: 'receive-only',
      stateDir,
      store: receiverStore,
      decryptKey: key,
      bindingStore,
      restoreStore,
    });

    // 1. sole-vault 本地文件绝对不能被静默删除，并写出删除标记
    expect(readFileSync(join(vaultDir, 'only.md'), 'utf8')).toBe('v1-only');
    const delConflict = r2.conflicts.find(c => c.sourceKey === 'obsidian:sole-vault' && c.relativePath === 'only.md');
    expect(delConflict?.reason).toBe('remote-deleted');
    expect(delConflict?.artifactPath).toBeTruthy();
    expect(existsSync(delConflict!.artifactPath!)).toBe(true);

    // 2. macOS APFS 大小写碰撞：本地 Notes.md 毫发无损，远端 notes.md 以冲突副本落盘
    expect(readFileSync(join(caseDir, 'Notes.md'), 'utf8')).toBe('local-upper-precious');
    const caseConflict = r2.conflicts.find(c => c.sourceKey === 'obsidian:case-vault' && c.relativePath === 'notes.md');
    expect(caseConflict?.reason).toBe('path-collision');
    expect(caseConflict?.artifactPath).toBeTruthy();
    expect(readFileSync(caseConflict!.artifactPath!, 'utf8')).toBe('remote-lower-incoming');
    expect(harness.getWriteCallCounts().total).toBe(0);
  });
});
