import { FRAME_SOURCES } from '../contracts.js';
import { parseObservation } from '../schedule/recovery.js';
import type { FrameReasonCode, Observation } from '../schedule/types.js';

export interface BoardState {
  readonly observations: readonly Observation[];
}

// 仅控制看板的显示时效，不更新调度序号、租约或任务结算。
export const BOARD_FRESHNESS_MS = 60_000;

// 只有受控来源已经映射到同一尝试和同一执行实例，才允许跨来源合并。
export function identityKey({ ref, roleId, phase, ownerEpoch, instance }: Observation): string | undefined {
  if (!instance) return undefined;
  return JSON.stringify([ref.projectId, ref.runId, ref.taskId, ref.attemptId, roleId, phase,
    ownerEpoch, instance.instanceId, instance.processEpoch]);
}

export function unknown(row: Observation, reasonCode?: FrameReasonCode): Observation {
  const { jumpRef, reasonCode: prior, ...rest } = row;
  return { ...rest, state: 'unknown', seq: 0, evidence: 'unverified', reasonCode: reasonCode ?? prior };
}

// 复用严格观测契约，先校验再投影：禁止将未知字段或校验错误带入快照。
export function boardObservation(input: Observation): Observation {
  const { configuredModelRef, actualModelRef, ...row } = parseObservation(input);
  if (!row.instance) return unknown(row, 'identity-mismatch');
  if (row.state === 'present') {
    const { jumpRef, ...presence } = row;
    return { ...presence, seq: 0, evidence: 'unverified' };
  }
  if (row.state === 'unknown' || row.evidence === 'unverified' || row.seq === 0
    || (row.evidence === 'stop-proven') !== (row.state === 'cancelled')) return unknown(row);
  return row;
}

function latest(group: Observation[], now: number): Observation {
  const candidates: Observation[] = [];
  for (const source of FRAME_SOURCES) {
    const stream = group.filter(item => item.source === source);
    const events = stream.filter(item => item.seq > 0).sort((a, b) => b.seq - a.seq || a.observedAt - b.observedAt);
    const first = events[0];
    if (first) {
      // 同源重复序号按首次观测计算时效，重放不会续期；冲突不猜哪个才是真的。
      const conflict = events.some(item => item.seq === first.seq &&
        (item.state !== first.state || item.jumpRef !== first.jumpRef));
      candidates.push(conflict ? unknown(first, 'identity-mismatch') : first);
    }
    for (const item of stream) if (item.seq === 0) candidates.push(item);
  }
  // 序号只在来源内可比。有效状态优先于进程存在，不能拿新心跳刷新旧状态。
  const ordered = candidates.map(item => now - item.observedAt >= BOARD_FRESHNESS_MS ? unknown(item, 'timeout') : item);
  const rank = (item: Observation) => item.seq > 0 ? 2 : item.state === 'present' ? 1 : 0;
  ordered.sort((a, b) => rank(b) - rank(a) || b.observedAt - a.observedAt);
  const best = ordered[0];
  if (best.seq === 0) return best;
  const peers = ordered.filter(item => item.seq > 0 && item.observedAt === best.observedAt);
  if (peers.some(item => item.state !== best.state)) return unknown(best, 'identity-mismatch');
  if (peers.some(item => item.jumpRef !== best.jumpRef)) {
    const { jumpRef, ...withoutJump } = best;
    return withoutJump;
  }
  return best;
}

export function mergeObservations(rows: readonly Observation[], now: number): BoardState {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('invalid-board-time');
  const groups = new Map<string | symbol, Observation[]>();
  for (const raw of rows) {
    let row: Observation;
    try {
      row = boardObservation(raw);
    } catch {
      continue;
    }
    if (row.observedAt > now) row = unknown({ ...row, observedAt: now }, 'timeout');
    const key = identityKey(row) ?? Symbol();
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return { observations: Array.from(groups.values(), group => latest(group, now)) };
}
