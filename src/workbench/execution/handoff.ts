import { createHash } from 'node:crypto';
import { lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import type { Ref } from '../contracts.js';
import type { Claim } from '../schedule/types.js';
import {
  checkPrivateDirectory,
  ensurePrivateDirectory,
  readPrivateFile,
  writePrivateFileAtomic,
} from '../storage.js';

export const HANDOFF_ERROR_CODES = Object.freeze([
  'invalid-ref',
  'invalid-handle',
  'invalid-root',
  'invalid-scope',
  'artifact-not-authorized',
  'artifact-not-found',
  'identity-mismatch',
  'scope-denied',
  'symlink-escape',
  'duplicate-handle',
  'store-corrupted',
] as const);

export type HandoffErrorCode = (typeof HANDOFF_ERROR_CODES)[number];

export class HandoffError extends Error {
  readonly code: HandoffErrorCode;

  constructor(code: HandoffErrorCode) {
    super(code);
    this.name = 'HandoffError';
    this.code = code;
  }
}

export interface AuthorizedLocation {
  readonly ref: Readonly<Ref>;
  readonly handle: string;
  readonly workspaceBindingId: string;
  readonly workspaceKey: string;
  readonly rootPath: string;
  readonly relativePath: string;
  readonly resolvedPath: string;
  readonly kind: 'file' | 'directory';
  readonly producerRef: Readonly<Ref>;
}

export interface AuthorizedArtifactRecord {
  readonly handle: string;
  readonly producerRef: Readonly<Ref>;
  readonly workspaceBindingId: string;
  readonly workspaceKey: string;
  readonly relativePath: string;
  readonly allowedConsumerTaskIds?: readonly string[];
}

export interface RegisterArtifactInput {
  readonly producerRef: Readonly<Ref>;
  readonly handle: string;
  readonly relativePath: string;
  readonly allowedConsumerTaskIds?: readonly string[];
}

export interface ArtifactRegistryOptions {
  readonly workspaceRoots: ReadonlyMap<string, string>;
  readonly persistHome?: string;
  readonly verifyAttemptActive?: (ref: Readonly<Ref>) => boolean;
  readonly authority?: symbol;
}

export interface TaskHandoffRef {
  readonly ref: Readonly<Ref>;
  readonly roleId: string;
  readonly roleInstanceId: string;
  readonly contextId: string;
  readonly phase: string;
  readonly workspaceBindingId: string;
  readonly workspaceKey: string;
  readonly readScopes: readonly string[];
  readonly writeScopes: readonly string[];
  readonly approvedArtifacts: readonly string[];
}

interface AuthorizedAttemptEntry {
  readonly ref: Readonly<Ref>;
  readonly roleId: string;
  readonly roleInstanceId: string;
  readonly contextId: string;
  readonly phase: string;
  readonly workspaceBindingId: string;
  readonly workspaceKey: string;
  readonly readScopes: readonly string[];
  readonly writeScopes: readonly string[];
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:/;
const WORKSPACE_HASH_LENGTH = 16;
const HANDOFF_FILE_NAME = 'local-handoff-artifacts.json';
const HANDOFF_SCHEMA_VERSION = 1;

const persistedIdSchema = z.string().regex(ID_PATTERN);
const persistedRefSchema = z.strictObject({
  projectId: persistedIdSchema,
  runId: persistedIdSchema,
  taskId: persistedIdSchema,
  attemptId: persistedIdSchema,
});
const persistedArtifactSchema = z.strictObject({
  handle: persistedIdSchema.refine(v => isOpaqueHandle(v)),
  producerRef: persistedRefSchema,
  workspaceBindingId: persistedIdSchema,
  workspaceKey: persistedIdSchema,
  relativePath: z.string().min(1),
  allowedConsumerTaskIds: z.array(persistedIdSchema).optional(),
});
const persistedHandoffFileSchema = z.strictObject({
  version: z.literal(HANDOFF_SCHEMA_VERSION),
  artifacts: z.array(persistedArtifactSchema),
});

interface BoundAttemptCapability {
  readonly registry: ArtifactRegistry;
  readonly attemptKey: string;
}

const authorizedCapabilities = new WeakMap<object, BoundAttemptCapability>();

export function isOpaqueHandle(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    ID_PATTERN.test(value) &&
    !value.includes('..') &&
    !value.includes('/') &&
    !value.includes('\\') &&
    !value.includes('\0')
  );
}

function isValidRef(ref: unknown): ref is Ref {
  if (!ref || typeof ref !== 'object') return false;
  const candidate = ref as Record<string, unknown>;
  return (
    typeof candidate.projectId === 'string' &&
    ID_PATTERN.test(candidate.projectId) &&
    typeof candidate.runId === 'string' &&
    ID_PATTERN.test(candidate.runId) &&
    typeof candidate.taskId === 'string' &&
    ID_PATTERN.test(candidate.taskId) &&
    typeof candidate.attemptId === 'string' &&
    ID_PATTERN.test(candidate.attemptId)
  );
}

function attemptKey(ref: Readonly<Ref>): string {
  return `${ref.projectId}\u0000${ref.runId}\u0000${ref.taskId}\u0000${ref.attemptId}`;
}

function artifactKey(projectId: string, runId: string, handle: string): string {
  return `${projectId}\u0000${runId}\u0000${handle}`;
}

function sameRef(a: Readonly<Ref>, b: Readonly<Ref>): boolean {
  return (
    a.projectId === b.projectId &&
    a.runId === b.runId &&
    a.taskId === b.taskId &&
    a.attemptId === b.attemptId
  );
}

function workspaceKeyForRealRoot(realRoot: string): string {
  const digest = createHash('sha256').update(realRoot).digest('hex').slice(0, WORKSPACE_HASH_LENGTH);
  return `ws-${digest}`;
}

function isWithinRoot(realRoot: string, candidatePath: string): boolean {
  const rel = relative(realRoot, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function normalizeScopeEntry(rawScope: string): string {
  const trimmed = rawScope.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\') || WINDOWS_DRIVE_PATTERN.test(trimmed)) {
    throw new HandoffError('invalid-scope');
  }
  if (isAbsolute(trimmed)) {
    throw new HandoffError('invalid-scope');
  }
  if (trimmed === '.' || trimmed === './') return '.';
  const stripped = trimmed.replace(/^\.\//, '').replace(/\/+$/, '');
  if (!stripped) return '.';
  const parts = stripped.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) {
    throw new HandoffError('invalid-scope');
  }
  return parts.join('/');
}

function normalizeRelativeArtifactPath(rawPath: string): string {
  if (
    typeof rawPath !== 'string' ||
    !rawPath ||
    rawPath.includes('\0') ||
    rawPath.includes('\\') ||
    WINDOWS_DRIVE_PATTERN.test(rawPath) ||
    isAbsolute(rawPath)
  ) {
    throw new HandoffError('invalid-scope');
  }
  const parts = rawPath.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) {
    throw new HandoffError('invalid-scope');
  }
  return parts.join('/');
}

function verifyAuthorizedRoot(
  workspaceRoots: ReadonlyMap<string, string>,
  bindingId: string,
  expectedWorkspaceKey: string,
): string {
  const raw = workspaceRoots.get(bindingId);
  if (!raw || !isAbsolute(raw) || raw.includes('\0')) {
    throw new HandoffError('invalid-root');
  }
  let realRoot: string;
  try {
    realRoot = realpathSync(raw);
    if (!statSync(realRoot).isDirectory()) {
      throw new HandoffError('invalid-root');
    }
  } catch (error) {
    if (error instanceof HandoffError) throw error;
    throw new HandoffError('invalid-root');
  }
  if (workspaceKeyForRealRoot(realRoot) !== expectedWorkspaceKey) {
    throw new HandoffError('invalid-root');
  }
  return realRoot;
}

function isWithinAllowedScopes(realRoot: string, resolvedPath: string, scopes: readonly string[]): boolean {
  if (scopes.length === 0) return false;
  const realRel = relative(realRoot, resolvedPath).split('\\').join('/');
  if (realRel.startsWith('..') || isAbsolute(realRel)) return false;

  // 只对照原批准的字面规范范围，绝不对 scope 再次 realpath 把软链目标当作授权根。
  for (const rawScope of scopes) {
    const scope = normalizeScopeEntry(rawScope);
    if (scope === '.') return true;
    if (realRel === scope || realRel.startsWith(`${scope}/`)) {
      return true;
    }
  }
  return false;
}

function resolveAndVerifyPath(
  realRoot: string,
  relativePath: string,
  allowedScopes: readonly string[],
): { readonly normalizedRel: string; readonly resolvedPath: string; readonly kind: 'file' | 'directory' } {
  const normalizedRel = normalizeRelativeArtifactPath(relativePath);
  const segments = normalizedRel.split('/');
  let current = realRoot;

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    const next = join(current, segment);
    let linkStat;
    try {
      linkStat = lstatSync(next);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') throw new HandoffError('artifact-not-found');
      throw new HandoffError('artifact-not-authorized');
    }

    if (linkStat.isSymbolicLink()) {
      let rawTarget: string;
      try {
        rawTarget = readlinkSync(next);
      } catch {
        throw new HandoffError('symlink-escape');
      }
      const lexicalTarget = resolve(current, rawTarget);
      if (!isWithinRoot(realRoot, lexicalTarget)) {
        throw new HandoffError('symlink-escape');
      }
      let realSegment: string;
      let targetStat;
      try {
        realSegment = realpathSync(next);
        if (!isWithinRoot(realRoot, realSegment)) {
          throw new HandoffError('symlink-escape');
        }
        targetStat = statSync(realSegment);
      } catch (error) {
        if (error instanceof HandoffError) throw error;
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code === 'ENOENT') {
          throw new HandoffError('artifact-not-found');
        }
        throw new HandoffError('symlink-escape');
      }
      // 中间目录段或目录本身是软链且跳转到其他路径时保守拒绝，防止用目录软链改写原批准范围。
      if (i < segments.length - 1 || targetStat.isDirectory()) {
        const expectedPrefix = segments.slice(0, i + 1).join('/');
        const actualPrefix = relative(realRoot, realSegment).split('\\').join('/');
        if (actualPrefix !== expectedPrefix) {
          throw new HandoffError('scope-denied');
        }
      }
    }
    current = next;
  }

  let resolvedPath: string;
  let finalStat;
  try {
    resolvedPath = realpathSync(current);
    finalStat = statSync(resolvedPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') throw new HandoffError('artifact-not-found');
    throw new HandoffError('artifact-not-authorized');
  }

  if (!isWithinRoot(realRoot, resolvedPath)) {
    throw new HandoffError('symlink-escape');
  }
  if (!finalStat.isFile() && !finalStat.isDirectory()) {
    throw new HandoffError('artifact-not-authorized');
  }
  if (!isWithinAllowedScopes(realRoot, resolvedPath, allowedScopes)) {
    throw new HandoffError('scope-denied');
  }

  return {
    normalizedRel,
    resolvedPath,
    kind: finalStat.isDirectory() ? 'directory' : 'file',
  };
}

export class ArtifactRegistry {
  readonly #workspaceRoots: ReadonlyMap<string, string>;
  readonly #persistHome?: string;
  readonly #persistFilePath?: string;
  readonly #verifyAttemptActive?: (ref: Readonly<Ref>) => boolean;
  readonly #authority: symbol;
  readonly #attempts = new Map<string, AuthorizedAttemptEntry>();
  readonly #artifacts = new Map<string, AuthorizedArtifactRecord>();
  #loadPromise?: Promise<void>;
  #persistenceCorrupted = false;
  #persistQueue: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(options: ArtifactRegistryOptions) {
    this.#workspaceRoots = options.workspaceRoots;
    this.#persistHome = options.persistHome;
    this.#persistFilePath = options.persistHome
      ? join(options.persistHome, HANDOFF_FILE_NAME)
      : undefined;
    this.#verifyAttemptActive = options.verifyAttemptActive;
    // 未提供权威令牌时默认生成实例私有符号，禁止外部自报 Claim 成为可信来源。
    this.#authority = options.authority ?? Symbol('baton-handoff-authority');
  }

  #assertAuthority(authority: symbol | undefined): void {
    if (authority !== this.#authority) {
      throw new HandoffError('artifact-not-authorized');
    }
  }

  authorizeAttempt(claim: Claim, authority?: symbol): void {
    this.#assertAuthority(authority);
    if (this.#closed) return;
    if (!isValidRef(claim.ref)) {
      throw new HandoffError('invalid-ref');
    }
    const key = attemptKey(claim.ref);
    const entry: AuthorizedAttemptEntry = Object.freeze({
      ref: Object.freeze({ ...claim.ref }),
      roleId: claim.roleId,
      roleInstanceId: claim.roleInstanceId,
      contextId: claim.contextId,
      phase: claim.phase,
      workspaceBindingId: claim.workspaceBindingId,
      workspaceKey: claim.workspaceKey,
      readScopes: Object.freeze([...claim.readScopes]),
      writeScopes: Object.freeze([...claim.writeScopes]),
    });
    this.#attempts.set(key, entry);
  }

  // 只向通过原会话实时鉴别的尝试签发绑定私有 WeakMap 能力的不可伪造 Ref，对象本身仅含四个公开字段。
  issueAuthorizedRef(ref: Readonly<Ref>, authority?: symbol): Readonly<Ref> {
    this.#assertAuthority(authority);
    if (this.#closed) {
      throw new HandoffError('artifact-not-authorized');
    }
    if (!isValidRef(ref)) {
      throw new HandoffError('invalid-ref');
    }
    const key = attemptKey(ref);
    const entry = this.#attempts.get(key);
    if (!entry) {
      throw new HandoffError('artifact-not-authorized');
    }
    if (this.#verifyAttemptActive && !this.#verifyAttemptActive(entry.ref)) {
      this.#attempts.delete(key);
      throw new HandoffError('artifact-not-authorized');
    }
    const tokenRef: Readonly<Ref> = Object.freeze({
      projectId: entry.ref.projectId,
      runId: entry.ref.runId,
      taskId: entry.ref.taskId,
      attemptId: entry.ref.attemptId,
    });
    authorizedCapabilities.set(tokenRef, Object.freeze({ registry: this, attemptKey: key }));
    return tokenRef;
  }

  revokeAttempt(ref: Ref, authority?: symbol): void {
    this.#assertAuthority(authority);
    if (!isValidRef(ref)) return;
    this.#attempts.delete(attemptKey(ref));
  }

  revokeRun(runId: string, authority?: symbol): void {
    this.#assertAuthority(authority);
    for (const [key, entry] of [...this.#attempts.entries()]) {
      if (entry.ref.runId === runId) {
        this.#attempts.delete(key);
      }
    }
    for (const [key, record] of [...this.#artifacts.entries()]) {
      if (record.producerRef.runId === runId) {
        this.#artifacts.delete(key);
      }
    }
  }

  registerArtifact(input: RegisterArtifactInput, authority?: symbol): AuthorizedArtifactRecord {
    this.#assertAuthority(authority);
    if (this.#closed) {
      throw new HandoffError('artifact-not-authorized');
    }
    if (this.#persistenceCorrupted) {
      throw new HandoffError('store-corrupted');
    }
    if (!isValidRef(input.producerRef)) {
      throw new HandoffError('invalid-ref');
    }
    if (!isOpaqueHandle(input.handle)) {
      throw new HandoffError('invalid-handle');
    }
    const producer = this.#attempts.get(attemptKey(input.producerRef));
    if (!producer) {
      throw new HandoffError('artifact-not-authorized');
    }
    if (input.allowedConsumerTaskIds !== undefined) {
      for (const taskId of input.allowedConsumerTaskIds) {
        if (typeof taskId !== 'string' || !ID_PATTERN.test(taskId)) {
          throw new HandoffError('invalid-ref');
        }
      }
    }

    const key = artifactKey(producer.ref.projectId, producer.ref.runId, input.handle);
    if (this.#artifacts.has(key)) {
      throw new HandoffError('duplicate-handle');
    }

    const realRoot = verifyAuthorizedRoot(
      this.#workspaceRoots,
      producer.workspaceBindingId,
      producer.workspaceKey,
    );
    const producerScopes = [...producer.writeScopes, ...producer.readScopes];
    const verified = resolveAndVerifyPath(realRoot, input.relativePath, producerScopes);

    const record: AuthorizedArtifactRecord = Object.freeze({
      handle: input.handle,
      producerRef: Object.freeze({ ...producer.ref }),
      workspaceBindingId: producer.workspaceBindingId,
      workspaceKey: producer.workspaceKey,
      relativePath: verified.normalizedRel,
      ...(input.allowedConsumerTaskIds !== undefined
        ? { allowedConsumerTaskIds: Object.freeze([...input.allowedConsumerTaskIds]) }
        : {}),
    });
    this.#artifacts.set(key, record);
    return record;
  }

  async registerAndPersistArtifact(
    input: RegisterArtifactInput,
    authority?: symbol,
  ): Promise<AuthorizedArtifactRecord> {
    this.#assertAuthority(authority);
    await this.#ensurePersistedLoaded();
    if (this.#persistenceCorrupted) {
      throw new HandoffError('store-corrupted');
    }
    const record = this.registerArtifact(input, authority);
    const key = artifactKey(record.producerRef.projectId, record.producerRef.runId, record.handle);
    try {
      await this.persist();
      return record;
    } catch (error) {
      this.#artifacts.delete(key);
      throw error;
    }
  }

  approvedHandlesFor(ref: Ref): readonly string[] {
    if (this.#closed || this.#persistenceCorrupted || !isValidRef(ref)) return Object.freeze([]);
    const consumer = this.#attempts.get(attemptKey(ref));
    if (!consumer) return Object.freeze([]);

    const handles: string[] = [];
    for (const record of this.#artifacts.values()) {
      if (
        record.producerRef.projectId !== consumer.ref.projectId ||
        record.producerRef.runId !== consumer.ref.runId ||
        record.workspaceBindingId !== consumer.workspaceBindingId ||
        record.workspaceKey !== consumer.workspaceKey
      ) {
        continue;
      }
      if (
        record.allowedConsumerTaskIds !== undefined &&
        !record.allowedConsumerTaskIds.includes(consumer.ref.taskId) &&
        !sameRef(record.producerRef, consumer.ref)
      ) {
        continue;
      }
      try {
        const realRoot = verifyAuthorizedRoot(
          this.#workspaceRoots,
          consumer.workspaceBindingId,
          consumer.workspaceKey,
        );
        resolveAndVerifyPath(realRoot, record.relativePath, consumer.readScopes);
        handles.push(record.handle);
      } catch {
        // 不符合当前尝试读范围或已被篡改/软链重定向的产物不列入批准句柄
      }
    }
    handles.sort();
    return Object.freeze(handles);
  }

  buildHandoffRef(claim: Claim, authority?: symbol): TaskHandoffRef {
    this.authorizeAttempt(claim, authority);
    return Object.freeze({
      ref: Object.freeze({ ...claim.ref }),
      roleId: claim.roleId,
      roleInstanceId: claim.roleInstanceId,
      contextId: claim.contextId,
      phase: claim.phase,
      workspaceBindingId: claim.workspaceBindingId,
      workspaceKey: claim.workspaceKey,
      readScopes: Object.freeze([...claim.readScopes]),
      writeScopes: Object.freeze([...claim.writeScopes]),
      approvedArtifacts: this.approvedHandlesFor(claim.ref),
    });
  }

  resolveArtifact(ref: Ref, handle: string): AuthorizedLocation {
    if (this.#closed) {
      throw new HandoffError('artifact-not-authorized');
    }
    if (this.#persistenceCorrupted) {
      throw new HandoffError('store-corrupted');
    }
    if (!isValidRef(ref)) {
      throw new HandoffError('invalid-ref');
    }
    if (!isOpaqueHandle(handle)) {
      throw new HandoffError('invalid-handle');
    }

    // 仅接受由已鉴别原尝试签发的受信能力引用；复制真实 Ref 四字段的普通对象当场拒绝。
    const capability = authorizedCapabilities.get(ref);
    const key = attemptKey(ref);
    if (!capability || capability.registry !== this || capability.attemptKey !== key) {
      throw new HandoffError('artifact-not-authorized');
    }

    const consumer = this.#attempts.get(key);
    if (!consumer) {
      throw new HandoffError('artifact-not-authorized');
    }
    if (this.#verifyAttemptActive && !this.#verifyAttemptActive(consumer.ref)) {
      this.#attempts.delete(key);
      throw new HandoffError('artifact-not-authorized');
    }

    const record = this.#artifacts.get(artifactKey(ref.projectId, ref.runId, handle));
    if (!record) {
      throw new HandoffError('artifact-not-authorized');
    }
    if (
      record.workspaceBindingId !== consumer.workspaceBindingId ||
      record.workspaceKey !== consumer.workspaceKey
    ) {
      throw new HandoffError('identity-mismatch');
    }
    if (
      record.allowedConsumerTaskIds !== undefined &&
      !record.allowedConsumerTaskIds.includes(consumer.ref.taskId) &&
      !sameRef(record.producerRef, consumer.ref)
    ) {
      throw new HandoffError('artifact-not-authorized');
    }

    const realRoot = verifyAuthorizedRoot(
      this.#workspaceRoots,
      consumer.workspaceBindingId,
      consumer.workspaceKey,
    );
    const verified = resolveAndVerifyPath(realRoot, record.relativePath, consumer.readScopes);

    return Object.freeze({
      ref: Object.freeze({ ...consumer.ref }),
      handle: record.handle,
      workspaceBindingId: consumer.workspaceBindingId,
      workspaceKey: consumer.workspaceKey,
      rootPath: realRoot,
      relativePath: verified.normalizedRel,
      resolvedPath: verified.resolvedPath,
      kind: verified.kind,
      producerRef: Object.freeze({ ...record.producerRef }),
    });
  }

  isArtifactAuthorizedForUnit(params: {
    readonly projectId: string;
    readonly runId: string;
    readonly taskId: string;
    readonly handle: string;
    readonly workspaceBindingId: string;
    readonly workspaceKey: string;
    readonly readScopes: readonly string[];
  }): boolean {
    if (this.#closed || this.#persistenceCorrupted || !isOpaqueHandle(params.handle)) return false;
    const record = this.#artifacts.get(artifactKey(params.projectId, params.runId, params.handle));
    if (!record) return false;
    if (
      record.workspaceBindingId !== params.workspaceBindingId ||
      record.workspaceKey !== params.workspaceKey
    ) {
      return false;
    }
    if (
      record.allowedConsumerTaskIds !== undefined &&
      !record.allowedConsumerTaskIds.includes(params.taskId) &&
      record.producerRef.taskId !== params.taskId
    ) {
      return false;
    }
    try {
      const realRoot = verifyAuthorizedRoot(
        this.#workspaceRoots,
        params.workspaceBindingId,
        params.workspaceKey,
      );
      resolveAndVerifyPath(realRoot, record.relativePath, params.readScopes);
      return true;
    } catch {
      return false;
    }
  }

  async #ensurePersistedLoaded(): Promise<void> {
    if (!this.#persistHome || !this.#persistFilePath || this.#closed) return;
    if (!this.#loadPromise) {
      const persistHome = this.#persistHome;
      const persistFilePath = this.#persistFilePath;
      this.#loadPromise = (async () => {
        let raw: Buffer;
        try {
          await checkPrivateDirectory(persistHome);
          raw = await readPrivateFile(persistFilePath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return;
          this.#persistenceCorrupted = true;
          return;
        }
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(raw.toString('utf8'));
        } catch {
          this.#persistenceCorrupted = true;
          return;
        }
        const parsed = persistedHandoffFileSchema.safeParse(parsedJson);
        if (!parsed.success) {
          this.#persistenceCorrupted = true;
          return;
        }
        const staged: Array<{ readonly key: string; readonly record: AuthorizedArtifactRecord }> = [];
        const seen = new Set<string>();
        for (const item of parsed.data.artifacts) {
          let normalizedRel: string;
          try {
            normalizedRel = normalizeRelativeArtifactPath(item.relativePath);
          } catch {
            this.#persistenceCorrupted = true;
            return;
          }
          const key = artifactKey(item.producerRef.projectId, item.producerRef.runId, item.handle);
          if (seen.has(key)) {
            this.#persistenceCorrupted = true;
            return;
          }
          seen.add(key);
          staged.push({
            key,
            record: Object.freeze({
              handle: item.handle,
              producerRef: Object.freeze({ ...item.producerRef }),
              workspaceBindingId: item.workspaceBindingId,
              workspaceKey: item.workspaceKey,
              relativePath: normalizedRel,
              ...(item.allowedConsumerTaskIds !== undefined
                ? { allowedConsumerTaskIds: Object.freeze([...item.allowedConsumerTaskIds]) }
                : {}),
            }),
          });
        }
        for (const { key, record } of staged) {
          if (!this.#artifacts.has(key)) {
            this.#artifacts.set(key, record);
          }
        }
      })();
    }
    await this.#loadPromise;
  }

  async loadPersisted(): Promise<void> {
    await this.#ensurePersistedLoaded();
    if (this.#persistenceCorrupted) {
      throw new HandoffError('store-corrupted');
    }
  }

  async persist(): Promise<void> {
    if (!this.#persistHome || !this.#persistFilePath || this.#closed) {
      return;
    }
    // 写盘前必先加载磁盘既有记录，避免冷启动后新建运行覆盖丢失旧运行尚未重附着的授权。
    await this.#ensurePersistedLoaded();
    if (this.#persistenceCorrupted) {
      throw new HandoffError('store-corrupted');
    }
    const home = this.#persistHome;
    const filePath = this.#persistFilePath;
    const write = async () => {
      if (this.#closed) return;
      if (this.#persistenceCorrupted) {
        throw new HandoffError('store-corrupted');
      }
      await ensurePrivateDirectory(home);
      const artifacts = [...this.#artifacts.values()].map(rec => ({
        handle: rec.handle,
        producerRef: { ...rec.producerRef },
        workspaceBindingId: rec.workspaceBindingId,
        workspaceKey: rec.workspaceKey,
        relativePath: rec.relativePath,
        ...(rec.allowedConsumerTaskIds !== undefined
          ? { allowedConsumerTaskIds: [...rec.allowedConsumerTaskIds] }
          : {}),
      }));
      await writePrivateFileAtomic(
        filePath,
        JSON.stringify({ version: HANDOFF_SCHEMA_VERSION, artifacts }),
      );
    };
    const next = this.#persistQueue.catch(() => {}).then(write);
    this.#persistQueue = next.catch(() => {});
    await next;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#attempts.clear();
    this.#artifacts.clear();
  }
}

export function resolveArtifact(
  ref: Ref,
  handle: string,
  registry?: ArtifactRegistry,
): AuthorizedLocation {
  if (registry) {
    return registry.resolveArtifact(ref, handle);
  }
  if (!isValidRef(ref)) {
    throw new HandoffError('invalid-ref');
  }
  if (!isOpaqueHandle(handle)) {
    throw new HandoffError('invalid-handle');
  }
  const capability = authorizedCapabilities.get(ref);
  if (!capability || capability.attemptKey !== attemptKey(ref)) {
    throw new HandoffError('artifact-not-authorized');
  }
  return capability.registry.resolveArtifact(ref, handle);
}
