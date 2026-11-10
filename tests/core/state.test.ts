import { mkdtemp, rename } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { EventLog } from '../../src/core/events.js';
import { BatonState } from '../../src/core/state.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rename(dir, join(homedir(), '.Trash', `baton-state-${Date.now()}-${dir.split('/').pop()}`));
});
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'baton-state-'));
  dirs.push(dir);
  const log = new EventLog(join(dir, 'events.jsonl'));
  const state = new BatonState(log);
  await state.createNode({ name: 'lead', preset: 'lead', runner: 'fake', depth: 0 });
  return { log, state };
}
async function child(state: BatonState, name = 'lead/worker', parent = 'lead') {
  await state.createNode({ name, parent, preset: 'worker', runner: 'fake', depth: name.split('/').length - 1 });
  const ticket = await state.createTicket(parent, { prompt: '任务' });
  const assignment = await state.startAssignment(ticket.id, name);
  return { ticket, assignment };
}

test('recordReport with attention moves non-root node to waiting-upstream and root child to waiting-user', async () => {
  const { state } = await setup();
  await child(state);
  await child(state, 'lead/worker/checker', 'lead/worker');
  const pending = await state.recordReport('lead/worker/checker', { status: 'blocked', summary: '等待决定', attention: { question: '选哪个？' } });
  expect(state.nodes.get('lead/worker/checker')?.state).toBe('waiting-upstream');
  expect(state.nodes.get('lead/worker')?.state).toBe('waiting-upstream');
  expect(state.nodes.get('lead')?.state).toBe('idle');
  await state.recordReport('lead/worker', { status: 'blocked', summary: '转问', attention: { id: pending.attentionId, question: '选哪个？' } });
  expect(state.nodes.get('lead')?.state).toBe('waiting-user');
});

test('answerAttention returns node to running and logs attention/answered', async () => {
  const { state, log } = await setup();
  const { ticket } = await child(state);
  const result = await state.recordReport('lead/worker', { status: 'blocked', summary: '等待', attention: { question: '确认？' } });
  expect(state.ticketStage(ticket.id)).toBe('person/answer');
  const persisted = (await Array.fromAsync(log.readAll())).at(-1)?.payload.report as { attention: { id: string } };
  expect(persisted.attention.id).toBe(result.attentionId);
  await state.answerAttention(result.attentionId!, '同意');
  expect(state.nodes.get('lead/worker')?.state).toBe('running');
  expect(state.nodes.get('lead')?.state).toBe('running');
  expect(state.ticketStage(ticket.id)).toBe('working');
  expect((await Array.fromAsync(log.readAll())).at(-1)?.kind).toBe('attention/answered');
});

test('report with text "请问…" but no attention field keeps node running', async () => {
  const { state } = await setup();
  await child(state);
  await state.recordReport('lead/worker', { status: 'progress', summary: '请问怎么继续？' });
  expect(state.nodes.get('lead/worker')?.state).toBe('running');
  expect(state.nodes.get('lead')?.state).toBe('idle');
});

test('ticketStage follows spec §5.5 priority order', async () => {
  const { state } = await setup();
  const queued = await state.createTicket('lead', { prompt: '待派工' });
  expect(state.ticketStage(queued.id)).toBe('working/queued');
  const { ticket } = await child(state);
  expect(state.ticketStage(ticket.id)).toBe('working');
  await state.recordReport('lead/worker', { status: 'ready', summary: '完成' });
  expect(state.ticketStage(ticket.id)).toBe('person/review');
  await state.recordReport('lead/worker', { status: 'failed', summary: '失败' });
  expect(state.ticketStage(ticket.id)).toBe('person/failed');
  await state.recordReport('lead/worker', { status: 'waiting', summary: '等输入' });
  expect(state.ticketStage(ticket.id)).toBe('idle');
});

test('every mutation appends exactly one event with matching kind', async () => {
  const { state, log } = await setup();
  const { ticket, assignment } = await child(state);
  await state.setNodeState('lead/worker', 'idle');
  await state.recordReport('lead/worker', { status: 'ready', summary: '完成' });
  await state.endAssignment(assignment.id, 'completed');
  const rows = await Array.fromAsync(log.readAll());
  expect(rows.map(row => row.kind)).toEqual(['node/created', 'node/created', 'ticket/created', 'assignment/started', 'node/state', 'report', 'assignment/ended']);
  expect(ticket.assignments).toHaveLength(1);
  expect(ticket.assignments[0]?.reports[0]?.ticket).toBe(ticket.id);
});
