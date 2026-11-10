import { mkdtemp, rename, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { ConsensusStore } from '../../src/consensus/store.js';
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rename(dir, join(homedir(), '.Trash', `baton-consensus-${Date.now()}-${dir.split('/').pop()}`)); });
async function fixture(count = 2) {
  const dir = await mkdtemp(join(tmpdir(), 'baton-consensus-')); dirs.push(dir);
  const entries = count === 2 ? '- key: payday\n  value: 每月 10 日\n- key: work-hours\n  value: 10:00–19:00\n' : Array.from({ length: count }, (_, n) => `- key: key-${n}\n  value: value-${n}\n`).join('');
  await writeFile(join(dir, 'hr.yaml'), `---\ntopic: hr\n---\n${entries}`);
  return { store: await ConsensusStore.load(dir), dir };
}
test('query by key is case/width/space insensitive', async () => {
  const { store } = await fixture();
  for (const key of ['PayDay', 'ｐａｙｄａｙ', ' payday ']) expect(store.query({ key })[0]?.value).toBe('每月 10 日');
  expect(store.query({ key: 'missing' })).toEqual([]);
});
test('query by topic returns all entries with source file', async () => {
  const { store, dir } = await fixture();
  expect(store.query({ topic: 'hr' })).toEqual([
    { key: 'payday', value: '每月 10 日', source: join(dir, 'hr.yaml') },
    { key: 'work-hours', value: '10:00–19:00', source: join(dir, 'hr.yaml') },
  ]);
});
test('query with neither key nor topic throws query-required', async () => {
  const { store } = await fixture();
  expect(() => store.query({})).toThrow('query-required');
  expect(() => store.query({ key: '   ' })).toThrow('query-required');
});
test('topic over 50 entries throws topic-too-broad', async () => {
  const { store } = await fixture(51);
  expect(() => store.query({ topic: 'hr' })).toThrow('topic-too-broad');
  expect(store.query({ topic: 'hr', key: 'key-1' })).toHaveLength(1);
});
