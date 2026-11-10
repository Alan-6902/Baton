import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { resolvePaths } from '../../src/core/paths.js';

test('resolvePaths shards by sha256(cwd) and honours overrides', () => {
  const p = resolvePaths({ cwd: '/tmp/a' });
  expect(p.stateDir).toMatch(/by-workspace\/[0-9a-f]{16}$/);
  expect(p.socketPath).toBe(join(p.stateDir, 'core.sock'));
  expect(p.presetsDir).toBe(join(homedir(), '.config/baton/presets'));
  expect(resolvePaths({ cwd: '/tmp/a', configDir: '/x' }).consensusDir).toBe('/x/consensus');
  expect(resolvePaths({ cwd: '/tmp/b' }).stateDir).not.toBe(p.stateDir);
  expect(resolvePaths({ cwd: '/tmp/a', stateDir: '/state' }).eventsFile).toBe('/state/events.jsonl');
});
