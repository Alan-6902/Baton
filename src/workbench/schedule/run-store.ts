import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { FRAME_REASON_CODES, FRAME_SOURCES, FRAME_STATES } from '../contracts.js';
import {
  checkPrivateDirectory,
  ensurePrivateDirectory,
  readPrivateFile,
  writePrivateFileAtomic,
} from '../storage.js';
import {
  BACKENDS,
  CLI_IDS,
  PERMISSIONS,
  RUN_PLAN_SCHEMA_VERSION,
  RUN_SNAPSHOT_VERSION,
  SERIALIZATION_REASONS,
  STEP_ENTRIES,
  UNIT_SCHEDULE_STATES,
  ScheduleError,
  type PersistedRunSnapshot,
} from './types.js';

const RUNS_DIR_NAME = 'runs';
const RUN_FILE_SUFFIX = '.json';
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CHECKSUM_PATTERN = /^[0-9a-f]{64}$/;
const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:/;

const idSchema = z.string().regex(ID_PATTERN);
const versionSchema = z.string().regex(VERSION_PATTERN);
const positiveCounter = z.number().int().safe().positive();
const nonNegativeCounter = z.number().int().safe().nonnegative();

const scopeSchema = z.string().refine(
  value =>
    value.length > 0 &&
    value.trim() === value &&
    !value.includes('\0') &&
    !value.includes('\r') &&
    !value.includes('\n') &&
    !value.includes('\\') &&
    !value.startsWith('/') &&
    !value.startsWith('~') &&
    !WINDOWS_DRIVE_PATTERN.test(value) &&
    value.split('/').every(segment => segment !== '' && segment !== '..'),
);

const projectRefSchema = z.strictObject({
  projectId: idSchema,
  rootBindingId: idSchema,
});

const refSchema = z.strictObject({
  projectId: idSchema,
  runId: idSchema,
  taskId: idSchema,
  attemptId: idSchema,
});

const serializedConstraintSchema = z.strictObject({
  afterUnitId: idSchema,
  reason: z.enum(SERIALIZATION_REASONS),
});

const runUnitSchema = z.strictObject({
  unitId: idSchema,
  stepId: idSchema,
  phase: idSchema,
  roleId: idSchema,
  roleInstanceId: idSchema,
  contextId: idSchema,
  cli: z.enum(CLI_IDS),
  modelGroup: idSchema,
  entry: z.enum(STEP_ENTRIES),
  dependsOn: z.array(idSchema),
  explicitDependsOn: z.array(idSchema),
  serializedAfter: z.array(serializedConstraintSchema),
  permissions: z.array(z.enum(PERMISSIONS)).min(1),
  rootSafe: z.boolean(),
  workspaceBindingId: idSchema,
  workspaceKey: idSchema,
  readScopes: z.array(scopeSchema),
  writeScopes: z.array(scopeSchema),
});

const runPlanVersionsSchema = z.strictObject({
  planSchemaVersion: z.literal(RUN_PLAN_SCHEMA_VERSION),
  flowId: idSchema,
  flowVersion: versionSchema,
  teamId: idSchema,
  teamVersion: versionSchema,
  rulesVersion: versionSchema.optional(),
});

const compiledParallelGroupSchema = z.strictObject({
  id: idSchema,
  unitIds: z.array(idSchema).min(1),
});

export const persistedRunPlanSchema = z.strictObject({
  runId: idSchema,
  backend: z.enum(BACKENDS),
  project: projectRefSchema,
  versions: runPlanVersionsSchema,
  parallelGroups: z.array(compiledParallelGroupSchema),
  units: z.array(runUnitSchema).min(1),
});

const persistedAttemptSchema = z.strictObject({
  ref: refSchema,
  backend: z.enum(BACKENDS),
  roleId: idSchema,
  roleInstanceId: idSchema,
  contextId: idSchema,
  phase: idSchema,
  cli: z.enum(CLI_IDS),
  modelGroup: idSchema,
  permissions: z.array(z.enum(PERMISSIONS)).min(1),
  rootSafe: z.boolean(),
  workspaceBindingId: idSchema,
  workspaceKey: idSchema,
  readScopes: z.array(scopeSchema),
  writeScopes: z.array(scopeSchema),
  ownerEpoch: positiveCounter,
  requestId: idSchema,
  claimedAt: nonNegativeCounter,
  state: z.enum(FRAME_STATES),
  lastSeq: nonNegativeCounter,
  lastSource: z.enum(FRAME_SOURCES).optional(),
  lastObservedAt: nonNegativeCounter.optional(),
  reasonCode: z.enum(FRAME_REASON_CODES).optional(),
  configuredModelRef: idSchema.optional(),
  actualModelRef: idSchema.optional(),
  jumpRef: idSchema.optional(),
});

const persistedTaskStateSchema = z.strictObject({
  state: z.enum(UNIT_SCHEDULE_STATES),
  currentAttemptId: idSchema.optional(),
});

const persistedRequestBindingSchema = z.strictObject({
  taskId: idSchema,
  attemptId: idSchema,
});

const persistedRunSnapshotSchema = z.strictObject({
  version: z.literal(RUN_SNAPSHOT_VERSION),
  generation: positiveCounter,
  ownerEpoch: positiveCounter,
  runId: idSchema,
  plan: persistedRunPlanSchema,
  tasks: z.record(idSchema, persistedTaskStateSchema),
  attempts: z.record(idSchema, persistedAttemptSchema),
  requests: z.record(idSchema, persistedRequestBindingSchema),
  joinTriggers: z.array(idSchema),
  manualApprovals: z.array(idSchema),
});

const storedRunSnapshotSchema = persistedRunSnapshotSchema.extend({
  checksum: z.string().regex(CHECKSUM_PATTERN),
});

function computeChecksum(snapshot: PersistedRunSnapshot): string {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

function cloneSnapshot(snapshot: PersistedRunSnapshot): PersistedRunSnapshot {
  return structuredClone(snapshot);
}

function validateSnapshotObject(raw: unknown, expectedRunId?: string): PersistedRunSnapshot {
  const parsed = persistedRunSnapshotSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ScheduleError('invalid-run-snapshot');
  }
  const snapshot = parsed.data;
  if (snapshot.plan.runId !== snapshot.runId) {
    throw new ScheduleError('invalid-run-snapshot');
  }
  if (expectedRunId !== undefined && snapshot.runId !== expectedRunId) {
    throw new ScheduleError('invalid-run-snapshot');
  }

  const unitIds = new Set(snapshot.plan.units.map(unit => unit.unitId));
  for (const [taskId, taskState] of Object.entries(snapshot.tasks)) {
    if (!unitIds.has(taskId)) {
      throw new ScheduleError('invalid-run-snapshot');
    }
    if (taskState.currentAttemptId !== undefined && !snapshot.attempts[taskState.currentAttemptId]) {
      throw new ScheduleError('invalid-run-snapshot');
    }
  }
  for (const [attemptId, attempt] of Object.entries(snapshot.attempts)) {
    if (
      attempt.ref.attemptId !== attemptId ||
      attempt.ref.runId !== snapshot.runId ||
      attempt.ref.projectId !== snapshot.plan.project.projectId ||
      !unitIds.has(attempt.ref.taskId)
    ) {
      throw new ScheduleError('invalid-run-snapshot');
    }
  }
  for (const [requestId, binding] of Object.entries(snapshot.requests)) {
    const attempt = snapshot.attempts[binding.attemptId];
    if (
      !unitIds.has(binding.taskId) ||
      !attempt ||
      attempt.ref.taskId !== binding.taskId ||
      attempt.requestId !== requestId
    ) {
      throw new ScheduleError('invalid-run-snapshot');
    }
  }
  for (const unitId of snapshot.joinTriggers) {
    if (!unitIds.has(unitId)) throw new ScheduleError('invalid-run-snapshot');
  }
  for (const unitId of snapshot.manualApprovals) {
    if (!unitIds.has(unitId)) throw new ScheduleError('invalid-run-snapshot');
  }

  return snapshot;
}

function mapFsError(error: unknown, writePhase: boolean): ScheduleError {
  if (error instanceof ScheduleError) return error;
  if (error instanceof Error) {
    if (error.message === 'unsafe-directory' || error.message === 'unsafe-file') {
      return new ScheduleError('unsafe-store');
    }
  }
  return new ScheduleError(writePhase ? 'store-write-failed' : 'invalid-run-snapshot');
}

export interface RunStoreTransactionContext {
  readonly runs: ReadonlyMap<string, PersistedRunSnapshot>;
  putRun(snapshot: PersistedRunSnapshot): void;
}

/**
 * 单一持锁服务边界内的版本化运行状态存储：
 * - 全局串行互斥锁覆盖全部运行，确保跨运行活跃写租约与请求去重在同一临界区完成；
 * - 按运行落盘受限权限（0700/0600）原子快照，附严格递增代次与 SHA-256 校验和；
 * - 只读访问不建目录，写失败不提交内存状态也不覆盖已有快照。
 */
export class RunStore {
  readonly storeDir: string;
  readonly #runsDir: string;
  #queue: Promise<void> = Promise.resolve();
  #cache: Map<string, PersistedRunSnapshot> | null = null;

  constructor(storeDir: string) {
    if (!isAbsolute(storeDir) || storeDir.includes('\0')) {
      throw new ScheduleError('unsafe-store');
    }
    this.storeDir = storeDir;
    this.#runsDir = join(storeDir, RUNS_DIR_NAME);
  }

  #runFilePath(runId: string): string {
    if (!ID_PATTERN.test(runId)) {
      throw new ScheduleError('invalid-run-snapshot');
    }
    return join(this.#runsDir, `${runId}${RUN_FILE_SUFFIX}`);
  }

  async #readRunFile(filePath: string, expectedRunId?: string): Promise<PersistedRunSnapshot> {
    let bytes: Buffer;
    try {
      bytes = await readPrivateFile(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw error;
      }
      throw mapFsError(error, false);
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new ScheduleError('invalid-run-snapshot');
    }

    const stored = storedRunSnapshotSchema.safeParse(rawJson);
    if (!stored.success) {
      throw new ScheduleError('invalid-run-snapshot');
    }
    const { checksum: expectedChecksum, ...payload } = stored.data;
    const validated = validateSnapshotObject(payload, expectedRunId);
    if (computeChecksum(validated) !== expectedChecksum) {
      throw new ScheduleError('invalid-run-snapshot');
    }
    return validated;
  }

  async #loadAllFromDisk(): Promise<Map<string, PersistedRunSnapshot>> {
    try {
      await checkPrivateDirectory(this.storeDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return new Map();
      }
      throw mapFsError(error, false);
    }

    try {
      await checkPrivateDirectory(this.#runsDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return new Map();
      }
      throw mapFsError(error, false);
    }

    let entries: string[];
    try {
      entries = await fs.readdir(this.#runsDir);
    } catch (error) {
      throw mapFsError(error, false);
    }

    const loaded = new Map<string, PersistedRunSnapshot>();
    for (const entry of entries.sort()) {
      // 忽略未提交的临时文件，绝不从未提交临时文件恢复。
      if (entry.startsWith('.') || !entry.endsWith(RUN_FILE_SUFFIX)) {
        continue;
      }
      const runIdFromName = entry.slice(0, -RUN_FILE_SUFFIX.length);
      if (!ID_PATTERN.test(runIdFromName)) {
        throw new ScheduleError('invalid-run-snapshot');
      }
      const snapshot = await this.#readRunFile(join(this.#runsDir, entry), runIdFromName);
      loaded.set(snapshot.runId, snapshot);
    }
    return loaded;
  }

  async #ensureLoaded(): Promise<Map<string, PersistedRunSnapshot>> {
    if (this.#cache === null) {
      this.#cache = await this.#loadAllFromDisk();
    }
    return this.#cache;
  }

  async #runSerialized<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.#queue;
    let release!: () => void;
    this.#queue = new Promise<void>(resolve => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }

  async transact<T>(fn: (tx: RunStoreTransactionContext) => T | Promise<T>): Promise<T> {
    return this.#runSerialized(async () => {
      const committedCache = await this.#ensureLoaded();
      const workingRuns = new Map<string, PersistedRunSnapshot>();
      for (const [runId, snapshot] of committedCache) {
        workingRuns.set(runId, cloneSnapshot(snapshot));
      }

      const dirtyRunIds = new Set<string>();
      const tx: RunStoreTransactionContext = {
        runs: workingRuns,
        putRun(snapshot: PersistedRunSnapshot) {
          const expectedPrevGeneration = committedCache.get(snapshot.runId)?.generation ?? 0;
          const validated = validateSnapshotObject(
            {
              ...cloneSnapshot(snapshot),
              version: RUN_SNAPSHOT_VERSION,
              generation: expectedPrevGeneration + 1,
            },
            snapshot.runId,
          );
          workingRuns.set(validated.runId, validated);
          dirtyRunIds.add(validated.runId);
        },
      };

      const result = await fn(tx);

      if (dirtyRunIds.size === 0) {
        return result;
      }

      try {
        await ensurePrivateDirectory(this.storeDir);
        await ensurePrivateDirectory(this.#runsDir);
      } catch (error) {
        throw mapFsError(error, true);
      }

      const newlyCommitted = new Map<string, PersistedRunSnapshot>();

      for (const runId of [...dirtyRunIds].sort()) {
        const draft = workingRuns.get(runId);
        if (!draft) continue;
        const filePath = this.#runFilePath(runId);
        const expectedPrev = committedCache.get(runId);
        const expectedPrevGeneration = expectedPrev?.generation ?? 0;

        // 写前复核磁盘文件，防止覆盖外部损坏文件或更高代次快照。
        let diskCurrent: PersistedRunSnapshot | undefined;
        try {
          diskCurrent = await this.#readRunFile(filePath, runId);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw error;
          }
        }
        if (diskCurrent) {
          if (diskCurrent.generation !== expectedPrevGeneration) {
            throw new ScheduleError('snapshot-conflict');
          }
        } else if (expectedPrevGeneration > 0) {
          throw new ScheduleError('snapshot-conflict');
        }

        const nextSnapshot = validateSnapshotObject(
          {
            ...draft,
            version: RUN_SNAPSHOT_VERSION,
            generation: expectedPrevGeneration + 1,
          },
          runId,
        );
        const checksum = computeChecksum(nextSnapshot);

        try {
          await writePrivateFileAtomic(filePath, JSON.stringify({ ...nextSnapshot, checksum }));
        } catch (error) {
          throw mapFsError(error, true);
        }

        newlyCommitted.set(runId, nextSnapshot);
      }

      for (const [runId, snapshot] of newlyCommitted) {
        committedCache.set(runId, snapshot);
      }

      return result;
    });
  }

  async readRun(runId: string): Promise<PersistedRunSnapshot | undefined> {
    if (!ID_PATTERN.test(runId)) {
      throw new ScheduleError('invalid-run-snapshot');
    }
    return this.#runSerialized(async () => {
      const cache = await this.#ensureLoaded();
      const found = cache.get(runId);
      return found ? cloneSnapshot(found) : undefined;
    });
  }

  async listRuns(): Promise<readonly PersistedRunSnapshot[]> {
    return this.#runSerialized(async () => {
      const cache = await this.#ensureLoaded();
      return [...cache.values()].map(cloneSnapshot);
    });
  }
}
