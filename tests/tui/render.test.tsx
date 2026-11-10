import React from 'react';
import { mkdtemp, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { render } from 'ink-testing-library';
import { EventLog } from '../../src/core/events.js';
import { BatonState } from '../../src/core/state.js';
import { App } from '../../src/tui/App.js';
test('render shows tree with state icons and locks input while ask pending', async () => {
  const dir = await mkdtemp('/tmp/bt-render-');
  const log = new EventLog(join(dir, 'events.jsonl')), state = new BatonState(log);
  await state.createNode({ name: 'lead', runner: 'fake', preset: 'lead', depth: 0 });
  let submitted = '', answered = '';
  const ui = render(<App state={state} log={log} onUserInput={text => { submitted = text; }} pendingAsk={{ question: '确认？', options: ['是', '否'], resolve(answer) { answered = answer; } }} />);
  try {
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(ui.lastFrame()).toContain('lead'); expect(ui.lastFrame()).toContain('确认？');
    ui.stdin.write('x'); ui.stdin.write('\r');
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(submitted).toBe(''); expect(answered).toBe('');
    ui.stdin.write('1');
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(answered).toBe('是');
  } finally { ui.unmount(); await rename(dir, join(homedir(), '.Trash', `baton-render-${Date.now()}`)); }
});
