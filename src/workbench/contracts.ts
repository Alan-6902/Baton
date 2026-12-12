import { z } from 'zod';

// 来源是已鉴别通道的标签，不能用它代替对发送方的身份核验。
export const FRAME_SOURCES = Object.freeze(['local', 'orca', 'verified-external'] as const);
export const FRAME_STATES = Object.freeze([
  'present', 'pending-confirmation', 'starting', 'delivered', 'running',
  'waiting-user', 'waiting-upstream', 'succeeded', 'failed', 'cancelled', 'unknown', 'disabled',
] as const);
export const FRAME_REASON_CODES = Object.freeze([
  'permission-denied', 'identity-mismatch', 'source-unavailable', 'timeout',
] as const);

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
const refSchema = z.strictObject({
  projectId: id,
  runId: id,
  taskId: id,
  attemptId: id,
});

export type Ref = z.infer<typeof refSchema>;
export type ProjectRef = Pick<Ref, 'projectId'> & { rootBindingId: string };

const counter = z.number().int().safe().positive();
const frameSchema = z.strictObject({
  ref: refSchema,
  source: z.enum(FRAME_SOURCES),
  roleId: id,
  phase: id,
  state: z.enum(FRAME_STATES),
  ownerEpoch: counter,
  seq: counter,
  observedAt: z.number().int().safe().nonnegative(), // Unix 毫秒
  configuredModelRef: id.optional(),
  actualModelRef: id.optional(),
  jumpRef: id.optional(),
  reasonCode: z.enum(FRAME_REASON_CODES).optional(),
});

export type StatusFrame = z.infer<typeof frameSchema>;

export function parseFrame(raw: unknown): StatusFrame {
  try {
    return frameSchema.parse(raw);
  } catch {
    // 校验器的异常可能包含未知字段名或实际输入，不把它传给窗口。
    throw new Error('invalid-status-frame');
  }
}
