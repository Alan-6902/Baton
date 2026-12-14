import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';
import { CoreServer } from '../../src/core/socket-server.js';
import { EventLog } from '../../src/core/events.js';
import { BatonState } from '../../src/core/state.js';
import { Inbox } from '../../src/core/inbox.js';
import { Protocol } from '../../src/core/protocol.js';
import { ConsensusStore } from '../../src/consensus/store.js';
import { createTestTempSandbox } from '../helpers/temp-sandbox.js';
const temp = createTestTempSandbox();
afterAll(() => temp.cleanupRoot());
async function server(path: string) {
  const state = new BatonState(new EventLog(join(path, 'events.jsonl')));
  await state.createNode({ name: 'lead', preset: 'lead', runner: 'fake', depth: 0 });
  return new CoreServer(new Protocol(state, new Inbox(), { start() {}, async stop() {} }, { maxDepth: 1 }), await ConsensusStore.load(path), join(path, 'core.sock'), { trashDir: await temp.ensureTrashDir() });
}
test('closing server aborts pending wait timers', async () => {
  const dir = await temp.makeDir('ab-'), core = await server(dir);
  await core.listen();
  vi.useFakeTimers();
  try {
    const waiting = core.dispatch('lead', 'wait_agent', { timeout_ms: 3600000 }).catch(error => error.message);
    expect(vi.getTimerCount()).toBe(1);
    await core.close();
    expect(vi.getTimerCount()).toBe(0);
    expect(await waiting).toBe('core-closed');
  } finally { vi.useRealTimers(); await core.close(); await temp.removeOwned(dir); }
});
test('stale socket is recoverable but active core is never replaced', async () => {
  const dir = await temp.makeDir('st-'), path = join(dir, 'core.sock');
  const child = spawn(process.execPath, ['-e', "const net=require('net');net.createServer().listen(process.argv[1],()=>process.stdout.write('ready'))", path], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise<void>(resolve => child.stdout.once('data', () => resolve()));
  const exit = new Promise(resolve => child.once('close', resolve)); child.kill('SIGKILL'); await exit;
  const core = await server(dir);
  try {
    await core.listen();
    const duplicate = await server(dir);
    await expect(duplicate.listen()).rejects.toThrow('core-already-running');
    expect(await core.dispatch('lead', 'list_agents', {})).toHaveLength(1);
  } finally { await core.close(); await temp.removeOwned(dir); }
});
