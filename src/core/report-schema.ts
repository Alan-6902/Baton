import { z } from 'zod';
import { REPORT_STATUSES } from './enums.js';
import { truncate } from './events.js';
import { DECISION_KINDS, type ReportInput } from './model.js';
import { Ajv } from 'ajv';
const validator = new Ajv({ allErrors: true });
export function validateStructured(schema: object, value: unknown): void {
  if (!validator.compile(schema)(value)) throw new Error('structured-output-invalid');
}

export const ReportSchema = z.object({
  status: z.enum(REPORT_STATUSES),
  summary: z.string(),
  artifacts: z.array(z.string()).optional(),
  decisions: z.array(z.object({ kind: z.enum(DECISION_KINDS), text: z.string() })).optional(),
  attention: z.object({ id: z.string().optional(), question: z.string().min(1), options: z.array(z.string()).optional() }).optional(),
  structured: z.unknown().optional(),
  diagnostic: z.string().optional(),
}).refine(report => report.status !== REPORT_STATUSES[3] || !!report.attention, { message: 'blocked requires attention' });

export function parseReport(raw: unknown): ReportInput {
  const report = ReportSchema.parse(raw);
  const clipped = truncate(report.summary);
  return { ...report, summary: report.summary, chars: clipped.chars, more: clipped.more };
}
