import { z } from 'zod';

import { lstatSync, realpathSync } from 'node:fs';
import { extname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
export const OBSIDIAN_URI_SCHEME = 'obsidian:';
export const OBSIDIAN_URI_ACTION = 'open';

export const EXISTING_SYNC_PROVIDERS = [
  'obsidian-sync',
  'icloud',
  'syncthing',
  'dropbox',
  'onedrive',
  'google-drive',
  'git-sync',
  'magpie-follow',
  'custom-sync',
] as const;

export type ExistingSyncProvider = (typeof EXISTING_SYNC_PROVIDERS)[number];

export const OBSIDIAN_TRIGGERS = ['user-action', 'background', 'auto'] as const;
export type ObsidianTrigger = (typeof OBSIDIAN_TRIGGERS)[number];

export interface Binding {
  readonly vaultId: string;
  readonly vaultName: string;
  readonly rootPath?: string;
  readonly existingSync?: ExistingSyncProvider | null;
  readonly existingSyncRoots?: readonly string[];
  readonly trigger?: ObsidianTrigger;
}

export const OBSIDIAN_ERROR_CODES = [
  'invalid-binding',
  'user-action-required',
  'duplicate-sync-conflict',
  'absolute-path',
  'path-traversal',
  'forbidden-path',
  'symlink-escape',
  'directory-alias',
  'not-implemented',
] as const;

export type ObsidianErrorCode = (typeof OBSIDIAN_ERROR_CODES)[number];

export class ObsidianLinkError extends Error {
  readonly code: ObsidianErrorCode;

  constructor(code: ObsidianErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'ObsidianLinkError';
    this.code = code;
  }
}

export const bindingSchema = z.strictObject({
  vaultId: z.string().min(1),
  vaultName: z.string().min(1),
  rootPath: z.string().min(1).optional(),
  existingSync: z.enum(EXISTING_SYNC_PROVIDERS).nullable().optional(),
  existingSyncRoots: z.array(z.string().min(1)).optional(),
  trigger: z.enum(OBSIDIAN_TRIGGERS).optional(),
});

export const LOGICAL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:/;

export const SYNC_MARKER_RELATIVE_PATHS = [
  '.obsidian/sync.json',
  '.stfolder',
  '.stignore',
  '.dropbox',
  '.dropbox.attr',
  '.baton-external-sync',
] as const;

export const CLOUD_SYNC_PATH_SEGMENTS = new Set<string>([
  'com~apple~clouddocs',
  'mobile documents',
]);

export const OBSIDIAN_FORBIDDEN_LINK_SEGMENTS = new Set<string>([
  '.obsidian',
  '.trash',
  '.git',
  '.hg',
  '.svn',
  '.private',
  '.secrets',
  '.ssh',
  '.gnupg',
  '.aws',
  '.kube',
  '.keychain',
  '.cache',
  'cache',
  'caches',
  'plugins',
  '.plugins',
  '.claude',
  '.codex',
  '.cursor',
  '.kiro',
  '.pi',
  '.gemini',
  '.agents',
  '.serena',
  '.config',
  '.local',
  '.baton',
  '.superpowers',
  'node_modules',
]);

export const FORBIDDEN_LINK_EXTENSIONS = new Set<string>([
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.sh',
  '.bash',
  '.zsh',
  '.command',
  '.exe',
  '.dll',
  '.dylib',
  '.so',
  '.app',
  '.dmg',
  '.pkg',
  '.bin',
  '.wasm',
  '.jar',
  '.py',
  '.rb',
  '.pl',
  '.php',
  '.bat',
  '.ps1',
  '.key',
  '.pem',
  '.p12',
  '.env',
]);

export function stripMacSystemPrivatePrefix(absPath: string): string {
  const normalized = normalize(absPath);
  if (normalized === '/private/var' || normalized.startsWith('/private/var/')) {
    return normalized.slice('/private'.length);
  }
  if (normalized === '/private/tmp' || normalized.startsWith('/private/tmp/')) {
    return normalized.slice('/private'.length);
  }
  return normalized;
}

export function isValidVaultName(vaultName: string): boolean {
  if (!vaultName || vaultName.trim().length === 0 || vaultName.length > 255) return false;
  if (CONTROL_CHAR_PATTERN.test(vaultName)) return false;
  if (vaultName.includes('/') || vaultName.includes('\\') || vaultName.includes(':')) return false;
  if (vaultName === '.' || vaultName === '..' || vaultName.includes('..')) return false;
  return true;
}

export function assertSafeRelativePath(
  relative: string,
  options?: { readonly requireMarkdown?: boolean; readonly rejectForbiddenSegments?: boolean },
): string {
  if (typeof relative !== 'string' || relative.length === 0) {
    throw new ObsidianLinkError('forbidden-path');
  }
  if (CONTROL_CHAR_PATTERN.test(relative)) {
    throw new ObsidianLinkError('forbidden-path');
  }
  if (relative.startsWith('/') || relative.startsWith('\\') || WINDOWS_DRIVE_PATTERN.test(relative)) {
    throw new ObsidianLinkError('absolute-path');
  }
  if (relative.includes('\\')) {
    throw new ObsidianLinkError('path-traversal');
  }

  const segments = relative.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new ObsidianLinkError('path-traversal');
    }
    if (options?.rejectForbiddenSegments !== false) {
      const lower = segment.toLowerCase();
      if (OBSIDIAN_FORBIDDEN_LINK_SEGMENTS.has(lower)) {
        throw new ObsidianLinkError('forbidden-path');
      }
    }
  }

  const last = segments[segments.length - 1]!;
  const lowerLast = last.toLowerCase();
  const ext = extname(lowerLast);
  if (lowerLast === '.env' || lowerLast.startsWith('.env.') || FORBIDDEN_LINK_EXTENSIONS.has(ext)) {
    throw new ObsidianLinkError('forbidden-path');
  }
  if (options?.requireMarkdown && ext !== '.md') {
    throw new ObsidianLinkError('forbidden-path');
  }

  return relative;
}

function candidateCanonicalFormsSync(rawPath: string): string[] {
  const forms = new Set<string>();
  const resolved = stripMacSystemPrivatePrefix(resolve(rawPath));
  forms.add(resolved);
  try {
    forms.add(stripMacSystemPrivatePrefix(realpathSync(rawPath)));
  } catch {
    // 路径在纯逻辑检验场景可能尚未落盘，保留逻辑规范路径参与比对
  }
  return [...forms];
}

export function pathsOverlapSync(pathA: string, pathB: string): boolean {
  const formsA = candidateCanonicalFormsSync(pathA);
  const formsB = candidateCanonicalFormsSync(pathB);
  for (const a of formsA) {
    for (const b of formsB) {
      if (a === b || a.startsWith(`${b}${sep}`) || b.startsWith(`${a}${sep}`)) {
        return true;
      }
    }
  }
  return false;
}

function isErrnoCode(error: unknown, ...codes: string[]): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string' &&
    codes.includes((error as { code: string }).code)
  );
}

function validateOptionalRootPathSync(rootPath: string): string | undefined {
  if (CONTROL_CHAR_PATTERN.test(rootPath) || !isAbsolute(rootPath)) {
    throw new ObsidianLinkError('invalid-binding');
  }
  if (rootPath.split('/').some(seg => seg === '.' || seg === '..')) {
    throw new ObsidianLinkError('path-traversal');
  }
  try {
    const info = lstatSync(rootPath);
    if (info.isSymbolicLink()) {
      throw new ObsidianLinkError('directory-alias');
    }
    if (!info.isDirectory()) {
      throw new ObsidianLinkError('invalid-binding');
    }
    const real = realpathSync(rootPath);
    if (stripMacSystemPrivatePrefix(rootPath) !== stripMacSystemPrivatePrefix(real)) {
      throw new ObsidianLinkError('directory-alias');
    }
    return real;
  } catch (error) {
    if (error instanceof ObsidianLinkError) throw error;
    if (isErrnoCode(error, 'ENOENT')) {
      return undefined;
    }
    throw new ObsidianLinkError('invalid-binding');
  }
}

export function detectExistingSyncOverlapSync(
  rootPath: string | undefined,
  existingSync: ExistingSyncProvider | null | undefined,
  existingSyncRoots: readonly string[] | undefined,
): ExistingSyncProvider | 'marker' | 'root-overlap' | null {
  if (existingSync) {
    return existingSync;
  }
  if (rootPath) {
    const segments = rootPath.split('/').map(s => s.toLowerCase());
    if (segments.some(seg => CLOUD_SYNC_PATH_SEGMENTS.has(seg))) {
      return 'icloud';
    }
    if (existingSyncRoots) {
      for (const syncRoot of existingSyncRoots) {
        if (pathsOverlapSync(rootPath, syncRoot)) {
          return 'root-overlap';
        }
      }
    }
    for (const marker of SYNC_MARKER_RELATIVE_PATHS) {
      try {
        lstatSync(join(rootPath, marker));
        return 'marker';
      } catch (error) {
        if (isErrnoCode(error, 'ENOENT', 'ENOTDIR')) {
          continue;
        }
        return 'marker';
      }
    }
  }
  return null;
}

export function noteLink(binding: Binding, relative: string): URL {
  const parsed = bindingSchema.safeParse(binding);
  if (!parsed.success) {
    throw new ObsidianLinkError('invalid-binding');
  }
  const data = parsed.data;
  if (!LOGICAL_ID_PATTERN.test(data.vaultId) || !isValidVaultName(data.vaultName)) {
    throw new ObsidianLinkError('invalid-binding');
  }
  if (data.trigger !== undefined && data.trigger !== 'user-action') {
    throw new ObsidianLinkError('user-action-required');
  }

  let verifiedRoot: string | undefined;
  if (data.rootPath !== undefined) {
    verifiedRoot = validateOptionalRootPathSync(data.rootPath);
  }
  if (data.existingSyncRoots) {
    for (const syncRoot of data.existingSyncRoots) {
      if (CONTROL_CHAR_PATTERN.test(syncRoot) || !isAbsolute(syncRoot)) {
        throw new ObsidianLinkError('invalid-binding');
      }
    }
  }

  const overlap = detectExistingSyncOverlapSync(
    verifiedRoot ?? data.rootPath,
    data.existingSync,
    data.existingSyncRoots,
  );
  if (overlap !== null) {
    throw new ObsidianLinkError('duplicate-sync-conflict');
  }

  const safeRelative = assertSafeRelativePath(relative, {
    requireMarkdown: true,
    rejectForbiddenSegments: true,
  });

  const href = `${OBSIDIAN_URI_SCHEME}//${OBSIDIAN_URI_ACTION}?vault=${encodeURIComponent(data.vaultName)}&file=${encodeURIComponent(safeRelative)}`;
  const url = new URL(href);
  if (url.protocol !== OBSIDIAN_URI_SCHEME || url.hostname !== OBSIDIAN_URI_ACTION) {
    throw new ObsidianLinkError('invalid-binding');
  }
  return url;
}
