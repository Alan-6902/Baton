import { TICKET_STAGES } from '../core/enums.js';
import type { BatonState } from '../core/state.js';
import type { BatonEvent } from '../core/events.js';
export function project(state: BatonState, events: BatonEvent[] = []) {
  const tickets = Object.fromEntries(TICKET_STAGES.map(stage => [stage, [...state.tickets.values()].filter(t => state.ticketStage(t.id) === stage).map(t => ({ id: t.id, subject: t.subject }))]));
  return { tree: [...state.nodes.values()].map(node => ({ name: node.name, depth: node.depth, state: node.state })), attention: [...state.attentions.values()].filter(a => !a.answered).map(a => ({ id: a.id, origin: a.origin, question: a.question })), tickets, log: events.slice(-12).map(event => ({ seq: event.seq, text: `${event.ts.slice(11, 19)} ${event.node} ${event.kind} ${JSON.stringify(event.payload).slice(0, 160)}` })) };
}
