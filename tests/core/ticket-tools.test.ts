import { mkdtemp, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { EventLog } from '../../src/core/events.js';
import { BatonState } from '../../src/core/state.js';
import { Inbox } from '../../src/core/inbox.js';
import { Protocol } from '../../src/core/protocol.js';
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rename(dir, join(homedir(), '.Trash', `baton-ticket-${Date.now()}-${dir.split('/').pop()}`)); });
async function setup() {
  const dir = await mkdtemp('/tmp/bt-ticket-'); dirs.push(dir);
  const state = new BatonState(new EventLog(join(dir, 'events.jsonl')));
  await state.createNode({ name: 'lead', preset: 'lead', runner: 'fake', depth: 0 });
  const starts: string[] = [];
  const protocol = new Protocol(state, new Inbox(), { start(node) { starts.push(node.name); }, async stop() {}, continuable() { return false; } }, { maxDepth: 2 });
  const task = await protocol.delegate('lead', { name: 'a', prompt: '任务' });
  return { state, protocol, starts, task };
}
test('ticketList scoped to creator or owner', async () => {
  const { protocol, task } = await setup();
  await protocol.delegate('lead', { name: 'b', prompt: '别的任务' });
  expect(protocol.ticketList('lead/a').map(row => row.id)).toEqual([task.ticket]);
  expect(protocol.ticketList('lead')).toHaveLength(2);
});
test('ticketGet truncates summary and expands one assignment on request', async () => {
  const { protocol, task } = await setup();
  await protocol.report('lead/a', { status: 'ready', summary: 'x'.repeat(601) });
  const brief = protocol.ticketGet('lead', task.ticket);
  expect(brief.assignments[0]?.latestReport).toMatchObject({ summary: 'x'.repeat(600), chars: 601 });
  expect(protocol.ticketGet('lead', task.ticket, { assignment: task.assignment }).report?.summary).toBe('x'.repeat(601));
  await protocol.delegate('lead', { name: 'b', prompt: 'x' });
  expect(() => protocol.ticketGet('lead/b', task.ticket)).toThrow('not-authorized');
});
test('ticketRetry by non-creator throws not-creator', async () => {
  const { protocol, state, task } = await setup();
  await expect(protocol.ticketRetry('lead/a', task.ticket)).rejects.toThrow('not-creator');
  const next = await protocol.ticketRetry('lead', task.ticket);
  expect(next.assignment).not.toBe(task.assignment);
  expect(state.assignments.get(task.assignment)?.stopReason).toBe('aborted');
});
test('sendMessage to idle non-continuable child triggers implicit retry', async () => {
  const { protocol, state, starts, task } = await setup();
  await protocol.report('lead/a', { status: 'waiting', summary: '等新输入' });
  await protocol.onTurnEnded('lead/a', { stopReason: 'completed' });
  await protocol.sendMessage('lead', 'lead/a', '继续');
  expect(state.tickets.get(task.ticket)?.assignments).toHaveLength(2);
  expect(starts).toHaveLength(2);
});
