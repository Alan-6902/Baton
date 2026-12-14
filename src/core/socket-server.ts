import { chmod, mkdir, rename, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { z } from 'zod';
import { ConsensusStore } from '../consensus/store.js';
import { DEFAULT_TOOLS, TOOL_NAMES, TOOL_SCHEMAS, type ToolName } from '../shim/tools.js';
import type { Protocol } from './protocol.js';
import { SpillStore } from './spill.js';

export class CoreServer {
  private server: Server;
  private abort = new AbortController();
  private spill = new SpillStore();
  private sockets = new Set<Socket>();
  private nodeTools = new Map<string, ToolName[]>();
  private extras = new Map<ToolName, (node: string, args: Record<string, unknown>) => Promise<unknown>>();
  private readonly trashDir?: string;
  constructor(
    readonly protocol: Protocol,
    readonly consensus: ConsensusStore,
    readonly socketPath: string,
    options?: { trashDir?: string },
  ) {
    this.trashDir = options?.trashDir;
    this.server = createServer(socket => {
      const connection = new AbortController();
      this.sockets.add(socket);
      socket.once('close', () => connection.abort(new Error('core-disconnected')));
      let buffered = '';
      socket.setEncoding('utf8');
      socket.on('data', chunk => {
        buffered += chunk;
        let split: number;
        while ((split = buffered.indexOf('\n')) !== -1) {
          const line = buffered.slice(0, split); buffered = buffered.slice(split + 1);
          void this.respond(socket, line, connection.signal);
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
  async dispatch(node: string, method: string, raw: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (method === '_tools') return this.tools(node);
    if (!TOOL_NAMES.includes(method as ToolName) || !this.tools(node).includes(method as ToolName)) throw new Error('tool-not-allowed');
    const name = method as ToolName;
    const args = z.object(TOOL_SCHEMAS[name]).strict().parse(raw);
    if (name === 'read_more') return this.spill.read(node, args.id as string, args.offset as number | undefined);
    if (name === 'inbox_claim') return this.spill.clip(node, this.protocol.inbox.claim(node));
    const extra = this.extras.get(name); if (extra) return this.spill.clip(node, await extra(node, args));
    const result = await (async () => { switch (name) {
      case 'delegate': return this.protocol.delegate(node, args as unknown as Parameters<Protocol['delegate']>[1]);
      case 'report': return this.protocol.report(node, args as unknown as Parameters<Protocol['report']>[1]);
      case 'send_message': return this.protocol.sendMessage(node, args.agent as string, args.message as string);
      case 'wait_agent': return this.protocol.waitAgent(node, args.timeout_ms as number, signal ? AbortSignal.any([signal, this.abort.signal]) : this.abort.signal);
      case 'list_agents': return this.protocol.listAgents(node);
      case 'interrupt_agent': return this.protocol.interruptAgent(node, args.agent as string);
      case 'answer_attention': return this.protocol.answerAttention(node, args.attentionId as string, args.answer as string);
      case 'consensus_query': return this.consensus.query(args as { key?: string; topic?: string });
      default: throw new Error(`tool-not-ready:${name}`);
    } })();
    return this.spill.clip(node, result);
  }
  private async respond(socket: Socket, line: string, signal?: AbortSignal): Promise<void> {
    let id: unknown = null;
    try {
      const request = JSON.parse(line) as { id: unknown; jsonrpc: string; method: string; params: { node: string; args: Record<string, unknown> } };
      id = request.id;
      if (request.jsonrpc !== '2.0' || typeof request.params?.node !== 'string') throw new Error('invalid-request');
      const result = await this.dispatch(request.params.node, request.method, request.params.args ?? {}, signal);
      if (!socket.destroyed) socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
    } catch (error) {
      if (!socket.destroyed) socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } })}\n`);
    }
  }
  private async moveSocketToTrash(fileName: string): Promise<void> {
    const targetDir = this.trashDir ?? join(homedir(), '.Trash');
    if (this.trashDir) await mkdir(this.trashDir, { recursive: true });
    await rename(this.socketPath, join(targetDir, fileName));
  }
  async listen(): Promise<void> {
    await mkdir(dirname(this.socketPath), { recursive: true });
    try {
      const info = await lstat(this.socketPath);
      if (!info.isSocket()) throw new Error('socket-path-not-socket');
      const stale = await new Promise<boolean>((resolve, reject) => {
        const probe = connect(this.socketPath);
        probe.once('connect', () => { probe.destroy(); resolve(false); });
        probe.once('error', error => { const code = (error as NodeJS.ErrnoException).code; if (code === 'ECONNREFUSED' || code === 'ENOENT') resolve(true); else reject(error); });
      });
      if (!stale) throw new Error('core-already-running');
      await this.moveSocketToTrash(`baton-stale-${Date.now()}-${process.pid}.sock`);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    await new Promise<void>((resolve, reject) => {
      const fail = (error: Error) => { this.server.off('listening', ready); reject(error); };
      const ready = () => { this.server.off('error', fail); resolve(); };
      this.server.once('error', fail); this.server.once('listening', ready); this.server.listen(this.socketPath);
    });
    await chmod(this.socketPath, 0o600);
  }
  async close(): Promise<void> {
    this.abort.abort(new Error('core-closed'));
    for (const socket of this.sockets) socket.destroy();
    if (!this.server.listening) return;
    // Node 在 close 时会清理其创建的 Unix socket；先移走以遵守可恢复清理规则。
    await this.moveSocketToTrash(`baton-core-${Date.now()}-${process.pid}.sock`).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await new Promise<void>((resolve, reject) => this.server.close(error => error ? reject(error) : resolve()));
  }
}
