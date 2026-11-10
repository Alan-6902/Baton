import type { NodeState, ReportStatus, StopReason } from './enums.js';

export const ASSIGNMENT_STATES = ['pending', 'running', 'ended'] as const;
export const DECISION_KINDS = ['user-decided', 'agent-decided', 'pending'] as const;
export interface Attention { id: string; question: string; options?: string[]; answered?: boolean }
export interface Report {
  ticket: string;
  assignment: string;
  status: ReportStatus;
  summary: string;
  chars?: number;
  more?: string;
  artifacts?: string[];
  decisions?: Array<{ kind: (typeof DECISION_KINDS)[number]; text: string }>;
  attention?: Attention;
  structured?: unknown;
  diagnostic?: string;
}
export type ReportInput = Omit<Report, 'ticket' | 'assignment' | 'attention'> & { attention?: Omit<Attention, 'id'> & { id?: string } };
export interface Node {
  name: string; preset: string; runner: string; parent?: string; children: string[];
  state: NodeState; depth: number; sessionId?: string; cwd?: string;
}
export interface Assignment {
  id: string; ticketId: string; node: string; state: (typeof ASSIGNMENT_STATES)[number];
  stopReason?: StopReason; diagnostic?: string; reports: Report[];
}
export interface Ticket {
  id: string; subject: string; mandate: { prompt: string; outputSchema?: object };
  creator: string; channels: string[]; assignments: Assignment[];
  ended?: { at: string; outcome: ReportStatus };
}
export interface PendingAttention { id: string; origin: string; question: string; options?: string[]; answered: boolean; holders: Set<string> }
