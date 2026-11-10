import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { StopReason } from '../core/enums.js';
export const RUNNER_EVENT_KINDS = ['text', 'tool-call', 'tool-result', 'error'] as const;
export interface RunnerEvent { kind: (typeof RUNNER_EVENT_KINDS)[number]; data: unknown }
export interface SpawnRequest { cwd: string; prompt: string; systemAppend: string; mcpConfigPath: string; model?: string; outputSchema?: object; sessionId?: string; disallowExecution: boolean; node?: string; socketPath?: string }
export interface TurnResult { stopReason: StopReason; lastText?: string; sessionId?: string; diagnostic?: string }
export interface RunnerHandle { events: AsyncIterable<RunnerEvent>; stop(): Promise<void>; result: Promise<TurnResult> }
export interface Runner { name: string; capabilities: { continuable: boolean; outputSchema: boolean; mcp: boolean; rootSafe?: boolean }; spawn(req: SpawnRequest): RunnerHandle }

export function processHandle(child: Pick<ChildProcessWithoutNullStreams, 'stdout' | 'stderr' | 'on' | 'kill'>, cli: string): RunnerHandle {
  const queue: RunnerEvent[] = [];
  let wake: (() => void) | undefined, done = false, stopped = false;
  let lastText = '', sessionId: string | undefined, diagnostic = '', parseError = false;
  let finishReason: StopReason = 'completed', received = false;
  const push = (event: RunnerEvent) => { queue.push(event); wake?.(); };
  const result = new Promise<TurnResult>(resolve => {
    const fail = (error: Error) => { diagnostic = error.message; parseError = true; push({ kind: 'error', data: diagnostic }); };
    child.on('error', fail);
    child.stderr?.on('data', chunk => { diagnostic += chunk.toString(); });
    if (child.stdout) {
      const lines = createInterface({ input: child.stdout });
      lines.on('line', line => {
        if (!line.trim()) return;
        try {
          const raw = JSON.parse(line) as Record<string, any>;
          received = true;
          if (raw.session_id) sessionId = raw.session_id;
          if (raw.type === 'thread.started') sessionId = raw.thread_id;
          if (raw.type === 'session' && raw.id) sessionId = raw.id;
          if (raw.type === 'error' || raw.type === 'turn.failed' || raw.is_error) { finishReason = 'error'; push({ kind: 'error', data: raw }); }
          if (raw.subtype === 'error_max_turns' || raw.stop_reason === 'max_tokens') finishReason = 'max-tokens';
          if (raw.stop_reason === 'refusal') finishReason = 'refusal';
          if (raw.type === 'assistant' && raw.message?.content) {
            for (const block of raw.message.content) {
              if (block.type === 'text') { lastText = block.text; push({ kind: 'text', data: block.text }); }
              else if (block.type === 'tool_use') push({ kind: 'tool-call', data: block });
            }
          } else if (raw.type === 'item.completed' && raw.item?.type === 'agent_message') { lastText = raw.item.text; push({ kind: 'text', data: lastText }); }
          else if (raw.type === 'message_update' && raw.assistantMessageEvent?.type === 'text_delta') { lastText += raw.assistantMessageEvent.delta; push({ kind: 'text', data: raw.assistantMessageEvent.delta }); }
          else if (raw.type === 'tool_execution_start') push({ kind: 'tool-call', data: raw });
          else if (raw.type === 'tool_execution_end') push({ kind: 'tool-result', data: raw });
          else if (raw.type === 'result' && typeof raw.result === 'string') lastText = raw.result;
        } catch (error) { fail(error as Error); }
      });
    }
    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      done = true; wake?.();
      if (!received && !signal && code === 0) diagnostic = 'empty-event-stream';
      resolve({ stopReason: signal ? (stopped ? 'aborted' : 'error') : code !== 0 || parseError || !received ? 'error' : finishReason, lastText, sessionId, diagnostic: signal ? `signal:${signal}` : diagnostic || undefined });
    });
  });
  return {
    events: { async *[Symbol.asyncIterator]() { while (!done || queue.length) { if (queue.length) yield queue.shift()!; else await new Promise<void>(resolve => { wake = resolve; }); } } },
    result,
    async stop() { stopped = true; child.kill('SIGTERM'); await result; },
  };
}
export function spawnCli(command: string, args: string[], req: SpawnRequest): RunnerHandle {
  const env = { ...process.env }; delete env.CLAUDECODE;
  const child = spawn(command, args, { cwd: req.cwd, env, stdio: 'pipe' });
  const handle = processHandle(child, command);
  child.stdin.end();
  return handle;
}
