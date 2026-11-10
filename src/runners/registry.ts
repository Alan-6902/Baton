import type { Node, Ticket, Assignment } from '../core/model.js';
import { EVENT_KINDS } from '../core/enums.js';
import type { Protocol, TurnDriver } from '../core/protocol.js';
import { writeMcpConfig } from './mcp-config.js';
import type { Runner, RunnerHandle, SpawnRequest } from './types.js';
export class RunnerRegistry implements TurnDriver {
  private runners = new Map<string, Runner>();
  private handles = new Map<string, RunnerHandle>();
  private protocol?: Protocol;
  private options?: { cwd: string; socketPath: string; configDir: string; command?: string; prefix?: string[]; identity?: (node: Node) => string; execution?: (node: Node) => boolean; model?: (node: Node) => string | undefined };
  register(runner: Runner): void { this.runners.set(runner.name, runner); }
  get(name: string): Runner { const runner = this.runners.get(name); if (!runner) throw new Error(`runner-not-found:${name}`); return runner; }
  bind(protocol: Protocol, opts: NonNullable<RunnerRegistry['options']>): void { this.protocol = protocol; this.options = opts; }
  start(node: Node, ticket: Ticket, assignment: Assignment, prompt: string): void {
    if (!this.protocol || !this.options) throw new Error('registry-not-bound');
    const protocol = this.protocol, opts = this.options;
    void (async () => {
      try {
        const runner = this.get(node.runner), disallowExecution = !(opts.execution?.(node) ?? node.name !== 'lead');
        if (disallowExecution && !runner.capabilities.rootSafe) throw new Error('root-execution-unsupported');
        const mcpConfigPath = await writeMcpConfig(opts.configDir, node.name, opts.socketPath, node.runner === 'codex' ? 'codex' : node.runner === 'pi' ? 'pi' : 'claude', opts.command, opts.prefix);
        const req: SpawnRequest = { cwd: opts.cwd, prompt, systemAppend: opts.identity?.(node) ?? '', mcpConfigPath, sessionId: node.sessionId, disallowExecution, node: node.name, socketPath: opts.socketPath, outputSchema: ticket.mandate.outputSchema, model: opts.model?.(node) };
        const handle = runner.spawn(req); this.handles.set(node.name, handle);
        for await (const event of handle.events) await protocol.state.log.append(node.name, EVENT_KINDS[11], { event });
        const result = await handle.result;
        if (this.handles.get(node.name) === handle) this.handles.delete(node.name);
        await protocol.onTurnEnded(node.name, result);
      } catch (error) {
        await protocol.onTurnEnded(node.name, { stopReason: 'error', diagnostic: error instanceof Error ? error.message : String(error) });
      }
    })();
  }
  async stop(name: string): Promise<void> { await this.handles.get(name)?.stop(); }
}
