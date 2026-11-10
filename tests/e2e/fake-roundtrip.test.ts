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
  let rootTurns = 0, managerTurns = 0, checkerTurns = 0;
  let receivedAnswer = '';
  const runtime = await setup(new FakeRunner(req => {
    const message = req.prompt.split('\n').flatMap(line => { try { const value = JSON.parse(line); return value.kind === 'report' ? [value] : []; } catch { return []; } }).at(-1);
    if (req.node === 'lead') {
      rootTurns++;
      if (rootTurns === 1) return [{ call: 'delegate', args: { name: 'manager', runner: 'fake', prompt: '管理' } }];
      if (message?.payload.attention) return [{ call: 'ask_user', args: { question: message.payload.attention.question, options: ['是', '否'], attentionId: message.payload.attention.id } }];
      return [{ kind: 'text', data: '完成' }];
    }
    if (req.node === 'lead/manager') {
      managerTurns++;
      if (managerTurns === 1) return [{ call: 'delegate', args: { name: 'checker', runner: 'fake', prompt: '检查' } }, { call: 'report', args: { status: 'waiting', summary: '等待下级' } }];
      if (message?.payload.attention) return [{ call: 'report', args: { status: 'blocked', summary: '转问', attention: message.payload.attention } }];
      return [{ call: 'report', args: { status: 'ready', summary: '已完成' } }];
    }
    checkerTurns++;
    if (checkerTurns === 1) return [{ sleep: 50 }, { call: 'report', args: { status: 'blocked', summary: '需要确认', attention: { question: '继续吗？' } } }];
    receivedAnswer = req.prompt;
    return [{ call: 'report', args: { status: 'ready', summary: '已继续' } }];
  }));
  await runtime.submit('检查');
  await expect.poll(() => runtime.ask.pending?.question).toBe('继续吗？');
  runtime.ask.resolve('是');
  await expect.poll(() => checkerTurns).toBe(2);
  expect(receivedAnswer).toContain('attention-answer');
  expect(receivedAnswer).toContain('是');
});
