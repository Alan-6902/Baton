import { createHmac, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { connect } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { IPC_VERSION } from '../../src/workbench/ipc.js';
import { serveWorkbench } from '../../src/workbench/service.js';
import { adapterFor, capabilitiesFor } from '../../src/workbench/execution/capabilities.js';
import { CLI_IDS, type Observation } from '../../src/workbench/schedule/types.js';
import { discover, type BoardSource } from '../../src/workbench/board/discovery.js';
import { mergeObservations } from '../../src/workbench/board/observe.js';
import { boardRows, readBoard, type BoardRow } from '../../src/workbench/board/view.js';
import { createTestTempSandbox } from '../helpers/temp-sandbox.js';

const temp = createTestTempSandbox();
afterAll(() => temp.cleanupRoot());

const ref = { projectId: 'project', runId: 'run', taskId: 'task', attemptId: 'attempt' };
const instance = { instanceId: 'agent', processEpoch: 11 };
const now = Date.now();
const row = {
  ref, source: 'local', roleId: 'dev', phase: 'build', ownerEpoch: 7, instance,
  state: 'waiting-user', observedAt: now, jumpRef: 'jump',
} as const;

// 订阅后追加健康请求作为边界：没有快照时也能确定性失败，不靠等待超时。
async function windowSnapshot(readBoard: () => Promise<readonly BoardRow[]>, runId?: string) {
  const home = await temp.makeDir('bd-');
  const service = await serveWorkbench(home, {}, { readBoard });
  const socket = connect(service.socketPath);
  try {
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
    async function read() {
      const line = await lines.next();
      if (line.done) throw new Error('窗口连接提前关闭');
      return JSON.parse(line.value);
    }
    const send = (message: object) => socket.write(`${JSON.stringify({ version: IPC_VERSION, ...message })}\n`);
    const { challenge } = await read();
    const key = await fs.readFile(join(home, 'workbench.key'));
    const proof = createHmac('sha256', key).update(`baton:${IPC_VERSION}:${challenge}`).digest('hex');
    send({ action: 'hello', proof });
    expect(await read()).toEqual({ version: IPC_VERSION, ok: true });
    const requestId = randomUUID();
    send({ action: 'subscribe', params: { runId }, requestId });
    send({ action: 'health', params: {}, requestId: randomUUID() });
    const ack = await read();
    if (ack.ok === false) return ack;
    expect(ack).toEqual({ version: IPC_VERSION, ok: true, requestId });
    return await read();
  } finally {
    socket.destroy();
    await service.close();
    const files = await fs.readdir(home);
    await temp.removeOwned(home);
    expect(files).toEqual(['workbench.key']);
  }
}

const event: Observation = { ...row, seq: 4, evidence: 'verified' };
const binding = { ref, source: row.source, roleId: row.roleId, phase: row.phase, ownerEpoch: row.ownerEpoch, instance };
const capabilities = { discover: true, statusChannel: true, waitingUser: true, focusOrigin: true };
const local: BoardSource = { binding: { ...binding, jumpRef: row.jumpRef }, capabilities, observe: async () => event };

function project(...events: Observation[]) {
  return boardRows(mergeObservations(events, now));
}

it('慢来源返回前另一来源已更换实例，整批发布时不再暴露旧状态', async () => {
  const active = { ...binding };
  const slow: BoardSource = { ...local, observe: async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
    active.instance = { ...instance, processEpoch: 15 };
    return event;
  } };
  const [old, valid] = await discover([{ ...local, binding: active }, slow]);
  expect(old.state).toBe('unknown');
  expect(old.jumpRef).toBeUndefined();
  expect(valid).toEqual(event);
});

it('只传本次受控绑定授权的定位引用，来源不能借合法 ID 字段传标题或改指其他会话', async () => {
  const marker = `PRIVATE_${randomUUID()}`;
  const unbound = { ...local, binding };
  const other = { ...local, observe: async () => ({ ...event, jumpRef: marker }) };
  const current = { ...binding, jumpRef: row.jumpRef as string };
  const changed = { ...local, binding: current, observe: async () => {
    current.jumpRef = 'replacement';
    return event;
  } };
  const observed = await discover([unbound, other, changed]);
  expect(observed.map(o => o.state)).toEqual(['waiting-user', 'waiting-user', 'waiting-user']);
  expect(observed.map(o => o.jumpRef !== undefined)).toEqual([false, false, false]);
  expect(JSON.stringify(observed)).not.toContain(marker);
});

async function noTranscript() {
  const marker = `PRIVATE_${randomUUID()}`;
  const leaks = [
    { subject: marker }, { reports: [{ body: marker }] }, { stderr: marker },
    { diagnostics: { inner: { text: marker } } }, { ref: { ...ref, title: marker } },
    { instance: { ...instance, message: marker } }, { reasonCode: marker },
  ];
  let opened = 0;
  const unsafe = { ...local, capabilities: { ...capabilities, statusChannel: false },
    observe: async () => { opened++; throw new Error(marker); } };
  const broken = { ...local, observe: async () => { throw new Error(marker); } };
  const tainted = leaks.map(extra => ({ ...event, ...extra }) as Observation);
  const lazy = { ...event, get subject() { opened++; return marker; }, get argv() { opened++; return [marker]; } };
  tainted.push(lazy);
  const inputs = tainted.map(item => ({ ...local, observe: async () => item }));
  const stderr = vi.spyOn(process.stderr, 'write');
  try {
    const observations = await discover([unsafe, broken, ...inputs]);
    expect(opened).toBe(0);
    expect(observations.length).toBeGreaterThan(0);
    expect(observations.every(o => o.state === 'unknown' && !o.jumpRef)).toBe(true);
    const state = mergeObservations([...tainted, ...observations, event], now);
    const rows = boardRows(state);
    expect(rows).toEqual([row]);
    const wire = await windowSnapshot(() => readBoard([unsafe, broken, ...inputs, local]));
    expect(wire).toEqual({ version: IPC_VERSION, event: 'board', rows: [row] });
    expect(opened).toBe(0);
    expect(JSON.stringify([observations, state, rows, wire, stderr.mock.calls])).not.toContain(marker);
  } finally {
    stderr.mockRestore();
  }
}

describe('读取过程中仍按当前身份与权限判断', () => {
  it('已被撤销的状态通道不能发布延迟返回的待答', async () => {
    const current = { ...capabilities };
    const [result] = await discover([{ ...local, capabilities: current, observe: async () => {
      current.statusChannel = false;
      return event;
    } }]);
    expect(result.state).toBe('unknown');
    expect(result.jumpRef).toBeUndefined();
  });

  it('等待期间撤回定位能力，保留可信状态而不返回跳转', async () => {
    const current = { ...capabilities };
    const [result] = await discover([{ ...local, capabilities: current, observe: async () => {
      current.focusOrigin = false;
      return event;
    } }]);
    expect(result.state).toBe('waiting-user');
    expect(result.jumpRef).toBeUndefined();
  });

  it('读取中替换实例或撤回进程发现能力后不能显示原进程存在', async () => {
    const current = { ...capabilities, statusChannel: false };
    const currentBinding = { ...binding };
    const [replaced, revoked] = await discover([
      { binding: currentBinding, capabilities: { ...current }, inspectProcessPresence: async () => {
        currentBinding.instance = { ...instance, processEpoch: 12 };
        return 'present';
      } },
      { binding, capabilities: current, inspectProcessPresence: async () => {
        current.discover = false;
        return 'present';
      } },
    ]);
    expect(replaced.state).toBe('unknown');
    expect(revoked.state).toBe('unknown');
  });

  it('多来源同一时间状态不一致不认领，同一状态定位不唯一不跳转', () => {
    const conflict = { ...event, source: 'orca' as const, state: 'running' as const };
    expect(project(event, conflict)[0]).toMatchObject({ state: 'unknown' });
    const ambiguous = { ...event, source: 'orca' as const, jumpRef: 'other' };
    const [visible] = project(event, ambiguous);
    expect(visible.state).toBe('waiting-user');
    expect(visible.jumpRef).toBeUndefined();
  });

  it('没有实例的执行结果和未知或仅存活时的跳转不能穿过最后一道窗口边界', async () => {
    for (const invalid of [{ ...row, instance: undefined }, { ...row, state: 'unknown' },
      { ...row, state: 'present' }] satisfies BoardRow[]) {
      expect(await windowSnapshot(async () => [invalid])).toEqual({ version: IPC_VERSION, ok: false, error: 'rejected' });
    }
  });
});

it('noTranscript：标题、正文、stderr 和嵌套诊断不进入窗口、快照及错误输出', noTranscript);

it('拒收抛错或被污染的看板读取器结果，不序列化原对象或异常', async () => {
  const marker = `PRIVATE_${randomUUID()}`;
  const dirty = { ...row, ref: { ...ref, subject: marker } };
  for (const reader of [async () => [dirty], async () => { throw new Error(marker); }]) {
    const reply = await windowSnapshot(reader);
    expect(reply).toEqual({ version: IPC_VERSION, ok: false, error: 'rejected' });
  }
});

describe('只读取已登记、可隔离的结构化来源', () => {
  it('没有授权源不会自动扫描；受控状态保留可信身份，不回传模型信息', async () => {
    expect(await discover()).toEqual([]);
    const reader = { ...local, observe: async () => ({ ...event, actualModelRef: 'model', configuredModelRef: 'cfg' }) };
    const observed = await discover([reader]);
    expect(observed).toEqual([event]);
    expect(project(...observed)).toEqual([row]);
  });

  it.each(CLI_IDS)('%s 仅有版本识别和存活证明时，不读会话，不能宣称正在执行或可跳转', async cli => {
    let accessed = false;
    const [found] = await discover([{
      binding: { ...binding, source: 'verified-external' },
      capabilities: capabilitiesFor(cli, adapterFor(cli).version),
      inspectProcessPresence: async () => 'present',
      observe: async () => { accessed = true; return event; },
    }]);
    expect(accessed).toBe(false);
    expect(found).toMatchObject({ source: 'verified-external', state: 'present', seq: 0, evidence: 'unverified' });
    const [visible] = boardRows(mergeObservations([found], Date.now()));
    expect(visible?.state).toBe('present');
    expect(visible.jumpRef).toBeUndefined();
  });

  it('不触碰不安全来源的读取方法或额外字段；能力不足不虚构等待和跳转', async () => {
    let read = false;
    const forbidden = { ...local, capabilities: { ...capabilities, discover: false, statusChannel: false },
      get observe() { read = true; throw new Error('no-transcript'); },
      get inspectProcessPresence() { read = true; throw new Error('no-presence'); },
    };
    const disabled = { ...local, capabilities: { ...capabilities, waitingUser: false } };
    const [unknown, unsupported, valid] = await discover([forbidden as BoardSource, disabled, {
      ...local, capabilities: { ...capabilities, focusOrigin: false },
      observe: async () => ({ ...event, state: 'waiting-upstream' }),
    }]);
    expect(read).toBe(false);
    expect([unknown?.state, unsupported?.state, valid?.state]).toEqual(['unknown', 'unknown', 'waiting-upstream']);
    expect([unknown, unsupported, valid].every(o => !o.jumpRef)).toBe(true);
  });

  it('不把来源自报的其他尝试、项目、角色、阶段、代次或实例认作当前绑定', async () => {
    const mismatches: Partial<Observation>[] = [
      { source: 'orca' }, { ref: { ...ref, attemptId: 'old' } }, { ref: { ...ref, projectId: 'wrong' } },
      { roleId: 'wrong' }, { phase: 'other' }, { ownerEpoch: 9 }, { instance: { ...instance, processEpoch: 9 } },
      { instance: { ...instance, instanceId: 'same-name' } }, { instance: undefined },
    ];
    for (const delta of mismatches) {
      const [result] = await discover([{ ...local, observe: async () => ({ ...event, ...delta }) }]);
      expect(result).toMatchObject({ ...binding, state: 'unknown', reasonCode: 'identity-mismatch' });
      expect(result.jumpRef).toBeUndefined();
    }
  });

  it('单个来源超时不会拖垮其他来源，也不回退到日志', async () => {
    vi.useFakeTimers();
    try {
      const hung: BoardSource = { ...local, observe: () => new Promise(() => {}) };
      const pending = discover([hung, local]);
      await vi.advanceTimersByTimeAsync(10_000);
      const [unknown, valid] = await pending;
      expect(unknown).toMatchObject({ state: 'unknown', reasonCode: 'timeout' });
      expect(valid).toEqual(event);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('按完整身份与时间合并状态', () => {
  it('三来源同一实例合并，来源间序号不可比，较新的进程存在不能盖过有效事件', async () => {
    const orca: BoardSource = { ...local, binding: { ...binding, source: 'orca' },
      observe: async () => ({ ...event, state: 'running', source: 'orca', seq: 80, observedAt: now - 100 }) };
    const processOnly: BoardSource = { binding: { ...binding, source: 'verified-external' },
      capabilities: { ...capabilities, statusChannel: false }, inspectProcessPresence: async () => 'present' };
    const all = await discover([local, orca, processOnly]);
    expect(all).toHaveLength(3);
    for (const rows of [all, all.slice().reverse()]) {
      expect(boardRows(mergeObservations(rows, Date.now()))).toEqual([row]);
    }
  });

  it('同名但不同项目、运行、任务、尝试、代次、实例或职责永不合并', () => {
    for (const change of [
      { ref: { ...ref, projectId: 'project2' } }, { ref: { ...ref, runId: 'run2' } },
      { ref: { ...ref, taskId: 'other' } }, { ref: { ...ref, attemptId: 'other' } },
      { ownerEpoch: 8 }, { instance: { ...instance, processEpoch: 12 } },
      { instance: { ...instance, instanceId: 'other' } }, { roleId: 'review' }, { phase: 'review' },
    ]) {
      expect(project(event, { ...event, ...change })).toHaveLength(2);
    }
  });

  it('没有可靠实例证据的观测不相互认领，不展示成功或跳转', () => {
    const weak = { ...event, instance: undefined, state: 'succeeded' as const };
    const rows = project(weak, { ...weak, source: 'orca' });
    expect(rows).toHaveLength(2);
    expect(rows.every(r => r.state === 'unknown' && !r.jumpRef)).toBe(true);
  });

  it.each(['waiting-user', 'waiting-upstream', 'running', 'succeeded', 'failed', 'delivered', 'unknown'] as const)(
    '单独保留 %s，送达与等待不推断为完成', state => {
      const [visible] = project({ ...event, state });
      expect(visible?.state).toBe(state);
      if (state === 'unknown') expect(visible.jumpRef).toBeUndefined();
    });

  it('同源乱序按序号去重，延迟的低序号即使时间更新也不能倒写', () => {
    const old: Observation = { ...event, state: 'running', seq: 3 };
    const next = { ...event, observedAt: now - 20 };
    expect(project(old, next, old)).toEqual([{ ...row, observedAt: now - 20 }]);
    expect(project(next, old)).toEqual(project(old, next));
  });

  it('同一序号冲突、未核验完成及没有停止证明的取消均保守显示未知', () => {
    for (const inputs of [
      [event, { ...event, state: 'failed' }], [{ ...event, evidence: 'unverified', state: 'succeeded' }],
      [{ ...event, state: 'cancelled' }], [{ ...event, state: 'running', seq: 0 }],
    ] satisfies Observation[][]) {
      const [visible] = project(...inputs);
      expect(visible?.state).toBe('unknown');
      expect(visible.jumpRef).toBeUndefined();
    }
    expect(project({ ...event, state: 'cancelled', evidence: 'stop-proven' })[0].state).toBe('cancelled');
  });

  it('超时与未来时间不显示活跃、待答或跳转，重复上报不延长有效期', () => {
    const expired = { ...event, observedAt: now - 120_000 };
    for (const inputs of [[expired], [expired, event], [{ ...event, observedAt: now + 1 }]]) {
      const [visible] = project(...inputs);
      expect(visible?.state).toBe('unknown');
      expect(visible.jumpRef).toBeUndefined();
    }
  });
});

describe('noTranscript · 窗口只消费授权状态', () => {
  it('鉴权后只传订阅运行的看板快照，不把其他运行传给窗口', async () => {
    const other = { ...row, ref: { ...ref, runId: 'other' } };
    const response = await windowSnapshot(async () => [row, other], 'run');
    expect(response).toEqual({ version: IPC_VERSION, event: 'board', rows: [row] });
  });
});
