import React, { useEffect, useState } from 'react';
import { Box } from 'ink';
import type { EventLog, BatonEvent } from '../core/events.js';
import type { BatonState } from '../core/state.js';
import { project } from './projection.js';
import { Tree } from './Tree.js';
import { Status } from './Status.js';
import { Log } from './Log.js';
import { Input, type PendingAsk } from './Input.js';
export function App({ state, log, onUserInput, pendingAsk }: { state: BatonState; log: EventLog; onUserInput(text: string): void; pendingAsk?: PendingAsk }) {
  const [events, setEvents] = useState<BatonEvent[]>([]);
  useEffect(() => {
    let active = true;
    const stop = log.onAppend(event => { queueMicrotask(() => { if (active) setEvents(rows => [...rows, event].slice(-12)); }); });
    void (async () => { const rows: BatonEvent[] = []; for await (const event of log.readAll()) rows.push(event); if (active) setEvents(rows.slice(-12)); })();
    return () => { active = false; stop(); };
  }, [log]);
  const view = project(state, events);
  return <Box flexDirection="column"><Box><Tree rows={view.tree} /><Status attention={view.attention} tickets={view.tickets} /></Box><Log rows={view.log} /><Input onSubmit={onUserInput} pendingAsk={pendingAsk} /></Box>;
}
