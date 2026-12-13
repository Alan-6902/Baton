import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { parseReceipt as validateReceipt, type Receipt } from '../contracts.js';
import { parseObservation } from '../schedule/recovery.js';
import { isValidClaimShape } from '../schedule/reports.js';
import type { Claim, Observation } from '../schedule/types.js';

// 这是隔离通道投影，并非可直接信任的 Orca CLI 原始 JSON。
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
const positive = z.number().int().safe().positive();
const ownerSchema = z.strictObject({
  worktree: z.string().regex(/^identity:wt2:local:[A-Za-z0-9_-]+$/),
  coordinator: z.string().regex(/^term_[A-Za-z0-9_-]+$/),
  runId: z.string().regex(/^run_[A-Za-z0-9_-]+$/),
  taskId: z.string().regex(/^task_[A-Za-z0-9_-]+$/),
  dispatchId: z.string().regex(/^ctx_[A-Za-z0-9_-]+$/),
  terminal: z.string().regex(/^term_[A-Za-z0-9_-]+$/),
  processEpoch: positive,
});
const eventSchema = z.strictObject({
  ref: z.strictObject({ projectId: id, runId: id, taskId: id, attemptId: id }),
  requestId: id, ownerEpoch: positive, workspaceKey: id, owner: ownerSchema,
  seq: positive, observedAt: z.number().int().safe().nonnegative(),
  state: z.enum(['ready', 'turn_start_unobserved', 'outcome_unknown', 'start_unknown',
    'running', 'waiting-user', 'waiting-upstream', 'succeeded', 'failed']),
});

type Event = z.infer<typeof eventSchema>;

function checkedEvent(raw: unknown, claim: Claim): Event {
  const parsed = eventSchema.safeParse(raw);
  if (!parsed.success || !isValidClaimShape(claim) || claim.backend !== 'orca') {
    throw new Error('invalid-orca-receipt');
  }
  const event = parsed.data;
  if (!isDeepStrictEqual(event.ref, claim.ref) || event.requestId !== claim.requestId ||
      event.ownerEpoch !== claim.ownerEpoch || event.workspaceKey !== claim.workspaceKey ||
      event.owner.coordinator === event.owner.terminal ||
      (claim.executionInstanceId !== undefined && instanceId(event) !== claim.executionInstanceId) ||
      (claim.processEpoch !== undefined && event.owner.processEpoch !== claim.processEpoch)) {
    throw new Error('invalid-orca-receipt');
  }
  return event;
}

function instanceId(event: Event): string {
  // 外部运行、任务、派发、会话和代次整体绑定，不将原终端标识暴露给窗口。
  return `orca-${createHash('sha256').update(JSON.stringify(event.owner)).digest('hex')}`;
}

function uncertain(state: Event['state']): boolean {
  return state === 'turn_start_unobserved' || state === 'outcome_unknown' || state === 'start_unknown';
}

// 归属必须另外来自测试协调方按原尝试查询的记录，回执本身不是授权。
export function verifiedEvent(raw: unknown, claim: Claim, expected: unknown, worktree: string, handle: string): Event {
  const event = checkedEvent(raw, claim);
  if (!isDeepStrictEqual(event.owner, expected) || event.owner.worktree !== worktree || event.owner.coordinator !== handle) {
    throw new Error('invalid-orca-receipt');
  }
  return event;
}

export function asObservation(claim: Claim, event?: Event): Observation {
  const base = {
    ref: claim.ref, roleId: claim.roleId, phase: claim.phase, source: 'orca', ownerEpoch: claim.ownerEpoch,
  };
  if (!event || uncertain(event.state)) {
    return parseObservation({ ...base, seq: 0, state: 'unknown', evidence: 'unverified',
      reasonCode: 'source-unavailable', observedAt: Date.now() });
  }
  return parseObservation({ ...base, state: event.state === 'ready' ? 'delivered' : event.state,
    seq: event.seq, observedAt: event.observedAt, evidence: 'verified',
    instance: { instanceId: instanceId(event), processEpoch: event.owner.processEpoch } });
}

export function parseReceipt(raw: unknown, claim: Claim): Receipt {
  const event = checkedEvent(raw, claim);
  const state = uncertain(event.state) ? 'unknown' : event.state === 'failed' ? 'failed' : 'delivered';
  return validateReceipt({
    ref: claim.ref, requestId: claim.requestId, source: 'orca', ownerEpoch: claim.ownerEpoch,
    observedAt: event.observedAt, state,
    ...(state === 'unknown' ? { reasonCode: 'source-unavailable' }
      : { instanceId: instanceId(event), processEpoch: event.owner.processEpoch }),
  });
}
