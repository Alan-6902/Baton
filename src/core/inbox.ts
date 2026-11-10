import { randomUUID } from 'node:crypto';

export const INBOX_KINDS = ['message', 'report', 'attention-answer', 'system'] as const;
export interface InboxMessage { id: string; kind: (typeof INBOX_KINDS)[number]; from: string; payload: unknown }

export class Inbox {
  has(node: string): boolean { return !!this.messages.get(node)?.length; }
  private messages = new Map<string, InboxMessage[]>();
  private waiters = new Map<string, Set<() => void>>();

  push(node: string, msg: Omit<InboxMessage, 'id'>): string {
    const id = `message-${randomUUID()}`;
    const queue = this.messages.get(node) ?? [];
    queue.push({ ...msg, id });
    this.messages.set(node, queue);
    for (const wake of [...this.waiters.get(node) ?? []]) wake();
    return id;
  }
  claim(node: string): InboxMessage[] {
    const rows = this.messages.get(node) ?? [];
    this.messages.delete(node);
    return rows;
  }
  waitFor(node: string, timeoutMs: number, signal?: AbortSignal): Promise<{ timedOut: boolean }> {
    if (this.messages.get(node)?.length) return Promise.resolve({ timedOut: false });
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const pending = this.waiters.get(node) ?? new Set<() => void>();
      const cleanup = () => { clearTimeout(timer); pending.delete(wake); if (!pending.size) this.waiters.delete(node); signal?.removeEventListener('abort', abort); };
      const wake = () => { cleanup(); resolve({ timedOut: false }); };
      const abort = () => { cleanup(); reject(signal?.reason); };
      const timer = setTimeout(() => { cleanup(); resolve({ timedOut: true }); }, timeoutMs);
      pending.add(wake); this.waiters.set(node, pending);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
}
