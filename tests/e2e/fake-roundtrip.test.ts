import { mkdtemp, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { createRuntime } from '../../src/cli.js';
import { FakeRunner } from '../../src/runners/fake.js';
const closers: Array<() => Promise<void>> = [], dirs: string[] = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); for (const dir of dirs.splice(0)) await rename(dir, join(homedir(), '.Trash', `baton-e2e-${Date.now()}-${dir.split('/').pop()}`)); });
async function setup(runner: FakeRunner) {
  const dir = await mkdtemp('/tmp/bt-e2e-'); dirs.push(dir);
  const runtime = await createRuntime({ cwd: process.cwd(), stateDir: dir, presetsDir: 'examples/presets', consensusDir: 'examples/consensus', rootRunner: 'fake', runners: [runner], maxDepth: 2 });
  closers.push(() => runtime.close());
  return runtime;
}
test('e2e with FakeRunner: user → lead delegate → worker report ready → lead ask_user → answer', async () => {
  let leadTurns = 0;
  const runtime = await setup(new FakeRunner(req => req.node === 'lead' ? ++leadTurns === 1
    ? [{ call: 'delegate', args: { name: 'worker', runner: 'fake', prompt: '查询发薪日' } }, { call: 'wait_agent', args: { timeout_ms: 10000 } }, { call: 'ask_user', args: { question: '验收结果？', options: ['通过', '重做'] } }]
    : [{ kind: 'text', data: '完成' }]
    : [{ call: 'consensus_query', args: { key: 'payday' } }, { call: 'report', args: { status: 'ready', summary: '每月 10 日' } }]));
  await runtime.submit('查询发薪日');
  await expect.poll(() => runtime.ask.pending?.question).toBe('验收结果？');
  runtime.ask.resolve('通过');
  await expect.poll(() => runtime.registry.runningCount).toBe(0);
  const rows = await Array.fromAsync(runtime.log.readAll());
  expect(rows.map(row => row.kind)).toContain('report');
  expect(rows.map(row => row.kind)).toContain('attention/asked');
  expect(rows.map(row => row.kind)).toContain('attention/answered');
  expect(runtime.protocol.ticketList('lead')[0]?.stage).toBe('person/review');
});
test('non-root ask_user throws root-only', async () => {
  const runtime = await setup(new FakeRunner([{ kind: 'text', data: 'idle' }]));
  await expect(runtime.protocol.askUser('lead/unknown', '不能直接问')).rejects.toThrow('root-only');
});
test('three-level attention bubbles to root ask_user and answer reaches grandchild', async () => {
  const runtime = await setup(new FakeRunner(req => [{ call: 'report', args: { status: 'blocked', summary: '需要确认', attention: { question: '继续吗？' } } }]));
  const parent = await runtime.protocol.delegate('lead', { name: 'manager', runner: 'fake', prompt: '管理' });
  await expect.poll(() => runtime.registry.runningCount).toBe(0);
  const child = await runtime.protocol.delegate(parent.name, { name: 'checker', runner: 'fake', prompt: '检查' });
  await expect.poll(() => runtime.state.attentions.size).toBe(2);
  const attention = [...runtime.state.attentions.values()].find(a => a.origin === child.name)!;
  const waiting = runtime.protocol.askUser('lead', attention.question, ['是', '否'], attention.id);
  await expect.poll(() => runtime.ask.pending?.question).toBe('继续吗？');
  runtime.ask.resolve('是');
  expect(await waiting).toEqual({ answer: '是' });
  expect(runtime.state.attentions.get(attention.id)?.answered).toBe(true);
  // 答案在启动下一轮之前写入日志，目标是原始孙节点而非中间节点。
  const events = await Array.fromAsync(runtime.log.readAll());
  expect(events.some(row => row.node === child.name && row.kind === 'attention/answered')).toBe(true);
});
