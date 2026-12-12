import { z } from 'zod';
import { FRAME_REASON_CODES, FRAME_SOURCES, FRAME_STATES } from '../contracts.js';
import {
  ACTIVE_OCCUPYING_FRAME_STATES,
  isValidClaimShape,
  TERMINAL_FRAME_STATES,
} from './reports.js';
import {
  OBSERVATION_EVIDENCE_KINDS,
  ScheduleError,
  type Claim,
  type Decision,
  type DecisionReasonCode,
  type ExecutionInstance,
  type Observation,
} from './types.js';

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const idSchema = z.string().regex(ID_PATTERN);
const positiveCounter = z.number().int().safe().positive();
const nonNegativeCounter = z.number().int().safe().nonnegative();

const refSchema = z.strictObject({
  projectId: idSchema,
  runId: idSchema,
  taskId: idSchema,
  attemptId: idSchema,
});

const executionInstanceSchema = z.strictObject({
  instanceId: idSchema,
  processEpoch: positiveCounter,
});

const observationSchema = z.strictObject({
  ref: refSchema,
  source: z.enum(FRAME_SOURCES),
  roleId: idSchema,
  phase: idSchema,
  ownerEpoch: positiveCounter,
  instance: executionInstanceSchema.optional(),
  state: z.enum(FRAME_STATES),
  seq: nonNegativeCounter,
  observedAt: nonNegativeCounter,
  evidence: z.enum(OBSERVATION_EVIDENCE_KINDS),
  reasonCode: z.enum(FRAME_REASON_CODES).optional(),
  configuredModelRef: idSchema.optional(),
  actualModelRef: idSchema.optional(),
  jumpRef: idSchema.optional(),
});

function makeDecision(decision: Decision): Decision {
  if (decision.boundInstance) {
    Object.freeze(decision.boundInstance);
  }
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

function verifyDecision(reasonCode: 'evidence-missing' | 'stop-unproven'): Decision {
  return makeDecision({
    kind: 'verify',
    reasonCode,
    nextState: 'unknown',
    releaseLease: false,
    advanceSeq: false,
  });
}

function matchesRetiredProcess(
  retiredInstances: readonly Readonly<ExecutionInstance>[] | undefined,
  candidate: Readonly<ExecutionInstance>,
): boolean {
  if (!retiredInstances || retiredInstances.length === 0) return false;
  return retiredInstances.some(
    retired =>
      retired.instanceId === candidate.instanceId && candidate.processEpoch <= retired.processEpoch,
  );
}

/**
 * 严格校验外部/执行方受控观测输入，拒收任何未知字段、显示名、消息或报告正文，
 * 错误码绝不回显原始输入。
 */
export function parseObservation(raw: unknown): Observation {
  const parsed = observationSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ScheduleError('invalid-observation');
  }
  return parsed.data;
}

/**
 * 在回执丢失、取消或重启后核对当前尝试与观测证据，返回受限四类决策（accept / ignore / verify / reject）：
 * - 先核对身份、来源、角色、阶段、尝试 ID、运行代次 ownerEpoch、执行实例 instanceId 与进程代次 processEpoch；
 * - 严格区分进程代次 processEpoch、运行代次 ownerEpoch 与快照代次 generation；
 * - 拒绝已替换旧尝试及旧进程；不凭时间戳或空口自称确认状态或停止；
 * - 无证据或缺乏停止证明时只返回 verify（转 unknown 并保留写占用，不推进可信序号）。
 */
export function reconcile(claim: Claim, observation: Observation): Decision {
  if (!isValidClaimShape(claim)) {
    return rejectDecision('invalid-input');
  }

  const parsed = observationSchema.safeParse(observation);
  if (!parsed.success) {
    return rejectDecision('invalid-input');
  }
  const obs = parsed.data;

  // 1. 身份、来源、角色、阶段校验
  if (
    obs.ref.projectId !== claim.ref.projectId ||
    obs.ref.runId !== claim.ref.runId ||
    obs.ref.taskId !== claim.ref.taskId ||
    obs.source !== claim.backend ||
    obs.roleId !== claim.roleId ||
    obs.phase !== claim.phase
  ) {
    return rejectDecision('identity-mismatch');
  }

  // 2. 尝试归属校验
  if (obs.ref.attemptId !== claim.ref.attemptId) {
    return rejectDecision('attempt-mismatch');
  }

  // 3. 运行代次 ownerEpoch 校验（严禁与快照 generation 或进程 processEpoch 混用）
  if (obs.ownerEpoch !== claim.ownerEpoch) {
    return rejectDecision('epoch-mismatch');
  }

  // 4. 若提供执行实例，核对已绑定实例/进程代次与已退役旧进程
  if (obs.instance !== undefined) {
    if (
      claim.executionInstanceId !== undefined &&
      obs.instance.instanceId !== claim.executionInstanceId
    ) {
      return rejectDecision('instance-mismatch');
    }
    if (claim.processEpoch !== undefined && obs.instance.processEpoch !== claim.processEpoch) {
      return rejectDecision('process-epoch-mismatch');
    }
    if (matchesRetiredProcess(claim.retiredInstances, obs.instance)) {
      return rejectDecision('process-epoch-mismatch');
    }
  }

  // 5. 状态集与停止证明语义校验
  const isTerminal = TERMINAL_FRAME_STATES.has(obs.state);
  const isOccupying = ACTIVE_OCCUPYING_FRAME_STATES.has(obs.state);
  if (!isTerminal && !isOccupying) {
    return rejectDecision('invalid-frame-state');
  }
  if (obs.evidence === 'stop-proven' && obs.state !== 'cancelled') {
    return rejectDecision('invalid-frame-state');
  }

  if (obs.evidence !== 'unverified' && obs.seq <= 0) {
    return rejectDecision('invalid-input');
  }

  // 6. 已终结尝试保护：无证据不倒写，同终结态幂等忽略，异状态拒绝
  if (claim.attemptState !== undefined && TERMINAL_FRAME_STATES.has(claim.attemptState)) {
    if (obs.evidence === 'unverified') {
      return ignoreDecision('stale-sequence');
    }
    if (obs.state === claim.attemptState) {
      return ignoreDecision('duplicate-terminal');
    }
    return rejectDecision('attempt-already-settled');
  }

  // 7. 未终结尝试的证据等级与停止证明门禁
  if (obs.evidence === 'unverified') {
    return verifyDecision(obs.state === 'cancelled' ? 'stop-unproven' : 'evidence-missing');
  }

  if (obs.state === 'cancelled') {
    if (obs.evidence !== 'stop-proven' || obs.instance === undefined) {
      return verifyDecision('stop-unproven');
    }
  } else if (obs.instance === undefined) {
    // 缺少受确认执行实例时不能仅凭时间或自称状态推进/终结任务
    return verifyDecision('evidence-missing');
  }

  // 8. 已提供受确认实例时核验正整数序号与单调性
  if (obs.seq <= 0) {
    return rejectDecision('invalid-input');
  }

  const lastSeq = claim.lastSeq ?? 0;
  if (obs.seq < lastSeq) {
    return ignoreDecision('stale-sequence');
  }
  if (obs.seq === lastSeq) {
    if (claim.attemptState !== undefined && obs.state === claim.attemptState) {
      return ignoreDecision('duplicate-sequence');
    }
    return rejectDecision('conflicting-sequence');
  }

  // 9. 未知状态只转待核实，绝不推进可信序号、绝不释放写占用
  if (obs.state === 'unknown') {
    return verifyDecision('evidence-missing');
  }

  const boundInstance: ExecutionInstance = {
    instanceId: obs.instance.instanceId,
    processEpoch: obs.instance.processEpoch,
  };

  if (obs.evidence === 'stop-proven') {
    return makeDecision({
      kind: 'accept',
      reasonCode: 'cancelled-confirmed',
      nextState: 'cancelled',
      releaseLease: true,
      advanceSeq: true,
      boundInstance,
    });
  }

  return makeDecision({
    kind: 'accept',
    reasonCode: 'state-accepted',
    nextState: obs.state,
    releaseLease: isTerminal,
    advanceSeq: true,
    boundInstance,
  });
}
