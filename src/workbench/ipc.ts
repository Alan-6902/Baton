import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const IPC_VERSION = 1;
export const KEY_BYTES = 32;
const version = z.literal(IPC_VERSION);
const hello = z.strictObject({
  version,
  action: z.literal('hello'),
  proof: z.string().regex(/^[0-9a-f]{64}$/),
});
export const DESKTOP_ACTIONS = Object.freeze([
  'health',
  'workbench.state',
  'project.check',
  'project.prepare-graph',
  'team.preview',
  'team.apply',
  'resource.apply',
  'review.start',
  'board.focus',
  'serena.preview',
  'serena.confirm',
  'serena.takeover.preview',
  'serena.takeover.confirm',
  'sync.state',
  'knowledge.preview',
  'knowledge.confirm',
  'sync.connect',
  'sync.action',
  'devices.action',
  'app.icon.state',
  'app.icon.select',
  'app.icon.upload',
  'app.icon.reset',
  'workspace.add',
  'workspace.remove',
  'workspace.orca.preview',
  'workspace.orca.import',
] as const);

export const BUILTIN_APP_ICON_IDS = Object.freeze([
  'pixel-01',
  'pixel-02',
  'pixel-03',
  'pixel-04',
  'pixel-05',
  'pixel-06',
  'pixel-07',
  'pixel-08',
  'pixel-09',
  'pixel-11',
  'pixel-12',
  'tech-01',
  'tech-02',
  'tech-03',
  'tech-04',
  'tech-05',
  'tech-09',
  'tech-10',
  'tech-11',
  'tech-12',
] as const);

export const APP_ICON_SELECT_IDS = Object.freeze([
  ...BUILTIN_APP_ICON_IDS,
  'custom',
] as const);

export const KNOWLEDGE_PREVIEW_OPERATIONS = Object.freeze([
  'scope-preview',
  'bind-preview',
] as const);

export const SYNC_CONNECT_OPERATIONS = Object.freeze([
  'connect-receive-only',
  'unlock-with-handle',
  'disconnect',
] as const);

export const SYNC_RUNTIME_OPERATIONS = Object.freeze([
  'restore',
  'retry-source',
  'resolve-conflict',
  'pause',
  'resume',
] as const);

export const SYNC_CONFLICT_RESOLUTIONS = Object.freeze([
  'keep-local',
  'accept-remote-copy',
  'confirm-remote-delete',
] as const);

export const DEVICE_HANDOFF_OPERATIONS = Object.freeze([
  'preview-transfer',
  'confirm-transfer',
  'revoke-lost-device',
  'suspend-publishing',
] as const);

export const SERENA_DESKTOP_OPERATIONS = Object.freeze([
  'register',
  'start',
  'stop',
  'restart',
  'unregister',
  'reconcile-hosts',
  'exempt-add',
  'exempt-remove',
] as const);

export const SERENA_TAKEOVER_OPERATIONS = Object.freeze([
  'plan-takeover',
  'apply-takeover',
  'rollback-takeover',
  'resume-desired',
] as const);

export const DESKTOP_ERROR_CODES = Object.freeze([
  'bridge-rejected',
  'service-unavailable',
  'service-rejected',
  'action-unavailable',
  'workflow-not-connected',
  'project-mismatch',
  'dependency-missing',
  'permission-denied',
  'source-unavailable',
  'session-not-found',
  'stale-preview',
  'invalid-config',
  'duplicate-request',
  'request-conflict',
  'invalid-response',
  'over-limit',
  'not-stopped',
  'concurrent-write',
  'real-management-disabled',
  'cancelled',
  'invalid-root',
  'secret-input-forbidden',
  'decryption-required',
  'preview-required',
  'transfer-in-progress',
  'remote-proof-required',
  'recheck-required',
  'icon-invalid-format',
  'icon-too-large',
  'icon-invalid-dimensions',
  'icon-decode-failed',
  'icon-apply-failed',
] as const);

export type DesktopErrorCode = (typeof DESKTOP_ERROR_CODES)[number];

export const runIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const fingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);
const positiveInt = z.number().int().safe().positive();
const nonNegativeInt = z.number().int().safe().nonnegative();
const nonSerenaResourceId = runIdSchema.refine(value => !/(^|[-_])serena([-_]|$)/i.test(value));
export const sourceKeySchema = z
  .string()
  .regex(/^(?:personal-memory|project-memory|obsidian|magpie-memory|portable-config):[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
export const safeRepoKeySchema = z
  .string()
  .regex(/^(?:unconfigured|[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._-]{0,63})$/);
export const conflictKeySchema = z
  .string()
  .regex(/^(?:personal-memory|project-memory|obsidian|magpie-memory|portable-config):[A-Za-z0-9][A-Za-z0-9._-]{0,127}:[A-Za-z0-9._/-]{1,256}$/)
  .refine(value => !value.includes('..') && !value.includes('\\'));
const projectParams = { projectId: runIdSchema, rootBindingId: runIdSchema };
const envelope = { version, requestId: z.string().uuid() };

const request = z.discriminatedUnion('action', [
  z.strictObject({ ...envelope, action: z.literal('health'), params: z.strictObject({}) }),
  z.strictObject({
    ...envelope,
    action: z.literal('subscribe'),
    params: z.strictObject({ runId: runIdSchema.optional() }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('workbench.state'),
    params: z.strictObject({ ...projectParams, mode: z.enum(['real', 'demo']) }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('project.check'),
    params: z.strictObject({ ...projectParams }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('project.prepare-graph'),
    params: z.strictObject({ ...projectParams, previewFingerprint: fingerprintSchema }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('team.preview'),
    params: z.strictObject({
      ...projectParams,
      sourceKind: z.enum(['package', 'local']),
      templateId: runIdSchema.optional(),
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('team.apply'),
    params: z.strictObject({
      ...projectParams,
      sourceKind: z.enum(['package', 'local']),
      templateId: runIdSchema.optional(),
      previewFingerprint: fingerprintSchema,
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('resource.apply'),
    params: z.strictObject({
      ...projectParams,
      resourceKind: z.enum(['mcp', 'skill']),
      resourceId: nonSerenaResourceId,
      agent: z.enum(['claude', 'codex', 'pi', 'agy']),
      operation: z.enum(['distribute', 'restore']),
      revision: nonNegativeInt,
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('review.start'),
    params: z.strictObject({
      ...projectParams,
      templateId: runIdSchema,
      backend: z.enum(['local', 'orca']),
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('board.focus'),
    params: z.strictObject({
      ...projectParams,
      runId: runIdSchema,
      taskId: runIdSchema,
      attemptId: runIdSchema,
      ownerEpoch: positiveInt,
      jumpRef: runIdSchema,
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('serena.preview'),
    params: z.strictObject({
      ...projectParams,
      operation: z.enum(SERENA_DESKTOP_OPERATIONS),
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('serena.confirm'),
    params: z.strictObject({
      ...projectParams,
      previewId: runIdSchema,
      operation: z.enum(SERENA_DESKTOP_OPERATIONS),
      previewFingerprint: fingerprintSchema,
      decision: z.enum(['approve', 'cancel']),
      acknowledgedChecks: z.array(runIdSchema).max(16),
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('serena.takeover.preview'),
    params: z.strictObject({
      ...projectParams,
      operation: z.enum(SERENA_TAKEOVER_OPERATIONS),
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('serena.takeover.confirm'),
    params: z.strictObject({
      ...projectParams,
      previewId: runIdSchema,
      operation: z.enum(SERENA_TAKEOVER_OPERATIONS),
      previewFingerprint: fingerprintSchema,
      decision: z.enum(['approve', 'cancel']),
      acknowledgedChecks: z.array(runIdSchema).max(16),
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('sync.state'),
    params: z.strictObject({ ...projectParams }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('knowledge.preview'),
    params: z.strictObject({
      ...projectParams,
      sourceKey: sourceKeySchema,
      operation: z.enum(KNOWLEDGE_PREVIEW_OPERATIONS),
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('knowledge.confirm'),
    params: z.strictObject({
      ...projectParams,
      sourceKey: sourceKeySchema,
      operation: z.enum(KNOWLEDGE_PREVIEW_OPERATIONS),
      previewFingerprint: fingerprintSchema,
      decision: z.enum(['approve', 'cancel']),
      selectedCandidateId: runIdSchema.optional(),
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('sync.connect'),
    params: z.strictObject({
      ...projectParams,
      operation: z.enum(SYNC_CONNECT_OPERATIONS),
      repoKey: safeRepoKeySchema.optional(),
      keyHandleId: runIdSchema.optional(),
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('sync.action'),
    params: z.strictObject({
      ...projectParams,
      operation: z.enum(SYNC_RUNTIME_OPERATIONS),
      sourceKey: sourceKeySchema.optional(),
      conflictKey: conflictKeySchema.optional(),
      resolution: z.enum(SYNC_CONFLICT_RESOLUTIONS).optional(),
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('devices.action'),
    params: z.strictObject({
      ...projectParams,
      operation: z.enum(DEVICE_HANDOFF_OPERATIONS),
      targetDeviceId: runIdSchema.optional(),
      previewFingerprint: fingerprintSchema.optional(),
      decision: z.enum(['approve', 'cancel']).optional(),
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('app.icon.state'),
    params: z.strictObject({}),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('app.icon.select'),
    params: z.strictObject({
      iconId: z.enum(APP_ICON_SELECT_IDS),
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('app.icon.upload'),
    params: z.strictObject({}),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('app.icon.reset'),
    params: z.strictObject({}),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('workspace.add'),
    params: z.strictObject({
      mode: z.literal('real'),
      path: z.string().min(1).max(2048).refine(value => value.startsWith('/') && !value.includes('\0')),
    }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('workspace.remove'),
    params: z.strictObject({ ...projectParams }),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('workspace.orca.preview'),
    params: z.strictObject({}),
  }),
  z.strictObject({
    ...envelope,
    action: z.literal('workspace.orca.import'),
    params: z.strictObject({
      previewId: runIdSchema,
      candidateIds: z.array(runIdSchema).max(500),
      removeCandidateIds: z.array(runIdSchema).max(500).optional(),
    }),
  }),
]);

export type Request = z.infer<typeof request>;
export type ActionMap = {
  [Action in Request['action']]?: (params: Extract<Request, { action: Action }>['params']) => unknown | Promise<unknown>;
};

// 每次连接都必须回应新的挑战。客户提交的对象不能设置认证状态。
export class Peer {
  readonly challenge = randomBytes(KEY_BYTES).toString('hex');
  #authenticated = false;

  get authenticated() { return this.#authenticated; }

  authenticate(raw: unknown, key: Buffer): void {
    const parsed = hello.safeParse(raw);
    if (this.#authenticated || !parsed.success) throw new Error('invalid-handshake');
    const expected = createHmac('sha256', key).update(`baton:${IPC_VERSION}:${this.challenge}`).digest();
    if (!timingSafeEqual(expected, Buffer.from(parsed.data.proof, 'hex'))) throw new Error('invalid-handshake');
    this.#authenticated = true;
  }
}

export function acceptRequest(raw: unknown, peer: Peer): Request {
  if (!peer.authenticated) throw new Error('handshake-required');
  const parsed = request.safeParse(raw);
  if (!parsed.success) throw new Error('invalid-request');
  return parsed.data;
}

// 仅缓存本服务的只读请求；正在执行的请求不能因其他窗口的访问而被淘汰。
const RECENT_REQUESTS = 1024;
type Execution = { signature: string; result: Promise<unknown> };

export function createDispatcher(handlers: ActionMap) {
  const running = new Map<string, Execution>();
  const recent = new Map<string, Execution>();
  return async (request: Request): Promise<unknown> => {
    const { requestId, action, params } = request;
    const signature = JSON.stringify([action, params]);
    const prior = running.get(requestId) ?? recent.get(requestId);
    if (prior) {
      if (prior.signature !== signature) throw new Error('request-conflict');
      return prior.result;
    }
    const handler = handlers[action] as ((value: unknown) => unknown | Promise<unknown>) | undefined;
    const result = Promise.resolve().then(() => handler?.(params)).catch(() => {
      throw new Error('action-failed');
    });
    const entry = { signature, result };
    running.set(requestId, entry);
    try {
      return await result;
    } finally {
      running.delete(requestId);
      recent.set(requestId, entry);
      if (recent.size > RECENT_REQUESTS) recent.delete(recent.keys().next().value!);
    }
  };
}
