import { mkdtemp, rename, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { createRuntime } from '../../src/cli.js';
import { FakeRunner } from '../../src/runners/fake.js';
import { writeMcpConfig } from '../../src/runners/mcp-config.js';
const dirs: string[] = [], close: Array<() => Promise<void>> = [];
afterEach(async () => { for (const fn of close.splice(0)) await fn(); for (const dir of dirs.splice(0)) await rename(dir, join(homedir(), '.Trash', `baton-final-${Date.now()}-${dir.split('/').pop()}`)); });
async function runtime(runner = new FakeRunner([{ kind: 'text', data: 'x' }])) {
  const dir = await mkdtemp('/tmp/bt-final-'); dirs.push(dir);
  const app = await createRuntime({ cwd: process.cwd(), stateDir: dir, presetsDir: 'examples/presets', consensusDir: 'examples/consensus', rootRunner: 'fake', maxDepth: 2, runners: [runner] });
  close.push(() => app.close()); return app;
}
test('late old assignment completion cannot alter retried assignment', async () => {
  const app = await runtime(new FakeRunner([{ sleep: 100 }, { call: 'report', args: { status: 'ready', summary: 'done' } }]));
  const task = await app.protocol.delegate('lead', { name: 'retry', runner: 'fake', prompt: 'x' });
  const next = await app.protocol.ticketRetry('lead', task.ticket);
  await app.protocol.onTurnEnded(task.name, { stopReason: 'error', diagnostic: 'old-turn' }, task.assignment);
  expect(app.state.assignments.get(next.assignment)?.state).toBe('running');
  expect(app.state.nodes.get(task.name)?.state).toBe('running');
});
test('closing fake runner blocked in wait exits promptly', async () => {
  const app = await runtime(new FakeRunner([{ call: 'wait_agent', args: { timeout_ms: 3600000 } }]));
  await app.submit('wait');
  await new Promise(resolve => setTimeout(resolve, 30));
  const result = await Promise.race([app.close().then(() => 'closed'), new Promise(resolve => setTimeout(() => resolve('hung'), 150))]);
  expect(result).toBe('closed');
});
test('active round can claim messages after non-consuming wait', async () => {
  const app = await runtime();
  app.protocol.inbox.push('lead', { from: 'lead/worker', kind: 'message', payload: '正文' });
  expect(await app.server.dispatch('lead', 'wait_agent', { timeout_ms: 10000 })).toEqual({ timedOut: false });
  const messages = await app.server.dispatch('lead', 'inbox_claim', {}) as Array<{ payload: string }>;
  expect(messages[0]?.payload).toBe('正文');
  expect(await app.server.dispatch('lead', 'inbox_claim', {})).toEqual([]);
});
test('long consensus values have an executable bounded read pointer', async () => {
  const app = await runtime();
  app.server.setHandler('consensus_query', async () => [{ key: 'long', value: 'x'.repeat(600) + 'Z', source: 'fixture' }]);
  const rows = await app.server.dispatch('lead', 'consensus_query', { key: 'long' }) as Array<{ value: string; value_spill: { id: string } }>;
  expect(rows[0]?.value).toHaveLength(600);
  const read = await app.server.dispatch('lead', 'read_more', { id: rows[0]!.value_spill.id, offset: 600 }) as { text: string };
  expect(read.text).toBe('Z');
});
test('late worker report wakes idle root with report body', async () => {
  const seen: string[] = [];
  const app = await runtime(new FakeRunner(req => {
    if (req.node === 'lead') { seen.push(req.prompt); return seen.length === 1 ? [{ call: 'delegate', args: { name: 'worker', runner: 'fake', prompt: 'x' } }] : [{ kind: 'text', data: '收到结果' }]; }
    return [{ sleep: 50 }, { call: 'report', args: { status: 'ready', summary: '异步结果' } }];
  }));
  await app.submit('执行');
  await expect.poll(() => seen.length).toBe(2);
  expect(seen[1]).toContain('异步结果');
});
test('concurrent identical delegates create only one ticket', async () => {
  const app = await runtime();
  const result = await Promise.allSettled([1, 2].map(() => app.protocol.delegate('lead', { name: 'same', runner: 'fake', prompt: 'x' })));
  expect(result.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(app.state.tickets.size).toBe(1);
});
test('invalid structured output is rejected before report persistence', async () => {
  const app = await runtime();
  const task = await app.protocol.delegate('lead', { name: 'schema', runner: 'fake', prompt: 'x', output_schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } } });
  await expect(app.protocol.report(task.name, { status: 'ready', summary: 'x', structured: { ok: 'wrong' } })).rejects.toThrow('structured-output-invalid');
  await expect(app.protocol.report(task.name, { status: 'ready', summary: 'x' })).rejects.toThrow('structured-output-invalid');
});
test('spill report can recover its final character', async () => {
  const app = await runtime();
  const task = await app.protocol.delegate('lead', { name: 'spill', runner: 'fake', prompt: 'x' });
  await app.protocol.report(task.name, { status: 'ready', summary: 'x'.repeat(600) + 'Z' });
  expect(app.protocol.ticketGet('lead', task.ticket, { assignment: task.assignment }).report?.summary).toBe('x'.repeat(600) + 'Z');
});
test('delegate cwd reaches actual SpawnRequest', async () => {
  const seen: string[] = [];
  const app = await runtime(new FakeRunner(req => { seen.push(req.cwd); return [{ call: 'report', args: { status: 'ready', summary: 'ok' } }]; }));
  await app.protocol.delegate('lead', { name: 'cwd', runner: 'fake', prompt: 'x', cwd: '/tmp' });
  await expect.poll(() => seen.length).toBe(1); expect(seen[0]).toBe('/tmp');
});
test('MCP configs for slash and hyphen names cannot collide', async () => {
  const dir = await mkdtemp('/tmp/bt-collision-'); dirs.push(dir);
  const a = await writeMcpConfig(dir, 'lead/a-b', '/tmp/core.sock', 'claude');
  const b = await writeMcpConfig(dir, 'lead/a/b', '/tmp/core.sock', 'claude');
  expect(a).not.toBe(b);
  expect(JSON.parse(await readFile(a, 'utf8')).mcpServers.baton.args).toContain('lead/a-b');
});
test('closing during config preparation never spawns a runner', async () => {
  let spawned = 0;
  const app = await runtime(new FakeRunner(() => { spawned++; return [{ kind: 'text', data: 'x' }]; }));
  await app.submit('x');
  await app.close();
  expect(spawned).toBe(0);
});
test('waiting-user cannot start a second root process', async () => {
  const app = await runtime(new FakeRunner([{ sleep: 100 }, { kind: 'text', data: 'x' }]));
  await app.submit('x');
  await app.state.setNodeState('lead', 'waiting-user');
  await expect(app.submit('second')).rejects.toThrow('root-busy');
});
test('message after waiting report never starts an overlapping assignment', async () => {
  const app = await runtime(new FakeRunner([{ call: 'report', args: { status: 'waiting', summary: '等待' } }, { sleep: 100 }]));
  const task = await app.protocol.delegate('lead', { name: 'delayed', runner: 'fake', prompt: 'x' });
  await expect.poll(() => app.state.nodes.get(task.name)?.state).toBe('idle');
  await app.protocol.sendMessage('lead', task.name, 'next');
  expect(app.state.tickets.get(task.ticket)?.assignments).toHaveLength(1);
});
test('ready then process error replaces success with failure report', async () => {
  const app = await runtime();
  const task = await app.protocol.delegate('lead', { name: 'killed', runner: 'fake', prompt: 'x' });
  await app.protocol.report(task.name, { status: 'ready', summary: '准备好' });
  await app.protocol.onTurnEnded(task.name, { stopReason: 'error', diagnostic: 'signal:SIGKILL' });
  expect(app.protocol.ticketList('lead')[0]?.stage).toBe('person/failed');
});
