import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, fstatSync, promises as fs, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { FRAME_REASON_CODES, FRAME_SOURCES, FRAME_STATES, parseFrame, type StatusFrame } from './contracts.js';
import {
  acceptRequest,
  APP_ICON_SELECT_IDS,
  BUILTIN_APP_ICON_IDS,
  conflictKeySchema,
  createDispatcher,
  DESKTOP_ACTIONS,
  DESKTOP_ERROR_CODES,
  DEVICE_HANDOFF_OPERATIONS,
  IPC_VERSION,
  KEY_BYTES,
  KNOWLEDGE_PREVIEW_OPERATIONS,
  Peer,
  runIdSchema,
  safeRepoKeySchema,
  SERENA_DESKTOP_OPERATIONS,
  SERENA_TAKEOVER_OPERATIONS,
  sourceKeySchema,
  SYNC_CONNECT_OPERATIONS,
  SYNC_RUNTIME_OPERATIONS,
  type ActionMap,
  type DesktopErrorCode,
  type Request,
} from './ipc.js';
import {
  createWorkspaceService,
  orcaCandidateSchema,
  orcaStateSchema,
  UNSELECTED_PROJECT_ID,
  UNSELECTED_ROOT_BINDING_ID,
  workspaceSummarySchema,
  type WorkspaceService,
} from './workspaces.js';
import { ensurePrivateDirectory, PRIVATE_FILE_MODE, readPrivateFile } from './storage.js';

const SOCKET_NAME = 'workbench.sock';
const KEY_NAME = 'workbench.key';
const BOOTSTRAP_FD = 3;
const MAX_REQUEST_BYTES = 4096;
const MAX_SOCKET_BYTES = 103; // macOS sockaddr_un.sun_path 留出结尾的 NUL。

export interface StatusChannelAdapter {
  readonly socketPath: string;
  subscribe(listener: (frame: StatusFrame) => void): () => void;
  close(): Promise<void>;
}

export interface CoordinatorFrameSink {
  onStatusFrame?(frame: StatusFrame): void | Promise<void>;
  close?(): void | Promise<void>;
}

// 独立服务只依赖打包清单中的模块。来源由服务端注入，发送前再次校验最小投影。
const epoch = z.number().int().safe().positive();
const boardRowSchema = z.strictObject({
  ref: z.strictObject({ projectId: runIdSchema, runId: runIdSchema, taskId: runIdSchema, attemptId: runIdSchema }),
  source: z.enum(FRAME_SOURCES),
  roleId: runIdSchema,
  phase: runIdSchema,
  ownerEpoch: epoch,
  instance: z.strictObject({ instanceId: runIdSchema, processEpoch: epoch }).optional(),
  state: z.enum(FRAME_STATES),
  observedAt: z.number().int().safe().nonnegative(),
  jumpRef: runIdSchema.optional(),
  reasonCode: z.enum(FRAME_REASON_CODES).optional(),
}).refine(row => (row.instance !== undefined || row.state === 'unknown')
  && (row.jumpRef === undefined || (row.state !== 'unknown' && row.state !== 'present')));
export type BoardRow = z.infer<typeof boardRowSchema>;
const boardSnapshot = z.array(boardRowSchema);

// 受控桌面动作投影校验：只依赖打包清单内的 zod 与核心模块，绝不放行自由文本、路径或凭据。
const versionText = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const nonNegInt = z.number().int().safe().nonnegative();
const safeItemKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const safeLabel = z.string().min(1).max(160).refine(text => !/[\r\n\0]/.test(text) && !text.includes('/Users/'));
const safeRelativePath = z
  .string()
  .min(1)
  .max(256)
  .refine(text => !/[\r\n\0\\]/.test(text) && !text.startsWith('/') && !text.includes('..') && !text.includes('/Users/'));
const KNOWLEDGE_SOURCE_ENUM = z.enum([
  'personal-memory',
  'project-memory',
  'obsidian',
  'magpie-memory',
  'portable-config',
]);
const KNOWLEDGE_BINDING_STATUS_ENUM = z.enum([
  'bound',
  'unbound',
  'ambiguous',
  'identity-changed',
  'sync-overlap',
  'unsafe-destination',
]);
const SYNC_CONFLICT_PROJECTION = z.strictObject({
  entryKey: conflictKeySchema,
  relativePath: safeRelativePath,
  reason: z.enum(['both-modified', 'remote-deleted', 'local-deleted-remote-modified', 'path-collision']),
  artifactLabel: safeLabel,
  localPreserved: z.literal(true),
  resolved: z.boolean(),
});
const SYNC_SOURCE_PROJECTION = z.strictObject({
  sourceKey: sourceKeySchema,
  source: KNOWLEDGE_SOURCE_ENUM,
  logicalId: runIdSchema,
  status: z.enum([
    'applied',
    'applied-with-conflicts',
    'staged-awaiting-binding',
    'blocked-identity-changed',
    'interrupted',
    'failed',
  ]),
  appliedCount: nonNegInt,
  keptLocalCount: nonNegInt,
  conflictCount: nonNegInt,
  baselineAdvanced: z.boolean(),
  retryable: z.boolean(),
  errorCode: safeItemKey.optional(),
  conflicts: z.array(SYNC_CONFLICT_PROJECTION).max(64),
});
const KNOWLEDGE_SOURCE_PROJECTION = z.strictObject({
  sourceKey: sourceKeySchema,
  source: KNOWLEDGE_SOURCE_ENUM,
  logicalId: runIdSchema,
  status: z.enum(['ready', 'blocked', 'unconfigured']),
  bindingStatus: KNOWLEDGE_BINDING_STATUS_ENUM,
  bindingLabel: safeLabel.nullable(),
  entryCount: nonNegInt,
  blockedReason: safeItemKey.optional(),
  previewFingerprint: hex64.optional(),
});
const cliIdEnum = z.enum(['claude', 'codex', 'pi', 'agy']);
const toolIdEnum = z.enum(['graphifyy', 'serena', 'magpie', 'tmux', 'claude', 'codex', 'pi', 'agy']);
const graphStatusEnum = z.enum([
  'not-installed', 'command-unavailable', 'unverified', 'missing', 'stale',
  'unqueryable', 'queryable', 'unsafe-index', 'failed',
]);
const projectRefSchema = z.strictObject({ projectId: runIdSchema, rootBindingId: runIdSchema });
const refStrictSchema = z.strictObject({
  projectId: runIdSchema, runId: runIdSchema, taskId: runIdSchema, attemptId: runIdSchema,
});
const workflowProjectionSchema = z.strictObject({
  state: z.literal('not-integrated'),
  actionable: z.literal(false),
  reasonCode: z.literal('workflow-not-connected'),
});
const toolStatusSchema = z.strictObject({
  id: toolIdEnum,
  state: z.enum(['available', 'missing', 'unverified', 'unsupported', 'disconnected']),
  required: z.boolean(),
});
const installGuideSchema = z.strictObject({
  id: toolIdEnum,
  guidance: safeLabel,
  requiresApproval: z.literal(true),
  state: z.literal('preview'),
});
const readinessProjectionSchema = z.strictObject({
  state: z.enum(['invalid-root', 'wrong-root', 'over-limit', 'unverified', 'checked']),
  files: nonNegInt.optional(),
  graph: graphStatusEnum,
  workflow: z.literal('unverified'),
  tools: z.array(toolStatusSchema),
  blockers: z.array(toolIdEnum),
  installGuides: z.array(installGuideSchema).optional(),
  graphPreviewFingerprint: hex64.optional(),
});
const roleSummarySchema = z.strictObject({
  roleId: runIdSchema,
  cli: cliIdEnum,
  modelGroup: runIdSchema,
  count: epoch,
  rootSafe: z.boolean(),
});
const templateSummarySchema = z.strictObject({
  id: runIdSchema,
  version: versionText,
  roles: z.array(roleSummarySchema).min(1),
});
const activeTeamSchema = z.strictObject({
  id: runIdSchema,
  version: versionText,
  actualModel: z.literal('unconfirmed'),
  roles: z.array(roleSummarySchema).min(1),
});
const configChangeSchema = z.strictObject({
  owner: z.enum(['baton', 'magpie', 'host']),
  item: safeItemKey,
  state: z.enum([
    'new', 'unchanged', 'conflict', 'verified', 'missing', 'registered',
    'applied', 'unsupported', 'disconnected', 'nonportable',
  ]),
});
const resourceRefProjectionSchema = z.strictObject({
  kind: z.enum(['mcp', 'skill']),
  id: runIdSchema.refine(value => !/(^|[-_])serena([-_]|$)/i.test(value)),
  agent: cliIdEnum,
  route: z.enum(['direct', 'shared', 'hub', 'routed']),
  localOnly: z.boolean(),
  perCallApproval: z.boolean(),
});
const inventoryProjectionSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('disconnected'), guidance: z.literal('install-or-open-magpie') }),
  z.strictObject({ state: z.literal('unsupported'), guidance: z.literal('open-magpie') }),
  z.strictObject({
    state: z.literal('connected'),
    revision: nonNegInt,
    resources: z.array(z.strictObject({
      ref: resourceRefProjectionSchema,
      state: z.enum(['registered', 'applied', 'verified', 'unsupported']),
    })),
  }),
]);
const isolatedRunSchema = z.strictObject({
  runId: runIdSchema,
  projectId: runIdSchema,
  rootBindingId: runIdSchema,
  teamId: runIdSchema,
  teamVersion: versionText,
  backend: z.enum(['local', 'orca']),
  isolated: z.literal(true),
  tasks: z.array(z.strictObject({
    taskId: runIdSchema,
    roleId: runIdSchema,
    phase: runIdSchema,
    state: z.enum(FRAME_STATES),
    attemptId: runIdSchema,
  })),
});

const APP_ICON_REVISION = z.string().regex(/^[0-9a-f]{16}$/);
const APP_ICON_PREVIEW_PATH = z
  .string()
  .refine(
    value =>
      (value.startsWith('/icons/') && value.endsWith('.png')
        && (BUILTIN_APP_ICON_IDS as readonly string[]).includes(value.slice('/icons/'.length, -'.png'.length)))
      || /^\/app-icon\/custom\.png\?v=[0-9a-f]{16}$/.test(value),
  );
const APP_ICON_FINDER_STATUS = z.enum(['applied', 'default', 'failed', 'unsupported']);
const APP_ICON_STATE_SCHEMA = z.strictObject({
  mode: z.enum(['builtin', 'custom']),
  iconId: z.enum(APP_ICON_SELECT_IDS),
  defaultIconId: z.literal('pixel-01'),
  isDefault: z.boolean(),
  hasCustom: z.boolean(),
  revision: APP_ICON_REVISION,
  customRevision: APP_ICON_REVISION.optional(),
  previewPath: APP_ICON_PREVIEW_PATH,
  customPreviewPath: z.string().regex(/^\/app-icon\/custom\.png\?v=[0-9a-f]{16}$/).optional(),
  platform: z.enum(['darwin', 'linux', 'windows']),
  supportsRuntimeDockIcon: z.boolean(),
  bundleIconReadOnly: z.boolean(),
  finderIcon: APP_ICON_FINDER_STATUS,
  platformNotice: safeLabel,
});
const APP_ICON_ACTION_SCHEMA = z.strictObject({
  outcome: z.enum(['applied', 'reset', 'cancelled']),
  notice: safeLabel,
  state: APP_ICON_STATE_SCHEMA,
});

const desktopDataSchemas = {
  'workbench.state': z.strictObject({
    mode: z.literal('real'),
    project: projectRefSchema,
    projects: z.array(workspaceSummarySchema),
    capabilities: z.array(z.enum(DESKTOP_ACTIONS)).optional(),
    configured: z.boolean(),
    workflow: workflowProjectionSchema,
    readiness: readinessProjectionSchema,
    templates: z.array(templateSummarySchema),
    activeTeam: activeTeamSchema.optional(),
    inventory: inventoryProjectionSchema,
    serena: z.strictObject({ managedBy: z.literal('independent'), state: z.enum(['unverified', 'registered', 'available']) }),
    run: isolatedRunSchema.optional(),
    board: boardSnapshot,
  }),
  'project.check': z.strictObject({
    project: projectRefSchema,
    readiness: readinessProjectionSchema,
  }),
  'project.prepare-graph': z.strictObject({
    project: projectRefSchema,
    graph: graphStatusEnum,
  }),
  'team.preview': z.strictObject({
    project: projectRefSchema,
    previewFingerprint: hex64,
    source: z.enum(['package', 'local']),
    team: templateSummarySchema,
    changes: z.array(configChangeSchema),
    actualModel: z.literal('unconfirmed'),
    blocked: z.boolean(),
  }),
  'team.apply': z.strictObject({
    project: projectRefSchema,
    team: activeTeamSchema,
  }),
  'resource.apply': z.strictObject({
    project: projectRefSchema,
    resultState: z.enum(['registered', 'applied', 'verified']),
    inventory: inventoryProjectionSchema,
  }),
  'review.start': z.strictObject({
    project: projectRefSchema,
    run: isolatedRunSchema,
    board: boardSnapshot,
  }),
  'board.focus': z.strictObject({
    project: projectRefSchema,
    ref: refStrictSchema,
    ownerEpoch: epoch,
    jumpRef: runIdSchema,
    focusState: z.enum(['focused-isolated', 'manual-entry-required']),
  }),
  'serena.preview': z.strictObject({
    previewId: runIdSchema,
    project: projectRefSchema,
    operation: z.enum(SERENA_DESKTOP_OPERATIONS),
    previewFingerprint: hex64,
    confirmable: z.boolean(),
    isolatedDrill: z.literal(true),
    realExecutionEnabled: z.literal(false),
    mutations: z.literal(0),
    fileCount: nonNegInt.optional(),
    maxFiles: z.literal(30_000),
    languages: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_+-]{0,31}$/)),
    hasJava: z.boolean(),
    admissionState: z.enum([
      'registered', 'unregistered', 'exempted', 'partial', 'duplicate-port',
      'duplicate-root', 'invalid-registry', 'invalid-exemptions', 'permission-denied', 'unverified',
    ]),
    desiredState: z.enum(['running', 'stopped', 'unknown']),
    processState: z.enum(['running', 'stopped', 'unknown', 'unverified']),
    loopbackTrustNotice: safeLabel,
    javaCostNotice: safeLabel.optional(),
    missingSources: z.array(safeItemKey).min(1),
    requiredChecks: z.array(z.strictObject({ id: runIdSchema, label: safeLabel })),
    hostBindings: z.array(z.strictObject({
      host: z.enum(['claude', 'cursor', 'codex', 'kiro', 'pi', 'agy']),
      management: z.enum(['project-file', 'external-hook']),
      action: z.enum(['set-http', 'remove-serena', 'no-change', 'external-hook-managed', 'blocked']),
      preservedMcpCount: nonNegInt,
    })),
    whitelistUiOnly: z.literal(true),
    reasonCode: safeItemKey,
  }),
  'serena.confirm': z.strictObject({
    previewId: runIdSchema,
    project: projectRefSchema,
    operation: z.enum(SERENA_DESKTOP_OPERATIONS),
    previewFingerprint: hex64,
    outcome: z.enum(['drill-validated', 'cancelled', 'rejected']),
    isolatedDrill: z.literal(true),
    realExecutionEnabled: z.literal(false),
    realEffectApplied: z.literal(false),
    mutations: z.literal(0),
    desiredStatePreserved: z.boolean(),
    reasonCode: safeItemKey,
    notice: safeLabel,
  }),
  'serena.takeover.preview': z.strictObject({
    previewId: runIdSchema,
    project: projectRefSchema,
    operation: z.enum(SERENA_TAKEOVER_OPERATIONS),
    previewFingerprint: hex64,
    confirmable: z.boolean(),
    previewOnly: z.boolean(),
    isolatedDrill: z.literal(true),
    realExecutionEnabled: z.literal(false),
    mutations: z.literal(0),
    stopWriteVerified: z.boolean(),
    singleOwnerVerified: z.boolean(),
    dualResumeDetected: z.boolean(),
    prestateSnapshotVerified: z.boolean(),
    reasonCode: safeItemKey,
    blockReasons: z.array(safeItemKey).max(16),
    steps: z.array(safeItemKey).max(16),
    rollbackOrder: z.array(safeItemKey).max(16),
    requiredChecks: z.array(z.strictObject({ id: runIdSchema, label: safeLabel })).max(16),
    missingSources: z.array(safeItemKey).min(1),
  }),
  'serena.takeover.confirm': z.strictObject({
    previewId: runIdSchema,
    project: projectRefSchema,
    operation: z.enum(SERENA_TAKEOVER_OPERATIONS),
    previewFingerprint: hex64,
    outcome: z.enum(['drill-validated', 'paused-for-rollback', 'cancelled', 'rejected']),
    isolatedDrill: z.literal(true),
    realExecutionEnabled: z.literal(false),
    realEffectApplied: z.literal(false),
    mutations: z.literal(0),
    desiredStatePreserved: z.boolean(),
    singleOwnerInvariantHeld: z.boolean(),
    dualResumeDetected: z.boolean(),
    reasonCode: safeItemKey,
    notice: safeLabel,
  }),
  'sync.state': z.strictObject({
    project: projectRefSchema,
    isolatedDrill: z.literal(true),
    connected: z.boolean(),
    repo: z.strictObject({
      repoKey: safeRepoKeySchema,
      visibility: z.enum(['private', 'public', 'unconfigured']),
      mode: z.enum(['receive-only', 'isolated-publish-drill']),
      initialized: z.boolean(),
      remoteHeadOid: z.string().regex(/^[0-9a-f]{40}$/).nullable(),
      lastValidSnapshotId: runIdSchema.nullable(),
    }),
    keyHandle: z.strictObject({
      present: z.boolean(),
      handleId: runIdSchema.nullable(),
      unlocked: z.boolean(),
      storage: z.literal('local-handle-only'),
    }),
    knowledge: z.strictObject({
      sources: z.array(KNOWLEDGE_SOURCE_PROJECTION).max(32),
    }),
    sync: z.strictObject({
      status: z.enum([
        'idle',
        'disconnected',
        'staged-locked',
        'staged-awaiting-binding',
        'restored',
        'conflict',
        'interrupted',
        'decryption-failed',
      ]),
      decrypted: z.boolean(),
      applied: z.boolean(),
      paused: z.boolean(),
      postRestoreRecheckRequired: z.boolean(),
      agentConfiguredBySync: z.literal(false),
      serenaAdmissionMigrated: z.literal(false),
      lastValidSnapshotId: runIdSchema.nullable(),
      interruptedSourceKeys: z.array(sourceKeySchema).max(32),
      sources: z.array(SYNC_SOURCE_PROJECTION).max(32),
    }),
    devices: z.strictObject({
      ownerState: z.enum(['uninitialized', 'active', 'transferring', 'suspended', 'unknown']),
      remoteProofVerified: z.boolean(),
      clientToggleIgnored: z.literal(true),
      currentOwnerDeviceId: runIdSchema.nullable(),
      currentOwnerEpoch: nonNegInt,
      thisDeviceId: runIdSchema,
      thisDeviceRole: z.enum(['receiver-only', 'verified-publisher', 'revoked-stale']),
      lostOldDeviceDetected: z.boolean(),
      transferInProgress: z.boolean(),
      activeWriterCount: nonNegInt,
      realPublishVerified: z.literal(false),
      serenaAdmissionMigrated: z.literal(false),
      localAuthMigrated: z.literal(false),
    }),
  }),
  'knowledge.preview': z.strictObject({
    project: projectRefSchema,
    sourceKey: sourceKeySchema,
    source: KNOWLEDGE_SOURCE_ENUM,
    logicalId: runIdSchema,
    operation: z.enum(KNOWLEDGE_PREVIEW_OPERATIONS),
    previewFingerprint: hex64,
    confirmable: z.boolean(),
    entryCount: nonNegInt,
    blockedReason: safeItemKey.optional(),
    bindingStatus: KNOWLEDGE_BINDING_STATUS_ENUM,
    candidateLabels: z.array(safeLabel).max(16),
    warningNotice: safeLabel,
  }),
  'knowledge.confirm': z.strictObject({
    project: projectRefSchema,
    sourceKey: sourceKeySchema,
    operation: z.enum(KNOWLEDGE_PREVIEW_OPERATIONS),
    previewFingerprint: hex64,
    outcome: z.enum(['applied', 'cancelled', 'rejected']),
    reasonCode: safeItemKey,
    notice: safeLabel,
  }),
  'sync.connect': z.strictObject({
    project: projectRefSchema,
    operation: z.enum(SYNC_CONNECT_OPERATIONS),
    mode: z.literal('receive-only'),
    connected: z.boolean(),
    decrypted: z.boolean(),
    applied: z.literal(false),
    realPublishVerified: z.literal(false),
    reasonCode: safeItemKey,
    notice: safeLabel,
  }),
  'sync.action': z.strictObject({
    project: projectRefSchema,
    operation: z.enum(SYNC_RUNTIME_OPERATIONS),
    sourceKey: sourceKeySchema.optional(),
    outcome: z.enum(['applied', 'staged', 'conflict', 'blocked', 'paused', 'resumed', 'rejected']),
    decrypted: z.boolean(),
    applied: z.boolean(),
    postRestoreRecheckRequired: z.boolean(),
    agentConfiguredBySync: z.literal(false),
    serenaAdmissionMigrated: z.literal(false),
    reasonCode: safeItemKey,
    notice: safeLabel,
  }),
  'devices.action': z.strictObject({
    project: projectRefSchema,
    operation: z.enum(DEVICE_HANDOFF_OPERATIONS),
    ownerState: z.enum(['uninitialized', 'active', 'transferring', 'suspended', 'unknown']),
    remoteProofVerified: z.boolean(),
    realPublishVerified: z.literal(false),
    transferInProgress: z.boolean(),
    lostOldDeviceHandled: z.boolean(),
    previewFingerprint: hex64.optional(),
    localDiffCount: nonNegInt,
    willAutoPublishLocalDiffs: z.literal(false),
    serenaAdmissionMigrated: z.literal(false),
    localAuthMigrated: z.literal(false),
    outcome: z.enum(['previewed', 'applied', 'cancelled', 'blocked', 'rejected']),
    reasonCode: safeItemKey,
    notice: safeLabel,
  }),
  'app.icon.state': APP_ICON_STATE_SCHEMA,
  'app.icon.select': APP_ICON_ACTION_SCHEMA,
  'app.icon.upload': APP_ICON_ACTION_SCHEMA,
  'app.icon.reset': APP_ICON_ACTION_SCHEMA,
  'workspace.add': z
    .strictObject({
      outcome: z.enum(['added', 'existing', 'cancelled']),
      workspace: workspaceSummarySchema.optional(),
      project: projectRefSchema.optional(),
      projects: z.array(workspaceSummarySchema).optional(),
      notice: safeLabel,
    })
    .refine(data => (
      data.outcome === 'cancelled'
        ? data.workspace === undefined && data.project === undefined && data.projects === undefined
        : data.workspace !== undefined && data.project !== undefined && data.projects !== undefined
    )),
  'workspace.remove': z.strictObject({
    outcome: z.enum(['removed', 'not-found']),
    project: projectRefSchema,
    projects: z.array(workspaceSummarySchema),
    notice: safeLabel,
  }),
  'workspace.orca.preview': z
    .strictObject({
      orcaState: orcaStateSchema,
      previewId: runIdSchema.optional(),
      truncated: z.boolean(),
      candidates: z.array(orcaCandidateSchema),
      notice: safeLabel,
    })
    .refine(data => (
      data.orcaState === 'ready'
        ? data.previewId !== undefined
        : data.previewId === undefined && data.candidates.length === 0
    )),
  'workspace.orca.import': z.strictObject({
    outcome: z.enum(['imported', 'noop']),
    addedCount: nonNegInt,
    removedCount: nonNegInt,
    project: projectRefSchema,
    projects: z.array(workspaceSummarySchema),
    notice: safeLabel,
  }),
} as const;

export type DesktopActionName = keyof typeof desktopDataSchemas;
export type DesktopActionDataMap = { [K in DesktopActionName]: z.infer<(typeof desktopDataSchemas)[K]> };
export type DesktopActionOutcome<K extends DesktopActionName = DesktopActionName> =
  | { readonly ok: true; readonly data: DesktopActionDataMap[K] }
  | { readonly ok: false; readonly code: DesktopErrorCode };

const desktopErrorCodeSchema = z.enum(DESKTOP_ERROR_CODES);

export interface DesktopActionHandlers {
  readonly workbenchState?: (
    params: Extract<Request, { action: 'workbench.state' }>['params'],
  ) => Promise<DesktopActionOutcome<'workbench.state'>>;
  readonly checkProject?: (
    params: Extract<Request, { action: 'project.check' }>['params'],
  ) => Promise<DesktopActionOutcome<'project.check'>>;
  readonly prepareGraph?: (
    params: Extract<Request, { action: 'project.prepare-graph' }>['params'],
  ) => Promise<DesktopActionOutcome<'project.prepare-graph'>>;
  readonly previewTeam?: (
    params: Extract<Request, { action: 'team.preview' }>['params'],
  ) => Promise<DesktopActionOutcome<'team.preview'>>;
  readonly applyTeam?: (
    params: Extract<Request, { action: 'team.apply' }>['params'],
  ) => Promise<DesktopActionOutcome<'team.apply'>>;
  readonly applyResource?: (
    params: Extract<Request, { action: 'resource.apply' }>['params'],
  ) => Promise<DesktopActionOutcome<'resource.apply'>>;
  readonly startReview?: (
    params: Extract<Request, { action: 'review.start' }>['params'],
  ) => Promise<DesktopActionOutcome<'review.start'>>;
  readonly focusOrigin?: (
    params: Extract<Request, { action: 'board.focus' }>['params'],
  ) => Promise<DesktopActionOutcome<'board.focus'>>;
  readonly previewSerena?: (
    params: Extract<Request, { action: 'serena.preview' }>['params'],
  ) => Promise<DesktopActionOutcome<'serena.preview'>>;
  readonly confirmSerena?: (
    params: Extract<Request, { action: 'serena.confirm' }>['params'],
  ) => Promise<DesktopActionOutcome<'serena.confirm'>>;
  readonly previewTakeover?: (
    params: Extract<Request, { action: 'serena.takeover.preview' }>['params'],
  ) => Promise<DesktopActionOutcome<'serena.takeover.preview'>>;
  readonly confirmTakeover?: (
    params: Extract<Request, { action: 'serena.takeover.confirm' }>['params'],
  ) => Promise<DesktopActionOutcome<'serena.takeover.confirm'>>;
  readonly syncState?: (
    params: Extract<Request, { action: 'sync.state' }>['params'],
  ) => Promise<DesktopActionOutcome<'sync.state'>>;
  readonly previewKnowledge?: (
    params: Extract<Request, { action: 'knowledge.preview' }>['params'],
  ) => Promise<DesktopActionOutcome<'knowledge.preview'>>;
  readonly confirmKnowledge?: (
    params: Extract<Request, { action: 'knowledge.confirm' }>['params'],
  ) => Promise<DesktopActionOutcome<'knowledge.confirm'>>;
  readonly connectSync?: (
    params: Extract<Request, { action: 'sync.connect' }>['params'],
  ) => Promise<DesktopActionOutcome<'sync.connect'>>;
  readonly syncAction?: (
    params: Extract<Request, { action: 'sync.action' }>['params'],
  ) => Promise<DesktopActionOutcome<'sync.action'>>;
  readonly devicesAction?: (
    params: Extract<Request, { action: 'devices.action' }>['params'],
  ) => Promise<DesktopActionOutcome<'devices.action'>>;
  readonly appIconState?: (
    params: Extract<Request, { action: 'app.icon.state' }>['params'],
  ) => Promise<DesktopActionOutcome<'app.icon.state'>>;
  readonly appIconSelect?: (
    params: Extract<Request, { action: 'app.icon.select' }>['params'],
  ) => Promise<DesktopActionOutcome<'app.icon.select'>>;
  readonly appIconUpload?: (
    params: Extract<Request, { action: 'app.icon.upload' }>['params'],
  ) => Promise<DesktopActionOutcome<'app.icon.upload'>>;
  readonly appIconReset?: (
    params: Extract<Request, { action: 'app.icon.reset' }>['params'],
  ) => Promise<DesktopActionOutcome<'app.icon.reset'>>;
  readonly workspaceAdd?: (
    params: Extract<Request, { action: 'workspace.add' }>['params'],
  ) => Promise<DesktopActionOutcome<'workspace.add'>>;
  readonly workspaceRemove?: (
    params: Extract<Request, { action: 'workspace.remove' }>['params'],
  ) => Promise<DesktopActionOutcome<'workspace.remove'>>;
  readonly workspaceOrcaPreview?: (
    params: Extract<Request, { action: 'workspace.orca.preview' }>['params'],
  ) => Promise<DesktopActionOutcome<'workspace.orca.preview'>>;
  readonly workspaceOrcaImport?: (
    params: Extract<Request, { action: 'workspace.orca.import' }>['params'],
  ) => Promise<DesktopActionOutcome<'workspace.orca.import'>>;
}

export interface ServeWorkbenchOptions {
  readonly statusChannel?: StatusChannelAdapter;
  readonly closeStatusChannelOnClose?: boolean;
  readonly coordinator?: CoordinatorFrameSink;
  readonly closeCoordinatorOnClose?: boolean;
  readonly readBoard?: () => Promise<readonly BoardRow[]>;
  readonly desktop?: DesktopActionHandlers;
}

export interface ServiceHandle {
  socketPath: string;
  statusSocketPath?: string;
  publish(frame: StatusFrame): void;
  attachStatusChannel(channel: StatusChannelAdapter): () => void;
  attachCoordinator(coordinator: CoordinatorFrameSink): () => void;
  subscriberCount(): number;
  close(): Promise<void>;
}

async function credential(home: string): Promise<Buffer> {
  const path = join(home, KEY_NAME);
  try {
    const key = await readPrivateFile(path);
    if (key.length !== KEY_BYTES) throw new Error('invalid-key');
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const key = randomBytes(KEY_BYTES);
    await fs.writeFile(path, key, { flag: 'wx', mode: PRIVATE_FILE_MODE });
    return key;
  }
}

function encode(message: object): string {
  return JSON.stringify({ version: IPC_VERSION, ...message }) + '\n';
}

type Subscription = Extract<Request, { action: 'subscribe' }>['params'];

function isDesktopAction(action: Request['action']): action is DesktopActionName {
  return action !== 'health' && action !== 'subscribe';
}

const SERENA_PROJECT_HOSTS = new Set(['claude', 'cursor', 'codex', 'kiro', 'pi']);
const TAKEOVER_APPLY_STEPS = [
  'verify-previous-stop-write',
  'snapshot-prestate',
  'handover-cli',
  'handover-login-resume',
  'enable-baton-owner',
] as const;
const TAKEOVER_ROLLBACK_STEPS = [
  'revoke-baton-owner',
  'restore-previous-login-resume',
  'restore-previous-cli',
  'verify-single-owner-restored',
] as const;
const TAKEOVER_RESUME_STEPS = [
  'verify-unique-login-resume',
  'reconcile-owner-desired-states',
  'classify-resume-candidates',
] as const;
const TAKEOVER_APPLY_CHECKS_BASE = [
  'previous-stop-write-verified',
  'single-owner-exclusive',
  'reverse-rollback-ready',
  'isolated-drill-only',
] as const;
const TAKEOVER_APPLY_CHECKS_WITH_RESUME = [
  ...TAKEOVER_APPLY_CHECKS_BASE,
  'unique-login-resume-item',
] as const;
const TAKEOVER_ROLLBACK_CHECKS = [
  'revoke-new-owner-first',
  'preserve-post-handoff-changes',
  'isolated-drill-only',
] as const;

function sameOrderedList(actual: readonly string[], expected: readonly string[]): boolean {
  return actual.length === expected.length && actual.every((item, idx) => item === expected[idx]);
}

function sameCheckIdSet(actual: readonly string[], expected: readonly string[]): boolean {
  if (actual.length !== expected.length) return false;
  const set = new Set(actual);
  return set.size === expected.length && expected.every(id => set.has(id));
}

function isValidTakeoverPreviewData(data: DesktopActionDataMap['serena.takeover.preview']): boolean {
  if (!sameOrderedList(data.rollbackOrder, TAKEOVER_ROLLBACK_STEPS)) return false;
  const expectedSteps = data.operation === 'rollback-takeover'
    ? TAKEOVER_ROLLBACK_STEPS
    : (data.operation === 'resume-desired' ? TAKEOVER_RESUME_STEPS : TAKEOVER_APPLY_STEPS);
  if (!sameOrderedList(data.steps, expectedSteps)) return false;

  const checkIds = data.requiredChecks.map(c => c.id);
  const isPlanOnly = data.operation === 'plan-takeover' || data.operation === 'resume-desired';
  if (isPlanOnly) {
    return !data.confirmable && data.previewOnly && checkIds.length === 0;
  }
  if (!data.confirmable) {
    return data.previewOnly && checkIds.length === 0;
  }
  if (data.previewOnly || !data.stopWriteVerified || !data.singleOwnerVerified
    || data.dualResumeDetected || !data.prestateSnapshotVerified || data.blockReasons.length > 0) {
    return false;
  }
  if (data.operation === 'apply-takeover') {
    return sameCheckIdSet(checkIds, TAKEOVER_APPLY_CHECKS_BASE)
      || sameCheckIdSet(checkIds, TAKEOVER_APPLY_CHECKS_WITH_RESUME);
  }
  if (data.operation === 'rollback-takeover') {
    return sameCheckIdSet(checkIds, TAKEOVER_ROLLBACK_CHECKS);
  }
  return false;
}

function expectedSerenaCheckIds(operation: string, hasJava: boolean): readonly string[] {
  const ids = ['loopback-trust', 'isolated-drill', 'host-boundary'];
  if (hasJava) ids.push('java-memory-cost');
  if (operation === 'exempt-add' || operation === 'exempt-remove') ids.push('whitelist-ui-boundary');
  if (operation === 'unregister') ids.push('stopped-before-unregister');
  return ids;
}

function isConsistentConfirmableSerenaPreview(data: DesktopActionDataMap['serena.preview']): boolean {
  if (!data.confirmable) return true;
  if (data.fileCount === undefined || data.fileCount > 30_000) return false;
  if (data.languages.length === 0) return false;
  const detectedJava = data.languages.some(l => l.toLowerCase() === 'java');
  if (data.hasJava !== detectedJava) return false;
  if (data.hasJava && !data.javaCostNotice) return false;
  if (data.desiredState === 'stopped' && data.processState === 'running') return false;

  switch (data.operation) {
    case 'register':
    case 'exempt-add':
      if (data.admissionState !== 'unregistered') return false;
      break;
    case 'start':
    case 'stop':
    case 'restart':
      if (data.admissionState !== 'registered') return false;
      if (data.processState !== 'running' && data.processState !== 'stopped') return false;
      break;
    case 'reconcile-hosts':
      if (data.admissionState !== 'registered') return false;
      break;
    case 'unregister':
      if (data.admissionState !== 'registered' || data.desiredState !== 'stopped' || data.processState !== 'stopped') {
        return false;
      }
      break;
    case 'exempt-remove':
      if (data.admissionState !== 'exempted') return false;
      break;
    default:
      return false;
  }

  const expectedChecks = expectedSerenaCheckIds(data.operation, data.hasJava);
  const actualCheckIds = data.requiredChecks.map(c => c.id);
  if (actualCheckIds.length !== expectedChecks.length || new Set(actualCheckIds).size !== expectedChecks.length) {
    return false;
  }
  for (const id of expectedChecks) {
    if (!actualCheckIds.includes(id)) return false;
  }

  if (data.hostBindings.length !== 6) return false;
  const seenHosts = new Set<string>();
  for (const h of data.hostBindings) {
    if (seenHosts.has(h.host) || h.action === 'blocked') return false;
    seenHosts.add(h.host);
    if (h.host === 'agy') {
      if (h.management !== 'external-hook' || h.action !== 'external-hook-managed') return false;
    } else if (!SERENA_PROJECT_HOSTS.has(h.host) || h.management !== 'project-file') {
      return false;
    }
  }
  return seenHosts.size === 6;
}

function isUnselectedRef(ref: { projectId: string; rootBindingId: string }): boolean {
  return ref.projectId === UNSELECTED_PROJECT_ID && ref.rootBindingId === UNSELECTED_ROOT_BINDING_ID;
}

function projectListed(
  projects: readonly { projectId: string; rootBindingId: string }[],
  ref: { projectId: string; rootBindingId: string },
): boolean {
  return projects.some(item => item.projectId === ref.projectId && item.rootBindingId === ref.rootBindingId);
}

function collectEnabledCapabilities(desktop?: DesktopActionHandlers): Array<(typeof DESKTOP_ACTIONS)[number]> {
  const caps: Array<(typeof DESKTOP_ACTIONS)[number]> = ['health', 'workbench.state'];
  const entries: ReadonlyArray<readonly [boolean, (typeof DESKTOP_ACTIONS)[number]]> = [
    [Boolean(desktop?.checkProject), 'project.check'],
    [Boolean(desktop?.prepareGraph), 'project.prepare-graph'],
    [Boolean(desktop?.previewTeam), 'team.preview'],
    [Boolean(desktop?.applyTeam), 'team.apply'],
    [Boolean(desktop?.applyResource), 'resource.apply'],
    [Boolean(desktop?.startReview), 'review.start'],
    [Boolean(desktop?.focusOrigin), 'board.focus'],
    [Boolean(desktop?.previewSerena), 'serena.preview'],
    [Boolean(desktop?.confirmSerena), 'serena.confirm'],
    [Boolean(desktop?.previewTakeover), 'serena.takeover.preview'],
    [Boolean(desktop?.confirmTakeover), 'serena.takeover.confirm'],
    [Boolean(desktop?.syncState), 'sync.state'],
    [Boolean(desktop?.previewKnowledge), 'knowledge.preview'],
    [Boolean(desktop?.confirmKnowledge), 'knowledge.confirm'],
    [Boolean(desktop?.connectSync), 'sync.connect'],
    [Boolean(desktop?.syncAction), 'sync.action'],
    [Boolean(desktop?.devicesAction), 'devices.action'],
    [Boolean(desktop?.appIconState), 'app.icon.state'],
    [Boolean(desktop?.appIconSelect), 'app.icon.select'],
    [Boolean(desktop?.appIconUpload), 'app.icon.upload'],
    [Boolean(desktop?.appIconReset), 'app.icon.reset'],
    [Boolean(desktop?.workspaceAdd), 'workspace.add'],
    [Boolean(desktop?.workspaceRemove), 'workspace.remove'],
    [Boolean(desktop?.workspaceOrcaPreview), 'workspace.orca.preview'],
    [Boolean(desktop?.workspaceOrcaImport), 'workspace.orca.import'],
  ];
  for (const [enabled, action] of entries) {
    if (enabled) caps.push(action);
  }
  return caps;
}

export function createWorkspaceDesktopHandlers(
  workspaces: WorkspaceService,
  extraDesktop?: DesktopActionHandlers,
): DesktopActionHandlers {
  const handlers: DesktopActionHandlers = {
    ...extraDesktop,
    async workbenchState(params) {
      if (params.mode !== 'real') {
        return { ok: false, code: 'action-unavailable' };
      }
      const { project, projects } = await workspaces.resolveWorkbenchSelection(
        params.projectId,
        params.rootBindingId,
      );
      return {
        ok: true,
        data: {
          mode: 'real',
          project,
          projects,
          capabilities: collectEnabledCapabilities(handlers),
          configured: false,
          workflow: { state: 'not-integrated', actionable: false, reasonCode: 'workflow-not-connected' },
          readiness: {
            state: 'unverified',
            graph: 'unverified',
            workflow: 'unverified',
            tools: [
              { id: 'graphifyy', state: 'unverified', required: true },
              { id: 'serena', state: 'unverified', required: false },
              { id: 'magpie', state: 'disconnected', required: false },
            ],
            blockers: [],
          },
          templates: [],
          inventory: { state: 'disconnected', guidance: 'install-or-open-magpie' },
          serena: { managedBy: 'independent', state: 'unverified' },
          board: [],
        },
      };
    },
    async workspaceAdd(params) {
      const result = await workspaces.addWorkspace(params.path);
      if (!result.ok) return result;
      return {
        ok: true,
        data: {
          outcome: result.outcome,
          workspace: result.workspace,
          project: result.project,
          projects: result.projects,
          notice: result.notice,
        },
      };
    },
    async workspaceRemove(params) {
      const result = await workspaces.removeWorkspace(params.projectId, params.rootBindingId);
      return {
        ok: true,
        data: {
          outcome: result.outcome,
          project: result.project,
          projects: result.projects,
          notice: result.notice,
        },
      };
    },
    async workspaceOrcaPreview() {
      const result = await workspaces.previewOrcaWorkspaces();
      return {
        ok: true,
        data: {
          orcaState: result.orcaState,
          ...(result.previewId ? { previewId: result.previewId } : {}),
          truncated: result.truncated,
          candidates: result.candidates,
          notice: result.notice,
        },
      };
    },
    async workspaceOrcaImport(params) {
      const result = await workspaces.importOrcaWorkspaces(params);
      if (!result.ok) return result;
      return {
        ok: true,
        data: {
          outcome: result.outcome,
          addedCount: result.addedCount,
          removedCount: result.removedCount,
          project: result.project,
          projects: result.projects,
          notice: result.notice,
        },
      };
    },
  };
  return handlers;
}

function buildDesktopActionMap(
  handlers: ActionMap,
  options?: ServeWorkbenchOptions,
): ActionMap {
  const desktop = options?.desktop;
  const runDesktop = async <K extends DesktopActionName>(
    action: K,
    params: Extract<Request, { action: K }>['params'],
    invoke?: () => Promise<DesktopActionOutcome<K>>,
  ): Promise<DesktopActionOutcome<K>> => {
    if (!invoke) return { ok: false, code: 'action-unavailable' };
    const outcome = await invoke();
    if (!outcome.ok) {
      const codeParsed = desktopErrorCodeSchema.safeParse(outcome.code);
      return { ok: false, code: codeParsed.success ? codeParsed.data : 'service-rejected' };
    }
    const dataParsed = desktopDataSchemas[action].safeParse(outcome.data);
    if (!dataParsed.success) {
      return { ok: false, code: 'invalid-response' };
    }
    const parsed = dataParsed.data as DesktopActionDataMap[K];
    const isWorkspaceMgmt =
      action === 'workspace.add'
      || action === 'workspace.remove'
      || action === 'workspace.orca.preview'
      || action === 'workspace.orca.import';
    if (!isWorkspaceMgmt && action !== 'workbench.state' && 'project' in parsed && parsed.project && 'projectId' in params && 'rootBindingId' in params) {
      if (parsed.project.projectId !== params.projectId || parsed.project.rootBindingId !== params.rootBindingId) {
        return { ok: false, code: 'project-mismatch' };
      }
    }
    if (action === 'workbench.state') {
      const stateParams = params as Extract<Request, { action: 'workbench.state' }>['params'];
      const stateData = parsed as DesktopActionDataMap['workbench.state'];
      const exactMatch =
        stateData.project.projectId === stateParams.projectId
        && stateData.project.rootBindingId === stateParams.rootBindingId;
      const fellBackUnselected =
        isUnselectedRef(stateData.project)
        && !stateData.configured
        && stateData.board.length === 0
        && !stateData.run;
      const autoSelectedFromUnselected =
        isUnselectedRef(stateParams)
        && projectListed(stateData.projects, stateData.project);
      if (!exactMatch && !fellBackUnselected && !autoSelectedFromUnselected) {
        return { ok: false, code: 'project-mismatch' };
      }
      if (stateData.board.some(row => row.ref.projectId !== stateData.project.projectId)) {
        return { ok: false, code: 'project-mismatch' };
      }
      if (stateData.run && (
        stateData.run.projectId !== stateData.project.projectId
        || stateData.run.rootBindingId !== stateData.project.rootBindingId
      )) {
        return { ok: false, code: 'project-mismatch' };
      }
    }
    if (action === 'workspace.add') {
      const addData = parsed as DesktopActionDataMap['workspace.add'];
      if (addData.project && addData.projects && !isUnselectedRef(addData.project) && !projectListed(addData.projects, addData.project)) {
        return { ok: false, code: 'invalid-response' };
      }
    }
    if (action === 'workspace.remove' || action === 'workspace.orca.import') {
      const wsData = parsed as DesktopActionDataMap['workspace.remove'] | DesktopActionDataMap['workspace.orca.import'];
      if (!isUnselectedRef(wsData.project) && !projectListed(wsData.projects, wsData.project)) {
        return { ok: false, code: 'invalid-response' };
      }
    }
    if ('ref' in parsed && 'projectId' in params) {
      if (parsed.ref.projectId !== params.projectId) {
        return { ok: false, code: 'project-mismatch' };
      }
      const focusParams = params as Extract<Request, { action: 'board.focus' }>['params'];
      const focusData = parsed as DesktopActionDataMap['board.focus'];
      if (focusData.ref.runId !== focusParams.runId
        || focusData.ref.taskId !== focusParams.taskId
        || focusData.ref.attemptId !== focusParams.attemptId
        || focusData.ownerEpoch !== focusParams.ownerEpoch
        || focusData.jumpRef !== focusParams.jumpRef) {
        return { ok: false, code: 'invalid-response' };
      }
    }
    if (action !== 'workbench.state' && 'run' in parsed && parsed.run && 'projectId' in params && 'rootBindingId' in params) {
      if (parsed.run.projectId !== params.projectId || parsed.run.rootBindingId !== params.rootBindingId) {
        return { ok: false, code: 'project-mismatch' };
      }
      if (action === 'review.start') {
        const revParams = params as Extract<Request, { action: 'review.start' }>['params'];
        if (parsed.run.teamId !== revParams.templateId || parsed.run.backend !== revParams.backend || !parsed.run.isolated) {
          return { ok: false, code: 'invalid-response' };
        }
      }
    }
    if (action !== 'workbench.state' && 'board' in parsed && 'projectId' in params && parsed.board.some(row => row.ref.projectId !== params.projectId)) {
      return { ok: false, code: 'project-mismatch' };
    }
    if (action === 'workbench.state') {
      const stateParams = params as Extract<Request, { action: 'workbench.state' }>['params'];
      const stateData = parsed as DesktopActionDataMap['workbench.state'];
      if (stateData.mode !== stateParams.mode) {
        return { ok: false, code: 'invalid-response' };
      }
    }
    if (action === 'team.preview') {
      const prevParams = params as Extract<Request, { action: 'team.preview' }>['params'];
      const prevData = parsed as DesktopActionDataMap['team.preview'];
      if (prevData.source !== prevParams.sourceKind || (prevParams.templateId && prevData.team.id !== prevParams.templateId)) {
        return { ok: false, code: 'invalid-response' };
      }
    }
    if (action === 'team.apply') {
      const applyParams = params as Extract<Request, { action: 'team.apply' }>['params'];
      const applyData = parsed as DesktopActionDataMap['team.apply'];
      if (applyParams.templateId && applyData.team.id !== applyParams.templateId) {
        return { ok: false, code: 'invalid-response' };
      }
    }
    if (action === 'serena.preview') {
      const spParams = params as Extract<Request, { action: 'serena.preview' }>['params'];
      const spData = parsed as DesktopActionDataMap['serena.preview'];
      if (spData.operation !== spParams.operation || !isConsistentConfirmableSerenaPreview(spData)) {
        return { ok: false, code: 'invalid-response' };
      }
    }
    if (action === 'serena.confirm') {
      const scParams = params as Extract<Request, { action: 'serena.confirm' }>['params'];
      const scData = parsed as DesktopActionDataMap['serena.confirm'];
      if (scData.previewId !== scParams.previewId
        || scData.operation !== scParams.operation
        || scData.previewFingerprint !== scParams.previewFingerprint) {
        return { ok: false, code: 'invalid-response' };
      }
      if (scParams.decision === 'cancel') {
        if (scData.outcome !== 'cancelled' || scData.reasonCode !== 'cancelled' || !scData.desiredStatePreserved) {
          return { ok: false, code: 'invalid-response' };
        }
      } else if (scData.outcome === 'drill-validated') {
        if (!scData.desiredStatePreserved || scData.reasonCode !== 'isolated-drill-only') {
          return { ok: false, code: 'invalid-response' };
        }
      }
    }
    if (action === 'serena.takeover.preview') {
      const tpParams = params as Extract<Request, { action: 'serena.takeover.preview' }>['params'];
      const tpData = parsed as DesktopActionDataMap['serena.takeover.preview'];
      if (tpData.operation !== tpParams.operation || !isValidTakeoverPreviewData(tpData)) {
        return { ok: false, code: 'invalid-response' };
      }
    }
    if (action === 'serena.takeover.confirm') {
      const tcParams = params as Extract<Request, { action: 'serena.takeover.confirm' }>['params'];
      const tcData = parsed as DesktopActionDataMap['serena.takeover.confirm'];
      if (tcData.previewId !== tcParams.previewId
        || tcData.operation !== tcParams.operation
        || tcData.previewFingerprint !== tcParams.previewFingerprint) {
        return { ok: false, code: 'invalid-response' };
      }
      if (tcParams.decision === 'cancel') {
        if (tcData.outcome !== 'cancelled' || tcData.reasonCode !== 'cancelled'
          || !tcData.desiredStatePreserved || !tcData.singleOwnerInvariantHeld || tcData.dualResumeDetected) {
          return { ok: false, code: 'invalid-response' };
        }
      } else if (tcData.outcome === 'drill-validated') {
        if (!tcData.desiredStatePreserved || !tcData.singleOwnerInvariantHeld
          || tcData.dualResumeDetected || tcData.reasonCode !== 'isolated-drill-only') {
          return { ok: false, code: 'invalid-response' };
        }
      }
    }
    if (action === 'sync.state') {
      const ssData = parsed as DesktopActionDataMap['sync.state'];
      if (!ssData.sync.decrypted && ssData.sync.applied) {
        return { ok: false, code: 'invalid-response' };
      }
      if (!ssData.devices.remoteProofVerified && ssData.devices.thisDeviceRole === 'verified-publisher') {
        return { ok: false, code: 'invalid-response' };
      }
    }
    if (action === 'knowledge.preview') {
      const kpParams = params as Extract<Request, { action: 'knowledge.preview' }>['params'];
      const kpData = parsed as DesktopActionDataMap['knowledge.preview'];
      if (kpData.sourceKey !== kpParams.sourceKey || kpData.operation !== kpParams.operation) {
        return { ok: false, code: 'invalid-response' };
      }
      if (kpData.blockedReason && kpData.confirmable) {
        return { ok: false, code: 'invalid-response' };
      }
    }
    if (action === 'knowledge.confirm') {
      const kcParams = params as Extract<Request, { action: 'knowledge.confirm' }>['params'];
      const kcData = parsed as DesktopActionDataMap['knowledge.confirm'];
      if (kcData.sourceKey !== kcParams.sourceKey
        || kcData.operation !== kcParams.operation
        || kcData.previewFingerprint !== kcParams.previewFingerprint) {
        return { ok: false, code: 'invalid-response' };
      }
    }
    if (action === 'sync.connect') {
      const scParams = params as Extract<Request, { action: 'sync.connect' }>['params'];
      const scData = parsed as DesktopActionDataMap['sync.connect'];
      if (scData.operation !== scParams.operation) {
        return { ok: false, code: 'invalid-response' };
      }
    }
    if (action === 'sync.action') {
      const saParams = params as Extract<Request, { action: 'sync.action' }>['params'];
      const saData = parsed as DesktopActionDataMap['sync.action'];
      if (saData.operation !== saParams.operation || (!saData.decrypted && saData.applied)) {
        return { ok: false, code: 'invalid-response' };
      }
    }
    if (action === 'devices.action') {
      const daParams = params as Extract<Request, { action: 'devices.action' }>['params'];
      const daData = parsed as DesktopActionDataMap['devices.action'];
      if (daData.operation !== daParams.operation) {
        return { ok: false, code: 'invalid-response' };
      }
    }
    return { ok: true, data: parsed };
  };

  return {
    ...handlers,
    'workbench.state': async params => {
      // 真实本机服务不承接演练模式，防止演练请求读到或混入真实状态。
      if (params.mode !== 'real') {
        return { ok: false, code: 'action-unavailable' };
      }
      if (desktop?.workbenchState) {
        return runDesktop('workbench.state', params, () => desktop.workbenchState!(params));
      }
      // 无可信服务侧项目绑定验证器时，保守不下发 readBoard 真实看板行，防止任意 rootBindingId 越权读取。
      return {
        ok: true,
        data: desktopDataSchemas['workbench.state'].parse({
          mode: 'real',
          project: { projectId: params.projectId, rootBindingId: params.rootBindingId },
          projects: [],
          capabilities: collectEnabledCapabilities(desktop),
          configured: false,
          workflow: { state: 'not-integrated', actionable: false, reasonCode: 'workflow-not-connected' },
          readiness: {
            state: 'unverified',
            graph: 'unverified',
            workflow: 'unverified',
            tools: [
              { id: 'graphifyy', state: 'unverified', required: true },
              { id: 'serena', state: 'unverified', required: false },
              { id: 'magpie', state: 'disconnected', required: false },
            ],
            blockers: [],
          },
          templates: [],
          inventory: { state: 'disconnected', guidance: 'install-or-open-magpie' },
          serena: { managedBy: 'independent', state: 'unverified' },
          board: [],
        }),
      };
    },
    'project.check': params => runDesktop('project.check', params, desktop?.checkProject ? () => desktop.checkProject!(params) : undefined),
    'project.prepare-graph': params => runDesktop('project.prepare-graph', params, desktop?.prepareGraph ? () => desktop.prepareGraph!(params) : undefined),
    'team.preview': params => runDesktop('team.preview', params, desktop?.previewTeam ? () => desktop.previewTeam!(params) : undefined),
    'team.apply': params => runDesktop('team.apply', params, desktop?.applyTeam ? () => desktop.applyTeam!(params) : undefined),
    'resource.apply': params => runDesktop('resource.apply', params, desktop?.applyResource ? () => desktop.applyResource!(params) : undefined),
    'review.start': params => runDesktop('review.start', params, desktop?.startReview ? () => desktop.startReview!(params) : undefined),
    'board.focus': params => runDesktop('board.focus', params, desktop?.focusOrigin ? () => desktop.focusOrigin!(params) : undefined),
    'serena.preview': params => runDesktop('serena.preview', params, desktop?.previewSerena ? () => desktop.previewSerena!(params) : undefined),
    'serena.confirm': params => runDesktop('serena.confirm', params, desktop?.confirmSerena ? () => desktop.confirmSerena!(params) : undefined),
    'serena.takeover.preview': params => runDesktop('serena.takeover.preview', params, desktop?.previewTakeover ? () => desktop.previewTakeover!(params) : undefined),
    'serena.takeover.confirm': params => runDesktop('serena.takeover.confirm', params, desktop?.confirmTakeover ? () => desktop.confirmTakeover!(params) : undefined),
    'sync.state': params => runDesktop('sync.state', params, desktop?.syncState ? () => desktop.syncState!(params) : undefined),
    'knowledge.preview': params => runDesktop('knowledge.preview', params, desktop?.previewKnowledge ? () => desktop.previewKnowledge!(params) : undefined),
    'knowledge.confirm': params => runDesktop('knowledge.confirm', params, desktop?.confirmKnowledge ? () => desktop.confirmKnowledge!(params) : undefined),
    'sync.connect': params => runDesktop('sync.connect', params, desktop?.connectSync ? () => desktop.connectSync!(params) : undefined),
    'sync.action': params => runDesktop('sync.action', params, desktop?.syncAction ? () => desktop.syncAction!(params) : undefined),
    'devices.action': params => runDesktop('devices.action', params, desktop?.devicesAction ? () => desktop.devicesAction!(params) : undefined),
    'app.icon.state': params => runDesktop('app.icon.state', params, desktop?.appIconState ? () => desktop.appIconState!(params) : undefined),
    'app.icon.select': params => runDesktop('app.icon.select', params, desktop?.appIconSelect ? () => desktop.appIconSelect!(params) : undefined),
    'app.icon.upload': params => runDesktop('app.icon.upload', params, desktop?.appIconUpload ? () => desktop.appIconUpload!(params) : undefined),
    'app.icon.reset': params => runDesktop('app.icon.reset', params, desktop?.appIconReset ? () => desktop.appIconReset!(params) : undefined),
    'workspace.add': params => runDesktop('workspace.add', params, desktop?.workspaceAdd ? () => desktop.workspaceAdd!(params) : undefined),
    'workspace.remove': params => runDesktop('workspace.remove', params, desktop?.workspaceRemove ? () => desktop.workspaceRemove!(params) : undefined),
    'workspace.orca.preview': params => runDesktop('workspace.orca.preview', params, desktop?.workspaceOrcaPreview ? () => desktop.workspaceOrcaPreview!(params) : undefined),
    'workspace.orca.import': params => runDesktop('workspace.orca.import', params, desktop?.workspaceOrcaImport ? () => desktop.workspaceOrcaImport!(params) : undefined),
  };
}

async function receive(socket: Socket, key: Buffer, execute: (request: Request) => Promise<unknown>,
  clients: Map<Socket, Subscription | null>, readBoard: ServeWorkbenchOptions['readBoard']): Promise<void> {
  const peer = new Peer();
  socket.write(encode({ challenge: peer.challenge }));
  socket.setEncoding('utf8');
  let pending = '';
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    try {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop()!;
      if (Buffer.byteLength(pending) > MAX_REQUEST_BYTES) throw new Error('oversized-request');
      for (const line of lines) {
        if (Buffer.byteLength(line) > MAX_REQUEST_BYTES) throw new Error('oversized-request');
        const raw: unknown = JSON.parse(line);
        if (!peer.authenticated) {
          peer.authenticate(raw, key);
          socket.write(encode({ ok: true }));
          continue;
        }
        const request = acceptRequest(raw, peer);
        const result = await execute(request);
        if (socket.destroyed) return;
        let snapshot: string | undefined;
        if (request.action === 'subscribe') {
          if (readBoard) {
            const { runId } = request.params;
            const rows = boardSnapshot.parse(await readBoard());
            if (socket.destroyed) return;
            snapshot = encode({ event: 'board', rows: runId ? rows.filter(row => row.ref.runId === runId) : rows });
          }
          clients.set(socket, request.params);
        }
        if (isDesktopAction(request.action)) {
          const outcome = result as DesktopActionOutcome;
          if (!outcome || typeof outcome !== 'object' || typeof outcome.ok !== 'boolean') {
            throw new Error('invalid-outcome');
          }
          if (outcome.ok) {
            socket.write(encode({ requestId: request.requestId, ok: true, data: outcome.data }));
          } else {
            socket.write(encode({ requestId: request.requestId, ok: false, code: outcome.code }));
          }
        } else {
          socket.write(encode({ requestId: request.requestId, ok: true }));
          if (snapshot) socket.write(snapshot);
        }
      }
    } catch {
      if (socket.destroyed) return;
      clients.set(socket, null);
      socket.end(encode({ ok: false, error: 'rejected' }), () => socket.destroy());
      return;
    }
  }
}

async function publishSocket(bound: string, path: string) {
  const owner = await fs.lstat(bound, { bigint: true });
  if (!owner.isSocket() || owner.uid !== BigInt(process.getuid!())) throw new Error('unsafe-socket');
  await fs.chmod(bound, PRIVATE_FILE_MODE);
  // 新旧实例都不能覆盖已有地址，包括看似失效但归属不明的旧套接字。
  const reservation = await fs.open(path, 'wx', PRIVATE_FILE_MODE);
  try {
    const reserved = await reservation.stat({ bigint: true });
    const current = await fs.lstat(path, { bigint: true });
    if (reserved.dev !== current.dev || reserved.ino !== current.ino) throw new Error('socket-path-changed');
    await fs.rename(bound, path);
    return owner;
  } finally {
    await reservation.close();
  }
}

export async function serveWorkbench(
  home: string,
  handlers: ActionMap,
  options?: ServeWorkbenchOptions,
): Promise<ServiceHandle> {
  const socketPath = join(home, SOCKET_NAME);
  // Node 关闭监听器时会自动移除最初绑定的名字，不能让它误删被替换的公共路径。
  const bound = join(home, `.${randomBytes(8).toString('hex')}`);
  if (!isAbsolute(home) || Buffer.byteLength(bound) > MAX_SOCKET_BYTES) throw new Error('invalid-home');
  await ensurePrivateDirectory(home);
  const key = await credential(home);
  const clients = new Map<Socket, Subscription | null>();
  const execute = createDispatcher(buildDesktopActionMap(handlers, options));
  const server = createServer(socket => {
    clients.set(socket, null);
    socket.once('close', () => clients.delete(socket));
    socket.on('error', () => socket.destroy());
    void receive(socket, key, execute, clients, options?.readBoard).catch(() => socket.destroy());
  });
  server.listen(bound);
  await once(server, 'listening');
  const owner = await publishSocket(bound, socketPath).catch(error => {
    server.close();
    for (const socket of clients.keys()) socket.destroy();
    throw error;
  });

  const coordinators = new Set<CoordinatorFrameSink>();

  function publish(raw: StatusFrame): void {
    const frame = parseFrame(raw);
    const event = encode({ event: 'status', frame });
    for (const [socket, filter] of clients) {
      if (!filter || (filter.runId && filter.runId !== frame.ref.runId)) continue;
      if (socket.writableNeedDrain) socket.destroy();
      else socket.write(event);
    }
    for (const coordinator of coordinators) {
      try {
        const result = coordinator.onStatusFrame?.(frame);
        if (result && typeof (result as Promise<void>).catch === 'function') {
          void (result as Promise<void>).catch(() => {});
        }
      } catch {
        // 单个协调监听异常不拖垮独立服务事件循环
      }
    }
  }

  const attached = new Set<{ channel: StatusChannelAdapter; detach: () => void }>();
  let currentStatusSocketPath: string | undefined;

  function attachStatusChannel(channel: StatusChannelAdapter): () => void {
    const detach = channel.subscribe(frame => publish(frame));
    const entry = { channel, detach };
    attached.add(entry);
    currentStatusSocketPath = channel.socketPath;
    return () => {
      if (!attached.delete(entry)) return;
      detach();
      const last = [...attached].at(-1);
      currentStatusSocketPath = last?.channel.socketPath;
    };
  }

  function attachCoordinator(coordinator: CoordinatorFrameSink): () => void {
    coordinators.add(coordinator);
    return () => {
      coordinators.delete(coordinator);
    };
  }

  if (options?.statusChannel) {
    attachStatusChannel(options.statusChannel);
  }
  if (options?.coordinator) {
    attachCoordinator(options.coordinator);
  }

  let closing: Promise<void> | undefined;
  async function close() {
    const channelsToClose: StatusChannelAdapter[] = [];
    for (const entry of attached) {
      entry.detach();
      if (options?.closeStatusChannelOnClose) channelsToClose.push(entry.channel);
    }
    attached.clear();
    currentStatusSocketPath = undefined;
    const coordinatorsToClose = options?.closeCoordinatorOnClose ? [...coordinators] : [];
    coordinators.clear();
    try {
      const current = await fs.lstat(socketPath, { bigint: true }).catch(() => undefined);
      if (current?.isSocket() && current.dev === owner.dev && current.ino === owner.ino) {
        await fs.rename(socketPath, bound);
      }
    } finally {
      const stopped = once(server, 'close');
      server.close();
      for (const socket of clients.keys()) socket.destroy();
      await stopped;
      for (const channel of channelsToClose) {
        await channel.close().catch(() => {});
      }
      for (const coordinator of coordinatorsToClose) {
        await Promise.resolve(coordinator.close?.()).catch(() => {});
      }
    }
  }
  return {
    socketPath,
    get statusSocketPath() {
      return currentStatusSocketPath;
    },
    publish,
    attachStatusChannel,
    attachCoordinator,
    subscriberCount() {
      let count = 0;
      for (const filter of clients.values()) {
        if (filter !== null) count++;
      }
      return count;
    },
    close: () => closing ??= close(),
  };
}

async function main(): Promise<void> {
  const [, , home, bootstrap] = process.argv;
  if (!home || (bootstrap && bootstrap !== '--bootstrap-fd3')) throw new Error('invalid-launch');
  const workspaces = createWorkspaceService(home);
  const service = await serveWorkbench(home, {}, {
    desktop: createWorkspaceDesktopHandlers(workspaces),
  });
  try {
    if (bootstrap) {
      const pipe = fstatSync(BOOTSTRAP_FD);
      if (!pipe.isFIFO() && !pipe.isSocket()) throw new Error('invalid-pipe');
      writeFileSync(BOOTSTRAP_FD, await readPrivateFile(join(home, KEY_NAME)));
      closeSync(BOOTSTRAP_FD);
    }
    const stop = () => { void service.close(); };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  } catch (error) {
    await service.close();
    throw error;
  }
}

if (import.meta.main) {
  main().catch(() => {
    console.error('workbench-start-failed');
    process.exitCode = 1;
  });
}
