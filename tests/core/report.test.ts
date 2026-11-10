import { mkdtemp, rename } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { EventLog } from '../../src/core/events.js';
import { BatonState } from '../../src/core/state.js';
import { Inbox } from '../../src/core/inbox.js';
import { Protocol } from '../../src/core/protocol.js';
import { parseReport } from '../../src/core/report-schema.js';
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rename(dir, join(homedir(), '.Trash', `baton-report-${Date.now()}-${dir.split('/').pop()}`)); });
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'baton-report-')); dirs.push(dir);
  const log = new EventLog(join(dir, 'events.jsonl')), state = new BatonState(log), inbox = new Inbox();
  await state.createNode({ name: 'lead', preset: 'lead', runner: 'fake', depth: 0 });
  const starts: string[] = [];
  const protocol = new Protocol(state, inbox, { start(node) { starts.push(node.name); }, async stop() {} }, { maxDepth: 1 });
  const delegated = await protocol.delegate('lead', { name: 'worker', prompt: '任务' });
  return { protocol, log, state, inbox, starts, delegated };
}
test('parseReport rejects unknown status and retains original summary for spill', () => {
  expect(() => parseReport({ status: 'unknown', summary: '' })).toThrow();
  expect(() => parseReport({ status: 'blocked', summary: 'x' })).toThrow();
  expect(parseReport({ status: 'progress', summary: 'x'.repeat(601) })).toMatchObject({ summary: 'x'.repeat(601), chars: 601, more: expect.stringContaining('read more') });
});
test('second report with attention while one pending is rejected', async () => {
  const { protocol, state, delegated } = await setup();
  const reports = await Promise.allSettled([1, 2].map(n => protocol.report('lead/worker', { status: 'blocked', summary: String(n), attention: { question: '确认？' } })));
  expect(reports.filter(row => row.status === 'fulfilled')).toHaveLength(1);
  const rejected = reports.find(row => row.status === 'rejected') as PromiseRejectedResult;
  expect(rejected.reason.code).toBe('attention-pending');
  await protocol.report('lead/worker', { status: 'progress', summary: '更新' });
  expect(state.tickets.get(delegated.ticket)?.assignments[0]?.reports.at(-1)?.summary).toBe('更新');
});
test('turn ended without report injects system message once then synthesizes failed', async () => {
  const { protocol, inbox, starts, state, delegated } = await setup();
  await protocol.onTurnEnded('lead/worker', { stopReason: 'completed', lastText: '第一次' });
  expect(starts).toHaveLength(2);
  expect(inbox.claim('lead/worker')[0]?.kind).toBe('system');
  await protocol.onTurnEnded('lead/worker', { stopReason: 'completed', lastText: '第二次' });
  expect(starts).toHaveLength(2);
  expect(state.assignments.get(delegated.assignment)?.reports.at(-1)).toMatchObject({ status: 'failed', summary: '第二次', diagnostic: 'no-report' });
});
test('turn ended with stopReason error synthesizes failed without retry', async () => {
  const { protocol, starts, state, delegated } = await setup();
  await protocol.onTurnEnded('lead/worker', { stopReason: 'error', diagnostic: 'signal:SIGKILL', lastText: '异常' });
  expect(starts).toHaveLength(1);
  expect(state.nodes.get('lead/worker')?.state).toBe('failed');
  expect(state.assignments.get(delegated.assignment)?.diagnostic).toBe('signal:SIGKILL');
});
test('assignment/ended event is logged after final report event', async () => {
  const { protocol, log } = await setup();
  await protocol.report('lead/worker', { status: 'ready', summary: '完成' });
  await protocol.onTurnEnded('lead/worker', { stopReason: 'completed', sessionId: 'session-1' });
  const kinds = (await Array.fromAsync(log.readAll())).map(row => row.kind);
  expect(kinds.indexOf('report')).toBeLessThan(kinds.indexOf('assignment/ended'));
});
