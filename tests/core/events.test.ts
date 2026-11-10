import { mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { EventLog, truncate } from '../../src/core/events.js';

const dirs: string[] = [];
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'baton-events-'));
  dirs.push(dir);
  return join(dir, 'events.jsonl');
}
afterEach(async () => {
  await mkdir(join(homedir(), '.Trash'), { recursive: true });
  for (const dir of dirs.splice(0)) {
    await rename(dir, join(homedir(), '.Trash', `baton-events-${Date.now()}-${dir.split('/').pop()}`));
  }
});

test('append assigns monotonic seq and persists one JSON line', async () => {
  const file = await fixture();
  const log = new EventLog(file);
  const rows = await Promise.all([1, 2, 3].map(n => log.append('lead', 'message', { n })));
  expect(rows.map(row => row.seq)).toEqual([1, 2, 3]);
  const lines = (await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  expect(lines.map(row => row.payload.n)).toEqual([1, 2, 3]);
  expect(await Array.fromAsync(log.readAll())).toEqual(rows);
  expect((await new EventLog(file).append('lead', 'node/state', {})).seq).toBe(4);
});

test('appendEvent recovers from truncated last line', async () => {
  const file = await fixture();
  await writeFile(file, '{"ts":"2026-11-10T00:00:00Z","seq":1,"node":"lead","kind":"message","payload":{}}\n{"seq":');
  const log = new EventLog(file);
  expect((await log.append('lead', 'message', { recovered: true })).seq).toBe(2);
  expect((await Array.fromAsync(log.readAll())).map(row => row.seq)).toEqual([1, 2]);
  await writeFile(file, '{"ts":"2026-11-10T00:00:00Z","seq":1,"node":"lead","kind":"message","payload":{}}\n');
  expect((await log.append('lead', 'message', {})).seq).toBe(2);
});

test('truncate returns chars and more when over 600', () => {
  expect(truncate('a'.repeat(600))).toEqual({ text: 'a'.repeat(600) });
  expect(truncate('a'.repeat(601))).toEqual({ text: 'a'.repeat(600), chars: 601, more: expect.stringContaining('read more') });
  const unicode = truncate('😀'.repeat(601));
  expect(Array.from(unicode.text)).toHaveLength(600);
  expect(unicode.chars).toBe(601);
});

test('onAppend fires synchronously after write', async () => {
  const file = await fixture();
  const log = new EventLog(file);
  const seen: number[] = [];
  const stop = log.onAppend(row => seen.push(row.seq));
  const first = await log.append('lead', 'message', {});
  expect(seen).toEqual([first.seq]);
  expect((await readFile(file, 'utf8')).trim()).toBe(JSON.stringify(first));
  stop();
  await log.append('lead', 'message', {});
  expect(seen).toEqual([1]);
});
