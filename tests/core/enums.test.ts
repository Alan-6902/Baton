import { expect, test } from 'vitest';
import { NODE_STATES, REPORT_STATUSES, STOP_REASONS, EVENT_KINDS, TICKET_STAGES, LIMITS } from '../../src/core/enums.js';

test('enums are frozen tuples with expected members', () => {
  expect(NODE_STATES).toEqual(['idle', 'running', 'waiting-upstream', 'waiting-user', 'done', 'failed']);
  expect(REPORT_STATUSES).toHaveLength(6);
  expect(STOP_REASONS).toContain('max-tokens');
  expect(EVENT_KINDS).toContain('attention/answered');
  expect(TICKET_STAGES).toContain('person/answer');
  expect(LIMITS.textMax).toBe(600);
  expect(Object.isFrozen(NODE_STATES)).toBe(true);
});
