// Serena 宿主连接绑定只读预览：物理零写入，区分项目内五类配置与外部 Hook 管理的 Antigravity，保留所有无关 MCP。
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { projectSchema } from '../config/discover.js';
import type { ProjectRef } from '../contracts.js';
import { SERENA_HOST_IDS, type SerenaHostId } from './inventory.js';

export const PROJECT_MANAGED_HOSTS = Object.freeze(['claude', 'cursor', 'codex', 'kiro', 'pi'] as const);
export type ProjectManagedHostId = (typeof PROJECT_MANAGED_HOSTS)[number];

export const EXTERNAL_HOOK_HOSTS = Object.freeze(['agy'] as const);
export type ExternalHookHostId = (typeof EXTERNAL_HOOK_HOSTS)[number];

export const SERENA_OPERATIONS = Object.freeze([
  'register',
  'start',
  'stop',
  'restart',
  'unregister',
  'reconcile-hosts',
  'exempt-add',
  'exempt-remove',
] as const);
export type SerenaManagementOperation = (typeof SERENA_OPERATIONS)[number];

interface HostTargetMeta {
  readonly relativePath: string;
  readonly management: 'project-file' | 'external-hook';
  readonly formatLabel: string;
}

const HOST_TARGETS: Readonly<Record<SerenaHostId, HostTargetMeta>> = Object.freeze({
  claude: Object.freeze({ relativePath: '.mcp.json', management: 'project-file', formatLabel: '项目内 MCP JSON' }),
  cursor: Object.freeze({ relativePath: '.cursor/mcp.json', management: 'project-file', formatLabel: 'Cursor 项目级 MCP JSON' }),
  codex: Object.freeze({ relativePath: '.codex/config.toml', management: 'project-file', formatLabel: 'Codex 项目级 TOML' }),
  kiro: Object.freeze({ relativePath: '.kiro/settings/mcp.json', management: 'project-file', formatLabel: 'Kiro 项目级 MCP JSON' }),
  pi: Object.freeze({ relativePath: '.pi/mcp.json', management: 'project-file', formatLabel: 'Pi 项目级 MCP JSON' }),
  agy: Object.freeze({ relativePath: '.agents/mcp_config.json', management: 'external-hook', formatLabel: '外部 SessionStart Hook 投影' }),
});

const safeServerNameSchema = z.string().min(1).max(128).refine(v => !/[\r\n\0]/.test(v));
const portSchema = z.number().int().min(1).max(65535);
const LOOPBACK_SERENA_URL_PATTERN = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/mcp$/;
const serenaEntrySchema = z.strictObject({
  transport: z.enum(['http', 'stdio', 'unknown']),
  url: z.string().min(1).max(256).refine(v => !/[\r\n\0]/.test(v)).optional(),
  port: portSchema.optional(),
});

export const hostConfigSnapshotSchema = z.strictObject({
  host: z.enum(SERENA_HOST_IDS),
  root: z.string().min(1).refine(v => isAbsolute(v) && !v.includes('\0') && resolve(v) === v),
  existingMcpServers: z.array(safeServerNameSchema),
  serenaEntry: serenaEntrySchema.optional(),
  parseError: z.boolean().optional(),
});

export interface HostConfigSnapshot {
  readonly host: SerenaHostId;
  readonly root: string;
  readonly existingMcpServers: readonly string[];
  readonly serenaEntry?: {
    readonly transport: 'http' | 'stdio' | 'unknown';
    readonly url?: string;
    readonly port?: number;
  };
  readonly parseError?: boolean;
}

export interface HostBindingPreviewInput {
  readonly project: ProjectRef;
  readonly canonicalRoot: string;
  readonly operation: SerenaManagementOperation;
  readonly port?: number;
  readonly snapshots?: readonly HostConfigSnapshot[];
}

export interface HostBindingPlanEntry {
  readonly host: SerenaHostId;
  readonly relativePath: string;
  readonly management: 'project-file' | 'external-hook';
  readonly directWriteAllowed: boolean;
  readonly action: 'set-http' | 'remove-serena' | 'no-change' | 'external-hook-managed' | 'blocked';
  readonly expectedEndpoint?: string;
  readonly observedTransport: 'none' | 'http' | 'stdio' | 'unknown';
  readonly observedPort?: number;
  readonly observedEntryDigest: string;
  readonly replacesLegacyStdio: boolean;
  readonly preservedMcpServers: readonly string[];
  readonly preservesUnrelatedMcp: boolean;
  readonly note: string;
  readonly conflictReason?: string;
}

export interface HostBindingPreview {
  readonly readOnly: true;
  readonly mutations: 0;
  readonly project: ProjectRef;
  readonly expectedEndpoint?: string;
  readonly projectManagedHosts: readonly HostBindingPlanEntry[];
  readonly externalHookHosts: readonly HostBindingPlanEntry[];
  readonly preservedMcpServers: readonly string[];
  readonly hasConflict: boolean;
  readonly conflictReasons: readonly string[];
}

const inputSchema = z.strictObject({
  project: projectSchema,
  canonicalRoot: z.string().min(1).refine(v => isAbsolute(v) && !v.includes('\0') && resolve(v) === v),
  operation: z.enum(SERENA_OPERATIONS),
  port: portSchema.optional(),
  snapshots: z.array(hostConfigSnapshotSchema).optional(),
});

function isForbiddenRoot(candidate: string): boolean {
  const normalized = resolve(candidate);
  const home = resolve(homedir());
  return dirname(normalized) === normalized
    || normalized === home
    || normalized === join(home, 'Desktop')
    || normalized === join(home, 'Downloads')
    || normalized === join(home, 'cache');
}

function isSerenaKey(name: string): boolean {
  return name.trim().toLowerCase() === 'serena';
}

function extractPreservedServers(snapshot?: HostConfigSnapshot): readonly string[] {
  if (!snapshot) return Object.freeze([]);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of snapshot.existingMcpServers) {
    if (isSerenaKey(name)) continue;
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  out.sort();
  return Object.freeze(out);
}

function inspectSerenaEntry(
  host: SerenaHostId,
  entry?: HostConfigSnapshot['serenaEntry'],
): {
  readonly transport: 'none' | 'http' | 'stdio' | 'unknown';
  readonly port?: number;
  readonly digest: string;
  readonly untrusted: boolean;
} {
  if (!entry) {
    return {
      transport: 'none',
      digest: createHash('sha256').update('serena-entry:none').digest('hex'),
      untrusted: false,
    };
  }
  const digest = createHash('sha256').update(JSON.stringify({
    transport: entry.transport,
    port: entry.port ?? null,
    url: entry.url ?? null,
  })).digest('hex');

  if (entry.transport === 'unknown') {
    return { transport: 'unknown', digest, untrusted: true };
  }
  if (entry.transport === 'stdio') {
    // Antigravity 外部 Hook 只接受固定回环 HTTP；项目内五类配置允许识别旧 stdio 并计划收敛。
    return { transport: 'stdio', digest, untrusted: host === 'agy' };
  }
  let parsedUrlPort: number | undefined;
  if (entry.url !== undefined) {
    const match = LOOPBACK_SERENA_URL_PATTERN.exec(entry.url);
    if (!match) {
      return { transport: 'http', digest, untrusted: true };
    }
    const num = Number(match[1]);
    if (!Number.isSafeInteger(num) || num < 1 || num > 65535) {
      return { transport: 'http', digest, untrusted: true };
    }
    parsedUrlPort = num;
  }
  if (parsedUrlPort !== undefined && entry.port !== undefined && parsedUrlPort !== entry.port) {
    return { transport: 'http', digest, untrusted: true };
  }
  const resolvedPort = parsedUrlPort ?? entry.port;
  if (resolvedPort === undefined) {
    return { transport: 'http', digest, untrusted: true };
  }
  return { transport: 'http', port: resolvedPort, digest, untrusted: false };
}

/**
 * 纯只读生成当前规范项目根的宿主连接预览：
 * - 项目内五类配置（claude / cursor / codex / kiro / pi）绑定本项目唯一 loopback HTTP 端点并保留所有无关 MCP；
 * - Antigravity（agy）严格归属外部 SessionStart Hook 维护，绝不生成直接写盘计划；
 * - 任何跨根快照、重复宿主快照或配置解析损坏均显式阻断。
 */
export function previewBindings(input: HostBindingPreviewInput): HostBindingPreview {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success || isForbiddenRoot(parsed.data.canonicalRoot)) {
    const safeProject = projectSchema.safeParse(input?.project).success
      ? Object.freeze({ ...input.project })
      : Object.freeze({ projectId: 'invalid-project', rootBindingId: 'invalid-root' });
    return Object.freeze({
      readOnly: true,
      mutations: 0,
      project: safeProject,
      projectManagedHosts: Object.freeze([]),
      externalHookHosts: Object.freeze([]),
      preservedMcpServers: Object.freeze([]),
      hasConflict: true,
      conflictReasons: Object.freeze(['invalid-host-preview-input']),
    });
  }

  const { project, canonicalRoot, operation, port, snapshots } = parsed.data;
  const conflictSet = new Set<string>();
  const byHost = new Map<SerenaHostId, HostConfigSnapshot>();
  const duplicateHosts = new Set<SerenaHostId>();

  const untrustedHosts = new Set<SerenaHostId>();
  for (const snap of snapshots ?? []) {
    if (byHost.has(snap.host)) {
      duplicateHosts.add(snap.host);
      conflictSet.add('duplicate-host-snapshot');
    } else {
      byHost.set(snap.host, snap);
    }
    if (snap.root !== canonicalRoot) {
      conflictSet.add('cross-root-host-snapshot');
    }
    if (snap.parseError) {
      conflictSet.add('host-config-parse-error');
    }
    if (inspectSerenaEntry(snap.host, snap.serenaEntry).untrusted) {
      untrustedHosts.add(snap.host);
      conflictSet.add('untrusted-serena-entry');
    }
  }

  const requiresPort = operation === 'register' || operation === 'reconcile-hosts' || operation === 'start' || operation === 'restart';
  if (requiresPort && port === undefined) {
    conflictSet.add('missing-port');
  }
  const expectedEndpoint = port !== undefined ? `http://127.0.0.1:${port}/mcp` : undefined;

  const allPreserved = new Set<string>();
  const buildEntry = (host: SerenaHostId): HostBindingPlanEntry => {
    const meta = HOST_TARGETS[host];
    const snap = byHost.get(host);
    const preserved = extractPreservedServers(snap);
    for (const s of preserved) allPreserved.add(s);

    const observed = inspectSerenaEntry(host, snap?.serenaEntry);
    let conflictReason: string | undefined;
    if (duplicateHosts.has(host)) {
      conflictReason = 'duplicate-host-snapshot';
    } else if (snap && snap.root !== canonicalRoot) {
      conflictReason = 'cross-root-host-snapshot';
    } else if (snap?.parseError) {
      conflictReason = 'host-config-parse-error';
    } else if (untrustedHosts.has(host) || observed.untrusted) {
      conflictReason = 'untrusted-serena-entry';
    }

    const observedMeta = {
      observedTransport: observed.transport,
      ...(observed.port !== undefined ? { observedPort: observed.port } : {}),
      observedEntryDigest: observed.digest,
    };
    const replacesLegacyStdio = observed.transport === 'stdio' && meta.management === 'project-file';

    if (meta.management === 'external-hook') {
      return Object.freeze({
        host,
        relativePath: meta.relativePath,
        management: 'external-hook' as const,
        directWriteAllowed: false,
        action: conflictReason ? ('blocked' as const) : ('external-hook-managed' as const),
        ...(expectedEndpoint ? { expectedEndpoint } : {}),
        ...observedMeta,
        replacesLegacyStdio: false,
        preservedMcpServers: preserved,
        preservesUnrelatedMcp: true,
        note: conflictReason
          ? `外部 Hook 宿主 ${host} 快照存在冲突（${conflictReason}），已阻断。`
          : `由外部 SessionStart Hook 按 registry.json 同步至 ${meta.relativePath} 并写 git info/exclude；Baton 不直接改写，且保留无关 MCP。`,
        ...(conflictReason ? { conflictReason } : {}),
      });
    }

    if (conflictReason) {
      return Object.freeze({
        host,
        relativePath: meta.relativePath,
        management: 'project-file' as const,
        directWriteAllowed: false,
        action: 'blocked' as const,
        ...(expectedEndpoint ? { expectedEndpoint } : {}),
        ...observedMeta,
        replacesLegacyStdio,
        preservedMcpServers: preserved,
        preservesUnrelatedMcp: true,
        note: `${meta.formatLabel}（${meta.relativePath}）检测到冲突（${conflictReason}），不覆盖或写入。`,
        conflictReason,
      });
    }

    if (operation === 'stop' || operation === 'exempt-add' || operation === 'exempt-remove') {
      return Object.freeze({
        host,
        relativePath: meta.relativePath,
        management: 'project-file' as const,
        directWriteAllowed: true,
        action: 'no-change' as const,
        ...(expectedEndpoint ? { expectedEndpoint } : {}),
        ...observedMeta,
        replacesLegacyStdio: false,
        preservedMcpServers: preserved,
        preservesUnrelatedMcp: true,
        note: `${meta.formatLabel}（${meta.relativePath}）本次演练无需改动，保留无关 MCP（${preserved.length} 项）。`,
      });
    }

    if (operation === 'unregister') {
      return Object.freeze({
        host,
        relativePath: meta.relativePath,
        management: 'project-file' as const,
        directWriteAllowed: true,
        action: 'remove-serena' as const,
        ...observedMeta,
        replacesLegacyStdio,
        preservedMcpServers: preserved,
        preservesUnrelatedMcp: true,
        note: `仅预览移除 ${meta.relativePath} 中本项目的 serena 条目，保留全部无关 MCP（${preserved.length} 项）；隔离演练不写盘。`,
      });
    }

    if (!expectedEndpoint) {
      return Object.freeze({
        host,
        relativePath: meta.relativePath,
        management: 'project-file' as const,
        directWriteAllowed: false,
        action: 'blocked' as const,
        ...observedMeta,
        replacesLegacyStdio,
        preservedMcpServers: preserved,
        preservesUnrelatedMcp: true,
        note: `缺少本项目唯一固定端口，已阻止生成 ${meta.relativePath} 绑定预览。`,
        conflictReason: 'missing-port',
      });
    }

    return Object.freeze({
      host,
      relativePath: meta.relativePath,
      management: 'project-file' as const,
      directWriteAllowed: true,
      action: 'set-http' as const,
      expectedEndpoint,
      ...observedMeta,
      replacesLegacyStdio,
      preservedMcpServers: preserved,
      preservesUnrelatedMcp: true,
      note: replacesLegacyStdio
        ? `预览将 ${meta.relativePath} 的旧 stdio 入口收敛为本项目唯一端点 ${expectedEndpoint}，保留无关 MCP（${preserved.length} 项）；隔离演练不写盘。`
        : `预览将 ${meta.relativePath} 指向本项目唯一端点 ${expectedEndpoint}，保留无关 MCP（${preserved.length} 项）；隔离演练不写盘。`,
    });
  };

  const projectManagedHosts = Object.freeze(PROJECT_MANAGED_HOSTS.map(buildEntry));
  const externalHookHosts = Object.freeze(EXTERNAL_HOOK_HOSTS.map(buildEntry));
  const conflictReasons = Object.freeze([...conflictSet].sort());

  return Object.freeze({
    readOnly: true,
    mutations: 0,
    project: Object.freeze({ ...project }),
    ...(expectedEndpoint ? { expectedEndpoint } : {}),
    projectManagedHosts,
    externalHookHosts,
    preservedMcpServers: Object.freeze([...allPreserved].sort()),
    hasConflict: conflictReasons.length > 0,
    conflictReasons,
  });
}
