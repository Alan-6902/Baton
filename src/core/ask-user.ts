import type { PendingAsk } from '../tui/Input.js';
export class AskUser {
  pending?: PendingAsk;
  private reject?: (error: Error) => void;
  private listeners = new Set<() => void>();
  ask(question: string, options?: string[], _attentionId?: string): Promise<string> {
    if (this.pending) return Promise.reject(new Error('attention-pending'));
    return new Promise((resolve, reject) => {
      this.reject = reject;
      this.pending = { question, options, resolve: answer => this.resolve(answer) };
      this.finish = resolve;
      this.emit();
    });
  }
  private finish?: (answer: string) => void;
  resolve(answer: string): void {
    if (!this.pending || !answer.trim()) return;
    if (this.pending.options?.length && !this.pending.options.includes(answer)) return;
    const done = this.finish;
    this.pending = undefined; this.finish = undefined; this.reject = undefined;
    this.emit(); done?.(answer);
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private emit(): void { for (const listener of this.listeners) listener(); }
  close(): void { const reject = this.reject; this.pending = undefined; this.finish = undefined; this.reject = undefined; reject?.(new Error('runtime-closed')); this.emit(); }
}
