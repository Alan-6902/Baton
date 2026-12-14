import { z } from 'zod';
import { CONFIG_VERSION } from '../config/discover.js';
import { runIdSchema } from '../ipc.js';
import { hasDuplicateJsonMembers } from '../knowledge/magpie.js';
import { resourceSchema, type ResourceRef } from '../resources/magpie.js';
import { CLI_IDS, PERMISSIONS, type CliId, type Permission } from '../schedule/types.js';

export const PORTABLE_CONFIG_SCHEMA_VERSION = CONFIG_VERSION;
export const PORTABLE_CONFIG_MAX_BYTES = 256 * 1024;
export const PORTABLE_CONFIG_MAX_DEPTH = 16;
export const PORTABLE_CONFIG_MAX_ROLES = 32;
export const PORTABLE_CONFIG_MAX_RESOURCES = 128;
export const PORTABLE_CONFIG_MAX_SCOPES = 64;
export const PORTABLE_CONFIG_MAX_SUBPATHS = 128;
export const PORTABLE_CONFIG_MAX_PARALLEL_PAIRS = 64;
export const PORTABLE_CONFIG_MAX_ROLE_COUNT = 64;

export const PORTABLE_CONFIG_ALLOWED_KEYS = [
  'schemaVersion',
  'team',
  'resources',
  'preferences',
] as const;

export const PORTABLE_TEAM_ALLOWED_KEYS = [
  'id',
  'version',
  'rulesVersion',
  'parallelRoles',
  'roles',
] as const;

export const PORTABLE_ROLE_ALLOWED_KEYS = [
  'roleId',
  'cli',
  'modelGroup',
  'count',
  'instanceIds',
  'permissions',
  'maxPermissions',
  'rootSafe',
] as const;

export const PORTABLE_RESOURCE_ALLOWED_KEYS = [
  'kind',
  'id',
  'agent',
  'route',
  'localOnly',
  'perCallApproval',
] as const;

export const PORTABLE_PREFERENCE_ALLOWED_KEYS = [
  'theme',
  'locale',
  'defaultBackend',
  'editorMode',
  'knowledgeScopes',
] as const;

export const PORTABLE_KNOWLEDGE_SCOPE_ALLOWED_KEYS = [
  'source',
  'logicalId',
  'includeSubpaths',
] as const;

export const PORTABLE_THEME_VALUES = ['system', 'light', 'dark'] as const;
export type PortableTheme = (typeof PORTABLE_THEME_VALUES)[number];

export const PORTABLE_BACKEND_VALUES = ['local', 'orca'] as const;
export type PortableBackend = (typeof PORTABLE_BACKEND_VALUES)[number];

export const PORTABLE_EDITOR_MODES = ['obsidian-uri', 'external-file'] as const;
export type PortableEditorMode = (typeof PORTABLE_EDITOR_MODES)[number];

export const PORTABLE_KNOWLEDGE_SCOPE_SOURCES = [
  'personal-memory',
  'project-memory',
  'obsidian',
  'magpie-memory',
] as const;
export type PortableKnowledgeScopeSource = (typeof PORTABLE_KNOWLEDGE_SCOPE_SOURCES)[number];

export const PORTABLE_CONFIG_ERROR_CODES = [
  'invalid-input',
  'unsupported-schema-version',
  'unknown-field',
  'depth-exceeded',
  'config-too-large',
  'duplicate-json-member',
  'secret-material-forbidden',
  'absolute-path-forbidden',
  'body-marker-forbidden',
  'session-or-port-forbidden',
  'device-auth-forbidden',
  'local-only-resource',
  'serena-forbidden',
  'invalid-role-policy',
] as const;
export type PortableConfigErrorCode = (typeof PORTABLE_CONFIG_ERROR_CODES)[number];

export interface PortableRoleConfig {
  readonly roleId: string;
  readonly cli: CliId;
  readonly modelGroup: string;
  readonly count: number;
  readonly instanceIds?: readonly string[];
  readonly permissions: readonly Permission[];
  readonly maxPermissions?: readonly Permission[];
  readonly rootSafe?: boolean;
}

export interface PortableTeamConfig {
  readonly id: string;
  readonly version: string;
  readonly rulesVersion?: string;
  readonly parallelRoles?: readonly (readonly [string, string])[];
  readonly roles: readonly PortableRoleConfig[];
}

export interface PortableResourceConfig extends ResourceRef {
  readonly localOnly: false;
}

export interface PortableKnowledgeScope {
  readonly source: PortableKnowledgeScopeSource;
  readonly logicalId: string;
  readonly includeSubpaths?: readonly string[];
}

export interface PortablePreferences {
  readonly theme?: PortableTheme;
  readonly locale?: string;
  readonly defaultBackend?: PortableBackend;
  readonly editorMode?: PortableEditorMode;
  readonly knowledgeScopes?: readonly PortableKnowledgeScope[];
}

export interface PortableConfig {
  readonly schemaVersion: typeof PORTABLE_CONFIG_SCHEMA_VERSION;
  readonly team: PortableTeamConfig;
  readonly resources: readonly PortableResourceConfig[];
  readonly preferences?: PortablePreferences;
}

export class PortableConfigError extends Error {
  readonly code: PortableConfigErrorCode;

  constructor(code: PortableConfigErrorCode) {
    // 诊断与错误消息严禁回显用户输入键名、键值、路径或敏感原文
    super(`portable-config rejected: ${code}`);
    this.name = 'PortableConfigError';
    this.code = code;
  }
}

const UTF8_STRICT_DECODER = new TextDecoder('utf-8', { fatal: true });
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const LOCALE_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;
const SUBPATH_SEGMENT_PATTERN = /^[A-Za-z0-9._\-\u0080-\uFFFF][A-Za-z0-9 ._\-\u0080-\uFFFF]{0,127}$/;

const SECRET_KEY_NAMES = new Set<string>([
  'apikey',
  'secret',
  'secrets',
  'token',
  'tokens',
  'password',
  'passphrase',
  'credential',
  'credentials',
  'pat',
  'cookie',
  'cookies',
  'authorization',
  'bearer',
  'privatekey',
  'masterkey',
  'signingkey',
  'cipherkey',
  'salt',
  'nonce',
  'keymaterial',
  'accesskey',
  'secretkey',
]);

const DEVICE_AUTH_KEY_NAMES = new Set<string>([
  'deviceauth',
  'deviceid',
  'devicetoken',
  'publishpermit',
  'writepermit',
  'ownerproof',
  'keyref',
  'handleid',
  'keychain',
  'keychainref',
  'trust',
  'trusted',
  'whitelist',
  'exemptions',
  'serenaregistry',
  'serenabinding',
  'serenaports',
  'localbinding',
  'rootbindingid',
]);

const PATH_KEY_NAMES = new Set<string>([
  'path',
  'configpath',
  'filepath',
  'dirpath',
  'abspath',
  'absolutepath',
  'rootpath',
  'vaultpath',
  'socketpath',
  'home',
  'homedir',
  'cwd',
  'worktree',
  'worktreeroot',
  'workdir',
  'datadir',
]);

const SESSION_PORT_KEY_NAMES = new Set<string>([
  'port',
  'serenaport',
  'gatewayport',
  'endpoint',
  'baseurl',
  'socket',
  'session',
  'sessionid',
  'conversationid',
  'tmux',
  'tmuxpane',
  'paneid',
  'windowid',
  'ownerepoch',
  'runid',
  'attemptid',
  'dispatchid',
  'taskid',
  'pid',
  'processepoch',
]);

const BODY_MARKER_KEY_NAMES = new Set<string>([
  'subject',
  'mandate',
  'prompt',
  'reports',
  'report',
  'transcript',
  'body',
  'content',
  'message',
  'messages',
  'stdout',
  'stderr',
  'diagnostic',
  'diagnostics',
  'log',
  'logs',
  'chat',
  'history',
  'raw',
  'ticket',
  'events',
]);

const FORBIDDEN_SUBPATH_SEGMENTS = new Set<string>([
  '.git',
  '.obsidian',
  '.ssh',
  '.gnupg',
  '.aws',
  '.env',
  '.claude',
  '.codex',
  '.cursor',
  '.gemini',
  '.config',
  'node_modules',
]);

const SECRET_VALUE_PATTERN =
  /^(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA|AIza|-----BEGIN |Bearer |Basic |pat[-_]|token[-_]|secret[-_]|apikey[-_]|api_key[-_]|passphrase[-_])/i;
const ABSOLUTE_PATH_VALUE_PATTERN =
  /^(?:\/|~\/|[A-Za-z]:[\\/]|\\\\|file:\/\/)|(?:^|[\\/])\.\.(?:$|[\\/])|(?:^|\/)(?:Users|home|private|Volumes|etc|var|tmp)\//i;
const SESSION_OR_PORT_VALUE_PATTERN =
  /^(?:[a-z][a-z0-9+.-]*:\/\/|sess-|session-|term_|pane_|ctx_|ticket-|attn-|assign-)|(?:^|[\s@])(?:127\.0\.0\.1|localhost|0\.0\.0\.0)(?::\d{1,5})?(?:$|[/?#])|:[0-9]{2,5}(?:$|[/?#])/i;
const DEVICE_AUTH_VALUE_PATTERN =
  /^(?:device-auth|keychain|keyref|local-key-|publish-permit|write-permit|owner-proof)/i;
const SERENA_ID_PATTERN = /(^|[-_])serena([-_]|$)/i;

function normalizeKeyName(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function classifyForbiddenKey(key: string): PortableConfigErrorCode | null {
  const norm = normalizeKeyName(key);
  if (SECRET_KEY_NAMES.has(norm)) return 'secret-material-forbidden';
  if (DEVICE_AUTH_KEY_NAMES.has(norm)) return 'device-auth-forbidden';
  if (PATH_KEY_NAMES.has(norm)) return 'absolute-path-forbidden';
  if (SESSION_PORT_KEY_NAMES.has(norm)) return 'session-or-port-forbidden';
  if (BODY_MARKER_KEY_NAMES.has(norm)) return 'body-marker-forbidden';
  return null;
}

function classifyForbiddenStringValue(value: string): PortableConfigErrorCode | null {
  if (CONTROL_CHAR_PATTERN.test(value)) {
    return 'body-marker-forbidden';
  }
  if (SECRET_VALUE_PATTERN.test(value)) {
    return 'secret-material-forbidden';
  }
  if (DEVICE_AUTH_VALUE_PATTERN.test(value)) {
    return 'device-auth-forbidden';
  }
  if (ABSOLUTE_PATH_VALUE_PATTERN.test(value)) {
    return 'absolute-path-forbidden';
  }
  if (SESSION_OR_PORT_VALUE_PATTERN.test(value)) {
    return 'session-or-port-forbidden';
  }
  return null;
}

function assertPlainObject(value: unknown): asserts value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PortableConfigError('invalid-input');
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new PortableConfigError('invalid-input');
  }
}

function inspectUntrustedTree(value: unknown, depth: number): void {
  if (depth > PORTABLE_CONFIG_MAX_DEPTH) {
    throw new PortableConfigError('depth-exceeded');
  }
  if (typeof value === 'string') {
    const code = classifyForbiddenStringValue(value);
    if (code) {
      throw new PortableConfigError(code);
    }
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new PortableConfigError('invalid-input');
    }
    return;
  }
  if (typeof value === 'boolean' || value === null || value === undefined) {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      inspectUntrustedTree(value[i], depth + 1);
    }
    return;
  }
  assertPlainObject(value);
  for (const ownKey of Reflect.ownKeys(value)) {
    if (typeof ownKey !== 'string') {
      throw new PortableConfigError('unknown-field');
    }
    if (ownKey === '__proto__' || ownKey === 'constructor' || ownKey === 'prototype') {
      throw new PortableConfigError('unknown-field');
    }
    const desc = Object.getOwnPropertyDescriptor(value, ownKey);
    if (!desc || desc.get !== undefined || desc.set !== undefined) {
      throw new PortableConfigError('invalid-input');
    }
    const forbiddenCode = classifyForbiddenKey(ownKey);
    if (forbiddenCode) {
      throw new PortableConfigError(forbiddenCode);
    }
    inspectUntrustedTree(desc.value, depth + 1);
  }
}

function assertAllowedOwnKeys(obj: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedSet = new Set<string>(allowed);
  for (const key of Reflect.ownKeys(obj)) {
    if (typeof key !== 'string') {
      throw new PortableConfigError('unknown-field');
    }
    if (!allowedSet.has(key)) {
      const forbiddenCode = classifyForbiddenKey(key);
      throw new PortableConfigError(forbiddenCode ?? 'unknown-field');
    }
  }
}

function assertSafeIdentifier(value: unknown): string {
  if (typeof value !== 'string') {
    throw new PortableConfigError('invalid-input');
  }
  const forbidden = classifyForbiddenStringValue(value);
  if (forbidden) {
    throw new PortableConfigError(forbidden);
  }
  if (!runIdSchema.safeParse(value).success) {
    throw new PortableConfigError('invalid-input');
  }
  return value;
}

function assertSafeVersion(value: unknown): string {
  if (typeof value !== 'string') {
    throw new PortableConfigError('invalid-input');
  }
  const forbidden = classifyForbiddenStringValue(value);
  if (forbidden) {
    throw new PortableConfigError(forbidden);
  }
  if (!VERSION_PATTERN.test(value) || value.includes('..')) {
    throw new PortableConfigError('invalid-input');
  }
  return value;
}

function assertSafeRelativeSubpath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw new PortableConfigError('invalid-input');
  }
  const forbidden = classifyForbiddenStringValue(value);
  if (forbidden) {
    throw new PortableConfigError(forbidden);
  }
  if (value.includes('\\') || value.startsWith('/') || value.endsWith('/') || value.includes('//')) {
    throw new PortableConfigError('absolute-path-forbidden');
  }
  const segments = value.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new PortableConfigError('absolute-path-forbidden');
    }
    if (FORBIDDEN_SUBPATH_SEGMENTS.has(seg.toLowerCase()) || !SUBPATH_SEGMENT_PATTERN.test(seg)) {
      throw new PortableConfigError('absolute-path-forbidden');
    }
  }
  return value;
}

const permissionEnum = z.enum(PERMISSIONS);
const cliEnum = z.enum(CLI_IDS);
const themeEnum = z.enum(PORTABLE_THEME_VALUES);
const backendEnum = z.enum(PORTABLE_BACKEND_VALUES);
const editorModeEnum = z.enum(PORTABLE_EDITOR_MODES);
const scopeSourceEnum = z.enum(PORTABLE_KNOWLEDGE_SCOPE_SOURCES);

function parsePermissions(raw: unknown): readonly Permission[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > PERMISSIONS.length) {
    throw new PortableConfigError('invalid-input');
  }
  const seen = new Set<Permission>();
  const out: Permission[] = [];
  for (const item of raw) {
    const parsed = permissionEnum.safeParse(item);
    if (!parsed.success || seen.has(parsed.data)) {
      throw new PortableConfigError('invalid-input');
    }
    seen.add(parsed.data);
    out.push(parsed.data);
  }
  return Object.freeze(out);
}

function parseRole(raw: unknown): PortableRoleConfig {
  assertPlainObject(raw);
  assertAllowedOwnKeys(raw, PORTABLE_ROLE_ALLOWED_KEYS);

  const roleId = assertSafeIdentifier(raw.roleId);
  const cliParsed = cliEnum.safeParse(raw.cli);
  if (!cliParsed.success) {
    throw new PortableConfigError('invalid-input');
  }
  const cli = cliParsed.data;
  const modelGroup = assertSafeIdentifier(raw.modelGroup);
  if (
    typeof raw.count !== 'number' ||
    !Number.isInteger(raw.count) ||
    raw.count < 1 ||
    raw.count > PORTABLE_CONFIG_MAX_ROLE_COUNT
  ) {
    throw new PortableConfigError('invalid-input');
  }
  const permissions = parsePermissions(raw.permissions);

  let maxPermissions: readonly Permission[] | undefined;
  if (raw.maxPermissions !== undefined) {
    maxPermissions = parsePermissions(raw.maxPermissions);
  }

  let instanceIds: readonly string[] | undefined;
  if (raw.instanceIds !== undefined) {
    if (!Array.isArray(raw.instanceIds) || raw.instanceIds.length > PORTABLE_CONFIG_MAX_ROLE_COUNT) {
      throw new PortableConfigError('invalid-input');
    }
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const item of raw.instanceIds) {
      const safeId = assertSafeIdentifier(item);
      if (seen.has(safeId)) {
        throw new PortableConfigError('invalid-input');
      }
      seen.add(safeId);
      ids.push(safeId);
    }
    instanceIds = Object.freeze(ids);
  }

  let rootSafe: boolean | undefined;
  if (raw.rootSafe !== undefined) {
    if (typeof raw.rootSafe !== 'boolean') {
      throw new PortableConfigError('invalid-input');
    }
    if (cli === 'codex' && raw.rootSafe) {
      throw new PortableConfigError('invalid-role-policy');
    }
    rootSafe = raw.rootSafe;
  }

  const out: PortableRoleConfig = {
    roleId,
    cli,
    modelGroup,
    count: raw.count,
    ...(instanceIds !== undefined ? { instanceIds } : {}),
    permissions,
    ...(maxPermissions !== undefined ? { maxPermissions } : {}),
    ...(rootSafe !== undefined ? { rootSafe } : {}),
  };
  return Object.freeze(out);
}

function parseTeam(raw: unknown): PortableTeamConfig {
  assertPlainObject(raw);
  assertAllowedOwnKeys(raw, PORTABLE_TEAM_ALLOWED_KEYS);

  const id = assertSafeIdentifier(raw.id);
  const version = assertSafeVersion(raw.version);
  const rulesVersion = raw.rulesVersion !== undefined ? assertSafeVersion(raw.rulesVersion) : undefined;

  if (!Array.isArray(raw.roles) || raw.roles.length === 0 || raw.roles.length > PORTABLE_CONFIG_MAX_ROLES) {
    throw new PortableConfigError('invalid-input');
  }
  const roles = Object.freeze(raw.roles.map(parseRole));

  let parallelRoles: readonly (readonly [string, string])[] | undefined;
  if (raw.parallelRoles !== undefined) {
    if (!Array.isArray(raw.parallelRoles) || raw.parallelRoles.length > PORTABLE_CONFIG_MAX_PARALLEL_PAIRS) {
      throw new PortableConfigError('invalid-input');
    }
    const pairs: (readonly [string, string])[] = [];
    for (const pair of raw.parallelRoles) {
      if (!Array.isArray(pair) || pair.length !== 2) {
        throw new PortableConfigError('invalid-input');
      }
      const left = assertSafeIdentifier(pair[0]);
      const right = assertSafeIdentifier(pair[1]);
      if (left === right) {
        throw new PortableConfigError('invalid-role-policy');
      }
      pairs.push(Object.freeze([left, right] as const));
    }
    parallelRoles = Object.freeze(pairs);
  }

  return Object.freeze({
    id,
    version,
    ...(rulesVersion !== undefined ? { rulesVersion } : {}),
    ...(parallelRoles !== undefined ? { parallelRoles } : {}),
    roles,
  });
}

function parseResources(raw: unknown): readonly PortableResourceConfig[] {
  if (!Array.isArray(raw) || raw.length > PORTABLE_CONFIG_MAX_RESOURCES) {
    throw new PortableConfigError('invalid-input');
  }
  const out: PortableResourceConfig[] = [];
  for (const item of raw) {
    assertPlainObject(item);
    assertAllowedOwnKeys(item, PORTABLE_RESOURCE_ALLOWED_KEYS);
    if (typeof item.id === 'string' && SERENA_ID_PATTERN.test(item.id)) {
      throw new PortableConfigError('serena-forbidden');
    }
    if (item.localOnly === true) {
      throw new PortableConfigError('local-only-resource');
    }
    const parsed = resourceSchema.safeParse(item);
    if (!parsed.success) {
      throw new PortableConfigError('invalid-input');
    }
    assertSafeIdentifier(parsed.data.id);
    out.push(
      Object.freeze({
        kind: parsed.data.kind,
        id: parsed.data.id,
        agent: parsed.data.agent,
        route: parsed.data.route,
        localOnly: false as const,
        perCallApproval: parsed.data.perCallApproval,
      }),
    );
  }
  return Object.freeze(out);
}

function parsePreferences(raw: unknown): PortablePreferences {
  assertPlainObject(raw);
  assertAllowedOwnKeys(raw, PORTABLE_PREFERENCE_ALLOWED_KEYS);

  let theme: PortableTheme | undefined;
  if (raw.theme !== undefined) {
    const parsed = themeEnum.safeParse(raw.theme);
    if (!parsed.success) {
      throw new PortableConfigError('invalid-input');
    }
    theme = parsed.data;
  }

  let locale: string | undefined;
  if (raw.locale !== undefined) {
    if (typeof raw.locale !== 'string' || !LOCALE_PATTERN.test(raw.locale)) {
      throw new PortableConfigError('invalid-input');
    }
    locale = raw.locale;
  }

  let defaultBackend: PortableBackend | undefined;
  if (raw.defaultBackend !== undefined) {
    const parsed = backendEnum.safeParse(raw.defaultBackend);
    if (!parsed.success) {
      throw new PortableConfigError('invalid-input');
    }
    defaultBackend = parsed.data;
  }

  let editorMode: PortableEditorMode | undefined;
  if (raw.editorMode !== undefined) {
    const parsed = editorModeEnum.safeParse(raw.editorMode);
    if (!parsed.success) {
      throw new PortableConfigError('invalid-input');
    }
    editorMode = parsed.data;
  }

  let knowledgeScopes: readonly PortableKnowledgeScope[] | undefined;
  if (raw.knowledgeScopes !== undefined) {
    if (!Array.isArray(raw.knowledgeScopes) || raw.knowledgeScopes.length > PORTABLE_CONFIG_MAX_SCOPES) {
      throw new PortableConfigError('invalid-input');
    }
    const scopes: PortableKnowledgeScope[] = [];
    for (const item of raw.knowledgeScopes) {
      assertPlainObject(item);
      assertAllowedOwnKeys(item, PORTABLE_KNOWLEDGE_SCOPE_ALLOWED_KEYS);
      const srcParsed = scopeSourceEnum.safeParse(item.source);
      if (!srcParsed.success) {
        throw new PortableConfigError('invalid-input');
      }
      const logicalId = assertSafeIdentifier(item.logicalId);
      let includeSubpaths: readonly string[] | undefined;
      if (item.includeSubpaths !== undefined) {
        if (!Array.isArray(item.includeSubpaths) || item.includeSubpaths.length > PORTABLE_CONFIG_MAX_SUBPATHS) {
          throw new PortableConfigError('invalid-input');
        }
        const seen = new Set<string>();
        const cleanPaths: string[] = [];
        for (const p of item.includeSubpaths) {
          const safePath = assertSafeRelativeSubpath(p);
          if (!seen.has(safePath)) {
            seen.add(safePath);
            cleanPaths.push(safePath);
          }
        }
        includeSubpaths = Object.freeze(cleanPaths);
      }
      scopes.push(
        Object.freeze({
          source: srcParsed.data,
          logicalId,
          ...(includeSubpaths !== undefined ? { includeSubpaths } : {}),
        }),
      );
    }
    knowledgeScopes = Object.freeze(scopes);
  }

  return Object.freeze({
    ...(theme !== undefined ? { theme } : {}),
    ...(locale !== undefined ? { locale } : {}),
    ...(defaultBackend !== undefined ? { defaultBackend } : {}),
    ...(editorMode !== undefined ? { editorMode } : {}),
    ...(knowledgeScopes !== undefined ? { knowledgeScopes } : {}),
  });
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        out[key] = canonicalizeValue(v);
      }
    }
    return out;
  }
  return value;
}

/**
 * 严格白名单提纯可携带配置：仅接受枚举允许字段，拒绝密钥、绝对路径、正文标记、端口、会话、设备授权及嵌套敏感数据。
 */
export function portableConfig(raw: unknown): PortableConfig {
  inspectUntrustedTree(raw, 0);
  assertPlainObject(raw);
  assertAllowedOwnKeys(raw, PORTABLE_CONFIG_ALLOWED_KEYS);

  if (raw.schemaVersion !== PORTABLE_CONFIG_SCHEMA_VERSION) {
    throw new PortableConfigError('unsupported-schema-version');
  }

  const team = parseTeam(raw.team);
  const resources = parseResources(raw.resources);
  const preferences = raw.preferences !== undefined ? parsePreferences(raw.preferences) : undefined;

  return Object.freeze({
    schemaVersion: PORTABLE_CONFIG_SCHEMA_VERSION,
    team,
    resources,
    ...(preferences !== undefined ? { preferences } : {}),
  });
}

export function serializePortableConfig(config: PortableConfig): Uint8Array {
  const verified = portableConfig(config);
  const serialized = `${JSON.stringify(canonicalizeValue(verified), null, 2)}\n`;
  const bytes = new Uint8Array(Buffer.from(serialized, 'utf8'));
  if (bytes.byteLength > PORTABLE_CONFIG_MAX_BYTES) {
    throw new PortableConfigError('config-too-large');
  }
  return bytes;
}

export function parsePortableConfigBytes(
  bytes: Uint8Array,
  maxBytes: number = PORTABLE_CONFIG_MAX_BYTES,
): PortableConfig {
  const bounded = Math.min(maxBytes, PORTABLE_CONFIG_MAX_BYTES);
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new PortableConfigError('invalid-input');
  }
  if (bytes.byteLength > bounded) {
    throw new PortableConfigError('config-too-large');
  }
  for (let i = 0; i < bytes.byteLength; i++) {
    if (bytes[i] === 0) {
      throw new PortableConfigError('body-marker-forbidden');
    }
  }
  let text: string;
  try {
    text = UTF8_STRICT_DECODER.decode(bytes);
  } catch {
    throw new PortableConfigError('invalid-input');
  }
  if (hasDuplicateJsonMembers(text, PORTABLE_CONFIG_MAX_DEPTH)) {
    throw new PortableConfigError('duplicate-json-member');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new PortableConfigError('invalid-input');
  }
  return portableConfig(parsed);
}
