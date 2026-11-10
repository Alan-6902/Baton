import { randomUUID } from 'node:crypto';
import { EVENT_KINDS, LIMITS, NODE_STATES } from './enums.js';
import { Inbox, INBOX_KINDS } from './inbox.js';
import type { Assignment, Node, ReportInput, Ticket } from './model.js';
import { BatonState } from './state.js';
import { parseReport, validateStructured } from './report-schema.js';
import { resolve } from 'node:path';
import type { StopReason } from './enums.js';
import type { Preset } from './preset.js';
import { ticketList, ticketGet } from './ticket-tools.js';
import type { AskUser } from './ask-user.js';

export const PROTOCOL_ERRORS = ['name-taken', 'name-reserved', 'depth-exceeded', 'not-ancestor', 'cross-branch', 'attention-pending', 'root-only', 'not-root', 'invalid-name', 'invalid-timeout', 'attention-not-found'] as const;
export type ProtocolErrorCode = (typeof PROTOCOL_ERRORS)[number];
export class ProtocolError extends Error {
  constructor(readonly code: ProtocolErrorCode) { super(code); }
}
export interface DelegateRequest { prompt: string; name?: string; preset?: string; runner?: string; output_schema?: object; cwd?: string }
export interface TurnDriver {
  start(node: Node, ticket: Ticket, assignment: Assignment, prompt: string): void;
  stop(name: string): Promise<void>;
  continuable?(name: string): boolean;
  isActive?(name: string): boolean;
  wake?(name: string): void;
}

export class Protocol {
  private reserved = new Set<string>();
  private reportQueue: Promise<unknown> = Promise.resolve();
  private retries = new Set<string>();
  private reported = new Set<string>();
  constructor(readonly state: BatonState, readonly inbox: Inbox, readonly runners: TurnDriver, readonly opts: { maxDepth: number; presets?: Map<string, Preset>; ask?: AskUser }) {}

  async delegate(caller: string, req: DelegateRequest): Promise<{ ticket: string; assignment: string; name: string }> {
    const parent = this.state.node(caller);
    if (parent.depth >= this.opts.maxDepth) throw new ProtocolError('depth-exceeded');
    const local = req.name ?? `worker-${randomUUID().slice(0, 8)}`;
    if (local === 'lead') throw new ProtocolError('name-reserved');
    if (!/^[a-zA-Z0-9_-]+$/.test(local)) throw new ProtocolError('invalid-name');
    const name = `${caller}/${local}`;
    if (this.state.nodes.has(name) || this.reserved.has(name)) throw new ProtocolError('name-taken');
    this.reserved.add(name);
    try {
      const presetName = req.preset ?? 'worker';
      const preset = this.opts.presets?.get(presetName);
      if (this.opts.presets && !preset) throw new Error('preset-not-found');
      const node = await this.state.createNode({ name, parent: caller, preset: presetName, runner: req.runner ?? preset?.runner ?? parent.runner, depth: parent.depth + 1, cwd: req.cwd ? resolve(parent.cwd ?? process.cwd(), req.cwd) : parent.cwd });
      const ticket = await this.state.createTicket(caller, { prompt: req.prompt, outputSchema: req.output_schema });
      const assignment = await this.state.startAssignment(ticket.id, name);
      this.runners.start(node, ticket, assignment, req.prompt);
      return { ticket: ticket.id, assignment: assignment.id, name };
    } finally { this.reserved.delete(name); }
  }
  async report(caller: string, raw: ReportInput): Promise<{ accepted: true; attentionId?: string }> {
    const commit = this.reportQueue.then(async () => {
      const input = parseReport(raw);
      const node = this.state.node(caller);
      if (!node.parent) throw new ProtocolError('not-root');
      if (input.attention?.id) {
        const attention = this.state.attentions.get(input.attention.id);
        if (!attention || attention.answered || !attention.holders.has(caller)) throw new ProtocolError('attention-not-found');
      }
      const bound = this.state.activeAssignment(caller);
      const schema = this.state.tickets.get(bound.ticketId)?.mandate.outputSchema;
      if (schema && input.status === 'ready') validateStructured(schema, input.structured);
      let result: { attentionId?: string };
      try { result = await this.state.recordReport(caller, input); }
      catch (error) { if (error instanceof Error && error.message === 'attention-pending') throw new ProtocolError('attention-pending'); throw error; }
      const assignment = this.state.activeAssignment(caller);
      this.reported.add(assignment.id);
      this.inbox.push(node.parent, { kind: INBOX_KINDS[1], from: caller, payload: assignment.reports.at(-1)! });
      this.runners.wake?.(node.parent);
      return { accepted: true as const, ...result };
    });
    this.reportQueue = commit.catch(() => undefined);
    return commit;
  }
  async sendMessage(caller: string, agent: string, message: string): Promise<{ messageId: string }> {
    const from = this.state.node(caller), target = this.state.node(agent);
    if (target.parent !== caller && from.parent !== agent) throw new ProtocolError('cross-branch');
    await this.state.log.append(caller, EVENT_KINDS[7], { to: agent, message });
    const messageId = this.inbox.push(agent, { kind: INBOX_KINDS[0], from: caller, payload: message });
    if (this.runners.wake) this.runners.wake(agent);
    else if (target.state === NODE_STATES[0] && target.parent === caller) {
      const ticket = [...this.state.tickets.values()].reverse().find(t => t.assignments.some(a => a.node === agent));
      if (ticket) await this.ticketRetry(caller, ticket.id, { prompt: message });
    }
    return { messageId };
  }
  async onTurnEnded(name: string, result: { stopReason: StopReason; lastText?: string; sessionId?: string; diagnostic?: string }, assignmentId?: string): Promise<void> {
    await this.reportQueue;
    const node = this.state.node(name);
    if (result.sessionId) node.sessionId = result.sessionId;
    if (!node.parent) { await this.state.setNodeState(name, result.stopReason === 'completed' ? NODE_STATES[0] : NODE_STATES[5]); return; }
    const assignment = assignmentId ? this.state.assignments.get(assignmentId) : this.state.activeAssignment(name);
    if (!assignment || assignment.state === 'ended') return;
    if (result.stopReason !== 'completed' || !this.reported.has(assignment.id)) {
      if (result.stopReason === 'completed' && !this.retries.has(assignment.id)) {
        this.retries.add(assignment.id);
        const reminder = '你的轮次已结束但未提交 report，请用 report({...}) 汇报当前状态';
        this.inbox.push(name, { kind: INBOX_KINDS[3], from: 'lead', payload: reminder });
        this.runners.start(node, this.state.tickets.get(assignment.ticketId)!, assignment, reminder);
        return;
      }
      await this.report(name, { status: 'failed', summary: result.lastText ?? assignment.reports.at(-1)?.summary ?? '', artifacts: assignment.reports.at(-1)?.artifacts, diagnostic: result.diagnostic ?? 'no-report' });
    }
    await this.state.endAssignment(assignment.id, result.stopReason, result.diagnostic);
    if (result.stopReason !== 'completed') await this.state.setNodeState(name, NODE_STATES[5]);
    this.reported.delete(assignment.id);
  }
  async askUser(caller: string, question: string, options?: string[], attentionId?: string): Promise<{ answer: string }> {
    if (caller !== 'lead') throw new ProtocolError('root-only');
    if (!this.opts.ask) throw new Error('ask-user-not-bound');
    await this.state.log.append('lead', EVENT_KINDS[8], { question, options, attentionId });
    const answer = await this.opts.ask.ask(question, options, attentionId);
    if (attentionId) await this.answerAttention('lead', attentionId, answer);
    else await this.state.log.append('lead', EVENT_KINDS[9], { question, answer });
    return { answer };
  }
  ticketList(caller: string) { return ticketList(this.state, caller); }
  ticketGet(caller: string, id: string, opts?: { assignment?: string }) { return ticketGet(this.state, caller, id, opts); }
  async ticketRetry(caller: string, id: string, opts: { runner?: string; preset?: string; prompt?: string } = {}): Promise<{ assignment: string }> {
    const ticket = this.state.tickets.get(id);
    if (!ticket) throw new Error('ticket-not-found');
    if (ticket.creator !== caller) throw new Error('not-creator');
    const previous = ticket.assignments.at(-1);
    if (!previous) throw new Error('assignment-not-found');
    await this.runners.stop(previous.node);
    if (previous.state !== 'ended') await this.state.endAssignment(previous.id, 'aborted');
    const node = this.state.node(previous.node);
    if (opts.runner) node.runner = opts.runner;
    if (opts.preset) node.preset = opts.preset;
    node.sessionId = undefined;
    const assignment = await this.state.startAssignment(id, node.name);
    const history = previous.reports.map(report => report.summary).join('\n');
    this.runners.start(node, ticket, assignment, [ticket.mandate.prompt, history, opts.prompt].filter(Boolean).join('\n'));
    return { assignment: assignment.id };
  }
  waitAgent(caller: string, timeoutMs: number, signal?: AbortSignal): Promise<{ timedOut: boolean }> {
    this.state.node(caller);
    if (!Number.isInteger(timeoutMs) || timeoutMs < LIMITS.waitMinMs || timeoutMs > LIMITS.waitMaxMs) throw new ProtocolError('invalid-timeout');
    return this.inbox.waitFor(caller, timeoutMs, signal);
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
    if (this.runners.wake) { this.runners.wake(attention.origin); return { delivered: true }; }
    const previous = [...this.state.assignments.values()].reverse().find(a => a.node === attention.origin);
    if (previous?.state === 'ended') {
      const ticket = this.state.tickets.get(previous.ticketId)!;
      const next = await this.state.startAssignment(ticket.id, attention.origin);
      this.runners.start(this.state.node(attention.origin), ticket, next, answer);
    }
    return { delivered: true };
  }
}
