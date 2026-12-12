import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import {
  FRAME_REASON_CODES,
  FRAME_STATES,
  parseFrame,
  type Ref,
  type StatusFrame,
} from '../contracts.js';
import type { Claim, FrameReasonCode, FrameState } from '../schedule/types.js';
import { ensurePrivateDirectory, PRIVATE_FILE_MODE, readPrivateFile } from '../storage.js';

export const STATUS_CHANNEL_VERSION = 1;
export const STATUS_SOCKET_NAME = 'status.sock';
const ATTEMPTS_DIR_NAME = 'attempts';
const KEY_BYTES = 32;
const MAX_LINE_BYTES = 4096;
const MAX_SOCKET_BYTES = 103;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export const REQUIRED_ACTIONS = Object.freeze([
  'none',
  'answer-user',
  'approve-stage',
  'resolve-blocker',
  'inspect-artifact',
] as const);

export type RequiredAction = (typeof REQUIRED_ACTIONS)[number];

const idSchema = z.string().regex(ID_PATTERN);
const positiveCounter = z.number().int().safe().positive();
const nonNegativeCounter = z.number().int().safe().nonnegative();
const versionSchema = z.literal(STATUS_CHANNEL_VERSION);

const authSchema = z.strictObject({
  version: versionSchema,
  action: z.literal('auth'),
  bindingId: idSchema,
  attemptId: idSchema,
  sessionId: idSchema,
  processEpoch: positiveCounter,
  proof: z.string().regex(/^[0-9a-f]{64}$/),
});

const reportSchema = z.strictObject({
  version: versionSchema,
  action: z.literal('report'),
  seq: positiveCounter,
  state: z.enum(FRAME_STATES),
  observedAt: nonNegativeCounter,
  reasonCode: z.enum(FRAME_REASON_CODES).optional(),
  actualModelRef: idSchema.optional(),
  requiredAction: z.enum(REQUIRED_ACTIONS).optional(),
  artifactHandle: idSchema.optional(),
  attemptId: idSchema.optional(),
  sessionId: idSchema.optional(),
  processEpoch: positiveCounter.optional(),
  source: z.literal('local').optional(),
});

export type AttemptIdentityVerdict = 'valid' | 'replaced' | 'unverifiable';

export type AttemptIdentityVerifier = (
  phase: 'auth' | 'report',
) => Promise<AttemptIdentityVerdict> | AttemptIdentityVerdict;

export interface AttemptBindingInput {
  readonly claim: Claim;
  readonly sessionId: string;
  readonly instanceId: string;
  readonly processEpoch: number;
  readonly configuredModelRef?: string;
  readonly jumpRef?: string;
  readonly verifyIdentity?: AttemptIdentityVerifier;
}

export interface RestoreAttemptBindingInput {
  readonly bindingId: string;
  readonly ref: Readonly<Ref>;
  readonly roleId: string;
  readonly phase: string;
  readonly ownerEpoch: number;
  readonly sessionId: string;
  readonly instanceId: string;
  readonly processEpoch: number;
  readonly configuredModelRef?: string;
  readonly jumpRef?: string;
  readonly lastSeq: number;
  readonly lastSignature?: string;
  readonly terminalState?: 'succeeded' | 'failed';
  readonly verifyIdentity?: AttemptIdentityVerifier;
}

export interface AttemptStatusEvent {
  readonly frame: Readonly<StatusFrame>;
  readonly sessionId: string;
  readonly instanceId: string;
  readonly processEpoch: number;
  readonly requiredAction?: RequiredAction;
  readonly artifactHandle?: string;
}

export interface AttemptBinding {
  readonly bindingId: string;
  readonly socketPath: string;
  readonly keyFilePath: string;
  readonly ref: Readonly<Ref>;
  readonly source: 'local';
  readonly sessionId: string;
  readonly instanceId: string;
  readonly processEpoch: number;
  readonly ownerEpoch: number;
  readonly revoked: boolean;
  setIdentityVerifier(verifier: AttemptIdentityVerifier): void;
  lastSeq(): number;
  lastSignature(): string | undefined;
  terminalState(): 'succeeded' | 'failed' | undefined;
  latestEvent(): AttemptStatusEvent | undefined;
  revoke(): Promise<void>;
}

export interface StatusChannelCloseOptions {
  readonly revokeActiveBindings?: boolean;
}

export interface StatusChannel {
  readonly socketPath: string;
  subscribe(listener: (frame: StatusFrame) => void): () => void;
  subscribeEvents(listener: (event: AttemptStatusEvent) => void): () => void;
  getBinding(attemptId: string): AttemptBinding | undefined;
  close(options?: StatusChannelCloseOptions): Promise<void>;
}

export interface StatusChannelOptions {
  readonly onFrame?: (frame: StatusFrame) => void;
  readonly onEvent?: (event: AttemptStatusEvent) => void;
}

export interface AttemptStatusReport {
  readonly seq: number;
  readonly state: FrameState;
  readonly observedAt: number;
  readonly reasonCode?: FrameReasonCode;
  readonly actualModelRef?: string;
  readonly requiredAction?: RequiredAction;
  readonly artifactHandle?: string;
  readonly attemptId?: string;
  readonly sessionId?: string;
  readonly processEpoch?: number;
  readonly source?: 'local';
}

export interface SendAttemptStatusInput {
  readonly socketPath: string;
  readonly keyFilePath: string;
  readonly bindingId: string;
  readonly attemptId: string;
  readonly sessionId: string;
  readonly processEpoch: number;
  readonly report: AttemptStatusReport;
}

export interface SendAttemptStatusResult {
  readonly ok: boolean;
  readonly status?: 'accepted' | 'duplicate' | 'ignored';
  readonly error?: 'rejected';
  readonly reasonCode?: string;
}

export interface PersistentNotificationPlan {
  readonly mode: 'ephemeral-per-attempt' | 'persistent-opt-in';
  readonly hostId: string;
  readonly modifiesHostConfigAutomatically: false;
  readonly requiresUserConfirmation: true;
  readonly cancelable: true;
  readonly allowedFields: readonly string[];
  readonly confirmationSummary: string;
  readonly cancelPath: string;
  readonly uninstallSteps: readonly string[];
}

interface BindingRecord {
  readonly bindingId: string;
  readonly socketPath: string;
  readonly keyFilePath: string;
  readonly key: Buffer;
  readonly ref: Readonly<Ref>;
  readonly roleId: string;
  readonly phase: string;
  readonly ownerEpoch: number;
  readonly sessionId: string;
  readonly instanceId: string;
  readonly processEpoch: number;
  readonly configuredModelRef?: string;
  readonly jumpRef?: string;
  verifyIdentity?: AttemptIdentityVerifier;
  revoked: boolean;
  lastSeq: number;
  lastSignature?: string;
  terminalState?: 'succeeded' | 'failed';
  latestEvent?: AttemptStatusEvent;
  reportQueue: Promise<void>;
  readonly sockets: Set<Socket>;
}

interface ChannelInternal {
  readonly home: string;
  readonly attemptsDir: string;
  readonly socketPath: string;
  readonly bindingsById: Map<string, BindingRecord>;
  readonly bindingsByAttemptId: Map<string, BindingRecord>;
  readonly pendingAttempts: Set<string>;
  readonly handlesById: Map<string, AttemptBinding>;
  readonly frameListeners: Set<(frame: StatusFrame) => void>;
  readonly eventListeners: Set<(event: AttemptStatusEvent) => void>;
  closed: boolean;
}

const channelInternals = new WeakMap<StatusChannel, ChannelInternal>();

function encodeLine(payload: object): string {
  return `${JSON.stringify({ version: STATUS_CHANNEL_VERSION, ...payload })}\n`;
}

function buildAuthMessage(
  challenge: string,
  bindingId: string,
  attemptId: string,
  sessionId: string,
  processEpoch: number,
): string {
  return `baton-status:${STATUS_CHANNEL_VERSION}:${challenge}:${bindingId}:${attemptId}:${sessionId}:${processEpoch}`;
}

async function scrubKeyFile(keyFilePath: string): Promise<void> {
  try {
    const info = await fs.lstat(keyFilePath);
    if (!info.isFile() || info.uid !== process.getuid!()) return;
    const handle = await fs.open(keyFilePath, 'r+');
    try {
      await handle.write(Buffer.alloc(KEY_BYTES), 0, KEY_BYTES, 0);
      await handle.truncate(0);
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // 凭据文件可能尚未创建或已被清理，忽略非关键清理异常。
  }
}

async function publishChannelSocket(bound: string, socketPath: string) {
  const owner = await fs.lstat(bound, { bigint: true });
  if (!owner.isSocket() || owner.uid !== BigInt(process.getuid!())) {
    throw new Error('unsafe-status-socket');
  }
  await fs.chmod(bound, PRIVATE_FILE_MODE);
  const reservation = await fs.open(socketPath, 'wx', PRIVATE_FILE_MODE);
  try {
    const reserved = await reservation.stat({ bigint: true });
    const current = await fs.lstat(socketPath, { bigint: true });
    if (reserved.dev !== current.dev || reserved.ino !== current.ino) {
      throw new Error('socket-path-changed');
    }
    await fs.rename(bound, socketPath);
    return owner;
  } finally {
    await reservation.close();
  }
}

async function revokeRecord(
  internal: ChannelInternal,
  record: BindingRecord,
  excludeSocket?: Socket,
): Promise<void> {
  if (record.revoked) return;
  record.revoked = true;
  record.key.fill(0);
  internal.bindingsById.delete(record.bindingId);
  if (internal.bindingsByAttemptId.get(record.ref.attemptId) === record) {
    internal.bindingsByAttemptId.delete(record.ref.attemptId);
  }
  for (const sock of record.sockets) {
    if (sock !== excludeSocket) {
      sock.destroy();
    }
  }
  record.sockets.clear();
  await scrubKeyFile(record.keyFilePath);
}

async function verifyRecordLive(
  internal: ChannelInternal,
  record: BindingRecord,
  phase: 'auth' | 'report',
  currentSocket?: Socket,
): Promise<boolean> {
  if (record.revoked || internal.closed) return false;
  if (!record.verifyIdentity) return true;
  let verdict: AttemptIdentityVerdict;
  try {
    verdict = await record.verifyIdentity(phase);
  } catch {
    verdict = 'unverifiable';
  }
  if (verdict === 'replaced') {
    await revokeRecord(internal, record, currentSocket);
    return false;
  }
  return verdict === 'valid' && !record.revoked && !internal.closed;
}

async function handleReport(
  internal: ChannelInternal,
  record: BindingRecord,
  raw: unknown,
  currentSocket?: Socket,
): Promise<{ ok: true; status: 'accepted' | 'duplicate' | 'ignored'; reasonCode?: string } | { ok: false }> {
  let result: { ok: true; status: 'accepted' | 'duplicate' | 'ignored'; reasonCode?: string } | { ok: false } = {
    ok: false,
  };
  const task = record.reportQueue
    .catch(() => {})
    .then(async () => {
      if (record.revoked || internal.closed) {
        result = { ok: false };
        return;
      }
      const parsed = reportSchema.safeParse(raw);
      if (!parsed.success) {
        result = { ok: false };
        return;
      }
      const data = parsed.data;

      // 若上报体携带了身份核对字段，必须与当前认证绑定逐项严格一致，禁止覆盖服务端绑定身份。
      if (
        (data.attemptId !== undefined && data.attemptId !== record.ref.attemptId) ||
        (data.sessionId !== undefined && data.sessionId !== record.sessionId) ||
        (data.processEpoch !== undefined && data.processEpoch !== record.processEpoch) ||
        (data.source !== undefined && data.source !== 'local')
      ) {
        result = { ok: false };
        return;
      }

      // 在接收回报当下实时核验原进程/窗格身份仍成立；已替换则当场吊销，暂不可证则拒收且不吊销。
      const liveOk = await verifyRecordLive(internal, record, 'report', currentSocket);
      if (!liveOk) {
        result = { ok: false };
        return;
      }

      const signature = JSON.stringify([
        data.state,
        data.reasonCode ?? null,
        data.actualModelRef ?? null,
        data.requiredAction ?? null,
        data.artifactHandle ?? null,
      ]);

      if (record.terminalState !== undefined) {
        if (data.seq === record.lastSeq && signature === record.lastSignature) {
          result = { ok: true, status: 'duplicate' };
          return;
        }
        if (data.seq < record.lastSeq) {
          result = { ok: true, status: 'ignored', reasonCode: 'stale-sequence' };
          return;
        }
        result = { ok: false };
        return;
      }

      if (data.seq < record.lastSeq) {
        result = { ok: true, status: 'ignored', reasonCode: 'stale-sequence' };
        return;
      }
      if (data.seq === record.lastSeq) {
        if (record.lastSignature !== undefined && signature === record.lastSignature) {
          result = { ok: true, status: 'duplicate' };
          return;
        }
        if (record.lastSignature === undefined) {
          result = { ok: true, status: 'ignored', reasonCode: 'stale-sequence' };
          return;
        }
        result = { ok: false };
        return;
      }

      const frame = parseFrame({
        ref: record.ref,
        source: 'local',
        roleId: record.roleId,
        phase: record.phase,
        state: data.state,
        ownerEpoch: record.ownerEpoch,
        seq: data.seq,
        observedAt: data.observedAt,
        ...(record.configuredModelRef !== undefined ? { configuredModelRef: record.configuredModelRef } : {}),
        ...(data.actualModelRef !== undefined ? { actualModelRef: data.actualModelRef } : {}),
        ...(record.jumpRef !== undefined ? { jumpRef: record.jumpRef } : {}),
        ...(data.reasonCode !== undefined ? { reasonCode: data.reasonCode } : {}),
      });

      const event: AttemptStatusEvent = Object.freeze({
        frame: Object.freeze({ ...frame, ref: Object.freeze({ ...frame.ref }) }),
        sessionId: record.sessionId,
        instanceId: record.instanceId,
        processEpoch: record.processEpoch,
        ...(data.requiredAction !== undefined ? { requiredAction: data.requiredAction } : {}),
        ...(data.artifactHandle !== undefined ? { artifactHandle: data.artifactHandle } : {}),
      });

      record.lastSeq = data.seq;
      record.lastSignature = signature;
      record.latestEvent = event;
      if (data.state === 'succeeded' || data.state === 'failed') {
        record.terminalState = data.state;
      }

      for (const listener of internal.eventListeners) {
        try {
          listener(event);
        } catch {
          // 单个监听器异常不中断状态通道处理。
        }
      }
      for (const listener of internal.frameListeners) {
        try {
          listener(frame);
        } catch {
          // 单个订阅方异常不影响其他订阅方。
        }
      }

      result = { ok: true, status: 'accepted' };
    });
  record.reportQueue = task;
  await task;
  return result;
}

async function handleConnection(socket: Socket, internal: ChannelInternal): Promise<void> {
  const challenge = randomBytes(KEY_BYTES).toString('hex');
  let authenticatedRecord: BindingRecord | undefined;
  socket.write(encodeLine({ challenge }));
  socket.setEncoding('utf8');
  let pending = '';

  const detachSocket = () => {
    authenticatedRecord?.sockets.delete(socket);
  };
  socket.once('close', detachSocket);

  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    try {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop()!;
      if (Buffer.byteLength(pending) > MAX_LINE_BYTES) throw new Error('oversized-line');
      for (const line of lines) {
        if (Buffer.byteLength(line) > MAX_LINE_BYTES) throw new Error('oversized-line');
        const raw: unknown = JSON.parse(line);
        if (!authenticatedRecord) {
          const parsed = authSchema.safeParse(raw);
          if (!parsed.success) throw new Error('invalid-auth');
          const { bindingId, attemptId, sessionId, processEpoch, proof } = parsed.data;
          const record = internal.bindingsById.get(bindingId);
          if (
            !record ||
            record.revoked ||
            record.ref.attemptId !== attemptId ||
            record.sessionId !== sessionId ||
            record.processEpoch !== processEpoch
          ) {
            throw new Error('binding-mismatch');
          }
          const expected = createHmac('sha256', record.key)
            .update(buildAuthMessage(challenge, bindingId, attemptId, sessionId, processEpoch))
            .digest();
          if (!timingSafeEqual(expected, Buffer.from(proof, 'hex'))) {
            throw new Error('invalid-proof');
          }
          const liveOk = await verifyRecordLive(internal, record, 'auth', socket);
          if (!liveOk) {
            throw new Error('identity-not-live');
          }
          authenticatedRecord = record;
          record.sockets.add(socket);
          socket.write(encodeLine({ ok: true }));
          continue;
        }

        const outcome = await handleReport(internal, authenticatedRecord, raw, socket);
        if (!outcome.ok) throw new Error('invalid-report');
        socket.write(
          encodeLine({
            ok: true,
            status: outcome.status,
            ...(outcome.reasonCode ? { reasonCode: outcome.reasonCode } : {}),
          }),
        );
      }
    } catch {
      detachSocket();
      socket.end(encodeLine({ ok: false, error: 'rejected' }), () => socket.destroy());
      return;
    }
  }
}

export async function createStatusChannel(
  home: string,
  options?: StatusChannelOptions,
): Promise<StatusChannel> {
  const socketPath = join(home, STATUS_SOCKET_NAME);
  const bound = join(home, `.s${randomBytes(7).toString('hex')}`);
  if (!isAbsolute(home) || Buffer.byteLength(bound) > MAX_SOCKET_BYTES) {
    throw new Error('invalid-home');
  }
  await ensurePrivateDirectory(home);
  const attemptsDir = join(home, ATTEMPTS_DIR_NAME);
  await ensurePrivateDirectory(attemptsDir);

  const internal: ChannelInternal = {
    home,
    attemptsDir,
    socketPath,
    bindingsById: new Map(),
    bindingsByAttemptId: new Map(),
    pendingAttempts: new Set(),
    handlesById: new Map(),
    frameListeners: new Set(),
    eventListeners: new Set(),
    closed: false,
  };
  if (options?.onFrame) internal.frameListeners.add(options.onFrame);
  if (options?.onEvent) internal.eventListeners.add(options.onEvent);

  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    void handleConnection(socket, internal).catch(() => socket.destroy());
  });
  server.listen(bound);
  await once(server, 'listening');
  const owner = await publishChannelSocket(bound, socketPath).catch(error => {
    server.close();
    for (const sock of sockets) sock.destroy();
    throw error;
  });

  let closing: Promise<void> | undefined;
  async function close(closeOptions?: StatusChannelCloseOptions): Promise<void> {
    internal.closed = true;
    const active = [...internal.bindingsById.values()];
    if (closeOptions?.revokeActiveBindings) {
      for (const record of active) {
        await revokeRecord(internal, record);
      }
    } else {
      // 受控退出默认仅清空内存密钥并关闭连接，保留活跃尝试的 0600 凭据文件以便重启后的新服务恢复鉴权。
      for (const record of active) {
        record.key.fill(0);
        for (const sock of record.sockets) sock.destroy();
        record.sockets.clear();
      }
      internal.bindingsById.clear();
      internal.bindingsByAttemptId.clear();
      internal.handlesById.clear();
    }
    try {
      const current = await fs.lstat(socketPath, { bigint: true }).catch(() => undefined);
      if (current?.isSocket() && current.dev === owner.dev && current.ino === owner.ino) {
        await fs.rename(socketPath, bound);
      }
    } finally {
      const stopped = once(server, 'close');
      server.close();
      for (const sock of sockets) sock.destroy();
      await stopped;
    }
  }

  const channel: StatusChannel = {
    socketPath,
    subscribe(listener) {
      internal.frameListeners.add(listener);
      return () => {
        internal.frameListeners.delete(listener);
      };
    },
    subscribeEvents(listener) {
      internal.eventListeners.add(listener);
      return () => {
        internal.eventListeners.delete(listener);
      };
    },
    getBinding(attemptId) {
      const record = internal.bindingsByAttemptId.get(attemptId);
      return record ? internal.handlesById.get(record.bindingId) : undefined;
    },
    close: closeOptions => (closing ??= close(closeOptions)),
  };
  channelInternals.set(channel, internal);
  return channel;
}

function createAttemptHandle(internal: ChannelInternal, record: BindingRecord): AttemptBinding {
  // 返回对象绝不暴露 key 原文，防止意外序列化进入日志或报告。
  return {
    bindingId: record.bindingId,
    socketPath: record.socketPath,
    keyFilePath: record.keyFilePath,
    ref: record.ref,
    source: 'local',
    sessionId: record.sessionId,
    instanceId: record.instanceId,
    processEpoch: record.processEpoch,
    ownerEpoch: record.ownerEpoch,
    get revoked() {
      return record.revoked;
    },
    setIdentityVerifier(verifier) {
      record.verifyIdentity = verifier;
    },
    lastSeq() {
      return record.lastSeq;
    },
    lastSignature() {
      return record.lastSignature;
    },
    terminalState() {
      return record.terminalState;
    },
    latestEvent() {
      return record.latestEvent;
    },
    revoke: () => revokeRecord(internal, record),
  };
}

export async function bindAttempt(
  channel: StatusChannel,
  input: AttemptBindingInput,
): Promise<AttemptBinding> {
  const internal = channelInternals.get(channel);
  if (!internal || internal.closed) {
    throw new Error('status-channel-unavailable');
  }
  if (input.claim.backend !== 'local') {
    throw new Error('backend-mismatch');
  }
  if (
    !idSchema.safeParse(input.sessionId).success ||
    !idSchema.safeParse(input.instanceId).success ||
    !positiveCounter.safeParse(input.processEpoch).success
  ) {
    throw new Error('invalid-binding-input');
  }
  const attemptId = input.claim.ref.attemptId;
  // 首次 await 之前同步占坑，防止同尝试并发 bindAttempt 在异步边界两侧双赢。
  if (internal.bindingsByAttemptId.has(attemptId) || internal.pendingAttempts.has(attemptId)) {
    throw new Error('attempt-already-bound');
  }
  internal.pendingAttempts.add(attemptId);

  try {
    await ensurePrivateDirectory(internal.attemptsDir);
    if (internal.closed) throw new Error('status-channel-unavailable');
    const bindingId = `bind-${randomBytes(8).toString('hex')}`;
    const key = randomBytes(KEY_BYTES);
    const keyFilePath = join(internal.attemptsDir, `${bindingId}.key`);
    await fs.writeFile(keyFilePath, key, { flag: 'wx', mode: PRIVATE_FILE_MODE });

    const frozenRef: Readonly<Ref> = Object.freeze({ ...input.claim.ref });
    const record: BindingRecord = {
      bindingId,
      socketPath: internal.socketPath,
      keyFilePath,
      key,
      ref: frozenRef,
      roleId: input.claim.roleId,
      phase: input.claim.phase,
      ownerEpoch: input.claim.ownerEpoch,
      sessionId: input.sessionId,
      instanceId: input.instanceId,
      processEpoch: input.processEpoch,
      configuredModelRef: input.configuredModelRef,
      jumpRef: input.jumpRef,
      verifyIdentity: input.verifyIdentity,
      revoked: false,
      lastSeq: 0,
      reportQueue: Promise.resolve(),
      sockets: new Set(),
    };

    const handle = createAttemptHandle(internal, record);
    internal.bindingsById.set(bindingId, record);
    internal.bindingsByAttemptId.set(frozenRef.attemptId, record);
    internal.handlesById.set(bindingId, handle);
    return handle;
  } finally {
    internal.pendingAttempts.delete(attemptId);
  }
}

export async function restoreAttemptBinding(
  channel: StatusChannel,
  input: RestoreAttemptBindingInput,
): Promise<AttemptBinding> {
  const internal = channelInternals.get(channel);
  if (!internal || internal.closed) {
    throw new Error('status-channel-unavailable');
  }
  if (
    !idSchema.safeParse(input.bindingId).success ||
    !idSchema.safeParse(input.roleId).success ||
    !idSchema.safeParse(input.phase).success ||
    !idSchema.safeParse(input.sessionId).success ||
    !idSchema.safeParse(input.instanceId).success ||
    !positiveCounter.safeParse(input.ownerEpoch).success ||
    !positiveCounter.safeParse(input.processEpoch).success ||
    !nonNegativeCounter.safeParse(input.lastSeq).success
  ) {
    throw new Error('invalid-binding-input');
  }

  const attemptId = input.ref.attemptId;
  if (
    internal.bindingsById.has(input.bindingId) ||
    internal.bindingsByAttemptId.has(attemptId) ||
    internal.pendingAttempts.has(attemptId)
  ) {
    throw new Error('attempt-already-bound');
  }
  internal.pendingAttempts.add(attemptId);

  try {
    await ensurePrivateDirectory(internal.attemptsDir);
    if (internal.closed) throw new Error('status-channel-unavailable');
    const keyFilePath = join(internal.attemptsDir, `${input.bindingId}.key`);
    const key = await readPrivateFile(keyFilePath);
    if (key.length !== KEY_BYTES) {
      key.fill(0);
      throw new Error('invalid-attempt-key');
    }

    const frozenRef: Readonly<Ref> = Object.freeze({ ...input.ref });
    const record: BindingRecord = {
      bindingId: input.bindingId,
      socketPath: internal.socketPath,
      keyFilePath,
      key,
      ref: frozenRef,
      roleId: input.roleId,
      phase: input.phase,
      ownerEpoch: input.ownerEpoch,
      sessionId: input.sessionId,
      instanceId: input.instanceId,
      processEpoch: input.processEpoch,
      configuredModelRef: input.configuredModelRef,
      jumpRef: input.jumpRef,
      verifyIdentity: input.verifyIdentity,
      revoked: false,
      lastSeq: input.lastSeq,
      lastSignature: input.lastSignature,
      terminalState: input.terminalState,
      reportQueue: Promise.resolve(),
      sockets: new Set(),
    };

    const handle = createAttemptHandle(internal, record);
    internal.bindingsById.set(input.bindingId, record);
    internal.bindingsByAttemptId.set(frozenRef.attemptId, record);
    internal.handlesById.set(input.bindingId, handle);
    return handle;
  } finally {
    internal.pendingAttempts.delete(attemptId);
  }
}

export async function sendAttemptStatus(
  input: SendAttemptStatusInput,
): Promise<SendAttemptStatusResult> {
  let key: Buffer;
  try {
    key = await readPrivateFile(input.keyFilePath);
    if (key.length !== KEY_BYTES) return { ok: false, error: 'rejected' };
  } catch {
    return { ok: false, error: 'rejected' };
  }

  const socket = connect(input.socketPath);
  const rl = createInterface({ input: socket });
  const lines = rl[Symbol.asyncIterator]();
  const nextLine = async (): Promise<Record<string, unknown>> => {
    const res = await lines.next();
    if (res.done) throw new Error('connection-closed');
    return JSON.parse(res.value) as Record<string, unknown>;
  };

  try {
    const hello = await nextLine();
    if (typeof hello.challenge !== 'string') return { ok: false, error: 'rejected' };
    const proof = createHmac('sha256', key)
      .update(
        buildAuthMessage(
          hello.challenge,
          input.bindingId,
          input.attemptId,
          input.sessionId,
          input.processEpoch,
        ),
      )
      .digest('hex');

    socket.write(
      encodeLine({
        action: 'auth',
        bindingId: input.bindingId,
        attemptId: input.attemptId,
        sessionId: input.sessionId,
        processEpoch: input.processEpoch,
        proof,
      }),
    );
    const authAck = await nextLine();
    if (authAck.ok !== true) return { ok: false, error: 'rejected' };

    socket.write(encodeLine({ action: 'report', ...input.report }));
    const reportAck = await nextLine();
    if (reportAck.ok !== true) return { ok: false, error: 'rejected' };

    const status = reportAck.status;
    return {
      ok: true,
      ...(status === 'accepted' || status === 'duplicate' || status === 'ignored' ? { status } : {}),
      ...(typeof reportAck.reasonCode === 'string' ? { reasonCode: reportAck.reasonCode } : {}),
    };
  } catch {
    return { ok: false, error: 'rejected' };
  } finally {
    key.fill(0);
    rl.close();
    socket.destroy();
  }
}

export function describePersistentNotificationPlan(hostId: string): PersistentNotificationPlan {
  const safeHost = idSchema.safeParse(hostId).success ? hostId : 'unknown-host';
  return Object.freeze({
    mode: 'persistent-opt-in',
    hostId: safeHost,
    modifiesHostConfigAutomatically: false,
    requiresUserConfirmation: true,
    cancelable: true,
    allowedFields: Object.freeze([
      'ref',
      'source',
      'roleId',
      'phase',
      'state',
      'ownerEpoch',
      'seq',
      'observedAt',
      'reasonCode',
      'actualModelRef',
      'requiredAction',
      'artifactHandle',
    ]),
    confirmationSummary:
      `仅为 ${safeHost} 的受控会话启用结构化状态通知；绝不发送提示词、会话正文或日志原文，也不会自动修改宿主 Hook。`,
    cancelPath:
      '用户可在确认界面直接取消；取消后仅使用当前尝试内有效的一次性状态通道，不对宿主配置执行任何写入。',
    uninstallSteps: Object.freeze([
      `通过对应宿主或资源管理入口移除 ${safeHost} 的 Baton 通知条目`,
      '重新执行只读检查确认已移除且未残留自定义 Hook',
      '撤销未结束尝试的临时凭据并重启工作台服务以刷新状态',
    ]),
  });
}
