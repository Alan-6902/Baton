import type { BoardRow } from '../service.js';
import { mergeObservations, type BoardState } from './observe.js';
import { discover, type BoardSource } from './discovery.js';

export type { BoardRow };

export function boardRows(state: BoardState): BoardRow[] {
  return state.observations.map(item => {
    const { ref, source, roleId, phase, ownerEpoch, instance, observedAt, jumpRef, reasonCode } = item;
    return {
      ref: { projectId: ref.projectId, runId: ref.runId, taskId: ref.taskId, attemptId: ref.attemptId },
      source, roleId, phase, ownerEpoch, state: item.state, observedAt,
      ...(instance && { instance: { instanceId: instance.instanceId, processEpoch: instance.processEpoch } }),
      ...(jumpRef && { jumpRef }),
      ...(reasonCode && { reasonCode }),
    };
  });
}

export async function readBoard(sources: readonly BoardSource[]): Promise<BoardRow[]> {
  const rows = await discover(sources);
  return boardRows(mergeObservations(rows, Date.now()));
}
