import type { Ref } from '../contracts.js';
import type { CliCapabilities, ProcessPresence } from '../execution/local.js';
import { parseObservation } from '../schedule/recovery.js';
import type { ExecutionInstance, FrameReasonCode, Observation } from '../schedule/types.js';
import { boardObservation, identityKey, unknown as markUnknown } from './observe.js';

// 仅由服务端用已核实的本次绑定与适配能力组装；不接受窗口提交的来源。
export interface BoardSource {
  readonly binding: Pick<Observation, 'ref' | 'source' | 'roleId' | 'phase' | 'ownerEpoch' | 'jumpRef'> & {
    readonly instance: ExecutionInstance;
  };
  readonly capabilities: Pick<CliCapabilities, 'discover' | 'statusChannel' | 'waitingUser' | 'focusOrigin'>;
  readonly observe?: (ref: Ref) => Promise<Observation>;
  readonly inspectProcessPresence?: (ref: Ref) => Promise<ProcessPresence>;
}

const SOURCE_TIMEOUT_MS = 2_000;

function target(binding: BoardSource['binding']): Observation {
  const { ref, source, roleId, phase, ownerEpoch, instance } = binding;
  return parseObservation({ ref, source, roleId, phase, ownerEpoch, instance,
    state: 'unknown', seq: 0, evidence: 'unverified', observedAt: Date.now() });
}

function restrict(row: Observation, caps: BoardSource['capabilities'], jumpRef?: string): Observation {
  if (row.state === 'unknown') return row;
  if ((row.state === 'present' ? caps.discover : caps.statusChannel) !== true
    || (row.state === 'waiting-user' && caps.waitingUser !== true)) {
    return markUnknown(row, 'source-unavailable');
  }
  if (row.jumpRef && (caps.focusOrigin !== true || row.jumpRef !== jumpRef)) {
    const { jumpRef: ignored, ...withoutJump } = row;
    return withoutJump;
  }
  return row;
}

async function inspect(source: BoardSource): Promise<Observation | undefined> {
  let expected: Observation;
  try {
    expected = target(source.binding);
    if (!expected.instance) return undefined;
  } catch {
    // 身份本身不合法时没有可安全展示的行。
    return undefined;
  }
  const failed = (reasonCode: FrameReasonCode): Observation => ({ ...expected, reasonCode });
  const matches = (row: Observation) => row.source === expected.source && identityKey(row) === identityKey(expected);
  async function read(): Promise<Observation> {
    const { discover, statusChannel, waitingUser, focusOrigin } = source.capabilities;
    if (statusChannel === true && source.observe) {
      const jumpRef = source.binding.jumpRef;
      const event = boardObservation(await source.observe({ ...expected.ref }));
      if (!matches(event)) return failed('identity-mismatch');
      return restrict(event, { discover, statusChannel, waitingUser, focusOrigin }, jumpRef);
    }
    if (discover === true && source.inspectProcessPresence) {
      const presence = await source.inspectProcessPresence({ ...expected.ref });
      if (presence === 'compromised') return failed('identity-mismatch');
      if (presence === 'present') return { ...expected, state: 'present', observedAt: Date.now() };
    }
    return failed('source-unavailable');
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<Observation>(resolve => {
      timer = setTimeout(() => resolve(failed('timeout')), SOURCE_TIMEOUT_MS);
    });
    return await Promise.race([read(), deadline]);
  } catch {
    return failed('source-unavailable');
  } finally {
    clearTimeout(timer);
  }
}

export async function discover(sources: readonly BoardSource[] = []): Promise<Observation[]> {
  const batch = sources.slice();
  const rows = await Promise.all(batch.map(inspect));
  // 同一批次可能有慢来源。交付时再核原绑定和能力，只能收窄，不能给旧观测追加权限。
  const result: Observation[] = [];
  for (const [index, row] of rows.entries()) {
    if (!row) continue;
    const source = batch[index];
    try {
      const binding = source.binding;
      const active = target(binding);
      if (sources[index] !== source || active.source !== row.source || identityKey(active) !== identityKey(row)) {
        result.push(markUnknown(row, 'identity-mismatch'));
      } else {
        result.push(restrict(row, source.capabilities, binding.jumpRef));
      }
    } catch {
      result.push(markUnknown(row, 'source-unavailable'));
    }
  }
  return result;
}
