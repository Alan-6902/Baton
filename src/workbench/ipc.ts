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
export const runIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
const envelope = { version, requestId: z.string().uuid() };
const request = z.discriminatedUnion('action', [
  z.strictObject({ ...envelope, action: z.literal('health'), params: z.strictObject({}) }),
  z.strictObject({
    ...envelope,
    action: z.literal('subscribe'),
    params: z.strictObject({ runId: runIdSchema.optional() }),
  }),
]);

export type Request = z.infer<typeof request>;
export type ActionMap = {
  [Action in Request['action']]?: (params: Extract<Request, { action: Action }>['params']) => void | Promise<void>;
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
type Execution = { signature: string; result: Promise<void> };

export function createDispatcher(handlers: ActionMap) {
  const running = new Map<string, Execution>();
  const recent = new Map<string, Execution>();
  return async (request: Request): Promise<void> => {
    const { requestId, action, params } = request;
    const signature = JSON.stringify([action, params]);
    const prior = running.get(requestId) ?? recent.get(requestId);
    if (prior) {
      if (prior.signature !== signature) throw new Error('request-conflict');
      return prior.result;
    }
    const result = Promise.resolve().then(() => handlers[action]?.(params)).catch(() => {
      throw new Error('action-failed');
    });
    const entry = { signature, result };
    running.set(requestId, entry);
    try {
      await result;
    } finally {
      running.delete(requestId);
      recent.set(requestId, entry);
      if (recent.size > RECENT_REQUESTS) recent.delete(recent.keys().next().value!);
    }
  };
}
