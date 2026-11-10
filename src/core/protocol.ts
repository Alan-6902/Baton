import { randomUUID } from 'node:crypto';
import { EVENT_KINDS, LIMITS, NODE_STATES } from './enums.js';
import { Inbox, INBOX_KINDS } from './inbox.js';
import type { Assignment, Node, ReportInput, Ticket } from './model.js';
import { BatonState } from './state.js';

export const PROTOCOL_ERRORS = ['name-taken', 'name-reserved', 'depth-exceeded', 'not-ancestor', 'cross-branch', 'attention-pending', 'root-only', 'not-root', 'invalid-name', 'invalid-timeout', 'attention-not-found'] as const;
export type ProtocolErrorCode = (typeof PROTOCOL_ERRORS)[number];
export class ProtocolError extends Error {
  constructor(readonly code: ProtocolErrorCode) { super(code); }
}
export interface DelegateRequest { prompt: string; name?: string; preset?: string; runner?: string; output_schema?: object; cwd?: string }
export interface TurnDriver {
  start(node: Node, ticket: Ticket, assignment: Assignment, prompt: string): void;
  stop(name: string): Promise<void>;
}

export class Protocol {
  constructor(readonly state: BatonState, readonly inbox: Inbox, readonly runners: TurnDriver, readonly opts: { maxDepth: number }) {}

  async delegate(caller: string, req: DelegateRequest): Promise<{ ticket: string; assignment: string; name: string }> {
    const parent = this.state.node(caller);
    if (parent.depth >= this.opts.maxDepth) throw new ProtocolError('depth-exceeded');
    const local = req.name ?? `worker-${randomUUID().slice(0, 8)}`;
    if (local === 'lead') throw new ProtocolError('name-reserved');
    if (!/^[a-zA-Z0-9_-]+$/.test(local)) throw new ProtocolError('invalid-name');
    const name = `${caller}/${local}`;
    if (this.state.nodes.has(name)) throw new ProtocolError('name-taken');
    const node = await this.state.createNode({ name, parent: caller, preset: req.preset ?? 'worker', runner: req.runner ?? parent.runner, depth: parent.depth + 1 });
    const ticket = await this.state.createTicket(caller, { prompt: req.prompt, outputSchema: req.output_schema });
    const assignment = await this.state.startAssignment(ticket.id, name);
    this.runners.start(node, ticket, assignment, req.prompt);
    return { ticket: ticket.id, assignment: assignment.id, name };
  }
  async report(caller: string, input: ReportInput): Promise<{ accepted: true; attentionId?: string }> {
    const node = this.state.node(caller);
    if (!node.parent) throw new ProtocolError('not-root');
    if (input.attention?.id) {
      const attention = this.state.attentions.get(input.attention.id);
      if (!attention || attention.answered || !attention.holders.has(caller)) throw new ProtocolError('attention-not-found');
    }
    let result: { attentionId?: string };
    try { result = await this.state.recordReport(caller, input); }
    catch (error) { if (error instanceof Error && error.message === 'attention-pending') throw new ProtocolError('attention-pending'); throw error; }
    const report = this.state.activeAssignment(caller).reports.at(-1)!;
    this.inbox.push(node.parent, { kind: INBOX_KINDS[1], from: caller, payload: report });
    return { accepted: true, ...result };
  }
  async sendMessage(caller: string, agent: string, message: string): Promise<{ messageId: string }> {
    const from = this.state.node(caller), target = this.state.node(agent);
    if (target.parent !== caller && from.parent !== agent) throw new ProtocolError('cross-branch');
    await this.state.log.append(caller, EVENT_KINDS[7], { to: agent, message });
    const messageId = this.inbox.push(agent, { kind: INBOX_KINDS[0], from: caller, payload: message });
    return { messageId };
  }
  waitAgent(caller: string, timeoutMs: number): Promise<{ timedOut: boolean }> {
    this.state.node(caller);
    if (!Number.isInteger(timeoutMs) || timeoutMs < LIMITS.waitMinMs || timeoutMs > LIMITS.waitMaxMs) throw new ProtocolError('invalid-timeout');
    return this.inbox.waitFor(caller, timeoutMs);
  }
  listAgents(caller: string): Array<{ name: string; status: 'running' | 'inactive'; description?: string }> {
    this.state.node(caller);
    const rows: Array<{ name: string; status: 'running' | 'inactive'; description?: string }> = [];
    const walk = (name: string) => {
      const node = this.state.node(name);
      rows.push({ name, status: node.state === NODE_STATES[1] ? 'running' : 'inactive', description: node.preset });
      for (const child of node.children) walk(child);
    };
    walk('lead');
    return rows;
  }
  async interruptAgent(caller: string, agent: string): Promise<{ accepted: true }> {
    this.state.node(caller); this.state.node(agent);
    if (!agent.startsWith(`${caller}/`)) throw new ProtocolError('not-ancestor');
    await this.runners.stop(agent);
    await this.state.setNodeState(agent, NODE_STATES[5]);
    return { accepted: true };
  }
  async answerAttention(caller: string, attentionId: string, answer: string): Promise<{ delivered: true }> {
    this.state.node(caller);
    const attention = this.state.attentions.get(attentionId);
    if (!attention) throw new ProtocolError('attention-not-found');
    if (!attention.origin.startsWith(`${caller}/`)) throw new ProtocolError('not-ancestor');
    await this.state.answerAttention(attentionId, answer);
    this.inbox.push(attention.origin, { kind: INBOX_KINDS[2], from: caller, payload: { attentionId, answer } });
    return { delivered: true };
  }
}
