import { chmod, mkdir, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer, type Server, type Socket } from 'node:net';
import { z } from 'zod';
import { ConsensusStore } from '../consensus/store.js';
import { DEFAULT_TOOLS, TOOL_NAMES, TOOL_SCHEMAS, type ToolName } from '../shim/tools.js';
import type { Protocol } from './protocol.js';

export class CoreServer {
  private server: Server;
  private sockets = new Set<Socket>();
  private nodeTools = new Map<string, ToolName[]>();
  private extras = new Map<ToolName, (node: string, args: Record<string, unknown>) => Promise<unknown>>();
  constructor(readonly protocol: Protocol, readonly consensus: ConsensusStore, readonly socketPath: string) {
    this.server = createServer(socket => {
      this.sockets.add(socket);
      let buffered = '';
      socket.setEncoding('utf8');
      socket.on('data', chunk => {
        buffered += chunk;
        let split: number;
        while ((split = buffered.indexOf('\n')) !== -1) {
          const line = buffered.slice(0, split); buffered = buffered.slice(split + 1);
          void this.respond(socket, line);
        }
      });
      socket.on('error', () => {});
      socket.on('close', () => this.sockets.delete(socket));
    });
  }
  setTools(node: string, tools: ToolName[]): void { this.nodeTools.set(node, tools); }
  setHandler(name: ToolName, handler: (node: string, args: Record<string, unknown>) => Promise<unknown>): void { this.extras.set(name, handler); }
  private tools(node: string): ToolName[] {
    this.protocol.state.node(node);
    return this.nodeTools.get(node) ?? (node === 'lead' ? DEFAULT_TOOLS.lead : DEFAULT_TOOLS.worker);
  }
  async dispatch(node: string, method: string, raw: Record<string, unknown>): Promise<unknown> {
    if (method === '_tools') return this.tools(node);
    if (!TOOL_NAMES.includes(method as ToolName) || !this.tools(node).includes(method as ToolName)) throw new Error('tool-not-allowed');
    const name = method as ToolName;
    const args = z.object(TOOL_SCHEMAS[name]).strict().parse(raw);
    const extra = this.extras.get(name); if (extra) return extra(node, args);
    switch (name) {
      case 'delegate': return this.protocol.delegate(node, args as unknown as Parameters<Protocol['delegate']>[1]);
      case 'report': return this.protocol.report(node, args as unknown as Parameters<Protocol['report']>[1]);
      case 'send_message': return this.protocol.sendMessage(node, args.agent as string, args.message as string);
      case 'wait_agent': return this.protocol.waitAgent(node, args.timeout_ms as number);
      case 'list_agents': return this.protocol.listAgents(node);
      case 'interrupt_agent': return this.protocol.interruptAgent(node, args.agent as string);
      case 'answer_attention': return this.protocol.answerAttention(node, args.attentionId as string, args.answer as string);
      case 'consensus_query': return this.consensus.query(args as { key?: string; topic?: string });
      default: throw new Error(`tool-not-ready:${name}`);
    }
  }
  private async respond(socket: Socket, line: string): Promise<void> {
    let id: unknown = null;
    try {
      const request = JSON.parse(line) as { id: unknown; jsonrpc: string; method: string; params: { node: string; args: Record<string, unknown> } };
      id = request.id;
      if (request.jsonrpc !== '2.0' || typeof request.params?.node !== 'string') throw new Error('invalid-request');
      const result = await this.dispatch(request.params.node, request.method, request.params.args ?? {});
      if (!socket.destroyed) socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
    } catch (error) {
      if (!socket.destroyed) socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } })}\n`);
    }
  }
  async listen(): Promise<void> {
    await mkdir(dirname(this.socketPath), { recursive: true });
    await new Promise<void>((resolve, reject) => {
      const fail = (error: Error) => { this.server.off('listening', ready); reject(error); };
      const ready = () => { this.server.off('error', fail); resolve(); };
      this.server.once('error', fail); this.server.once('listening', ready); this.server.listen(this.socketPath);
    });
    await chmod(this.socketPath, 0o600);
  }
  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    if (!this.server.listening) return;
    // Node 在 close 时会清理其创建的 Unix socket；先移走以遵守可恢复清理规则。
    await rename(this.socketPath, join(homedir(), '.Trash', `baton-core-${Date.now()}-${process.pid}.sock`)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await new Promise<void>((resolve, reject) => this.server.close(error => error ? reject(error) : resolve()));
  }
}
