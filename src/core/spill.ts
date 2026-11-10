import { randomUUID } from 'node:crypto';
import { LIMITS } from './enums.js';

export class SpillStore {
  private entries = new Map<string, { node: string; text: string }>();
  clip(node: string, value: unknown): unknown {
    if (typeof value === 'string') {
      const chars = Array.from(value);
      if (chars.length <= LIMITS.textMax) return value;
      const id = `spill-${randomUUID()}`;
      this.entries.set(id, { node, text: value });
      return { text: chars.slice(0, LIMITS.textMax).join(''), chars: chars.length, id, more: `read_more({id:'${id}',offset:${LIMITS.textMax}})` };
    }
    if (Array.isArray(value)) return value.map(item => this.clip(node, item));
    if (value && typeof value === 'object') {
      const result: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        const clipped = this.clip(node, item);
        if (typeof item === 'string' && clipped && typeof clipped === 'object') {
          result[key] = (clipped as { text: string }).text;
          result[`${key}_spill`] = clipped;
        } else result[key] = clipped;
      }
      return result;
    }
    return value;
  }
  read(node: string, id: string, offset = 0) {
    const entry = this.entries.get(id);
    if (!entry || entry.node !== node) throw new Error('spill-not-found');
    const chars = Array.from(entry.text);
    const text = chars.slice(offset, offset + LIMITS.textMax).join('');
    const next = offset + LIMITS.textMax < chars.length ? offset + LIMITS.textMax : undefined;
    return { text, chars: chars.length, next, more: next === undefined ? undefined : `read_more({id:'${id}',offset:${next}})` };
  }
}
