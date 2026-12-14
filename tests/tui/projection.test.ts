import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { EventLog } from '../../src/core/events.js';
import { BatonState } from '../../src/core/state.js';
import { project } from '../../src/tui/projection.js';
import { createTestTempSandbox } from '../helpers/temp-sandbox.js';
const temp = createTestTempSandbox();
afterAll(() => temp.cleanupRoot());
test('project puts person/* tickets first and omits attention block when empty', async () => {
  const dir = await temp.makeDir('proj-');
  try {
    const state = new BatonState(new EventLog(join(dir, 'events.jsonl')));
    await state.createNode({ name: 'lead', runner: 'fake', preset: 'lead', depth: 0 });
    expect(project(state).attention).toEqual([]);
    await state.createNode({ name: 'lead/a', parent: 'lead', runner: 'fake', preset: 'worker', depth: 1 });
    const ticket = await state.createTicket('lead', { prompt: '任务' });
    await state.startAssignment(ticket.id, 'lead/a');
    await state.recordReport('lead/a', { status: 'blocked', summary: '等回答', attention: { question: '确认？' } });
    expect(Object.keys(project(state).tickets)[0]).toBe('person/answer');
    expect(project(state).attention[0]?.question).toBe('确认？');
  } finally { await temp.removeOwned(dir); }
});
