import { mkdtemp, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { EventLog } from '../../src/core/events.js';
import { BatonState } from '../../src/core/state.js';
import { Inbox } from '../../src/core/inbox.js';
import { Protocol } from '../../src/core/protocol.js';
import { CoreServer } from '../../src/core/socket-server.js';
import { ConsensusStore } from '../../src/consensus/store.js';
const dirs: string[] = [], closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); for (const dir of dirs.splice(0)) await rename(dir, join(homedir(), '.Trash', `baton-shim-${Date.now()}-${dir.split('/').pop()}`)); });
async function setup() {
  const dir = await mkdtemp('/tmp/bt-shim-'); dirs.push(dir);
  const state = new BatonState(new EventLog(join(dir, 'events.jsonl')));
  await state.createNode({ name: 'lead', runner: 'fake', preset: 'lead', depth: 0 });
  const protocol = new Protocol(state, new Inbox(), { start() {}, async stop() {} }, { maxDepth: 1 });
  const server = new CoreServer(protocol, await ConsensusStore.load(dir), join(dir, 'core.sock'));
  await server.listen(); closers.push(() => server.close());
  const client = new Client({ name: 'baton-test', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', 'src/shim/index.ts', '--node', 'lead', '--socket', join(dir, 'core.sock')], cwd: process.cwd(), stderr: 'pipe' });
  await client.connect(transport); closers.push(() => client.close());
  return { client, server };
}
test('shim forwards tool call to core and returns result', async () => {
  const { client } = await setup();
  const result = await client.callTool({ name: 'list_agents', arguments: {} });
  expect(result.isError).not.toBe(true);
  expect(JSON.parse((result.content as Array<{ text: string }>)[0]!.text)).toEqual([{ name: 'lead', status: 'inactive', description: 'lead' }]);
});
test('core rejects tool not allowed by node preset', async () => {
  const { server } = await setup();
  await expect(server.dispatch('lead', 'report', { status: 'progress', summary: 'x' })).rejects.toThrow('tool-not-allowed');
});
