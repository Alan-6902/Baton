import { spawn } from 'node:child_process';
import { mkdtemp, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { processHandle, spawnCli } from '../../src/runners/types.js';
import { EventLog } from '../../src/core/events.js';
import { BatonState } from '../../src/core/state.js';
import { Protocol } from '../../src/core/protocol.js';
import { Inbox } from '../../src/core/inbox.js';
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rename(dir, join(homedir(), '.Trash', `baton-life-${Date.now()}-${dir.split('/').pop()}`)); });
test('killed runner yields error stopReason without retry turn', async () => {
  const child = spawn('/bin/sleep', ['60'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const handle = processHandle(child, 'claude');
  await new Promise<void>(resolve => child.once('spawn', resolve));
  child.kill('SIGKILL');
  expect(await handle.result).toMatchObject({ stopReason: 'error', diagnostic: 'signal:SIGKILL' });
});
test('process runner closes stdin and fails on empty successful output', async () => {
  const handle = spawnCli(process.execPath, ['-e', "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"], { cwd: process.cwd(), prompt: '', systemAppend: '', mcpConfigPath: '', disallowExecution: false });
  const outcome = await Promise.race([handle.result, new Promise<'hung'>(resolve => setTimeout(() => resolve('hung'), 200))]);
  await handle.stop();
  expect(outcome).not.toBe('hung');
  expect(outcome).toMatchObject({ stopReason: 'error', diagnostic: 'empty-event-stream' });
});
test('runner result sessionId is persisted on node', async () => {
  const dir = await mkdtemp('/tmp/bt-life-'); dirs.push(dir);
  const state = new BatonState(new EventLog(join(dir, 'events.jsonl')));
  await state.createNode({ name: 'lead', runner: 'fake', preset: 'lead', depth: 0 });
  const protocol = new Protocol(state, new Inbox(), { start() {}, async stop() {} }, { maxDepth: 1 });
  await protocol.delegate('lead', { name: 'worker', prompt: 'x' });
  await protocol.report('lead/worker', { status: 'ready', summary: '完成' });
  await protocol.onTurnEnded('lead/worker', { stopReason: 'completed', sessionId: 'resumable' });
  expect(state.nodes.get('lead/worker')?.sessionId).toBe('resumable');
});
