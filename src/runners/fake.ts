import { connect } from 'node:net';
import type { ToolName } from '../shim/tools.js';
import type { Runner, RunnerEvent, RunnerHandle, SpawnRequest, TurnResult } from './types.js';
export type FakeStep = RunnerEvent | { sleep: number } | { call: ToolName; args: Record<string, unknown> };
export class FakeRunner implements Runner {
  name = 'fake'; capabilities = { continuable: true, outputSchema: false, mcp: true, rootSafe: true };
  constructor(private readonly script: FakeStep[] | ((req: SpawnRequest) => FakeStep[])) {}
  spawn(req: SpawnRequest): RunnerHandle {
    let stopped = false;
    const abort = new AbortController();
    let finish!: (result: TurnResult) => void;
    const result = new Promise<TurnResult>(resolve => { finish = resolve; });
    const script = typeof this.script === 'function' ? this.script(req) : this.script;
    const events = { async *[Symbol.asyncIterator]() {
      let lastText = '';
      try {
        for (const step of script) {
          if (stopped) break;
          if ('sleep' in step) await new Promise<void>(resolve => { const timer = setTimeout(resolve, step.sleep); abort.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true }); });
          else if ('call' in step) {
            if (!req.socketPath || !req.node) throw new Error('fake-socket-identity-required');
            const data = await new Promise<unknown>((resolve, reject) => {
              const socket = connect(req.socketPath!); let text = '';
              const cancel = () => { socket.destroy(); reject(new Error('fake-aborted')); };
              abort.signal.addEventListener('abort', cancel, { once: true });
              socket.once('close', () => { abort.signal.removeEventListener('abort', cancel); reject(new Error('core-disconnected')); });
              socket.on('error', reject);
              socket.on('connect', () => socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: step.call, params: { node: req.node, args: step.args } })}\n`));
              socket.on('data', chunk => { text += chunk.toString(); if (!text.includes('\n')) return; socket.end(); try { const response = JSON.parse(text.split('\n')[0]!); if (response.error) reject(new Error(response.error.message)); else resolve(response.result); } catch (error) { reject(error); } });
            });
            yield { kind: 'tool-result' as const, data };
          } else { if (step.kind === 'text') lastText = String(step.data); yield step; }
        }
        finish({ stopReason: stopped ? 'aborted' : 'completed', lastText, sessionId: req.sessionId ?? `fake-${req.node ?? 'node'}` });
      } catch (error) {
        const diagnostic = error instanceof Error ? error.message : String(error);
        finish({ stopReason: 'error', lastText, diagnostic }); yield { kind: 'error' as const, data: diagnostic };
      }
    } };
    return { events, result, async stop() { stopped = true; abort.abort(); finish({ stopReason: 'aborted' }); } };
  }
}
