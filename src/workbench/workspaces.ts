import { execFile as execFileCb } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants as fsConstants, promises as fs, realpathSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { runIdSchema } from './ipc.js';
import { ensurePrivateDirectory, readPrivateFile, writePrivateFileAtomic } from './storage.js';

export const WORKSPACE_HASH_LENGTH = 16;
export const UNSELECTED_PROJECT_ID = 'proj-unselected';
export const UNSELECTED_ROOT_BINDING_ID = 'root-unselected';

export const ORCA_WORKTREE_LIST_TIMEOUT_MS = 12_000;
export const ORCA_REPO_LIST_TIMEOUT_MS = 4_000;
export const ORCA_PREVIEW_MAX_TOTAL_TIMEOUT_MS =
  ORCA_WORKTREE_LIST_TIMEOUT_MS + ORCA_REPO_LIST_TIMEOUT_MS;

const WORKSPACE_STORE_FILE = 'workspaces.json';
const WORKSPACE_STORE_VERSION = 1;
const ORCA_LOCAL_HOST_ID = 'local';
const ORCA_ALL_HOST_SCOPE = 'all';
const ORCA_MIN_REMAINING_TIMEOUT_MS = 500;
const ORCA_CLI_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const ORCA_PREVIEW_TTL_MS = 10 * 60 * 1000;
const ORCA_MAX_PREVIEWS = 32;
const SAFE_LABEL_MAX_BYTES = 150;
const GIT_FILE_MAX_BYTES = 4096;

export function workspaceDigestForRealRoot(realRoot: string): string {
  return createHash('sha256')
    .update(realRoot)
    .digest('hex')
    .slice(0, WORKSPACE_HASH_LENGTH);
}

export function workspaceKeyForRealRoot(realRoot: string): string {
  return `ws-${workspaceDigestForRealRoot(realRoot)}`;
}

export function projectIdForRealRoot(realRoot: string): string {
  return `proj-${workspaceDigestForRealRoot(realRoot)}`;
}

const safeTextSchema = z
  .string()
  .min(1)
  .max(160)
  .refine(
    text => Buffer.byteLength(text, 'utf8') <= 160 && !/[\r\n\0]/.test(text) && !text.includes('/Users/'),
  );

export const workspaceSourceSchema = z.enum(['manual', 'orca']);
export type WorkspaceSource = z.infer<typeof workspaceSourceSchema>;

export const workspaceSummarySchema = z.strictObject({
  repoKey: runIdSchema.optional(),
  projectId: runIdSchema,
  rootBindingId: runIdSchema,
  label: safeTextSchema,
  location: safeTextSchema.optional(),
  source: workspaceSourceSchema.optional(),
  repoName: safeTextSchema.optional(),
  branch: safeTextSchema.optional(),
});
export type WorkspaceSummary = z.infer<typeof workspaceSummarySchema>;

export const orcaCandidateStatusSchema = z.enum(['new', 'existing', 'missing']);
export type OrcaCandidateStatus = z.infer<typeof orcaCandidateStatusSchema>;

export const orcaStateSchema = z.enum(['ready', 'not-installed', 'not-running', 'failed']);
export type OrcaState = z.infer<typeof orcaStateSchema>;

export const orcaCandidateSchema = z.strictObject({
  candidateId: runIdSchema,
  label: safeTextSchema,
  location: safeTextSchema,
  status: orcaCandidateStatusSchema,
  repoName: safeTextSchema.optional(),
  branch: safeTextSchema.optional(),
});
export type OrcaCandidate = z.infer<typeof orcaCandidateSchema>;

const storedWorkspaceEntrySchema = z.strictObject({
  repoKey: runIdSchema.optional(),
  projectId: runIdSchema,
  rootBindingId: runIdSchema,
  label: safeTextSchema,
  realRoot: z.string().min(1).refine(v => isAbsolute(v) && !v.includes('\0')),
  source: workspaceSourceSchema,
  repoName: safeTextSchema.optional(),
  branch: safeTextSchema.optional(),
  addedAt: z.number().int().safe().nonnegative(),
});
type StoredWorkspaceEntry = z.infer<typeof storedWorkspaceEntrySchema>;

const storedWorkspaceFileSchema = z.strictObject({
  version: z.literal(WORKSPACE_STORE_VERSION),
  selected: z
    .strictObject({
      projectId: runIdSchema,
      rootBindingId: runIdSchema,
    })
    .nullable(),
  workspaces: z.array(storedWorkspaceEntrySchema),
});
type StoredWorkspaceFile = z.infer<typeof storedWorkspaceFileSchema>;

const orcaOmittedHostSelectorSchema = z.object({
  hostId: z.string().min(1).optional(),
  selector: z.string().nullable().optional(),
});

const orcaHostScopeObjectSchema = z.object({
  hostIds: z.array(z.string()).optional(),
  omittedHostIds: z.array(z.string()).optional(),
  omittedHostSelectors: z.array(orcaOmittedHostSelectorSchema).optional(),
});

const orcaHostScopeSchema = z.union([
  z.string(),
  orcaHostScopeObjectSchema,
]);
type OrcaHostScope = z.infer<typeof orcaHostScopeSchema>;

const orcaWorktreeItemSchema = z.object({
  path: z.string().min(1),
  branch: z.string().nullish().transform(v => v ?? ''),
  displayName: z.string().nullish().transform(v => v ?? ''),
  hostId: z.string().optional().default(''),
  repoId: z.string().nullish().transform(v => v ?? ''),
  isMainWorktree: z.boolean().optional().default(false),
  isArchived: z.boolean().optional().default(false),
  isBare: z.boolean().optional().default(false),
});

const orcaWorktreeListSchema = z.object({
  ok: z.literal(true),
  result: z.object({
    hostScope: orcaHostScopeSchema.optional(),
    totalCount: z.number().int().nonnegative().optional(),
    truncated: z.boolean().optional().default(false),
    worktrees: z.array(orcaWorktreeItemSchema),
  }),
});

const orcaRepoItemSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().nullish().transform(v => v ?? ''),
  path: z.string().nullish().transform(v => v ?? ''),
});

const orcaRepoListSchema = z.object({
  ok: z.literal(true),
  result: z.object({
    repos: z.array(orcaRepoItemSchema),
  }),
});

/**
 * 判断 Orca 返回的 hostScope 是否覆盖本机范围。
 * 缺省沿用 --environment local 语义；若返回对象或旧字符串显式未含 local 或排除了 local，
 * 则不得把范围外的已有本机 Orca 工作区误标为已失效或允许移除。
 */
function doesHostScopeCoverLocal(hostScope: OrcaHostScope | undefined): boolean {
  if (hostScope === undefined) return true;
  if (typeof hostScope === 'string') {
    return hostScope === ORCA_LOCAL_HOST_ID || hostScope === ORCA_ALL_HOST_SCOPE;
  }
  if (hostScope.omittedHostIds?.includes(ORCA_LOCAL_HOST_ID)) return false;
  if (hostScope.omittedHostSelectors?.some(item => item.hostId === ORCA_LOCAL_HOST_ID)) return false;
  if (hostScope.hostIds !== undefined && !hostScope.hostIds.includes(ORCA_LOCAL_HOST_ID)) return false;
  return true;
}

export interface OrcaCliExecOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly timeout: number;
  readonly maxBuffer: number;
}

export interface OrcaCliAdapter {
  readonly findBinary?: () => Promise<string | undefined>;
  readonly exec?: (
    binary: string,
    args: readonly string[],
    options: OrcaCliExecOptions,
  ) => Promise<{ stdout: string; stderr: string }>;
}

export interface WorkspaceServiceOptions {
  readonly currentHome?: string;
  readonly orca?: OrcaCliAdapter;
  readonly now?: () => number;
  readonly previewTtlMs?: number;
}

export interface WorkspaceAddOutcome {
  readonly ok: true;
  readonly outcome: 'added' | 'existing';
  readonly workspace: WorkspaceSummary;
  readonly project: { readonly projectId: string; readonly rootBindingId: string };
  readonly projects: WorkspaceSummary[];
  readonly notice: string;
}

export interface WorkspaceRemoveOutcome {
  readonly ok: true;
  readonly outcome: 'removed' | 'not-found';
  readonly project: { readonly projectId: string; readonly rootBindingId: string };
  readonly projects: WorkspaceSummary[];
  readonly notice: string;
}

export interface OrcaPreviewOutcome {
  readonly ok: true;
  readonly orcaState: OrcaState;
  readonly previewId?: string;
  readonly truncated: boolean;
  readonly candidates: OrcaCandidate[];
  readonly notice: string;
}

export interface OrcaImportOutcome {
  readonly ok: true;
  readonly outcome: 'imported' | 'noop';
  readonly addedCount: number;
  readonly removedCount: number;
  readonly project: { readonly projectId: string; readonly rootBindingId: string };
  readonly projects: WorkspaceSummary[];
  readonly notice: string;
}

export type WorkspaceErrorOutcome = {
  readonly ok: false;
  readonly code: 'invalid-root' | 'stale-preview' | 'service-rejected';
};

interface InternalOrcaCandidate {
  readonly candidateId: string;
  readonly status: OrcaCandidateStatus;
  readonly label: string;
  readonly location: string;
  readonly realRoot: string;
  readonly projectId: string;
  readonly rootBindingId: string;
  readonly repoName?: string;
  readonly branch?: string;
}

interface OrcaPreviewSession {
  readonly previewId: string;
  readonly expiresAt: number;
  readonly candidates: Map<string, InternalOrcaCandidate>;
}

interface ResolvedGitRoot {
  readonly repoKey: string;
  readonly realRoot: string;
  readonly isWorktree: boolean;
  readonly repoName?: string;
  readonly branch?: string;
}

function resolveCurrentHome(override?: string): string {
  if (override && isAbsolute(override)) return override;
  try {
    const infoHome = userInfo().homedir;
    if (infoHome && isAbsolute(infoHome)) return infoHome;
  } catch {
    // 兜底使用 os.homedir()
  }
  return homedir();
}

function truncateUtf8Bytes(input: string, maxBytes: number): string {
  if (Buffer.byteLength(input, 'utf8') <= maxBytes) return input;
  const ellipsis = '…';
  const budget = Math.max(1, maxBytes - Buffer.byteLength(ellipsis, 'utf8'));
  let out = '';
  let used = 0;
  for (const ch of input) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (used + size > budget) break;
    out += ch;
    used += size;
  }
  return out + ellipsis;
}

function sanitizeSafeText(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '').replace(/[\r\n\0]+/g, ' ').trim();
  if (!cleaned || cleaned.includes('/Users/')) {
    const safeFallback = fallback.replace(/[\r\n\0]+/g, ' ').trim();
    if (!safeFallback || safeFallback.includes('/Users/')) return 'workspace';
    return truncateUtf8Bytes(safeFallback, SAFE_LABEL_MAX_BYTES);
  }
  return truncateUtf8Bytes(cleaned, SAFE_LABEL_MAX_BYTES);
}

function sanitizeOptionalSafeText(raw: string | undefined): string | undefined {
  const cleaned = (raw ?? '').replace(/[\r\n\0]+/g, ' ').trim();
  if (!cleaned || cleaned.includes('/Users/')) return undefined;
  return truncateUtf8Bytes(cleaned, SAFE_LABEL_MAX_BYTES);
}

function normalizeBranchName(raw: string | undefined): string | undefined {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return undefined;
  const stripped = trimmed.startsWith('refs/heads/') ? trimmed.slice('refs/heads/'.length) : trimmed;
  return sanitizeOptionalSafeText(stripped);
}

export function formatSafeWorkspaceLocation(realRoot: string, currentHome?: string): string {
  const normalized = resolve(realRoot);
  const rawHome = resolve(resolveCurrentHome(currentHome));
  let home = rawHome;
  try {
    home = realpathSync(rawHome);
  } catch {
    // 目录不存在时沿用规范化路径（兼容虚拟单测路径）
  }
  const baseName = basename(normalized) || 'workspace';

  let display: string;
  if (normalized === home) {
    display = '~';
  } else if (normalized.startsWith(`${home}/`)) {
    display = `~/${normalized.slice(home.length + 1)}`;
  } else if (normalized.includes('/Users/')) {
    display = baseName;
  } else {
    display = normalized;
  }

  if (display.includes('/Users/') || /[\r\n\0]/.test(display)) {
    display = baseName;
  }
  if (Buffer.byteLength(display, 'utf8') > SAFE_LABEL_MAX_BYTES) {
    const prefix = display.startsWith('~/') ? '~/…/' : '…/';
    const tail = truncateUtf8Bytes(baseName, SAFE_LABEL_MAX_BYTES - Buffer.byteLength(prefix, 'utf8'));
    display = `${prefix}${tail}`;
  }
  return sanitizeSafeText(display, baseName);
}

async function readHeadBranch(gitDir: string): Promise<string | undefined> {
  try {
    const headPath = join(gitDir, 'HEAD');
    const stat = await fs.lstat(headPath);
    if (!stat.isFile() || stat.size > GIT_FILE_MAX_BYTES) return undefined;
    const raw = (await fs.readFile(headPath, 'utf8')).trim();
    const match = /^ref:\s+refs\/heads\/(.+)$/.exec(raw);
    return match ? normalizeBranchName(match[1]) : undefined;
  } catch {
    return undefined;
  }
}

async function resolveGitProjectRoot(rawPath: string): Promise<ResolvedGitRoot | undefined> {
  if (!rawPath || !isAbsolute(rawPath) || rawPath.includes('\0')) return undefined;
  let realRoot: string;
  try {
    realRoot = await fs.realpath(rawPath);
    const rootStat = await fs.stat(realRoot);
    if (!rootStat.isDirectory()) return undefined;
  } catch {
    return undefined;
  }

  const dotGitPath = join(realRoot, '.git');
  let dotGitStat;
  try {
    dotGitStat = await fs.lstat(dotGitPath);
  } catch {
    return undefined;
  }

  if (dotGitStat.isDirectory()) {
    const branch = await readHeadBranch(dotGitPath);
    return {
      realRoot,
      repoKey: workspaceKeyForRealRoot(realRoot),
      isWorktree: false,
      repoName: sanitizeOptionalSafeText(basename(realRoot)),
      branch,
    };
  }

  if (dotGitStat.isFile()) {
    if (dotGitStat.size <= 0 || dotGitStat.size > GIT_FILE_MAX_BYTES) return undefined;
    let content: string;
    try {
      content = await fs.readFile(dotGitPath, 'utf8');
    } catch {
      return undefined;
    }
    const match = /^gitdir:\s*(.+)$/m.exec(content);
    if (!match) return undefined;
    const rawGitDir = match[1].trim();
    if (!rawGitDir || rawGitDir.includes('\0')) return undefined;
    const resolvedGitDir = isAbsolute(rawGitDir) ? resolve(rawGitDir) : resolve(realRoot, rawGitDir);
    let realGitDir: string;
    try {
      realGitDir = await fs.realpath(resolvedGitDir);
      const gitDirStat = await fs.stat(realGitDir);
      if (!gitDirStat.isDirectory()) return undefined;
    } catch {
      return undefined;
    }

    let repoName: string | undefined;
    const parentName = basename(dirname(realGitDir));
    const grandParent = dirname(dirname(realGitDir));
    let repoRoot = realRoot;
    if (parentName === 'worktrees' && basename(grandParent) === '.git') {
      repoRoot = dirname(grandParent);
      repoName = sanitizeOptionalSafeText(basename(dirname(grandParent)));
    }
    if (!repoName) {
      repoName = sanitizeOptionalSafeText(basename(realRoot));
    }
    const branch = await readHeadBranch(realGitDir);
    return {
      realRoot,
      repoKey: workspaceKeyForRealRoot(repoRoot),
      isWorktree: true,
      repoName,
      branch,
    };
  }

  return undefined;
}

function buildDisplayLabel(opts: {
  source: WorkspaceSource;
  isWorktree: boolean;
  realRoot: string;
  repoName?: string;
  branch?: string;
  fallbackName?: string;
}): string {
  const dirName = sanitizeSafeText(basename(opts.realRoot), 'workspace');
  const repoName = sanitizeOptionalSafeText(opts.repoName);
  const branch = normalizeBranchName(opts.branch);

  if (opts.source === 'orca' || opts.isWorktree) {
    const primary = repoName ?? sanitizeOptionalSafeText(opts.fallbackName) ?? dirName;
    if (branch) {
      return sanitizeSafeText(`${primary} · ${branch}`, primary);
    }
    return sanitizeSafeText(primary, dirName);
  }
  return dirName;
}

async function defaultFindOrcaBinary(currentHome: string): Promise<string | undefined> {
  const candidates = [
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    join(currentHome, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca'),
  ];
  for (const candidate of candidates) {
    try {
      await fs.access(candidate, fsConstants.X_OK);
      const stat = await fs.stat(candidate);
      if (stat.isFile()) return candidate;
    } catch {
      // 继续尝试下一个固定候选路径
    }
  }
  return undefined;
}

function defaultExecFile(
  binary: string,
  args: readonly string[],
  options: OrcaCliExecOptions,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFileCb(
      binary,
      [...args],
      {
        encoding: 'utf8',
        env: options.env,
        timeout: options.timeout,
        maxBuffer: options.maxBuffer,
      },
      (error, stdout, stderr) => {
        if (error) {
          rejectPromise(error);
          return;
        }
        resolvePromise({ stdout, stderr });
      },
    );
  });
}

function classifyOrcaExecError(error: unknown): { orcaState: Exclude<OrcaState, 'ready'>; notice: string } {
  const err = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string; code?: string | number };
  if (err?.code === 'ENOENT' || err?.code === 'EACCES') {
    return {
      orcaState: 'not-installed',
      notice: '未检测到可用的 Orca CLI，未自动启动或安装 Orca。',
    };
  }
  if (
    err?.killed
    || err?.code === 'ETIMEDOUT'
    || err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
    || Boolean(err?.signal)
  ) {
    return {
      orcaState: 'failed',
      notice: '读取 Orca 工作区列表超时或输出超限，请稍后重试。',
    };
  }
  if (typeof err?.code === 'number' && err.code !== 0) {
    return {
      orcaState: 'not-running',
      notice: 'Orca 尚未运行或未响应，请先手动打开 Orca 后再同步（Baton 不会自动拉起 Orca）。',
    };
  }
  return {
    orcaState: 'failed',
    notice: '读取 Orca 工作区列表失败，请确认 Orca 状态后重试。',
  };
}

export interface WorkspaceService {
  readonly listSummaries: () => Promise<WorkspaceSummary[]>;
  readonly resolveWorkbenchSelection: (
    requestedProjectId: string,
    requestedRootBindingId: string,
  ) => Promise<{
    readonly project: { readonly projectId: string; readonly rootBindingId: string };
    readonly projects: WorkspaceSummary[];
  }>;
  readonly addWorkspace: (rawPath: string) => Promise<WorkspaceAddOutcome | WorkspaceErrorOutcome>;
  readonly removeWorkspace: (
    projectId: string,
    rootBindingId: string,
  ) => Promise<WorkspaceRemoveOutcome>;
  readonly previewOrcaWorkspaces: () => Promise<OrcaPreviewOutcome>;
  readonly importOrcaWorkspaces: (params: {
    readonly previewId: string;
    readonly candidateIds: readonly string[];
    readonly removeCandidateIds?: readonly string[];
  }) => Promise<OrcaImportOutcome | WorkspaceErrorOutcome>;
}

export function createWorkspaceService(
  home: string,
  options: WorkspaceServiceOptions = {},
): WorkspaceService {
  const storePath = join(home, WORKSPACE_STORE_FILE);
  const currentHome = resolveCurrentHome(options.currentHome);
  const now = options.now ?? (() => Date.now());
  const previewTtlMs = options.previewTtlMs ?? ORCA_PREVIEW_TTL_MS;
  const findBinary = options.orca?.findBinary ?? (() => defaultFindOrcaBinary(currentHome));
  const execCli = options.orca?.exec ?? defaultExecFile;

  const previews = new Map<string, OrcaPreviewSession>();
  let mutationQueue: Promise<unknown> = Promise.resolve();

  function runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const next = mutationQueue.catch(() => {}).then(task);
    mutationQueue = next.catch(() => {});
    return next;
  }

  function pruneExpiredPreviews(): void {
    const current = now();
    for (const [id, session] of previews) {
      if (session.expiresAt <= current) {
        previews.delete(id);
      }
    }
    while (previews.size >= ORCA_MAX_PREVIEWS) {
      const oldest = previews.keys().next().value;
      if (!oldest) break;
      previews.delete(oldest);
    }
  }

  function toSummary(entry: StoredWorkspaceEntry): WorkspaceSummary {
    const summary: WorkspaceSummary = {
      projectId: entry.projectId,
      rootBindingId: entry.rootBindingId,
      label: sanitizeSafeText(entry.label, basename(entry.realRoot) || 'workspace'),
      location: formatSafeWorkspaceLocation(entry.realRoot, currentHome),
      source: entry.source,
      repoKey: entry.repoKey ?? entry.rootBindingId,
      ...(entry.repoName ? { repoName: entry.repoName } : {}),
      ...(entry.branch ? { branch: entry.branch } : {}),
    };
    return workspaceSummarySchema.parse(summary);
  }

  function normalizeSelected(store: StoredWorkspaceFile): { projectId: string; rootBindingId: string } {
    if (store.selected) {
      const found = store.workspaces.find(
        w => w.projectId === store.selected!.projectId && w.rootBindingId === store.selected!.rootBindingId,
      );
      if (found) return { projectId: found.projectId, rootBindingId: found.rootBindingId };
    }
    if (store.workspaces.length > 0) {
      const first = store.workspaces[0]!;
      return { projectId: first.projectId, rootBindingId: first.rootBindingId };
    }
    return { projectId: UNSELECTED_PROJECT_ID, rootBindingId: UNSELECTED_ROOT_BINDING_ID };
  }

  async function readStore(): Promise<StoredWorkspaceFile> {
    let bytes: Buffer;
    try {
      bytes = await readPrivateFile(storePath);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        return { version: WORKSPACE_STORE_VERSION, selected: null, workspaces: [] };
      }
      throw error;
    }
    try {
      const parsed = storedWorkspaceFileSchema.safeParse(JSON.parse(bytes.toString('utf8')));
      if (!parsed.success) {
        return { version: WORKSPACE_STORE_VERSION, selected: null, workspaces: [] };
      }
      // 兼容旧记录。仓库键只做侧栏归组，项目授权仍按各自的目录绑定判断。
      for (const entry of parsed.data.workspaces) {
        if (!entry.repoKey) {
          const root = await resolveGitProjectRoot(entry.realRoot);
          if (root) entry.repoKey = root.repoKey;
        }
      }
      return parsed.data;
    } catch {
      return { version: WORKSPACE_STORE_VERSION, selected: null, workspaces: [] };
    }
  }

  async function writeStore(store: StoredWorkspaceFile): Promise<void> {
    const validated = storedWorkspaceFileSchema.parse(store);
    await ensurePrivateDirectory(home);
    await writePrivateFileAtomic(storePath, `${JSON.stringify(validated, null, 2)}\n`);
  }

  return {
    async listSummaries(): Promise<WorkspaceSummary[]> {
      const store = await readStore();
      return store.workspaces.map(toSummary);
    },

    async resolveWorkbenchSelection(requestedProjectId: string, requestedRootBindingId: string) {
      return runExclusive(async () => {
        const store = await readStore();
        const projects = store.workspaces.map(toSummary);
        const isUnselectedRequest =
          requestedProjectId === UNSELECTED_PROJECT_ID
          && requestedRootBindingId === UNSELECTED_ROOT_BINDING_ID;

        if (isUnselectedRequest) {
          const resolved = normalizeSelected(store);
          const nextSelected =
            resolved.projectId === UNSELECTED_PROJECT_ID ? null : resolved;
          if (
            nextSelected
            && (store.selected?.projectId !== nextSelected.projectId
              || store.selected?.rootBindingId !== nextSelected.rootBindingId)
          ) {
            await writeStore({ ...store, selected: nextSelected });
          }
          return { project: resolved, projects };
        }

        const matched = store.workspaces.find(
          w => w.projectId === requestedProjectId && w.rootBindingId === requestedRootBindingId,
        );
        if (!matched) {
          return {
            project: { projectId: UNSELECTED_PROJECT_ID, rootBindingId: UNSELECTED_ROOT_BINDING_ID },
            projects,
          };
        }

        if (
          store.selected?.projectId !== matched.projectId
          || store.selected?.rootBindingId !== matched.rootBindingId
        ) {
          await writeStore({
            ...store,
            selected: { projectId: matched.projectId, rootBindingId: matched.rootBindingId },
          });
        }
        return {
          project: { projectId: matched.projectId, rootBindingId: matched.rootBindingId },
          projects,
        };
      });
    },

    async addWorkspace(rawPath: string): Promise<WorkspaceAddOutcome | WorkspaceErrorOutcome> {
      const gitRoot = await resolveGitProjectRoot(rawPath);
      if (!gitRoot) {
        return { ok: false, code: 'invalid-root' };
      }
      return runExclusive(async () => {
        const store = await readStore();
        const rootBindingId = workspaceKeyForRealRoot(gitRoot.realRoot);
        const projectId = projectIdForRealRoot(gitRoot.realRoot);
        const existing = store.workspaces.find(
          w => w.realRoot === gitRoot.realRoot || w.rootBindingId === rootBindingId,
        );
        if (existing) {
          const nextStore: StoredWorkspaceFile = {
            ...store,
            selected: { projectId: existing.projectId, rootBindingId: existing.rootBindingId },
          };
          await writeStore(nextStore);
          return {
            ok: true,
            outcome: 'existing',
            workspace: toSummary(existing),
            project: { projectId: existing.projectId, rootBindingId: existing.rootBindingId },
            projects: nextStore.workspaces.map(toSummary),
            notice: '该工作区已在列表中，已直接选中。',
          };
        }

        const entry: StoredWorkspaceEntry = {
          projectId,
          rootBindingId,
          label: buildDisplayLabel({
            source: 'manual',
            isWorktree: gitRoot.isWorktree,
            realRoot: gitRoot.realRoot,
            repoName: gitRoot.repoName,
            branch: gitRoot.branch,
          }),
          realRoot: gitRoot.realRoot,
          repoKey: gitRoot.repoKey,
          source: 'manual',
          ...(gitRoot.repoName ? { repoName: gitRoot.repoName } : {}),
          ...(gitRoot.branch ? { branch: gitRoot.branch } : {}),
          addedAt: now(),
        };
        const nextStore: StoredWorkspaceFile = {
          version: WORKSPACE_STORE_VERSION,
          selected: { projectId: entry.projectId, rootBindingId: entry.rootBindingId },
          workspaces: [...store.workspaces, entry],
        };
        await writeStore(nextStore);
        return {
          ok: true,
          outcome: 'added',
          workspace: toSummary(entry),
          project: { projectId: entry.projectId, rootBindingId: entry.rootBindingId },
          projects: nextStore.workspaces.map(toSummary),
          notice: '已添加工作区并设为当前项目。',
        };
      });
    },

    async removeWorkspace(projectId: string, rootBindingId: string): Promise<WorkspaceRemoveOutcome> {
      return runExclusive(async () => {
        const store = await readStore();
        const remaining = store.workspaces.filter(
          w => !(w.projectId === projectId && w.rootBindingId === rootBindingId),
        );
        if (remaining.length === store.workspaces.length) {
          const current = normalizeSelected(store);
          return {
            ok: true,
            outcome: 'not-found',
            project: current,
            projects: store.workspaces.map(toSummary),
            notice: '未找到要移除的工作区记录。',
          };
        }
        const selectedWasRemoved =
          store.selected?.projectId === projectId && store.selected?.rootBindingId === rootBindingId;
        const nextSelected = selectedWasRemoved
          ? (remaining[0] ? { projectId: remaining[0].projectId, rootBindingId: remaining[0].rootBindingId } : null)
          : store.selected;
        const nextStore: StoredWorkspaceFile = {
          version: WORKSPACE_STORE_VERSION,
          selected: nextSelected,
          workspaces: remaining,
        };
        await writeStore(nextStore);
        const resolved = normalizeSelected(nextStore);
        return {
          ok: true,
          outcome: 'removed',
          project: resolved,
          projects: nextStore.workspaces.map(toSummary),
          notice: '已从 Baton 移除该工作区（未改动磁盘目录）。',
        };
      });
    },

    async previewOrcaWorkspaces(): Promise<OrcaPreviewOutcome> {
      const binary = await findBinary();
      if (!binary) {
        return {
          ok: true,
          orcaState: 'not-installed',
          truncated: false,
          candidates: [],
          notice: '未检测到已安装的 Orca CLI，未自动启动或安装 Orca。',
        };
      }

      const cliBaseEnv: NodeJS.ProcessEnv = {
        HOME: currentHome,
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        TMPDIR: process.env.TMPDIR || tmpdir(),
      };
      const startedAt = now();

      let wtStdout: string;
      try {
        const res = await execCli(
          binary,
          ['worktree', 'list', '--environment', 'local', '--limit', '10000', '--json'],
          {
            env: cliBaseEnv,
            timeout: ORCA_WORKTREE_LIST_TIMEOUT_MS,
            maxBuffer: ORCA_CLI_MAX_BUFFER_BYTES,
          },
        );
        wtStdout = res.stdout;
      } catch (error) {
        const classified = classifyOrcaExecError(error);
        return {
          ok: true,
          orcaState: classified.orcaState,
          truncated: false,
          candidates: [],
          notice: classified.notice,
        };
      }

      let parsedWorktrees: z.infer<typeof orcaWorktreeListSchema>;
      try {
        const raw = JSON.parse(wtStdout);
        const result = orcaWorktreeListSchema.safeParse(raw);
        if (!result.success) {
          return {
            ok: true,
            orcaState: 'failed',
            truncated: false,
            candidates: [],
            notice: 'Orca 返回的工作区列表结构无效，未执行导入。',
          };
        }
        parsedWorktrees = result.data;
      } catch {
        return {
          ok: true,
          orcaState: 'failed',
          truncated: false,
          candidates: [],
          notice: 'Orca 返回的内容不是有效 JSON，未执行导入。',
        };
      }

      const repoNameById = new Map<string, string>();
      const elapsedMs = Math.max(0, now() - startedAt);
      const repoTimeoutMs = Math.min(
        ORCA_REPO_LIST_TIMEOUT_MS,
        ORCA_PREVIEW_MAX_TOTAL_TIMEOUT_MS - elapsedMs,
      );
      if (repoTimeoutMs >= ORCA_MIN_REMAINING_TIMEOUT_MS) {
        try {
          const repoRes = await execCli(binary, ['repo', 'list', '--json'], {
            env: cliBaseEnv,
            timeout: repoTimeoutMs,
            maxBuffer: ORCA_CLI_MAX_BUFFER_BYTES,
          });
          const parsedRepos = orcaRepoListSchema.safeParse(JSON.parse(repoRes.stdout));
          if (parsedRepos.success) {
            for (const repo of parsedRepos.data.result.repos) {
              const name = sanitizeOptionalSafeText(repo.displayName)
                ?? (repo.path ? sanitizeOptionalSafeText(basename(repo.path)) : undefined);
              if (name) {
                repoNameById.set(repo.id, name);
              }
            }
          }
        } catch {
          // 仓库名只读增强失败时优雅回退到 worktree 目录名
        }
      }

      const store = await readStore();
      const existingByRoot = new Map<string, StoredWorkspaceEntry>();
      for (const entry of store.workspaces) {
        existingByRoot.set(entry.realRoot, entry);
      }

      const seenRealRoots = new Set<string>();
      const internalCandidates = new Map<string, InternalOrcaCandidate>();
      const publicCandidates: OrcaCandidate[] = [];

      for (const wt of parsedWorktrees.result.worktrees) {
        if (wt.hostId !== ORCA_LOCAL_HOST_ID || wt.isArchived || wt.isBare) continue;
        const gitRoot = await resolveGitProjectRoot(wt.path);
        if (!gitRoot || seenRealRoots.has(gitRoot.realRoot)) continue;
        seenRealRoots.add(gitRoot.realRoot);

        const repoName = repoNameById.get(wt.repoId) ?? gitRoot.repoName;
        const branch = normalizeBranchName(wt.branch) ?? gitRoot.branch;
        const label = buildDisplayLabel({
          source: 'orca',
          isWorktree: gitRoot.isWorktree,
          realRoot: gitRoot.realRoot,
          repoName,
          branch,
          fallbackName: wt.displayName,
        });
        const location = formatSafeWorkspaceLocation(gitRoot.realRoot, currentHome);
        const existing = existingByRoot.get(gitRoot.realRoot);
        const status: OrcaCandidateStatus = existing ? 'existing' : 'new';
        const candidateId = `c-${randomBytes(6).toString('hex')}`;
        const rootBindingId = workspaceKeyForRealRoot(gitRoot.realRoot);
        const projectId = existing?.projectId ?? projectIdForRealRoot(gitRoot.realRoot);

        internalCandidates.set(candidateId, {
          candidateId,
          status,
          label,
          location,
          realRoot: gitRoot.realRoot,
          projectId,
          rootBindingId,
          repoName,
          branch,
        });
        publicCandidates.push(
          orcaCandidateSchema.parse({
            candidateId,
            label,
            location,
            status,
            ...(repoName ? { repoName } : {}),
            ...(branch ? { branch } : {}),
          }),
        );
      }

      const { totalCount, worktrees } = parsedWorktrees.result;
      const truncated = parsedWorktrees.result.truncated || (totalCount !== undefined && totalCount > worktrees.length);
      const localCovered = doesHostScopeCoverLocal(parsedWorktrees.result.hostScope);
      if (localCovered && !truncated) {
        const listedPaths = new Set(worktrees.filter(w => !w.isArchived && !w.isBare).map(w => w.path));
        for (const entry of store.workspaces) {
          if (entry.source !== 'orca') continue;
          if (seenRealRoots.has(entry.realRoot)) continue;
          // 本机目录暂时不可读（如外置卷离线）不能当成 Orca 已移除。
          if (listedPaths.has(entry.realRoot)) continue;

          const candidateId = `c-${randomBytes(6).toString('hex')}`;
          const location = formatSafeWorkspaceLocation(entry.realRoot, currentHome);
          internalCandidates.set(candidateId, {
            candidateId,
            status: 'missing',
            label: entry.label,
            location,
            realRoot: entry.realRoot,
            projectId: entry.projectId,
            rootBindingId: entry.rootBindingId,
            repoName: entry.repoName,
            branch: entry.branch,
          });
          publicCandidates.push(
            orcaCandidateSchema.parse({
              candidateId,
              label: entry.label,
              location,
              status: 'missing',
              ...(entry.repoName ? { repoName: entry.repoName } : {}),
              ...(entry.branch ? { branch: entry.branch } : {}),
            }),
          );
        }
      }

      pruneExpiredPreviews();
      const previewId = `orca-${randomBytes(8).toString('hex')}`;
      previews.set(previewId, {
        previewId,
        expiresAt: now() + previewTtlMs,
        candidates: internalCandidates,
      });

      const newCount = publicCandidates.filter(c => c.status === 'new').length;
      const missingCount = publicCandidates.filter(c => c.status === 'missing').length;
      const scopeNotes: string[] = [];
      if (truncated) scopeNotes.push('Orca 列表已截断，仅展示部分项');
      if (!localCovered) scopeNotes.push('Orca 返回范围未覆盖本机，已保留现有本机工作区');
      const scopeSuffix = scopeNotes.length > 0 ? `（${scopeNotes.join('；')}）` : '';
      const notice = publicCandidates.length === 0
        ? (!localCovered
            ? 'Orca 返回的范围未覆盖本机，已保留现有本机工作区，未标记失效项。'
            : `未在 Orca 中发现可同步的本地 Git 工作区${scopeSuffix}。`)
        : `已读取 Orca 本地工作区：可新增 ${newCount} 项，已失效 ${missingCount} 项${scopeSuffix}。`;

      return {
        ok: true,
        orcaState: 'ready',
        previewId,
        truncated,
        candidates: publicCandidates,
        notice: sanitizeSafeText(notice, '已生成 Orca 工作区同步预览。'),
      };
    },

    async importOrcaWorkspaces(params): Promise<OrcaImportOutcome | WorkspaceErrorOutcome> {
      return runExclusive(async () => {
        pruneExpiredPreviews();
        const session = previews.get(params.previewId);
        if (!session || session.expiresAt <= now()) {
          previews.delete(params.previewId);
          return { ok: false, code: 'stale-preview' };
        }

        const uniqueAddIds = [...new Set(params.candidateIds)];
        const uniqueRemoveIds = [...new Set(params.removeCandidateIds ?? [])];
        const toAdd: InternalOrcaCandidate[] = [];
        const toRemove: InternalOrcaCandidate[] = [];

        for (const id of uniqueAddIds) {
          const item = session.candidates.get(id);
          if (!item || item.status !== 'new') {
            return { ok: false, code: 'service-rejected' };
          }
          toAdd.push(item);
        }
        for (const id of uniqueRemoveIds) {
          const item = session.candidates.get(id);
          if (!item || item.status !== 'missing') {
            return { ok: false, code: 'service-rejected' };
          }
          toRemove.push(item);
        }

        // 单次消费，防止同一 previewId 被重复提交
        previews.delete(params.previewId);

        const store = await readStore();
        const removeKeys = new Set(toRemove.map(item => `${item.projectId}::${item.rootBindingId}`));
        const nextWorkspaces: StoredWorkspaceEntry[] = [];
        let removedCount = 0;

        for (const existing of store.workspaces) {
          if (existing.source === 'orca' && removeKeys.has(`${existing.projectId}::${existing.rootBindingId}`)) {
            removedCount++;
            continue;
          }
          nextWorkspaces.push(existing);
        }

        const existingRoots = new Set(nextWorkspaces.map(w => w.realRoot));
        const existingBindings = new Set(nextWorkspaces.map(w => w.rootBindingId));
        let addedCount = 0;
        let firstAdded: StoredWorkspaceEntry | undefined;

        for (const candidate of toAdd) {
          const verified = await resolveGitProjectRoot(candidate.realRoot);
          if (!verified) continue;
          if (existingRoots.has(verified.realRoot) || existingBindings.has(candidate.rootBindingId)) {
            continue;
          }
          const entry: StoredWorkspaceEntry = {
            projectId: projectIdForRealRoot(verified.realRoot),
            rootBindingId: workspaceKeyForRealRoot(verified.realRoot),
            label: candidate.label,
            realRoot: verified.realRoot,
            repoKey: verified.repoKey,
            source: 'orca',
            ...(candidate.repoName ? { repoName: candidate.repoName } : {}),
            ...(candidate.branch ? { branch: candidate.branch } : {}),
            addedAt: now(),
          };
          nextWorkspaces.push(entry);
          existingRoots.add(entry.realRoot);
          existingBindings.add(entry.rootBindingId);
          addedCount++;
          if (!firstAdded) firstAdded = entry;
        }

        let nextSelected = store.selected;
        if (
          nextSelected
          && !nextWorkspaces.some(
            w => w.projectId === nextSelected!.projectId && w.rootBindingId === nextSelected!.rootBindingId,
          )
        ) {
          nextSelected = null;
        }
        if (!nextSelected && firstAdded) {
          nextSelected = { projectId: firstAdded.projectId, rootBindingId: firstAdded.rootBindingId };
        }
        if (!nextSelected && nextWorkspaces[0]) {
          nextSelected = { projectId: nextWorkspaces[0].projectId, rootBindingId: nextWorkspaces[0].rootBindingId };
        }

        const nextStore: StoredWorkspaceFile = {
          version: WORKSPACE_STORE_VERSION,
          selected: nextSelected,
          workspaces: nextWorkspaces,
        };
        if (addedCount > 0 || removedCount > 0 || nextSelected !== store.selected) {
          await writeStore(nextStore);
        }
        const resolved = normalizeSelected(nextStore);
        const outcome = addedCount > 0 || removedCount > 0 ? 'imported' : 'noop';
        const notice = outcome === 'imported'
          ? `已从 Orca 同步工作区：新增 ${addedCount} 项，移除 ${removedCount} 项。`
          : '未勾选任何可变更的工作区条目，列表保持不变。';

        return {
          ok: true,
          outcome,
          addedCount,
          removedCount,
          project: resolved,
          projects: nextStore.workspaces.map(toSummary),
          notice,
        };
      });
    },
  };
}
