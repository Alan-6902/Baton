import { parseFrame, type StatusFrame } from '../contracts.js';
import {
  BACKENDS,
  type Claim,
  type Decision,
  type DecisionReasonCode,
  type FrameState,
} from './types.js';

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const VALID_BACKENDS = new Set<string>(BACKENDS);

export const TERMINAL_FRAME_STATES = new Set<FrameState>(['succeeded', 'failed', 'cancelled']);
export const ACTIVE_OCCUPYING_FRAME_STATES = new Set<FrameState>([
  'starting',
  'delivered',
  'running',
  'waiting-user',
  'waiting-upstream',
  'unknown',
]);

function makeDecision(decision: Decision): Decision {
  return Object.freeze(decision);
}

function rejectDecision(reasonCode: DecisionReasonCode): Decision {
  return makeDecision({
    kind: 'reject',
    reasonCode,
    releaseLease: false,
    advanceSeq: false,
  });
}

function ignoreDecision(reasonCode: DecisionReasonCode): Decision {
  return makeDecision({
    kind: 'ignore',
    reasonCode,
    releaseLease: false,
    advanceSeq: false,
  });
}

export function isValidClaimShape(claim: unknown): claim is Claim {
  if (!claim || typeof claim !== 'object') return false;
  const c = claim as Partial<Claim>;
  if (!c.ref || typeof c.ref !== 'object') return false;
  if (
    typeof c.ref.projectId !== 'string' ||
    !ID_PATTERN.test(c.ref.projectId) ||
    typeof c.ref.runId !== 'string' ||
    !ID_PATTERN.test(c.ref.runId) ||
    typeof c.ref.taskId !== 'string' ||
    !ID_PATTERN.test(c.ref.taskId) ||
    typeof c.ref.attemptId !== 'string' ||
    !ID_PATTERN.test(c.ref.attemptId)
  ) {
    return false;
  }
  if (typeof c.backend !== 'string' || !VALID_BACKENDS.has(c.backend)) return false;
  if (c.cancelPending !== undefined && c.cancelPending !== true) return false;
  if (typeof c.roleId !== 'string' || !ID_PATTERN.test(c.roleId)) return false;
  if (typeof c.phase !== 'string' || !ID_PATTERN.test(c.phase)) return false;
  if (typeof c.ownerEpoch !== 'number' || !Number.isSafeInteger(c.ownerEpoch) || c.ownerEpoch <= 0) {
    return false;
  }
  if (
    c.lastSeq !== undefined &&
    (typeof c.lastSeq !== 'number' || !Number.isSafeInteger(c.lastSeq) || c.lastSeq < 0)
  ) {
    return false;
  }
  if (
    c.executionInstanceId !== undefined &&
    (typeof c.executionInstanceId !== 'string' || !ID_PATTERN.test(c.executionInstanceId))
  ) {
    return false;
  }
  if (
    c.processEpoch !== undefined &&
    (typeof c.processEpoch !== 'number' || !Number.isSafeInteger(c.processEpoch) || c.processEpoch <= 0)
  ) {
    return false;
  }
  return true;
}

/**
 * 核验状态帧与当前权威认领是否匹配，返回受限四类决策（accept / ignore / verify / reject）：
 * - 强制经任务 1 parseFrame 校验，拒收任何消息/报告正文、未知字段或非法计数；
 * - 核对项目/运行/任务/来源/角色/阶段、尝试 ID、运行代次、合法状态集与单调序号；
 * - unknown 状态转为 verify 且绝不推进可信序号、绝不释放写占用，避免阻塞原持有者的合法迟到回报。
 */
export function acceptResult(claim: Claim, frame: StatusFrame): Decision {
  if (!isValidClaimShape(claim)) {
    return rejectDecision('invalid-input');
  }

  let parsed: StatusFrame;
  try {
    parsed = parseFrame(frame);
  } catch {
    return rejectDecision('invalid-input');
  }

  if (
    parsed.ref.projectId !== claim.ref.projectId ||
    parsed.ref.runId !== claim.ref.runId ||
    parsed.ref.taskId !== claim.ref.taskId ||
    parsed.source !== claim.backend ||
    parsed.roleId !== claim.roleId ||
    parsed.phase !== claim.phase
  ) {
    return rejectDecision('identity-mismatch');
  }

  if (parsed.ref.attemptId !== claim.ref.attemptId) {
    return rejectDecision('attempt-mismatch');
  }

  if (parsed.ownerEpoch !== claim.ownerEpoch) {
    return rejectDecision('epoch-mismatch');
  }

  const isTerminal = TERMINAL_FRAME_STATES.has(parsed.state);
  const isOccupying = ACTIVE_OCCUPYING_FRAME_STATES.has(parsed.state);
  if (!isTerminal && !isOccupying) {
    return rejectDecision('invalid-frame-state');
  }

  // 已终结尝试：重复同终结状态幂等忽略；试图改写为不同状态拒绝。
  if (claim.attemptState !== undefined && TERMINAL_FRAME_STATES.has(claim.attemptState)) {
    if (parsed.state === claim.attemptState) {
      return ignoreDecision('duplicate-terminal');
    }
    return rejectDecision('attempt-already-settled');
  }

  const lastSeq = claim.lastSeq ?? 0;
  if (parsed.seq < lastSeq) {
    return ignoreDecision('stale-sequence');
  }
  if (parsed.seq === lastSeq) {
    if (claim.attemptState !== undefined && parsed.state === claim.attemptState) {
      return ignoreDecision('duplicate-sequence');
    }
    return rejectDecision('conflicting-sequence');
  }

  // 受信状态帧可以报告自然终结，但显式取消必须另有匹配实例的停止证明。
  const unprovenStop = parsed.state === 'cancelled' && claim.cancelPending;
  if (parsed.state === 'unknown' || unprovenStop) {
    return makeDecision({
      kind: 'verify',
      reasonCode: unprovenStop ? 'stop-unproven' : 'evidence-missing',
      nextState: 'unknown',
      releaseLease: false,
      advanceSeq: false,
    });
  }

  return makeDecision({
    kind: 'accept',
    reasonCode: 'state-accepted',
    nextState: parsed.state,
    releaseLease: isTerminal,
    advanceSeq: true,
  });
}
