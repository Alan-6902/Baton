import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  GitHubStore,
  REAL_PUBLISH_VERIFIED_FLAG,
  SyncRepositoryError,
  type SyncRepoMode,
} from './github.js';
import type { KeyRef, OpenSnapshotOptions } from './snapshot.js';
import {
  createBindingStore,
  type Binding,
  type BindingStore,
  type DestinationCandidate,
  type SourceKey,
} from './bindings.js';
import {
  createRestoreStore,
  RestoreError,
  type ConflictArtifact,
  type RestoreFaultInjector,
  type RestoreStore,
  type SourceRestoreResult,
} from './restore.js';

export const DEFAULT_SYNC_INTERVAL_MS = 60_000;
export const MIN_SYNC_INTERVAL_MS = 500;

export const AUTO_SYNC_STATUSES = [
  'succeeded',
  'partial',
  'staged',
  'conflict',
  'failed',
  'skipped',
  'paused',
  'noop',
] as const;

export type AutoSyncStatus = (typeof AUTO_SYNC_STATUSES)[number];

export const AUTO_SYNC_SKIP_REASONS = [
  'no-account',
  'paused',
  'already-running',
  'remote-empty',
] as const;

export type AutoSyncSkipReason = (typeof AUTO_SYNC_SKIP_REASONS)[number];

export type PublishBlockedReason =
  | 'preview-required-before-publish'
  | 'receiver-write-forbidden'
  | 'real-publish-unverified';

export interface SyncPolicy {
  readonly accountConnected: boolean;
  readonly paused?: boolean;
  readonly mode?: SyncRepoMode;
  readonly stateDir: string;
  readonly store?: GitHubStore;
  readonly decryptKey?: KeyRef;
  readonly bindings?: readonly Binding[];
  readonly bindingStore?: BindingStore;
  readonly restoreStore?: RestoreStore;
  readonly candidatesBySource?: ReadonlyMap<string, readonly DestinationCandidate[]>;
  readonly existingSyncRoots?: readonly string[];
  readonly onlySourceKeys?: readonly SourceKey[];
  readonly mutexKey?: string;
  readonly intervalMs?: number;
  readonly publishRequested?: boolean;
  readonly publishPreviewConfirmed?: boolean;
  readonly faultInjector?: RestoreFaultInjector;
  readonly openOptions?: OpenSnapshotOptions;
}

export interface SyncResult {
  readonly status: AutoSyncStatus;
  readonly executed: boolean;
  readonly reason?: AutoSyncSkipReason;
  readonly stage?: 'fetch' | 'verify-decrypt' | 'apply';
  readonly errorCode?: string;
  readonly mutexContended: boolean;
  readonly remoteHeadOid: string | null;
  readonly snapshotId: string | null;
  readonly sources: readonly SourceRestoreResult[];
  readonly retryableSourceKeys: readonly SourceKey[];
  readonly conflicts: readonly ConflictArtifact[];
  readonly preservedPreviousState: boolean;
  readonly publishBlockedReason?: PublishBlockedReason;
  readonly realPublishVerified: false;
  readonly startedAt: string;
  readonly finishedAt: string;
}

export interface TimerScheduler {
  setInterval(callback: () => void, intervalMs: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface AutoSyncControllerStatus {
  readonly running: boolean;
  readonly paused: boolean;
  readonly timerActive: boolean;
  readonly accountConnected: boolean;
  readonly lastSkipReason: AutoSyncSkipReason | null;
  readonly lastResult: SyncResult | null;
}

export interface AutoSyncController {
  start(): boolean;
  pause(): void;
  resume(): boolean;
  stop(): void;
  triggerNow(): Promise<SyncResult>;
  getStatus(): AutoSyncControllerStatus;
}

const ACTIVE_SYNC_MUTEXES = new Set<string>();

function resolveMutexKey(policy: SyncPolicy): string {
  if (typeof policy.mutexKey === 'string' && policy.mutexKey.length > 0) {
    return `mutex:${policy.mutexKey}`;
  }
  const normalized = resolve(policy.stateDir);
  if (existsSync(normalized)) {
    try {
      return `dir:${realpathSync(normalized)}`;
    } catch {
      return `dir:${normalized}`;
    }
  }
  return `dir:${normalized}`;
}

function defaultTimerScheduler(): TimerScheduler {
  return {
    setInterval(callback: () => void, intervalMs: number): unknown {
      const handle = globalThis.setInterval(callback, intervalMs);
      if (typeof handle === 'object' && handle !== null && 'unref' in handle) {
        (handle as { unref?: () => void }).unref?.();
      }
      return handle;
    },
    clearInterval(handle: unknown): void {
      globalThis.clearInterval(handle as ReturnType<typeof globalThis.setInterval>);
    },
  };
}

function classifyBatchStatus(sources: readonly SourceRestoreResult[]): AutoSyncStatus {
  if (sources.length === 0) {
    return 'noop';
  }
  const hasFailureOrBlock = sources.some(
    s =>
      s.status === 'failed' ||
      s.status === 'blocked-identity-changed' ||
      s.status === 'blocked-sync-overlap' ||
      s.status === 'blocked-unsafe-destination',
  );
  if (hasFailureOrBlock) {
    return 'partial';
  }
  const allStaged = sources.every(s => s.status === 'staged-awaiting-binding');
  if (allStaged) {
    return 'staged';
  }
  const hasConflict = sources.some(s => s.status === 'applied-with-conflicts');
  if (hasConflict) {
    return 'conflict';
  }
  const hasStaged = sources.some(s => s.status === 'staged-awaiting-binding');
  if (hasStaged) {
    return 'partial';
  }
  return 'succeeded';
}

function resolvePublishBlockedReason(policy: SyncPolicy): PublishBlockedReason | undefined {
  if (!policy.publishRequested) {
    return undefined;
  }
  // 切换发布端或发起发布前必须先显式预览确认，绝不自动上传历史私有差异
  if (policy.publishPreviewConfirmed !== true) {
    return 'preview-required-before-publish';
  }
  const mode = policy.mode ?? 'receive-only';
  if (mode === 'receive-only') {
    return 'receiver-write-forbidden';
  }
  return 'real-publish-unverified';
}

/**
 * 执行单次受控同步周期：
 * - 暂停或无账号时不执行且不触碰远端；
 * - 同目标互斥锁阻止定时/手动并发重入；
 * - 接收端严格零远端写入；下载中断或整份密文认证失败保留既有状态与基线；
 * - 未经显式预览确认绝不自动发布历史私有差异。
 */
export async function syncOnce(policy: SyncPolicy): Promise<SyncResult> {
  const startedAt = new Date().toISOString();

  if (policy.paused === true) {
    return Object.freeze({
      status: 'paused' as const,
      executed: false,
      reason: 'paused' as const,
      mutexContended: false,
      remoteHeadOid: null,
      snapshotId: null,
      sources: Object.freeze([]),
      retryableSourceKeys: Object.freeze([]),
      conflicts: Object.freeze([]),
      preservedPreviousState: true,
      realPublishVerified: REAL_PUBLISH_VERIFIED_FLAG,
      startedAt,
      finishedAt: new Date().toISOString(),
    });
  }

  if (!policy.accountConnected || !policy.store || !policy.decryptKey) {
    return Object.freeze({
      status: 'skipped' as const,
      executed: false,
      reason: 'no-account' as const,
      mutexContended: false,
      remoteHeadOid: null,
      snapshotId: null,
      sources: Object.freeze([]),
      retryableSourceKeys: Object.freeze([]),
      conflicts: Object.freeze([]),
      preservedPreviousState: true,
      realPublishVerified: REAL_PUBLISH_VERIFIED_FLAG,
      startedAt,
      finishedAt: new Date().toISOString(),
    });
  }

  const lockKey = resolveMutexKey(policy);
  if (ACTIVE_SYNC_MUTEXES.has(lockKey)) {
    return Object.freeze({
      status: 'skipped' as const,
      executed: false,
      reason: 'already-running' as const,
      mutexContended: true,
      remoteHeadOid: null,
      snapshotId: null,
      sources: Object.freeze([]),
      retryableSourceKeys: Object.freeze([]),
      conflicts: Object.freeze([]),
      preservedPreviousState: true,
      realPublishVerified: REAL_PUBLISH_VERIFIED_FLAG,
      startedAt,
      finishedAt: new Date().toISOString(),
    });
  }

  ACTIVE_SYNC_MUTEXES.add(lockKey);
  try {
    const publishBlockedReason = resolvePublishBlockedReason(policy);
    const restoreStore =
      policy.restoreStore ?? createRestoreStore(join(policy.stateDir, 'restore'));
    const bindingStore =
      policy.bindingStore ??
      (policy.bindings ? undefined : createBindingStore(join(policy.stateDir, 'bindings')));

    // 1. 只读拉取远端密文快照（零远端写入）
    let received: Awaited<ReturnType<GitHubStore['receiveSnapshot']>>;
    try {
      received = await policy.store.receiveSnapshot();
    } catch (err) {
      const errorCode =
        err instanceof SyncRepositoryError ? err.code : 'remote-unavailable';
      const isVerificationFailure =
        errorCode === 'invalid-snapshot' || errorCode === 'credential-leak-in-snapshot';
      return Object.freeze({
        status: 'failed' as const,
        executed: true,
        stage: isVerificationFailure ? ('verify-decrypt' as const) : ('fetch' as const),
        errorCode,
        mutexContended: false,
        remoteHeadOid: null,
        snapshotId: null,
        sources: Object.freeze([]),
        retryableSourceKeys: Object.freeze([]),
        conflicts: Object.freeze([]),
        preservedPreviousState: true,
        ...(publishBlockedReason ? { publishBlockedReason } : {}),
        realPublishVerified: REAL_PUBLISH_VERIFIED_FLAG,
        startedAt,
        finishedAt: new Date().toISOString(),
      });
    }

    if (received.snapshot === null) {
      return Object.freeze({
        status: 'noop' as const,
        executed: true,
        reason: 'remote-empty' as const,
        mutexContended: false,
        remoteHeadOid: received.head.headOid,
        snapshotId: null,
        sources: Object.freeze([]),
        retryableSourceKeys: Object.freeze([]),
        conflicts: Object.freeze([]),
        preservedPreviousState: true,
        ...(publishBlockedReason ? { publishBlockedReason } : {}),
        realPublishVerified: REAL_PUBLISH_VERIFIED_FLAG,
        startedAt,
        finishedAt: new Date().toISOString(),
      });
    }

    // 2. 整份认证解密与按来源暂存（认证失败零落地）
    try {
      await restoreStore.stageVerifiedSnapshot(received.snapshot, policy.decryptKey, {
        remoteHeadOid: received.head.headOid,
        openOptions: policy.openOptions,
      });
    } catch (err) {
      const errorCode = err instanceof RestoreError ? err.code : 'decryption-failed';
      return Object.freeze({
        status: 'failed' as const,
        executed: true,
        stage: 'verify-decrypt' as const,
        errorCode,
        mutexContended: false,
        remoteHeadOid: received.head.headOid,
        snapshotId: received.snapshot.snapshotId,
        sources: Object.freeze([]),
        retryableSourceKeys: Object.freeze([]),
        conflicts: Object.freeze([]),
        preservedPreviousState: true,
        ...(publishBlockedReason ? { publishBlockedReason } : {}),
        realPublishVerified: REAL_PUBLISH_VERIFIED_FLAG,
        startedAt,
        finishedAt: new Date().toISOString(),
      });
    }

    // 3. 逐来源校验绑定与身份并应用恢复（未绑定只暂存、失败不推进该源基线）
    const applied = await restoreStore.applyStagedRestore({
      bindingStore,
      bindings: policy.bindings,
      candidatesBySource: policy.candidatesBySource,
      onlySourceKeys: policy.onlySourceKeys,
      existingSyncRoots: policy.existingSyncRoots,
      faultInjector: policy.faultInjector,
    });

    return Object.freeze({
      status: classifyBatchStatus(applied.sources),
      executed: true,
      stage: 'apply' as const,
      mutexContended: false,
      remoteHeadOid: received.head.headOid,
      snapshotId: applied.snapshotId,
      sources: applied.sources,
      retryableSourceKeys: applied.retryableSourceKeys,
      conflicts: applied.conflicts,
      preservedPreviousState: true,
      ...(publishBlockedReason ? { publishBlockedReason } : {}),
      realPublishVerified: REAL_PUBLISH_VERIFIED_FLAG,
      startedAt,
      finishedAt: new Date().toISOString(),
    });
  } finally {
    ACTIVE_SYNC_MUTEXES.delete(lockKey);
  }
}

/** 创建可启动、暂停、恢复与互斥调度的定时同步控制器；无账号时绝不启动定时器。 */
export function createAutoSyncController(
  policy: SyncPolicy,
  options?: { readonly scheduler?: TimerScheduler },
): AutoSyncController {
  const scheduler = options?.scheduler ?? defaultTimerScheduler();
  const intervalMs = Math.max(
    MIN_SYNC_INTERVAL_MS,
    typeof policy.intervalMs === 'number' && Number.isFinite(policy.intervalMs)
      ? Math.floor(policy.intervalMs)
      : DEFAULT_SYNC_INTERVAL_MS,
  );

  let running = false;
  let paused = Boolean(policy.paused);
  let stopped = false;
  let timerHandle: unknown = null;
  let lastSkipReason: AutoSyncSkipReason | null = null;
  let lastResult: SyncResult | null = null;

  const clearTimer = (): void => {
    if (timerHandle !== null) {
      scheduler.clearInterval(timerHandle);
      timerHandle = null;
    }
  };

  const armTimer = (): void => {
    if (timerHandle !== null || stopped || paused || !policy.accountConnected || !policy.store || !policy.decryptKey) {
      return;
    }
    timerHandle = scheduler.setInterval(() => {
      void controller.triggerNow();
    }, intervalMs);
  };

  const controller: AutoSyncController = {
    start(): boolean {
      if (stopped) {
        return false;
      }
      if (!policy.accountConnected || !policy.store || !policy.decryptKey) {
        lastSkipReason = 'no-account';
        running = false;
        clearTimer();
        return false;
      }
      if (paused) {
        lastSkipReason = 'paused';
        running = true;
        clearTimer();
        return false;
      }
      running = true;
      armTimer();
      return true;
    },

    pause(): void {
      paused = true;
      lastSkipReason = 'paused';
      clearTimer();
    },

    resume(): boolean {
      if (stopped || !policy.accountConnected || !policy.store || !policy.decryptKey) {
        lastSkipReason = 'no-account';
        return false;
      }
      paused = false;
      running = true;
      armTimer();
      return true;
    },

    stop(): void {
      stopped = true;
      running = false;
      clearTimer();
    },

    async triggerNow(): Promise<SyncResult> {
      const effectivePolicy: SyncPolicy = {
        ...policy,
        paused: paused || stopped,
      };
      const result = await syncOnce(effectivePolicy);
      lastResult = result;
      if (result.reason) {
        lastSkipReason = result.reason;
      }
      return result;
    },

    getStatus(): AutoSyncControllerStatus {
      return Object.freeze({
        running,
        paused,
        timerActive: timerHandle !== null,
        accountConnected: policy.accountConnected,
        lastSkipReason,
        lastResult,
      });
    },
  };

  return controller;
}
