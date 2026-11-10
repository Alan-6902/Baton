import { randomUUID } from 'node:crypto';
import { EVENT_KINDS, NODE_STATES, REPORT_STATUSES, TICKET_STAGES, type NodeState, type StopReason, type TicketStage } from './enums.js';
import { EventLog } from './events.js';
import type { Assignment, Node, PendingAttention, Report, ReportInput, Ticket } from './model.js';

const [IDLE, RUNNING, WAITING_UPSTREAM, WAITING_USER, DONE, FAILED] = NODE_STATES;
const [PROGRESS, WAITING, READY, BLOCKED, REPORT_FAILED, DROPPED] = REPORT_STATUSES;
const [ANSWER, REVIEW, BLOCKED_STAGE, FAILED_STAGE, QUEUED, IDLE_STAGE, WORKING] = TICKET_STAGES;

export function latestReport(ticket: Ticket): Report | undefined {
  return ticket.assignments.at(-1)?.reports.at(-1);
}
export function waitsForPerson(ticket: Ticket): boolean {
  const report = latestReport(ticket);
  return !!report && (!!report.attention && !report.attention.answered || [READY, BLOCKED, REPORT_FAILED].includes(report.status as typeof READY));
}

export class BatonState {
  readonly nodes = new Map<string, Node>();
  readonly tickets = new Map<string, Ticket>();
  readonly attentions = new Map<string, PendingAttention>();
  readonly assignments = new Map<string, Assignment>();
  constructor(readonly log: EventLog) {}

  async createNode(input: Omit<Node, 'children' | 'state'>): Promise<Node> {
    const node: Node = { ...input, children: [], state: IDLE };
    if (this.nodes.has(node.name)) throw new Error('name-taken');
    await this.log.append(node.name, EVENT_KINDS[0], { ...node });
    this.nodes.set(node.name, node);
    if (node.parent) this.nodes.get(node.parent)?.children.push(node.name);
    return node;
  }
  async setNodeState(name: string, state: NodeState): Promise<void> {
    const node = this.node(name);
    await this.log.append(name, EVENT_KINDS[1], { state });
    node.state = state;
  }
  node(name: string): Node {
    const node = this.nodes.get(name);
    if (!node) throw new Error(`node-not-found:${name}`);
    return node;
  }
  async createTicket(creator: string, mandate: Ticket['mandate']): Promise<Ticket> {
    const ticket: Ticket = { id: `ticket-${randomUUID()}`, subject: mandate.prompt, mandate, creator, channels: [creator], assignments: [] };
    await this.log.append(creator, EVENT_KINDS[2], { ticket });
    this.tickets.set(ticket.id, ticket);
    return ticket;
  }
  async startAssignment(ticketId: string, name: string): Promise<Assignment> {
    const ticket = this.tickets.get(ticketId);
    if (!ticket) throw new Error('ticket-not-found');
    const node = this.node(name);
    const assignment: Assignment = { id: `assignment-${randomUUID()}`, ticketId, node: name, state: 'running', reports: [] };
    await this.log.append(name, EVENT_KINDS[4], { assignment });
    ticket.assignments.push(assignment);
    this.assignments.set(assignment.id, assignment);
    node.state = RUNNING;
    return assignment;
  }
  activeAssignment(name: string): Assignment {
    const assignment = [...this.assignments.values()].reverse().find(row => row.node === name && row.state !== 'ended');
    if (!assignment) throw new Error('assignment-not-found');
    return assignment;
  }
  async endAssignment(id: string, stopReason: StopReason, diagnostic?: string): Promise<void> {
    const assignment = this.assignments.get(id);
    if (!assignment) throw new Error('assignment-not-found');
    await this.log.append(assignment.node, EVENT_KINDS[5], { id, stopReason, diagnostic });
    assignment.state = 'ended';
    assignment.stopReason = stopReason;
    assignment.diagnostic = diagnostic;
  }
  async recordReport(name: string, input: ReportInput): Promise<{ attentionId?: string }> {
    const node = this.node(name);
    const assignment = this.activeAssignment(name);
    const existing = input.attention?.id ? this.attentions.get(input.attention.id) : undefined;
    const pending = [...this.attentions.values()].find(a => !a.answered && a.holders.has(name));
    if (input.attention && pending && pending !== existing) throw new Error('attention-pending');
    const report: Report = { ...input, ticket: assignment.ticketId, assignment: assignment.id, attention: input.attention ? { ...input.attention, id: input.attention.id ?? '' } : undefined };
    await this.log.append(name, EVENT_KINDS[6], seq => {
      if (report.attention && !report.attention.id) report.attention.id = `attn-${seq}`;
      return { report };
    });
    assignment.reports.push(report);
    if (report.attention) {
      const attention = existing ?? { id: report.attention.id, origin: name, question: report.attention.question, options: report.attention.options, answered: false, holders: new Set<string>() };
      attention.holders.add(name);
      if (node.parent) attention.holders.add(node.parent);
      this.attentions.set(attention.id, attention);
      node.state = WAITING_UPSTREAM;
      if (node.parent) this.node(node.parent).state = node.parent === 'lead' ? WAITING_USER : WAITING_UPSTREAM;
    } else {
      node.state = input.status === PROGRESS ? RUNNING : input.status === WAITING ? IDLE : input.status === REPORT_FAILED ? FAILED : DONE;
    }
    return report.attention ? { attentionId: report.attention.id } : {};
  }
  async answerAttention(id: string, answer: string): Promise<PendingAttention> {
    const attention = this.attentions.get(id);
    if (!attention || attention.answered) throw new Error('attention-not-found');
    await this.log.append(attention.origin, EVENT_KINDS[9], { id, answer });
    attention.answered = true;
    for (const holder of attention.holders) {
      for (const assignment of this.assignments.values()) {
        for (const report of assignment.reports) if (report.attention?.id === id) report.attention.answered = true;
      }
      const other = [...this.attentions.values()].some(a => !a.answered && a.holders.has(holder));
      if (!other) this.node(holder).state = RUNNING;
    }
    return attention;
  }
  ticketStage(id: string): TicketStage {
    const ticket = this.tickets.get(id);
    if (!ticket) throw new Error('ticket-not-found');
    const report = latestReport(ticket);
    if (report?.attention && !report.attention.answered) return ANSWER;
    if (report?.status === READY) return REVIEW;
    if (!report?.attention?.answered && report?.status === BLOCKED) return BLOCKED_STAGE;
    if (report?.status === REPORT_FAILED) return FAILED_STAGE;
    const assignment = ticket.assignments.at(-1);
    if (!assignment || assignment.state === 'pending') return QUEUED;
    if (report?.status === WAITING || report?.status === DROPPED || assignment.state === 'ended') return IDLE_STAGE;
    return WORKING;
  }
}
