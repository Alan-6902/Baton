import type { Node, Ticket, Assignment } from '../core/model.js';
import { EVENT_KINDS } from '../core/enums.js';
import type { Protocol, TurnDriver } from '../core/protocol.js';
import { writeMcpConfig } from './mcp-config.js';
import type { Runner, RunnerHandle, SpawnRequest } from './types.js';
export class RunnerRegistry implements TurnDriver {
  private runners = new Map<string, Runner>();
  private active = new Map<string, { handle?: RunnerHandle; job?: Promise<void>; cancelled: boolean; finishing?: boolean; next?: { ticket: Ticket; assignment: Assignment; prompt: string } }>();
  private history = new Map<string, { node: Node; ticket: Ticket; assignment: Assignment }>();
  private closing = false;
  private protocol?: Protocol;
  private options?: { cwd: string; socketPath: string; configDir: string; command?: string; prefix?: string[]; identity?: (node: Node) => string; execution?: (node: Node) => boolean; model?: (node: Node) => string | undefined };
  get runningCount(): number { return this.active.size; }
  isActive(name: string): boolean { return this.active.has(name); }
  continuable(name: string): boolean { return this.get(name).capabilities.continuable; }
  register(runner: Runner): void { this.runners.set(runner.name, runner); }
  get(name: string): Runner { const runner = this.runners.get(name); if (!runner) throw new Error(`runner-not-found:${name}`); return runner; }
  bind(protocol: Protocol, opts: NonNullable<RunnerRegistry['options']>): void { this.protocol = protocol; this.options = opts; }
  wake(name: string): void {
    if (this.closing || this.active.has(name) || !this.protocol?.inbox.has(name)) return;
    const old = this.history.get(name);
    if (!old) return;
    this.start(old.node, old.ticket, old.assignment, old.ticket.mandate.prompt);
  }
  start(node: Node, ticket: Ticket, assignment: Assignment, prompt: string): void {
    if (!this.protocol || !this.options) throw new Error('registry-not-bound');
    if (this.closing) return;
    const prior = this.active.get(node.name);
    if (prior?.finishing) { prior.next = { ticket, assignment, prompt }; return; }
    if (prior) throw new Error('node-busy');
    const turn: { handle?: RunnerHandle; job?: Promise<void>; cancelled: boolean; finishing?: boolean; next?: { ticket: Ticket; assignment: Assignment; prompt: string } } = { cancelled: false };
    this.active.set(node.name, turn);
    this.history.set(node.name, { node, ticket, assignment });
    const protocol = this.protocol, opts = this.options;
    turn.job = (async () => {
      try {
        if (node.parent && assignment.state === 'ended') {
          assignment = await protocol.state.startAssignment(ticket.id, node.name);
          this.history.set(node.name, { node, ticket, assignment });
        }
        const runner = this.get(node.runner), disallowExecution = !(opts.execution?.(node) ?? node.name !== 'lead');
        if (disallowExecution && !runner.capabilities.rootSafe) throw new Error('root-execution-unsupported');
        const mcpConfigPath = await writeMcpConfig(opts.configDir, node.name, opts.socketPath, node.runner === 'codex' ? 'codex' : node.runner === 'pi' ? 'pi' : 'claude', opts.command, opts.prefix);
        if (this.closing || turn.cancelled) return;
        const messages = protocol.inbox.claim(node.name);
        const input = [prompt, ...messages.map(message => JSON.stringify(message))].join('\n');
        const req: SpawnRequest = { cwd: node.cwd ?? opts.cwd, prompt: input, systemAppend: opts.identity?.(node) ?? '', mcpConfigPath, sessionId: runner.capabilities.continuable ? node.sessionId : undefined, disallowExecution, node: node.name, socketPath: opts.socketPath, outputSchema: ticket.mandate.outputSchema, model: opts.model?.(node) };
        const handle = runner.spawn(req); turn.handle = handle;
        for await (const event of handle.events) await protocol.state.log.append(node.name, EVENT_KINDS[11], { event });
        const result = await handle.result;
        if (!this.closing && !turn.cancelled) {
          turn.finishing = true;
          await protocol.onTurnEnded(node.name, result, assignment.id);
        }
      } catch (error) {
        if (!this.closing && !turn.cancelled) {
          turn.finishing = true;
          await protocol.onTurnEnded(node.name, { stopReason: 'error', diagnostic: error instanceof Error ? error.message : String(error) }, assignment.id);
        }
      } finally {
        if (this.active.get(node.name) === turn) this.active.delete(node.name);
        if (!this.closing && !turn.cancelled && turn.next) this.start(node, turn.next.ticket, turn.next.assignment, turn.next.prompt);
        else if (!turn.cancelled) this.wake(node.name);
      }
    })();
    void turn.job.catch(error => { console.error(error instanceof Error ? error.message : String(error)); });
  }
  async stop(name: string): Promise<void> {
    const turn = this.active.get(name);
    if (!turn) return;
    turn.cancelled = true;
    await turn.handle?.stop();
    await turn.job;
  }
  async close(): Promise<void> { this.closing = true; await Promise.all([...this.active.keys()].map(name => this.stop(name))); }
}
