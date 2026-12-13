// Serena 完全只读检查：物理上仅导入只读文件系统原语，零写入、零清理、零修复、零启停、零默认宿主扫描。
import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { projectSchema } from '../config/discover.js';
import type { ProjectRef } from '../contracts.js';

export const SERENA_HOST_IDS = ['claude', 'cursor', 'codex', 'pi', 'kiro', 'agy'] as const;
export type SerenaHostId = (typeof SERENA_HOST_IDS)[number];

const MAX_REGISTRY_BYTES = 1024 * 1024; // 1 MiB，遵循原生准入登记文件大小上限
const LANGUAGE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]{0,31}$/;
const SERVICE_LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PARTIAL_STATUS_MARKERS = new Set(['partial', 'registering', 'incomplete', 'pending']);

const portSchema = z.number().int().min(1).max(65535);
const desiredStateSchema = z.enum(['running', 'stopped']);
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

function isForbiddenNonProjectRoot(candidate: string): boolean {
  const normalized = resolve(candidate);
  const home = resolve(homedir());
  return dirname(normalized) === normalized
    || normalized === home
    || normalized === join(home, 'Desktop')
    || normalized === join(home, 'Downloads')
    || normalized === join(home, 'cache');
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

async function hasSymlinkAncestor(target: string): Promise<'ok' | 'symlink' | 'permission-denied'> {
  let cursor = resolve(target);
  while (true) {
    const parent = dirname(cursor);
    if (parent === cursor) return 'ok';
    cursor = parent;
    try {
      const info = await lstat(cursor, { bigint: true });
      if (info.isSymbolicLink()) return 'symlink';
      const real = await realpath(cursor);
      return real === cursor ? 'ok' : 'symlink';
    } catch (error) {
      if (isErrno(error, 'ENOENT')) continue;
      if (isErrno(error, 'EACCES', 'EPERM')) return 'permission-denied';
      return 'symlink';
    }
  }
}

async function inspectProjectRoot(input: string, selectedRoot: string, volumeState?: 'online' | 'offline'): Promise<RootCheckResult> {
  if (!isSafeAbsolutePath(input) || !isSafeAbsolutePath(selectedRoot)) {
    return { state: 'invalid-root' };
  }
  if (isForbiddenNonProjectRoot(input) || isForbiddenNonProjectRoot(selectedRoot)) {
    return { state: 'invalid-root' };
  }
  let stat;
  try {
    stat = await lstat(input, { bigint: true });
  } catch (error) {
    if (isErrno(error, 'ENOENT')) {
      const ancestor = await hasSymlinkAncestor(input);
      if (ancestor === 'symlink') return { state: 'symlink-rejected' };
      if (ancestor === 'permission-denied') return { state: 'permission-denied' };
      return resolve(input) === resolve(selectedRoot)
        ? { state: 'offline-or-missing' }
        : { state: 'wrong-root' };
    }
    if (isErrno(error, 'EACCES', 'EPERM')) {
      return resolve(input) === resolve(selectedRoot)
        ? { state: 'permission-denied' }
        : { state: 'wrong-root' };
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

  // 确认是真实项目根（.git 目录/非软链文件，或 .serena/project.yml 非软链文件）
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
  | { readonly kind: 'ok'; readonly text: string; readonly stamp: string; readonly unsafePermissions: boolean }
  | { readonly kind: 'missing' }
  | { readonly kind: 'permission-denied' }
  | { readonly kind: 'invalid' };

async function readIsolatedJsonFile(stateDir: string, filePath: string): Promise<IsolatedFileRead> {
  if (!isSafeAbsolutePath(stateDir) || !isSafeAbsolutePath(filePath)) return { kind: 'invalid' };
  let dirInfo;
  try {
    dirInfo = await lstat(stateDir, { bigint: true });
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return { kind: 'missing' };
    if (isErrno(error, 'EACCES', 'EPERM')) return { kind: 'permission-denied' };
    return { kind: 'invalid' };
  }
  if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return { kind: 'invalid' };

  let realStateDir: string;
  try {
    realStateDir = await realpath(stateDir);
  } catch (error) {
    if (isErrno(error, 'EACCES', 'EPERM')) return { kind: 'permission-denied' };
    return { kind: 'invalid' };
  }

  const resolvedTarget = resolve(filePath);
  const rel = relative(realStateDir, resolvedTarget);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return { kind: 'invalid' };

  // 逐段核验中间路径非软链，防止经子目录软链逃逸隔离目录
  const segments = rel.split(sep).filter(Boolean);
  let cursor = realStateDir;
  for (let i = 0; i < segments.length - 1; i++) {
    cursor = join(cursor, segments[i]!);
    try {
      const segInfo = await lstat(cursor, { bigint: true });
      if (segInfo.isSymbolicLink() || !segInfo.isDirectory()) return { kind: 'invalid' };
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return { kind: 'missing' };
      if (isErrno(error, 'EACCES', 'EPERM')) return { kind: 'permission-denied' };
      return { kind: 'invalid' };
    }
  }

  let preInfo;
  try {
    preInfo = await lstat(resolvedTarget, { bigint: true });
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
    handle = await open(resolvedTarget, openFlags);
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
    const text = await handle.readFile({ encoding: 'utf8' });
    if (Buffer.byteLength(text, 'utf8') > MAX_REGISTRY_BYTES) return { kind: 'invalid' };
    const modeBits = Number(fdInfo.mode & 0o777n);
    return {
      kind: 'ok',
      text,
      stamp: `${fdInfo.dev}:${fdInfo.ino}:${fdInfo.size}:${fdInfo.mtimeNs}:${fdInfo.ctimeNs}`,
      unsafePermissions: (modeBits & 0o077) !== 0,
    };
  } catch (error) {
    if (isErrno(error, 'EACCES', 'EPERM')) return { kind: 'permission-denied' };
    return { kind: 'invalid' };
  } finally {
    await handle.close().catch(() => {});
  }
}

async function readFileStamp(filePath: string): Promise<string | undefined> {
  try {
    const info = await lstat(resolve(filePath), { bigint: true });
    if (info.isSymbolicLink() || !info.isFile()) return undefined;
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
  } catch {
    return undefined;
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
  unsafePermissions: boolean,
): SerenaAdmissionFact {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return Object.freeze({ state: 'invalid-registry', unsafePermissions, preservedRecord: true });
  }
  if (!isPlainRecord(parsed) || parsed.schemaVersion !== 1 || !Array.isArray(parsed.services)) {
    return Object.freeze({ state: 'invalid-registry', unsafePermissions, preservedRecord: true });
  }

  const portCounts = new Map<number, number>();
  const rootCounts = new Map<string, number>();
  const matches: Record<string, unknown>[] = [];

  for (const entry of parsed.services) {
    if (!isPlainRecord(entry) || typeof entry.root !== 'string' || !isSafeAbsolutePath(entry.root)) {
      return Object.freeze({ state: 'invalid-registry', unsafePermissions, preservedRecord: true });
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
      unsafePermissions,
      preservedRecord: true,
    });
  }

  if (matches.length === 0) {
    if (globalDuplicatePorts.length > 0) {
      return Object.freeze({
        state: 'duplicate-port',
        duplicatePorts: Object.freeze(globalDuplicatePorts),
        unsafePermissions,
        preservedRecord: true,
      });
    }
    return Object.freeze({ state: 'unregistered', unsafePermissions, preservedRecord: false });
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
  const hasDataDir = typeof rec.dataDir === 'string' && rec.dataDir.length > 0 && !rec.dataDir.includes('\0');
  const statusMarker = typeof rec.status === 'string' ? rec.status.toLowerCase() : '';

  if (globalDuplicatePorts.length > 0) {
    return Object.freeze({
      state: 'duplicate-port',
      ...(port !== undefined ? { port } : {}),
      desiredState,
      ...(languages ? { languages } : {}),
      ...(serviceLabel ? { serviceLabel } : {}),
      duplicatePorts: Object.freeze(globalDuplicatePorts),
      unsafePermissions,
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
      unsafePermissions,
      preservedRecord: true,
    });
  }

  const isPartial = PARTIAL_STATUS_MARKERS.has(statusMarker)
    || port === undefined
    || !languages
    || languages.length === 0
    || !hasDataDir;

  if (isPartial) {
    return Object.freeze({
      state: 'partial',
      ...(port !== undefined ? { port } : {}),
      desiredState,
      ...(languages ? { languages } : {}),
      ...(serviceLabel ? { serviceLabel } : {}),
      unsafePermissions,
      preservedRecord: true,
    });
  }

  return Object.freeze({
    state: 'registered',
    port,
    desiredState,
    languages,
    ...(serviceLabel ? { serviceLabel } : {}),
    unsafePermissions,
    preservedRecord: true,
  });
}

async function checkExempted(stateDir: string, exemptionsFile: string | undefined, selectedRoot: string): Promise<'exempted' | 'permission-denied' | 'none'> {
  if (!exemptionsFile) return 'none';
  const read = await readIsolatedJsonFile(stateDir, exemptionsFile);
  if (read.kind === 'permission-denied') return 'permission-denied';
  if (read.kind !== 'ok') return 'none';
  try {
    const parsed: unknown = JSON.parse(read.text);
    if (isPlainRecord(parsed) && parsed.schemaVersion === 1 && Array.isArray(parsed.roots)) {
      if (parsed.roots.some(item => typeof item === 'string' && item === selectedRoot)) {
        return 'exempted';
      }
    }
  } catch {
    // 坏白名单文件不覆盖原状态，按未命中处理且零修改。
  }
  return 'none';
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

  const { selectedRoot, projectId, stateDir, registryFile, exemptionsFile, volumeState, probeProcess, probeHosts, probeSemantics } = access;
  const accessUnchanged = () => access.selectedRoot === selectedRoot
    && access.projectId === projectId
    && access.stateDir === stateDir
    && access.registryFile === registryFile
    && access.exemptionsFile === exemptionsFile
    && access.volumeState === volumeState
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

  // 只读解析隔离登记文件（即便根目录处于临时 ENOENT / 离线卷 / 无权限，也保留既有登记与停用意图）
  const regRead = await readIsolatedJsonFile(stateDir, registryFile);
  let admission: SerenaAdmissionFact;
  let initialRegStamp: string | undefined;

  if (regRead.kind === 'permission-denied') {
    admission = Object.freeze({ state: 'permission-denied', preservedRecord: true });
  } else if (regRead.kind === 'invalid') {
    admission = Object.freeze({ state: 'invalid-registry', preservedRecord: true });
  } else if (regRead.kind === 'missing') {
    const exempt = await checkExempted(stateDir, exemptionsFile, selectedRoot);
    admission = exempt === 'permission-denied'
      ? Object.freeze({ state: 'permission-denied', preservedRecord: true })
      : exempt === 'exempted'
        ? Object.freeze({ state: 'exempted', preservedRecord: true })
        : Object.freeze({ state: 'unregistered', preservedRecord: false });
  } else {
    initialRegStamp = regRead.stamp;
    admission = parseAdmissionFromRegistry(regRead.text, selectedRoot, regRead.unsafePermissions);
    if (admission.state === 'unregistered') {
      const exempt = await checkExempted(stateDir, exemptionsFile, selectedRoot);
      if (exempt === 'permission-denied') {
        admission = Object.freeze({ state: 'permission-denied', preservedRecord: true });
      } else if (exempt === 'exempted') {
        admission = Object.freeze({ state: 'exempted', preservedRecord: true });
      }
    }
  }

  // 分层外部只读探针：绝不跨根、绝不互推、绝不传播原始异常文本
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

  // 读后身份、回调句柄与登记印记复核：防止只读观察期间项目根、访问对象或登记文件被原地篡改导致假报就绪
  if (!accessUnchanged()) {
    return makeUnverified(rootCheck.state, 'state-drifted', project, admission);
  }
  if (rootCheck.state === 'valid') {
    const afterRoot = await inspectProjectRoot(root, selectedRoot, volumeState);
    if (afterRoot.state !== 'valid' || afterRoot.identity !== rootCheck.identity) {
      return makeUnverified(afterRoot.state, 'state-drifted', project, admission);
    }
  }
  if (initialRegStamp !== undefined) {
    const afterRegStamp = await readFileStamp(registryFile);
    if (afterRegStamp !== initialRegStamp) {
      return makeUnverified(rootCheck.state, 'state-drifted', project, admission);
    }
  }

  // 保守综合状态计算（四维度严格分离，绝不靠单一维度推断全部）
  let overall: SerenaOverallState;
  let reasonCode: string;

  if (rootCheck.state === 'permission-denied' || admission.state === 'permission-denied') {
    overall = 'permission-denied';
    reasonCode = 'permission-denied';
  } else if (rootCheck.state === 'offline-or-missing') {
    if (admission.state === 'registered' || volumeState === 'offline') {
      overall = 'offline-volume';
      reasonCode = 'volume-offline-or-root-missing';
    } else if (admission.state === 'partial' || admission.state === 'duplicate-port' || admission.state === 'duplicate-root' || admission.state === 'invalid-registry') {
      overall = 'degraded';
      reasonCode = admission.state;
    } else {
      overall = 'unverified';
      reasonCode = 'root-not-found';
    }
  } else if (admission.state === 'unregistered') {
    overall = 'not-registered';
    reasonCode = 'not-registered';
  } else if (admission.state === 'exempted') {
    overall = 'exempted';
    reasonCode = 'exempted';
  } else if (admission.state === 'partial' || admission.state === 'duplicate-port' || admission.state === 'duplicate-root' || admission.state === 'invalid-registry') {
    overall = 'degraded';
    reasonCode = admission.state;
  } else if (admission.state === 'registered') {
    if (admission.desiredState === 'stopped' && processState === 'stopped') {
      overall = 'stopped';
      reasonCode = 'desired-stopped';
    } else if (processState === 'running' && hostSummary === 'connected' && semanticsState === 'available') {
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
    overall = 'unverified';
    reasonCode = 'unverified';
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
