import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalCoordinator, startRun } from '../../src/workbench/execution/coordinator.js';
import { LocalExecutor } from '../../src/workbench/execution/local.js';
import { compileRun } from '../../src/workbench/schedule/graph.js';
import { RunStore } from '../../src/workbench/schedule/run-store.js';
import { Scheduler } from '../../src/workbench/schedule/scheduler.js';
import { OrcaExecutor, type IsolatedOrca, type OrcaRequest } from '../../src/workbench/execution/orca.js';
import { parseReceipt } from '../../src/workbench/execution/orca-receipt.js';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    renameSync(root, join(homedir(), '.Trash', `${basename(root)}-${randomUUID()}`));
  }
});

function fixture() {
  const dir = realpathSync(mkdtempSync('/tmp/b12-'));
  roots.push(dir);
  const root = join(dir, 'selected', 'repo');
  const other = join(dir, 'other', 'repo');
  for (const path of [root, other]) mkdirSync(join(path, '.git'), { recursive: true });
  const plan = compileRun({
    id: 'handoff', version: '1.0.0', steps: [{
      id: 'entry', phase: 'dev', roleId: 'lead', dependsOn: [], requiresRootSafe: true,
      requiredPermissions: ['read', 'coordinate'], readScopes: ['.'], writeScopes: [],
    }],
  }, {
    id: 'team', version: '1.0.0', roles: [{
      roleId: 'lead', cli: 'claude', modelGroup: 'group', rootSafe: true, count: 1,
      permissions: ['read', 'coordinate'],
    }],
  }, { projectId: 'project', rootBindingId: 'workspace' }, 'orca', {
    runId: 'baton-run', workspaceRoots: { workspace: root },
  });
  const local = vi.spyOn(LocalExecutor.prototype, 'start').mockRejectedValue(new Error('unexpected-local'));
  return { root, other, plan, local, store: new RunStore(join(dir, 'state')) };
}

function simulation() {
  const base = fixture();
  const worktree = 'identity:wt2:local:fixture';
  const owner = {
    worktree, coordinator: 'term_coordinator', runId: 'run_team', taskId: 'task_unit',
    dispatchId: 'ctx_first', terminal: 'term_unit', processEpoch: 2,
  };
  const selected = { path: base.root, hostId: 'local', address: { environment: 'local', worktree } };
  const list = { truncated: false, worktrees: [{ ...selected, path: base.other }, selected] };
  const submit = vi.fn(async (request: OrcaRequest): Promise<unknown> => ({
    ...request, owner, state: 'ready', observedAt: 10, seq: 1,
  }));
  const lookup = vi.fn(async (request: OrcaRequest): Promise<unknown> => ({
    ...request, owner, state: 'succeeded', observedAt: 20, seq: 2,
  }));
  const session = { worktree, handle: owner.coordinator, submit, lookup, ownerOf: () => owner };
  const port: IsolatedOrca = {
    plan: base.plan, store: base.store, root: base.root, session,
    discover: () => list, current: () => session,
  };
  return { ...base, port, list, selected, session, submit, lookup, owner };
}

describe('oneOwner：到达与完成分离', () => {
  it.each(['succeeded', 'failed'])('启动回执自称 %s 不能代替监督结果', async state => {
    const { plan, port, owner, submit, lookup, local } = simulation();
    submit.mockImplementationOnce(async request => ({ ...request, owner, state, seq: 1, observedAt: 1 }));
    lookup.mockImplementationOnce(async request => ({ ...request, owner, state, seq: 2, observedAt: 2 }));
    const executor = new OrcaExecutor(port);
    const first = await startRun(plan, 'request', executor);
    expect(first.tasks.entry.currentAttemptState).toBe('unknown');
    const confirmed = await startRun(plan, 'request', executor);
    expect(confirmed.tasks.entry.state).toBe(state);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(local).not.toHaveBeenCalled();
  });

  it('发现异常不泄漏错误正文，身份变化不接纳在途结果', async () => {
    const { plan, port, list, owner, session, submit, local } = simulation();
    const executor = new OrcaExecutor(port);
    port.discover = () => { throw new Error('PRIVATE_MARK'); };
    await expect(startRun(plan, 'request', executor)).rejects.toThrow('orca-unverified');
    expect(submit).not.toHaveBeenCalled();
    port.discover = () => list;
    submit.mockImplementationOnce(async request => {
      session.handle = 'term_replaced';
      owner.coordinator = session.handle;
      return { ...request, owner, state: 'ready', seq: 1, observedAt: 1 };
    });
    expect((await startRun(plan, 'request', executor)).tasks.entry.currentAttemptState).toBe('unknown');
    expect(local).not.toHaveBeenCalled();
  });

  it('绑定后拒绝换代，状态从等人到成功；拒绝旧序号和错误引用', async () => {
    const { plan, port, owner, submit, lookup, local } = simulation();
    const executor = new OrcaExecutor(port);
    await startRun(plan, 'request', executor);
    const request = submit.mock.calls[0][0];
    const waiting = { ...request, owner, state: 'waiting-user', seq: 3, observedAt: 30 };
    lookup.mockResolvedValueOnce(waiting);
    expect((await startRun(plan, 'request', executor)).tasks.entry.currentAttemptState).toBe('waiting-user');
    expect((await startRun(plan, 'request', executor)).tasks.entry.currentAttemptState).toBe('waiting-user');
    await expect(executor.observe({ ...request.ref, projectId: 'other' })).rejects.toThrow('orca-unverified');
    owner.processEpoch++;
    expect((await executor.observe(request.ref)).evidence).toBe('unverified');
    owner.processEpoch--;
    lookup.mockResolvedValueOnce({ ...waiting, seq: 4, state: 'succeeded', observedAt: 40 });
    expect((await startRun(plan, 'request', executor)).tasks.entry.state).toBe('succeeded');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(local).not.toHaveBeenCalled();
  });
});

describe('oneOwner：隔离协调通道', () => {
  it.each(['无身份', '同名歧义', '错目录', '异机同名', '远端地址', '截断', '错会话', '错工作区'])('%s 不派发也不回落本机', async cause => {
    const { plan, port, selected, list, session, submit, local, store } = simulation();
    if (cause === '无身份') port.current = () => undefined;
    if (cause === '同名歧义') list.worktrees.push({ ...selected, address: { ...selected.address, worktree: 'identity:wt2:local:other' } });
    if (cause === '错目录') list.worktrees.pop();
    if (cause === '异机同名') selected.hostId = 'remote';
    if (cause === '远端地址') selected.address.environment = 'paired';
    if (cause === '截断') list.truncated = true;
    if (cause === '错会话') port.current = () => ({ ...session });
    if (cause === '错工作区') selected.address.worktree = 'identity:wt2:local:other';
    await expect(startRun(plan, 'request', new OrcaExecutor(port))).rejects.toThrow('orca-unverified');
    expect(await store.listRuns()).toHaveLength(0);
    expect(submit).not.toHaveBeenCalled();
    expect(local).not.toHaveBeenCalled();
  });

  it('默认未验证，不能用配置包、公开身份字段或自行复制的计划启用执行', async () => {
    const { plan, port, submit, local } = simulation();
    await expect(startRun(plan, 'request', new OrcaExecutor())).rejects.toThrow('orca-unverified');
    await expect(startRun(plan, 'request', { ...port, enabled: true } as unknown as OrcaExecutor))
      .rejects.toMatchObject({ code: 'backend-unavailable' });
    await expect(startRun(structuredClone(plan), 'request', new OrcaExecutor(port))).rejects.toThrow('orca-unverified');
    expect(submit).not.toHaveBeenCalled();
    expect(local).not.toHaveBeenCalled();
  });

  it('按唯一规范目录定位；先持久化认领，送达不是完成，重复点击只发一次', async () => {
    const { plan, port, submit, local, store, owner } = simulation();
    let recorded: string | undefined;
    submit.mockImplementationOnce(async request => {
      recorded = (await store.readRun(plan.runId))?.tasks.entry.currentAttemptId;
      return { ...request, owner, state: 'ready', observedAt: 10, seq: 1 };
    });
    const executor = new OrcaExecutor(port);
    const [a, b] = await Promise.all([startRun(plan, 'request', executor), startRun(plan, 'request', executor)]);
    expect(recorded).toBeTruthy();
    expect(recorded).toBe(a.tasks.entry.currentAttemptId);
    expect(b.tasks.entry.currentAttemptId).toBe(recorded);
    expect(a.tasks.entry.currentAttemptState).toBe('delivered');
    expect(a.tasks.entry.state).toBe('running');
    expect(a.backend).toBe('orca');
    const sent = submit.mock.calls[0][0];
    expect(Object.keys(sent).sort()).toEqual(['ownerEpoch', 'ref', 'requestId', 'workspaceKey']);
    expect(sent.requestId).toBe('request');
    expect(sent.ref.attemptId).toBe(recorded);
    const claim = (await new Scheduler(store).getCurrentClaim(plan.runId, 'entry'))!;
    await expect(executor.start({ ...claim, fresh: true })).rejects.toThrow('orca-unverified');
    await expect(startRun(plan, 'different', executor)).rejects.toThrow('request-conflict');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(local).not.toHaveBeenCalled();
  });

  it.each(['turn_start_unobserved', 'start_unknown', 'outcome_unknown', 'lost'])('%s 保留原尝试，冷恢复只核对原请求，迟到结果只结算一次', async state => {
    const { plan, port, submit, lookup, local, owner, store } = simulation();
    submit.mockImplementationOnce(async request => {
      if (state === 'lost') throw new Error('模拟丢失的回执正文');
      return { ...request, owner, state, observedAt: 10, seq: 1 };
    });
    const uncertain = await startRun(plan, 'request', new OrcaExecutor(port));
    expect(uncertain.tasks.entry.currentAttemptState).toBe('unknown');
    expect(uncertain.tasks.entry.state).toBe('running');
    const executor = new OrcaExecutor(port);
    const done = await startRun(plan, 'request', executor);
    expect(lookup).toHaveBeenCalledWith(submit.mock.calls[0][0]);
    expect(done.tasks.entry.currentAttemptId).toBe(uncertain.tasks.entry.currentAttemptId);
    expect(done.tasks.entry.state).toBe('succeeded');
    const duplicate = await startRun(plan, 'request', executor);
    expect(duplicate.generation).toBe(done.generation);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(local).not.toHaveBeenCalled();
    expect(JSON.stringify(await store.readRun(plan.runId))).not.toContain('回执正文');
  });

  it('只认受信协调会话绑定的原派发，终结前拒收错归属和夹带正文的回报', async () => {
    const { plan, port, owner, submit, lookup, store, local } = simulation();
    const executor = new OrcaExecutor(port);
    const first = await startRun(plan, 'request', executor);
    const request = submit.mock.calls[0][0];
    const ok = { ...request, owner, state: 'succeeded', seq: 2, observedAt: 20 };
    const claim = (await new Scheduler(store).getCurrentClaim(plan.runId, 'entry'))!;
    const bad = [
      ...Object.keys(owner).map(k => ({ ...ok, owner: { ...owner, [k]: k === 'processEpoch' ? 3 : `${owner[k as keyof typeof owner]}_other` } })),
      ...Object.keys(request.ref).map(k => ({ ...ok, ref: { ...request.ref, [k]: 'other' } })),
      { ...ok, ownerEpoch: 2 }, { ...ok, requestId: 'different' }, { ...ok, workspaceKey: 'other' },
      { ...ok, body: 'PRIVATE_MARK' }, { ...ok, owner: { ...owner, title: 'PRIVATE_MARK' } },
      { ...ok, next: 'PRIVATE_MARK' }, { ...ok, authorized: true }, { ...ok, seq: 0 },
    ];
    for (const row of bad) {
      expect(() => parseReceipt(row, claim)).toThrow('invalid-orca-receipt');
      lookup.mockResolvedValueOnce(row);
      expect((await executor.observe(request.ref)).evidence).toBe('unverified');
    }
    const unchanged = await new Scheduler(store).getRunView(plan.runId);
    expect(unchanged.generation).toBe(first.generation);
    expect(JSON.stringify(unchanged)).not.toContain('PRIVATE_MARK');
    expect((await executor.cancel(request.ref)).evidence).toBe('unverified');
    const scheduler = new Scheduler(store);
    const event = await executor.observe(request.ref);
    expect((await scheduler.reconcile(event)).decision.kind).toBe('accept');
    expect((await scheduler.reconcile(event)).decision.kind).toBe('ignore');
    expect(local).not.toHaveBeenCalled();
  });

  it('首次回执不能自认外部身份，身份丢失时不上报成功、不重发', async () => {
    const { plan, port, session, owner, submit, lookup, local } = simulation();
    submit.mockImplementationOnce(async request => ({
      ...request, owner: { ...owner, dispatchId: 'ctx_untrusted' }, state: 'ready', seq: 1, observedAt: 10,
    }));
    const executor = new OrcaExecutor(port);
    expect((await startRun(plan, 'request', executor)).tasks.entry.currentAttemptState).toBe('unknown');
    port.current = () => ({ ...session });
    await expect(startRun(plan, 'request', executor)).rejects.toThrow('orca-unverified');
    expect(lookup).not.toHaveBeenCalled();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(local).not.toHaveBeenCalled();
  });
});

describe('oneOwner', () => {
  it('未配置原生协调者时在入口拒绝，不把 Orca 计划传给本机协调器', async () => {
    const { plan, local } = fixture();
    const target = Object.create(LocalCoordinator.prototype) as LocalCoordinator;
    const delegated = vi.spyOn(target, 'startRun').mockRejectedValue(new Error('wrong-owner'));
    await expect(startRun(plan, 'request', target)).rejects.toMatchObject({ code: 'backend-unavailable' });
    expect(delegated).not.toHaveBeenCalled();
    expect(local).not.toHaveBeenCalled();
  });
});
