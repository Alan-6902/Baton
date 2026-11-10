import { truncate } from './events.js';
import type { Ticket } from './model.js';
import type { BatonState } from './state.js';
export function authorizedTicket(state: BatonState, caller: string, id: string): Ticket {
  const ticket = state.tickets.get(id);
  if (!ticket) throw new Error('ticket-not-found');
  if (ticket.creator !== caller && !ticket.assignments.some(a => a.node === caller)) throw new Error('not-authorized');
  return ticket;
}
export function ticketList(state: BatonState, caller: string) {
  state.node(caller);
  return [...state.tickets.values()].filter(t => t.creator === caller || t.assignments.some(a => a.node === caller))
    .map(t => ({ id: t.id, subject: truncate(t.subject).text, stage: state.ticketStage(t.id), owner: t.assignments.at(-1)?.node ?? t.creator }));
}
export function ticketGet(state: BatonState, caller: string, id: string, opts: { assignment?: string } = {}) {
  const ticket = authorizedTicket(state, caller, id);
  const expanded = opts.assignment ? ticket.assignments.find(a => a.id === opts.assignment) : undefined;
  if (opts.assignment && !expanded) throw new Error('assignment-not-found');
  return {
    ticket: { id: ticket.id, subject: truncate(ticket.subject).text, creator: ticket.creator },
    assignments: ticket.assignments.map(a => {
      const report = a.reports.at(-1);
      return { id: a.id, state: a.state, stopReason: a.stopReason, latestReport: report ? { ...report, summary: truncate(report.summary).text, more: report.chars ? `ticket_get({id:'${id}',assignment:'${a.id}'})` : undefined } : undefined };
    }),
    report: expanded?.reports.at(-1),
  };
}
