import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { LIMITS, type EventKind } from './enums.js';

export interface BatonEvent {
  ts: string;
  seq: number;
  node: string;
  kind: EventKind;
  payload: Record<string, unknown>;
}

function parseLines(text: string): BatonEvent[] {
  const rows: BatonEvent[] = [];
  for (const line of text.split('\n')) {
    try {
      const row = JSON.parse(line) as BatonEvent;
      if (Number.isInteger(row.seq) && row.seq > 0 && typeof row.node === 'string' && typeof row.kind === 'string' && row.payload) rows.push(row);
    } catch {
      // 进程异常退出可留下半行；保留原文，仅略过无法解析的事件。
    }
  }
  return rows;
}

export class EventLog {
  private queue: Promise<unknown> = Promise.resolve();
  private listeners = new Set<(event: BatonEvent) => void>();

  constructor(readonly file: string) {}

  private async contents(): Promise<string> {
    try {
      return await readFile(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw error;
    }
  }

  append(node: string, kind: EventKind, payload: Record<string, unknown> | ((seq: number) => Record<string, unknown>)): Promise<BatonEvent> {
    const write = this.queue.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      const text = await this.contents();
      const rows = parseLines(text);
      const seq = (rows.at(-1)?.seq ?? 0) + 1;
      const event: BatonEvent = {
        ts: new Date().toISOString(),
        seq,
        node,
        kind,
        payload: typeof payload === 'function' ? payload(seq) : payload,
      };
      const separator = text && !text.endsWith('\n') ? '\n' : '';
      await appendFile(this.file, `${separator}${JSON.stringify(event)}\n`, 'utf8');
      for (const listener of this.listeners) listener(event);
      return event;
    });
    this.queue = write.catch(() => undefined);
    return write;
  }

  async *readAll(): AsyncIterable<BatonEvent> {
    await this.queue;
    yield* parseLines(await this.contents());
  }

  onAppend(cb: (event: BatonEvent) => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }
}

export function truncate(text: string, max: number = LIMITS.textMax): { text: string; chars?: number; more?: string } {
  const chars = Array.from(text);
  if (chars.length <= max) return { text };
  return { text: chars.slice(0, max).join(''), chars: chars.length, more: 'read more with ticket_get' };
}
