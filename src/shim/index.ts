import { connect, type Socket } from 'node:net';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { TOOL_DESCRIPTIONS, TOOL_SCHEMAS, type ToolName } from './tools.js';

export async function runShim(node: string, socketPath: string): Promise<void> {
  const socket: Socket = await new Promise((resolve, reject) => {
    const connection = connect(socketPath);
    connection.once('connect', () => resolve(connection));
    connection.once('error', reject);
  });
  let id = 0, buffer = '';
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  socket.setEncoding('utf8');
  socket.on('data', chunk => {
    buffer += chunk;
    let split: number;
    while ((split = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, split); buffer = buffer.slice(split + 1);
      try {
        const response = JSON.parse(line) as { id: number; result?: unknown; error?: { message: string } };
        const waiter = pending.get(response.id); pending.delete(response.id);
        if (response.error) waiter?.reject(new Error(response.error.message)); else waiter?.resolve(response.result);
      } catch (error) { for (const waiter of pending.values()) waiter.reject(error as Error); pending.clear(); }
    }
  });
  const call = (method: string, args: Record<string, unknown> = {}) => new Promise<unknown>((resolve, reject) => {
    const requestId = ++id; pending.set(requestId, { resolve, reject });
    socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params: { node, args } })}\n`, error => { if (error) { pending.delete(requestId); reject(error); } });
  });
  socket.on('error', error => { for (const waiter of pending.values()) waiter.reject(error); pending.clear(); });
  const server = new McpServer({ name: 'baton-mcp-server', version: '0.1.0' });
  const tools = await call('_tools') as ToolName[];
  for (const tool of tools) {
    server.registerTool(tool, {
      description: TOOL_DESCRIPTIONS[tool], inputSchema: TOOL_SCHEMAS[tool],
      annotations: { readOnlyHint: ['list_agents', 'ticket_list', 'ticket_get', 'consensus_query'].includes(tool), destructiveHint: tool === 'interrupt_agent', openWorldHint: false },
    }, async args => {
      try { const result = await call(tool, args); return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }; }
      catch (error) { return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] }; }
    });
  }
  socket.on('close', () => { for (const waiter of pending.values()) waiter.reject(new Error('core-disconnected')); pending.clear(); void server.close(); });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stdin.on('end', () => { socket.end(); void server.close(); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const node = process.argv[process.argv.indexOf('--node') + 1];
  const socketPath = process.argv[process.argv.indexOf('--socket') + 1];
  if (!process.argv.includes('--node') || !process.argv.includes('--socket') || !node || !socketPath) {
    console.error('用法：baton mcp-shim --node <name> --socket <path>'); process.exitCode = 2;
  } else {
    try { await runShim(node, socketPath); }
    catch { console.error(`baton core socket not found: ${socketPath}`); process.exitCode = 2; }
  }
}
