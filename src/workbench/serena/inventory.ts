// Serena 完全只读检查：物理上仅导入只读文件系统原语，零写入、零清理、零修复、零启停、零默认宿主扫描。
import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { projectSchema } from '../config/discover.js';
import type { ProjectRef } from '../contracts.js';

export const SERENA_HOST_IDS = ['claude', 'cursor', 'codex', 'pi', 'kiro', 'agy'] as const;
export type SerenaHostId = (typeof SERENA_HOST_IDS)[number];

const MAX_REGISTRY_BYTES = 1024 * 1024; // 1 MiB，遵循原生准入登记文件大小上限
const REQUIRED_FILE_MODE = 0o600;
const LANGUAGE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]{0,31}$/;
const SERVICE_LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PARTIAL_STATUS_MARKERS = new Set(['partial', 'registering', 'incomplete', 'pending']);

const portSchema = z.number().int().min(1).max(65535);
const desiredStateSchema = z.enum(['running', 'stopped']);
const exemptionsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  roots: z.array(z.string()),
});
const processProbeSchema = z.strictObject({
  root: z.string(),
  port: portSchema,
  state: z.enum(['running', 'stopped', 'unknown']),
});
const hostProbeItemSchema = z.strictObject({
  host: z.enum(SERENA_HOST_IDS),
  root: z.string(),
  state: z.enum(['connected', 'disconnected', 'mismatched', 'unknown']),
  configuredPort: portSchema.optional(),
});
const hostProbeListSchema = z.array(hostProbeItemSchema);
const semanticsProbeSchema = z.strictObject({
  root: z.string(),
  port: portSchema,
  status: z.enum(['available', 'unavailable', 'unknown']),
  matched: z.boolean(),
});

export type SerenaRootState =
  | 'valid'
  | 'offline-or-missing'
  | 'permission-denied'
  | 'symlink-rejected'
  | 'invalid-root'
  | 'wrong-root'
  | 'unverified';

export type SerenaAdmissionState =
  | 'registered'
  | 'unregistered'
  | 'exempted'
  | 'partial'
  | 'duplicate-port'
  | 'duplicate-root'
  | 'invalid-registry'
  | 'invalid-exemptions'
  | 'permission-denied'
  | 'unverified';

export type SerenaDesiredState = 'running' | 'stopped' | 'unknown';
export type SerenaProcessState = 'running' | 'stopped' | 'unknown' | 'unverified';
export type SerenaHostState = 'connected' | 'disconnected' | 'mismatched' | 'unknown' | 'unverified';
export type SerenaSemanticsState = 'available' | 'unavailable' | 'root-mismatch' | 'unknown' | 'unverified';

export type SerenaOverallState =
  | 'ready'
  | 'stopped'
  | 'not-registered'
  | 'exempted'
  | 'offline-volume'
  | 'permission-denied'
  | 'degraded'
  | 'unverified';

export interface SerenaHostProbeItem {
  readonly host: SerenaHostId;
  readonly root: string;
  readonly state: 'connected' | 'disconnected' | 'mismatched' | 'unknown';
  readonly configuredPort?: number;
}

export interface SerenaHostConnectionEntry {
  readonly host: SerenaHostId;
  readonly state: SerenaHostState;
  readonly expectedPort?: number;
  readonly configuredPort?: number;
}

export interface SerenaReadOnlyAccess {
  readonly selectedRoot: string;
  readonly projectId: string;
  readonly stateDir: string;
  readonly registryFile: string;
  readonly exemptionsFile?: string;
  readonly volumeState?: 'online' | 'offline';
  /** 可选：隔离测试样例边界，仅允许在其内核实白名单条目存在性，绝不访问边界外任意路径。 */
  readonly sandboxRoot?: string;
  /** 可选：服务侧受信只读已知项目根投影，用于零磁盘访问核实白名单条目。 */
  readonly knownRoots?: readonly string[];
  probeProcess?(project: ProjectRef, port: number): Promise<unknown>;
  probeHosts?(project: ProjectRef, port: number): Promise<unknown>;
  probeSemantics?(project: ProjectRef, port: number): Promise<unknown>;
}

export interface SerenaAdmissionFact {
  readonly state: SerenaAdmissionState;
  readonly port?: number;
  readonly desiredState?: SerenaDesiredState;
  readonly languages?: readonly string[];
  readonly serviceLabel?: string;
  readonly duplicatePorts?: readonly number[];
  readonly unsafePermissions?: boolean;
  readonly preservedRecord: boolean;
}

export interface SerenaFacts {
  readonly readOnly: true;
  readonly mutations: 0;
  readonly rootState: SerenaRootState;
  readonly project?: ProjectRef;
  readonly overall: SerenaOverallState;
  readonly reasonCode: string;
  readonly admission: SerenaAdmissionFact;
  readonly process: {
    readonly state: SerenaProcessState;
    readonly observedVia: 'trusted-probe' | 'none';
  };
  readonly hostConnection: {
    readonly state: SerenaHostState;
    readonly hosts: readonly SerenaHostConnectionEntry[];
  };
  readonly semantics: {
    readonly state: SerenaSemanticsState;
  };
}

function isErrno(error: unknown, ...codes: string[]): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && codes.includes(String((error as NodeJS.ErrnoException).code)));
}

function isSafeAbsolutePath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0') && isAbsolute(value);
}

function isCanonicalAbsolutePath(value: unknown): value is string {
  return isSafeAbsolutePath(value) && resolve(value) === value;
}

function isForbiddenNonProjectRoot(candidate: string): boolean {
  const normalized = resolve(candidate);
  const home = resolve(homedir());
  return dirname(normalized) === normalized
    || normalized === home
    || normalized === join(home, 'Desktop')
    || normalized === join(home, 'Downloads')
    || normalized === join(home, 'cache');
}

function isOwnedByCurrentUser(uid: bigint): boolean {
  return typeof process.getuid === 'function' ? uid === BigInt(process.getuid()) : true;
}

/**
 * 自顶向下逐段检查给定绝对路径的所有已存在前缀（含自身）均不含符号链接。
 * 防止 O_NOFOLLOW 仅检查末段而放行父目录软链逃逸。
 */
async function checkChainNoSymlinks(targetPath: string): Promise<'ok' | 'missing' | 'symlink' | 'permission-denied' | 'invalid'> {
  if (!isCanonicalAbsolutePath(targetPath)) return 'invalid';
  const parts = targetPath.split(sep).filter(Boolean);
  let cursor: string = sep;
  for (let i = 0; i < parts.length; i++) {
    cursor = join(cursor, parts[i]!);
    try {
      const info = await lstat(cursor, { bigint: true });
      if (info.isSymbolicLink()) return 'symlink';
      if (i < parts.length - 1 && !info.isDirectory()) return 'invalid';
    } catch (error) {
      if (isErrno(error, 'ENOENT')) {
        // 尚不存在的末段/子段不算软链，由调用方按 missing 处理
        return 'missing';
      }
      if (isErrno(error, 'EACCES', 'EPERM')) return 'permission-denied';
      return 'invalid';
    }
  }
  return 'ok';
}

function makeUnverified(
  rootState: SerenaRootState,
  reasonCode: string,
  project?: ProjectRef,
  admission?: SerenaAdmissionFact,
): SerenaFacts {
  return Object.freeze({
    readOnly: true,
    mutations: 0,
    rootState,
    ...(project ? { project } : {}),
    overall: 'unverified',
    reasonCode,
    admission: Object.freeze(admission ?? { state: 'unverified' as const, preservedRecord: false }),
    process: Object.freeze({ state: 'unverified', observedVia: 'none' }),
    hostConnection: Object.freeze({ state: 'unverified', hosts: Object.freeze([]) }),
    semantics: Object.freeze({ state: 'unverified' }),
  });
}

type RootCheckResult =
  | { readonly state: 'valid'; readonly canonicalRoot: string; readonly identity: string }
  | { readonly state: Exclude<SerenaRootState, 'valid' | 'unverified'> };

async function inspectProjectRoot(input: string, selectedRoot: string, volumeState?: 'online' | 'offline'): Promise<RootCheckResult> {
  if (!isSafeAbsolutePath(input) || !isSafeAbsolutePath(selectedRoot)) {
    return { state: 'invalid-root' };
  }
  if (isForbiddenNonProjectRoot(input) || isForbiddenNonProjectRoot(selectedRoot)) {
    return { state: 'invalid-root' };
  }
  if (!isCanonicalAbsolutePath(input)) {
    return { state: 'invalid-root' };
  }

  const chain = await checkChainNoSymlinks(input);
  if (chain === 'symlink') return { state: 'symlink-rejected' };
  if (chain === 'permission-denied') {
    return resolve(input) === resolve(selectedRoot) ? { state: 'permission-denied' } : { state: 'wrong-root' };
  }
  if (chain === 'invalid') return { state: 'invalid-root' };
  if (chain === 'missing') {
    return resolve(input) === resolve(selectedRoot) ? { state: 'offline-or-missing' } : { state: 'wrong-root' };
  }

  let stat;
  try {
    stat = await lstat(input, { bigint: true });
  } catch (error) {
    if (isErrno(error, 'ENOENT')) {
      return resolve(input) === resolve(selectedRoot) ? { state: 'offline-or-missing' } : { state: 'wrong-root' };
    }
    if (isErrno(error, 'EACCES', 'EPERM')) {
      return resolve(input) === resolve(selectedRoot) ? { state: 'permission-denied' } : { state: 'wrong-root' };
    }
    return { state: 'invalid-root' };
  }
  if (stat.isSymbolicLink()) return { state: 'symlink-rejected' };
  if (!stat.isDirectory()) return { state: 'invalid-root' };

  let canonicalRoot: string;
  try {
    canonicalRoot = await realpath(input);
  } catch (error) {
    if (isErrno(error, 'EACCES', 'EPERM')) return { state: 'permission-denied' };
    return { state: 'invalid-root' };
  }
  if (canonicalRoot !== selectedRoot) return { state: 'wrong-root' };
  if (isForbiddenNonProjectRoot(canonicalRoot)) return { state: 'invalid-root' };
  if (volumeState === 'offline') return { state: 'offline-or-missing' };

  const gitPath = join(canonicalRoot, '.git');
  let marker = undefined;
  try {
    const gitInfo = await lstat(gitPath, { bigint: true });
    if (gitInfo.isSymbolicLink()) return { state: 'invalid-root' };
    if (gitInfo.isDirectory() || (gitInfo.isFile() && gitInfo.size > 0n && gitInfo.nlink === 1n)) {
      marker = gitInfo;
    } else {
      return { state: 'invalid-root' };
    }
  } catch (error) {
    if (isErrno(error, 'EACCES', 'EPERM')) return { state: 'permission-denied' };
    if (!isErrno(error, 'ENOENT')) return { state: 'invalid-root' };
  }

  if (!marker) {
    try {
      const serenaDir = await lstat(join(canonicalRoot, '.serena'), { bigint: true });
      if (serenaDir.isSymbolicLink() || !serenaDir.isDirectory()) return { state: 'invalid-root' };
      const yml = await lstat(join(canonicalRoot, '.serena', 'project.yml'), { bigint: true });
      if (yml.isSymbolicLink() || !yml.isFile() || yml.nlink !== 1n) return { state: 'invalid-root' };
      marker = yml;
    } catch (error) {
      if (isErrno(error, 'EACCES', 'EPERM')) return { state: 'permission-denied' };
      return { state: 'invalid-root' };
    }
  }

  const markerStamp = marker.isFile() ? `${marker.size}:${marker.mtimeNs}:${marker.ctimeNs}` : 'dir';
  return {
    state: 'valid',
    canonicalRoot,
    identity: `${stat.dev}:${stat.ino}:${marker.dev}:${marker.ino}:${markerStamp}`,
  };
}

type IsolatedFileRead =
  | { readonly kind: 'ok'; readonly text: string; readonly stamp: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'permission-denied' }
  | { readonly kind: 'untrusted'; readonly unsafePermissions: boolean; readonly reason: string }
  | { readonly kind: 'invalid' };

/**
 * 隔离只读文件读取：先逐段核查 stateDir 及全部祖先非软链、核实文件在隔离目录内、
 * 再用 O_NOFOLLOW 打开并在读内容前先校验属主（当前用户）、严格 0600 权限、固定物理单硬链与 <=1 MiB 体积。
 */
async function readIsolatedJsonFile(stateDir: string, filePath: string): Promise<IsolatedFileRead> {
  if (!isCanonicalAbsolutePath(stateDir) || !isCanonicalAbsolutePath(filePath)) return { kind: 'invalid' };

  const dirChain = await checkChainNoSymlinks(stateDir);
  if (dirChain === 'missing') return { kind: 'missing' };
  if (dirChain === 'permission-denied') return { kind: 'permission-denied' };
  if (dirChain !== 'ok') return { kind: 'invalid' };

  let dirInfo;
  try {
    dirInfo = await lstat(stateDir, { bigint: true });
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return { kind: 'missing' };
    if (isErrno(error, 'EACCES', 'EPERM')) return { kind: 'permission-denied' };
    return { kind: 'invalid' };
  }
  if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return { kind: 'invalid' };
  if (!isOwnedByCurrentUser(dirInfo.uid)) {
    return { kind: 'untrusted', unsafePermissions: false, reason: 'untrusted-state-dir-owner' };
  }

  const rel = relative(stateDir, filePath);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return { kind: 'invalid' };

  const fileChain = await checkChainNoSymlinks(filePath);
  if (fileChain === 'missing') return { kind: 'missing' };
  if (fileChain === 'permission-denied') return { kind: 'permission-denied' };
  if (fileChain !== 'ok') return { kind: 'invalid' };

  let preInfo;
  try {
    preInfo = await lstat(filePath, { bigint: true });
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return { kind: 'missing' };
    if (isErrno(error, 'EACCES', 'EPERM')) return { kind: 'permission-denied' };
    return { kind: 'invalid' };
  }
  if (preInfo.isSymbolicLink() || !preInfo.isFile() || preInfo.nlink !== 1n || preInfo.size > BigInt(MAX_REGISTRY_BYTES)) {
    return { kind: 'invalid' };
  }

  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await open(filePath, openFlags);
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return { kind: 'missing' };
    if (isErrno(error, 'EACCES', 'EPERM')) return { kind: 'permission-denied' };
    return { kind: 'invalid' };
  }

  try {
    const fdInfo = await handle.stat({ bigint: true });
    if (!fdInfo.isFile() || fdInfo.nlink !== 1n || fdInfo.size > BigInt(MAX_REGISTRY_BYTES)
      || fdInfo.dev !== preInfo.dev || fdInfo.ino !== preInfo.ino) {
      return { kind: 'invalid' };
    }
    if (!isOwnedByCurrentUser(fdInfo.uid)) {
      return { kind: 'untrusted', unsafePermissions: false, reason: 'untrusted-file-owner' };
    }
    const modeBits = Number(fdInfo.mode & 0o777n);
    if (modeBits !== REQUIRED_FILE_MODE) {
      return { kind: 'untrusted', unsafePermissions: true, reason: 'unsafe-file-permissions' };
    }
    // 全部物理、属主与 0600 权限门禁通过后才读取文件内容
    const text = await handle.readFile({ encoding: 'utf8' });
    if (Buffer.byteLength(text, 'utf8') > MAX_REGISTRY_BYTES) return { kind: 'invalid' };
    return {
      kind: 'ok',
      text,
      stamp: `${fdInfo.dev}:${fdInfo.ino}:${fdInfo.size}:${fdInfo.mtimeNs}:${fdInfo.ctimeNs}:${modeBits}:${fdInfo.uid}`,
    };
  } catch (error) {
    if (isErrno(error, 'EACCES', 'EPERM')) return { kind: 'permission-denied' };
    return { kind: 'invalid' };
  } finally {
    await handle.close().catch(() => {});
  }
}

async function verifyIsolatedFileStamp(stateDir: string, filePath: string, expectedStamp: string): Promise<boolean> {
  if (await checkChainNoSymlinks(stateDir) !== 'ok') return false;
  if (await checkChainNoSymlinks(filePath) !== 'ok') return false;
  try {
    const info = await lstat(filePath, { bigint: true });
    if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1n) return false;
    const modeBits = Number(info.mode & 0o777n);
    const stamp = `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}:${modeBits}:${info.uid}`;
    return stamp === expectedStamp;
  } catch {
    return false;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function extractSafeLanguages(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || !LANGUAGE_PATTERN.test(item)) return undefined;
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return Object.freeze(out);
}

function parseAdmissionFromRegistry(
  rawText: string,
  selectedRoot: string,
): SerenaAdmissionFact {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return Object.freeze({ state: 'invalid-registry', preservedRecord: true });
  }
  if (!isPlainRecord(parsed) || parsed.schemaVersion !== 1 || !Array.isArray(parsed.services)) {
    return Object.freeze({ state: 'invalid-registry', preservedRecord: true });
  }

  const portCounts = new Map<number, number>();
  const rootCounts = new Map<string, number>();
  const matches: Record<string, unknown>[] = [];

  for (const entry of parsed.services) {
    if (!isPlainRecord(entry) || !isCanonicalAbsolutePath(entry.root) || isForbiddenNonProjectRoot(entry.root)) {
      return Object.freeze({ state: 'invalid-registry', preservedRecord: true });
    }
    rootCounts.set(entry.root, (rootCounts.get(entry.root) ?? 0) + 1);
    const portParsed = portSchema.safeParse(entry.port);
    if (portParsed.success) {
      portCounts.set(portParsed.data, (portCounts.get(portParsed.data) ?? 0) + 1);
    }
    if (entry.root === selectedRoot) {
      matches.push(entry);
    }
  }

  const globalDuplicatePorts = [...portCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([p]) => p)
    .sort((a, b) => a - b);
  const hasGlobalDuplicateRoot = [...rootCounts.values()].some(count => count > 1);

  if (matches.length > 1 || (matches.length === 0 && hasGlobalDuplicateRoot)) {
    return Object.freeze({
      state: 'duplicate-root',
      ...(globalDuplicatePorts.length > 0 ? { duplicatePorts: Object.freeze(globalDuplicatePorts) } : {}),
      preservedRecord: true,
    });
  }

  if (matches.length === 0) {
    if (globalDuplicatePorts.length > 0) {
      return Object.freeze({
        state: 'duplicate-port',
        duplicatePorts: Object.freeze(globalDuplicatePorts),
        preservedRecord: true,
      });
    }
    return Object.freeze({ state: 'unregistered', preservedRecord: false });
  }

  const rec = matches[0]!;
  const portParsed = portSchema.safeParse(rec.port);
  const port = portParsed.success ? portParsed.data : undefined;
  const desiredParsed = desiredStateSchema.safeParse(rec.desiredState);
  const desiredState: SerenaDesiredState = desiredParsed.success ? desiredParsed.data : 'unknown';
  const languages = extractSafeLanguages(rec.languages);
  const serviceLabel = typeof rec.serviceLabel === 'string' && SERVICE_LABEL_PATTERN.test(rec.serviceLabel)
    ? rec.serviceLabel
    : undefined;
  // dataDir 必须为规范绝对路径且非禁止目录；相对路径或越界格式视为畸形半登记
  const hasValidDataDir = isCanonicalAbsolutePath(rec.dataDir) && !isForbiddenNonProjectRoot(rec.dataDir);
  const statusMarker = typeof rec.status === 'string' ? rec.status.toLowerCase() : '';

  if (globalDuplicatePorts.length > 0) {
    return Object.freeze({
      state: 'duplicate-port',
      ...(port !== undefined ? { port } : {}),
      desiredState,
      ...(languages ? { languages } : {}),
      ...(serviceLabel ? { serviceLabel } : {}),
      duplicatePorts: Object.freeze(globalDuplicatePorts),
      preservedRecord: true,
    });
  }

  if (hasGlobalDuplicateRoot) {
    return Object.freeze({
      state: 'duplicate-root',
      ...(port !== undefined ? { port } : {}),
      desiredState,
      ...(languages ? { languages } : {}),
      ...(serviceLabel ? { serviceLabel } : {}),
      preservedRecord: true,
    });
  }

  const isPartial = PARTIAL_STATUS_MARKERS.has(statusMarker)
    || port === undefined
    || !desiredParsed.success
    || !languages
    || languages.length === 0
    || !hasValidDataDir;

  if (isPartial) {
    return Object.freeze({
      state: 'partial',
      ...(port !== undefined ? { port } : {}),
      desiredState,
      ...(languages ? { languages } : {}),
      ...(serviceLabel ? { serviceLabel } : {}),
      preservedRecord: true,
    });
  }

  return Object.freeze({
    state: 'registered',
    port,
    desiredState,
    languages,
    ...(serviceLabel ? { serviceLabel } : {}),
    preservedRecord: true,
  });
}

type ExemptionsCheckResult =
  | { readonly kind: 'absent' }
  | { readonly kind: 'permission-denied' }
  | { readonly kind: 'invalid'; readonly unsafePermissions?: boolean }
  | { readonly kind: 'valid'; readonly matched: boolean; readonly stamp: string };

/**
 * 整份校验白名单：严格要求 0600 权限、当前用户、无软链祖先、固定物理文件、无多余字段、无非法/重复/失效条目。
 * 绝不读取隔离样例边界之外的任意外部路径（仅允许查 knownRoots 只读投影或显式 sandboxRoot 内路径）。
 */
async function evaluateExemptions(
  stateDir: string,
  exemptionsFile: string | undefined,
  selectedRoot: string,
  options: { readonly sandboxRoot?: string; readonly knownRoots?: readonly string[] },
): Promise<ExemptionsCheckResult> {
  if (!exemptionsFile) return { kind: 'absent' };
  const read = await readIsolatedJsonFile(stateDir, exemptionsFile);
  if (read.kind === 'missing') return { kind: 'absent' };
  if (read.kind === 'permission-denied') return { kind: 'permission-denied' };
  if (read.kind === 'untrusted') return { kind: 'invalid', unsafePermissions: read.unsafePermissions };
  if (read.kind !== 'ok') return { kind: 'invalid' };

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(read.text);
  } catch {
    return { kind: 'invalid' };
  }
  const parsed = exemptionsSchema.safeParse(parsedJson);
  if (!parsed.success) return { kind: 'invalid' };

  let verifiedSandbox: string | undefined;
  if (options.sandboxRoot !== undefined) {
    if (!isCanonicalAbsolutePath(options.sandboxRoot) || isForbiddenNonProjectRoot(options.sandboxRoot)) {
      return { kind: 'invalid' };
    }
    if (await checkChainNoSymlinks(options.sandboxRoot) !== 'ok') {
      return { kind: 'invalid' };
    }
    verifiedSandbox = options.sandboxRoot;
  }
  const knownSet = options.knownRoots ? new Set(options.knownRoots) : undefined;

  const seen = new Set<string>();
  for (const item of parsed.data.roots) {
    if (!isCanonicalAbsolutePath(item) || isForbiddenNonProjectRoot(item) || seen.has(item)) {
      return { kind: 'invalid' };
    }
    seen.add(item);

    if (knownSet) {
      if (!knownSet.has(item)) return { kind: 'invalid' };
      continue;
    }

    if (verifiedSandbox) {
      const rel = relative(verifiedSandbox, item);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
        // 越出显式隔离样例边界，直接整份拒绝，绝不访问外部磁盘
        return { kind: 'invalid' };
      }
      const checked = await inspectProjectRoot(item, item);
      if (checked.state !== 'valid') return { kind: 'invalid' };
      continue;
    }

    // 未提供受信投影也未提供隔离样例边界时，绝不访问外部磁盘；仅允许当前已被核验的 selectedRoot
    if (item !== selectedRoot) {
      return { kind: 'invalid' };
    }
  }

  return { kind: 'valid', matched: seen.has(selectedRoot), stamp: read.stamp };
}

function summarizeHostConnections(
  entries: readonly SerenaHostConnectionEntry[],
): SerenaHostState {
  if (entries.length === 0) return 'unverified';
  if (entries.some(e => e.state === 'mismatched')) return 'mismatched';
  if (entries.some(e => e.state === 'disconnected')) return 'disconnected';
  if (entries.some(e => e.state === 'unknown')) return 'unknown';
  if (entries.every(e => e.state === 'connected')) return 'connected';
  return 'unverified';
}

export async function inspectReadOnly(root: string, access?: SerenaReadOnlyAccess): Promise<SerenaFacts> {
  // 无受信服务侧来源时，绝不扫描本机真实目录、注册文件或宿主配置，保守返回待核验。
  if (!access) {
    return makeUnverified('unverified', 'no-trusted-source');
  }

  const {
    selectedRoot, projectId, stateDir, registryFile, exemptionsFile,
    volumeState, sandboxRoot, knownRoots, probeProcess, probeHosts, probeSemantics,
  } = access;
  const knownRootsCopy = knownRoots ? [...knownRoots] : undefined;
  const accessUnchanged = () => access.selectedRoot === selectedRoot
    && access.projectId === projectId
    && access.stateDir === stateDir
    && access.registryFile === registryFile
    && access.exemptionsFile === exemptionsFile
    && access.volumeState === volumeState
    && access.sandboxRoot === sandboxRoot
    && isDeepStrictEqual(access.knownRoots, knownRootsCopy)
    && access.probeProcess === probeProcess
    && access.probeHosts === probeHosts
    && access.probeSemantics === probeSemantics;

  const rootCheck = await inspectProjectRoot(root, selectedRoot, volumeState);

  if (rootCheck.state === 'invalid-root' || rootCheck.state === 'wrong-root' || rootCheck.state === 'symlink-rejected') {
    return makeUnverified(rootCheck.state, rootCheck.state === 'symlink-rejected' ? 'symlink-root-rejected' : rootCheck.state);
  }

  const rootBindingId = `root-${createHash('sha256').update(selectedRoot).digest('hex')}`;
  const projectParsed = projectSchema.safeParse({ projectId, rootBindingId });
  if (!projectParsed.success) {
    return makeUnverified('invalid-root', 'invalid-project-ref');
  }
  const project = Object.freeze(projectParsed.data);

  // 只读解析隔离登记文件（先验祖先无软链、属主与 0600 权限再读内容；不合规时绝不调用外部探针）
  const regRead = await readIsolatedJsonFile(stateDir, registryFile);
  let admission: SerenaAdmissionFact;
  let initialRegStamp: string | undefined;
  let initialExemptStamp: string | undefined;
  let missingRegistrySource = false;

  if (regRead.kind === 'permission-denied') {
    admission = Object.freeze({ state: 'permission-denied', preservedRecord: true });
  } else if (regRead.kind === 'untrusted') {
    admission = Object.freeze({ state: 'invalid-registry', unsafePermissions: regRead.unsafePermissions, preservedRecord: true });
  } else if (regRead.kind === 'invalid') {
    admission = Object.freeze({ state: 'invalid-registry', preservedRecord: true });
  } else if (regRead.kind === 'missing') {
    const exempt = await evaluateExemptions(stateDir, exemptionsFile, selectedRoot, { sandboxRoot, knownRoots: knownRootsCopy });
    if (exempt.kind === 'permission-denied') {
      admission = Object.freeze({ state: 'permission-denied', preservedRecord: true });
    } else if (exempt.kind === 'invalid') {
      admission = Object.freeze({
        state: 'invalid-exemptions',
        ...(exempt.unsafePermissions ? { unsafePermissions: true } : {}),
        preservedRecord: true,
      });
    } else if (exempt.kind === 'valid' && exempt.matched) {
      initialExemptStamp = exempt.stamp;
      admission = Object.freeze({ state: 'exempted', preservedRecord: true });
    } else {
      // 登记文件/目录缺失时，不冒充已证实未登记，保守报 unverified
      missingRegistrySource = true;
      admission = Object.freeze({ state: 'unverified', preservedRecord: false });
    }
  } else {
    initialRegStamp = regRead.stamp;
    admission = parseAdmissionFromRegistry(regRead.text, selectedRoot);
    if (admission.state === 'unregistered') {
      const exempt = await evaluateExemptions(stateDir, exemptionsFile, selectedRoot, { sandboxRoot, knownRoots: knownRootsCopy });
      if (exempt.kind === 'permission-denied') {
        admission = Object.freeze({ state: 'permission-denied', preservedRecord: true });
      } else if (exempt.kind === 'invalid') {
        admission = Object.freeze({
          state: 'invalid-exemptions',
          ...(exempt.unsafePermissions ? { unsafePermissions: true } : {}),
          preservedRecord: true,
        });
      } else if (exempt.kind === 'valid') {
        initialExemptStamp = exempt.stamp;
        if (exempt.matched) {
          admission = Object.freeze({ state: 'exempted', preservedRecord: true });
        }
      }
    }
  }

  // 分层外部只读探针：仅当登记本身物理可信且字段完整（admission.state === 'registered'）才允许调用探针
  let processState: SerenaProcessState = 'unverified';
  let processVia: 'trusted-probe' | 'none' = 'none';
  let hostEntries: readonly SerenaHostConnectionEntry[] = Object.freeze([]);
  let hostSummary: SerenaHostState = 'unverified';
  let semanticsState: SerenaSemanticsState = 'unverified';

  const canProbeProcess = admission.state === 'registered' && admission.port !== undefined;
  const canProbeFull = canProbeProcess && rootCheck.state === 'valid';

  if (canProbeProcess && typeof probeProcess === 'function') {
    processVia = 'trusted-probe';
    try {
      const raw = await probeProcess.call(access, project, admission.port!);
      const parsed = processProbeSchema.safeParse(raw);
      if (parsed.success && parsed.data.root === selectedRoot && parsed.data.port === admission.port) {
        processState = parsed.data.state;
      } else {
        processState = 'unknown';
      }
    } catch {
      processState = 'unknown';
    }
  }

  if (canProbeFull && typeof probeHosts === 'function') {
    try {
      const raw = await probeHosts.call(access, project, admission.port!);
      const parsed = hostProbeListSchema.safeParse(raw);
      if (parsed.success) {
        const mapped: SerenaHostConnectionEntry[] = parsed.data.map(item => {
          let state: SerenaHostState = item.state;
          if (item.root !== selectedRoot) {
            state = 'mismatched';
          } else if (state === 'connected' && item.configuredPort !== admission.port) {
            state = 'mismatched';
          }
          return Object.freeze({
            host: item.host,
            state,
            expectedPort: admission.port,
            ...(item.configuredPort !== undefined ? { configuredPort: item.configuredPort } : {}),
          });
        });
        hostEntries = Object.freeze(mapped);
        hostSummary = summarizeHostConnections(hostEntries);
      } else {
        hostSummary = 'unknown';
      }
    } catch {
      hostSummary = 'unknown';
    }
  }

  if (canProbeFull && typeof probeSemantics === 'function') {
    try {
      const raw = await probeSemantics.call(access, project, admission.port!);
      const parsed = semanticsProbeSchema.safeParse(raw);
      if (!parsed.success) {
        semanticsState = 'unknown';
      } else if (parsed.data.root !== selectedRoot) {
        semanticsState = 'root-mismatch';
      } else if (parsed.data.port !== admission.port) {
        semanticsState = 'unavailable';
      } else if (parsed.data.status === 'available' && parsed.data.matched) {
        semanticsState = 'available';
      } else if (parsed.data.status === 'unavailable' || !parsed.data.matched) {
        semanticsState = 'unavailable';
      } else {
        semanticsState = 'unknown';
      }
    } catch {
      semanticsState = 'unknown';
    }
  }

  // 读后复核：访问对象、项目根身份、stateDir 与登记/白名单文件印记（含权限与祖先链）全部不得漂移
  if (!accessUnchanged()) {
    return makeUnverified(rootCheck.state, 'state-drifted', project, admission);
  }
  if (rootCheck.state === 'valid') {
    const afterRoot = await inspectProjectRoot(root, selectedRoot, volumeState);
    if (afterRoot.state !== 'valid' || afterRoot.identity !== rootCheck.identity) {
      return makeUnverified(afterRoot.state, 'state-drifted', project, admission);
    }
  }
  if (initialRegStamp !== undefined && !await verifyIsolatedFileStamp(stateDir, registryFile, initialRegStamp)) {
    return makeUnverified(rootCheck.state, 'state-drifted', project, admission);
  }
  if (initialExemptStamp !== undefined && exemptionsFile
    && !await verifyIsolatedFileStamp(stateDir, exemptionsFile, initialExemptStamp)) {
    return makeUnverified(rootCheck.state, 'state-drifted', project, admission);
  }

  // 保守综合状态计算（四维度严格分离，显式识别停用意图与进程运行冲突）
  let overall: SerenaOverallState;
  let reasonCode: string;

  if (rootCheck.state === 'permission-denied' || admission.state === 'permission-denied') {
    overall = 'permission-denied';
    reasonCode = 'permission-denied';
  } else if (rootCheck.state === 'offline-or-missing') {
    if (admission.state === 'registered' || volumeState === 'offline') {
      overall = 'offline-volume';
      reasonCode = 'volume-offline-or-root-missing';
    } else if (
      admission.state === 'partial'
      || admission.state === 'duplicate-port'
      || admission.state === 'duplicate-root'
      || admission.state === 'invalid-registry'
      || admission.state === 'invalid-exemptions'
    ) {
      overall = 'degraded';
      reasonCode = admission.unsafePermissions ? 'unsafe-registry-permissions' : admission.state;
    } else {
      overall = 'unverified';
      reasonCode = missingRegistrySource ? 'missing-registry-source' : 'root-not-found';
    }
  } else if (admission.state === 'unregistered') {
    overall = 'not-registered';
    reasonCode = 'not-registered';
  } else if (admission.state === 'exempted') {
    overall = 'exempted';
    reasonCode = 'exempted';
  } else if (
    admission.state === 'partial'
    || admission.state === 'duplicate-port'
    || admission.state === 'duplicate-root'
    || admission.state === 'invalid-registry'
    || admission.state === 'invalid-exemptions'
  ) {
    overall = 'degraded';
    reasonCode = admission.unsafePermissions ? 'unsafe-registry-permissions' : admission.state;
  } else if (admission.state === 'registered') {
    if (admission.desiredState === 'stopped') {
      if (processState === 'stopped') {
        overall = 'stopped';
        reasonCode = 'desired-stopped';
      } else if (processState === 'running') {
        // 停用意图与观测进程运行冲突：不得宣称 ready，保留实际观测与停用意图，绝不自动停服或注销
        overall = 'degraded';
        reasonCode = 'desired-state-conflict';
      } else {
        overall = 'unverified';
        reasonCode = 'incomplete-observations';
      }
    } else if (admission.desiredState === 'running') {
      if (processState === 'running' && hostSummary === 'connected' && semanticsState === 'available') {
        overall = 'ready';
        reasonCode = 'verified-ready';
      } else if (
        processState === 'stopped'
        || hostSummary === 'disconnected'
        || hostSummary === 'mismatched'
        || semanticsState === 'unavailable'
        || semanticsState === 'root-mismatch'
      ) {
        overall = 'degraded';
        reasonCode = semanticsState === 'root-mismatch'
          ? 'semantic-root-mismatch'
          : hostSummary === 'mismatched'
            ? 'host-port-mismatch'
            : semanticsState === 'unavailable'
              ? 'semantics-unavailable'
              : hostSummary === 'disconnected'
                ? 'host-disconnected'
                : 'process-stopped';
      } else {
        overall = 'unverified';
        reasonCode = 'incomplete-observations';
      }
    } else {
      overall = 'degraded';
      reasonCode = 'invalid-desired-state';
    }
  } else {
    overall = 'unverified';
    reasonCode = missingRegistrySource ? 'missing-registry-source' : 'unverified';
  }

  return Object.freeze({
    readOnly: true,
    mutations: 0,
    rootState: rootCheck.state,
    project,
    overall,
    reasonCode,
    admission,
    process: Object.freeze({ state: processState, observedVia: processVia }),
    hostConnection: Object.freeze({ state: hostSummary, hosts: hostEntries }),
    semantics: Object.freeze({ state: semanticsState }),
  });
}
