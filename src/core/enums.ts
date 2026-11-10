export const NODE_STATES = Object.freeze(['idle', 'running', 'waiting-upstream', 'waiting-user', 'done', 'failed'] as const);
export type NodeState = (typeof NODE_STATES)[number];

export const REPORT_STATUSES = Object.freeze(['progress', 'waiting', 'ready', 'blocked', 'failed', 'dropped'] as const);
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const STOP_REASONS = Object.freeze(['completed', 'aborted', 'error', 'max-tokens', 'refusal'] as const);
export type StopReason = (typeof STOP_REASONS)[number];

export const EVENT_KINDS = Object.freeze([
  'node/created', 'node/state', 'ticket/created', 'ticket/ended',
  'assignment/started', 'assignment/ended', 'report', 'message',
  'attention/asked', 'attention/answered', 'consensus/queried', 'runner/event',
] as const);
export type EventKind = (typeof EVENT_KINDS)[number];

export const TICKET_STAGES = Object.freeze(['person/answer', 'person/review', 'person/blocked', 'person/failed', 'working/queued', 'idle', 'working'] as const);
export type TicketStage = (typeof TICKET_STAGES)[number];

export const LIMITS = Object.freeze({
  textMax: 600,
  waitMinMs: 10000,
  waitMaxMs: 3600000,
  maxDepthDefault: 1,
  topicMax: 50,
} as const);
