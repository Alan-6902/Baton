import { mkdtemp, rename } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { EventLog } from '../../src/core/events.js';
import { BatonState } from '../../src/core/state.js';
import { Inbox } from '../../src/core/inbox.js';
import { Protocol } from '../../src/core/protocol.js';

const dirs: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) await rename(dir, join(homedir(), '.Trash', `baton-protocol-${Date.now()}-${dir.split('/').pop()}`));
});
async function setup(maxDepth = 2) {
  const dir = await mkdtemp(join(tmpdir(), 'baton-protocol-')); dirs.push(dir);
  const log = new EventLog(join(dir, 'events.jsonl'));
  const state = new BatonState(log);
  await state.createNode({ name: 'lead', preset: 'lead', runner: 'fake', depth: 0 });
  const inbox = new Inbox();
  const started: string[] = [], stopped: string[] = [];
  const protocol = new Protocol(state, inbox, { start(node) { started.push(node.name); }, async stop(node) { stopped.push(node); } }, { maxDepth });
  return { protocol, state, inbox, log, started, stopped };
}

test('delegate creates ticket+assignment and returns started name path', async () => {
  const { protocol, state, started } = await setup();
  const result = await protocol.delegate('lead', { prompt: '检查', name: 'reviewer' });
  expect(result.name).toBe('lead/reviewer');
  expect(started).toEqual(['lead/reviewer']);
  expect(state.tickets.get(result.ticket)?.assignments[0]?.id).toBe(result.assignment);
});
test('delegate rejects duplicate or reserved name', async () => {
  const { protocol, state } = await setup();
  await expect(protocol.delegate('lead', { prompt: 'x', name: 'lead' })).rejects.toMatchObject({ code: 'name-reserved' });
  await protocol.delegate('lead', { prompt: 'x', name: 'a' });
  await expect(protocol.delegate('lead', { prompt: 'x', name: 'a' })).rejects.toMatchObject({ code: 'name-taken' });
  expect(state.tickets.size).toBe(1);
});
test('delegate at maxDepth throws depth-exceeded', async () => {
  const { protocol } = await setup(0);
  await expect(protocol.delegate('lead', { prompt: 'x' })).rejects.toMatchObject({ code: 'depth-exceeded' });
});
test('sendMessage allows parent↔child only, rejects cross-branch', async () => {
  const { protocol, inbox } = await setup();
  await protocol.delegate('lead', { name: 'a', prompt: 'a' });
  await protocol.delegate('lead', { name: 'b', prompt: 'b' });
  await protocol.sendMessage('lead', 'lead/a', '你好');
  expect(inbox.claim('lead/a')[0]?.payload).toBe('你好');
  await protocol.sendMessage('lead/a', 'lead', '回应');
  expect(inbox.claim('lead')[0]?.payload).toBe('回应');
  await expect(protocol.sendMessage('lead/a', 'lead/b', 'x')).rejects.toMatchObject({ code: 'cross-branch' });
});
test('report delivers to direct parent inbox only', async () => {
  const { protocol, inbox } = await setup();
  await protocol.delegate('lead', { name: 'a', prompt: 'a' });
  await protocol.delegate('lead/a', { name: 'b', prompt: 'b' });
  await protocol.report('lead/a/b', { status: 'progress', summary: '处理中' });
  expect(inbox.claim('lead')).toEqual([]);
  expect(inbox.claim('lead/a')[0]?.kind).toBe('report');
});
test('waitAgent resolves false when inbox gets message, true on timeout', async () => {
  const { protocol, inbox } = await setup();
  vi.useFakeTimers();
  const wait = protocol.waitAgent('lead', 10000);
  inbox.push('lead', { kind: 'system', from: 'lead', payload: 'x' });
  expect(await wait).toEqual({ timedOut: false });
  expect(await protocol.waitAgent('lead', 10000)).toEqual({ timedOut: false });
  inbox.claim('lead');
  const timed = protocol.waitAgent('lead', 10000);
  await vi.advanceTimersByTimeAsync(10000);
  expect(await timed).toEqual({ timedOut: true });
});
test('interruptAgent rejects sibling and self with not-ancestor', async () => {
  const { protocol, stopped, state } = await setup();
  await protocol.delegate('lead', { name: 'a', prompt: 'a' });
  await protocol.delegate('lead', { name: 'b', prompt: 'b' });
  await expect(protocol.interruptAgent('lead/a', 'lead/b')).rejects.toMatchObject({ code: 'not-ancestor' });
  await expect(protocol.interruptAgent('lead/a', 'lead/a')).rejects.toMatchObject({ code: 'not-ancestor' });
  await protocol.interruptAgent('lead', 'lead/a');
  expect(stopped).toEqual(['lead/a']);
  expect(state.nodes.get('lead/a')?.state).toBe('failed');
});
test('answerAttention routes to originating node and logs attention/answered', async () => {
  const { protocol, inbox, log } = await setup();
  await protocol.delegate('lead', { name: 'a', prompt: 'a' });
  await protocol.delegate('lead/a', { name: 'b', prompt: 'b' });
  const result = await protocol.report('lead/a/b', { status: 'blocked', summary: '等待', attention: { question: '确认？' } });
  await protocol.answerAttention('lead', result.attentionId!, '是');
  expect(inbox.claim('lead/a/b')[0]).toMatchObject({ kind: 'attention-answer', payload: { answer: '是' } });
  expect((await Array.fromAsync(log.readAll())).at(-1)?.kind).toBe('attention/answered');
});
