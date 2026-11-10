import { mkdtemp, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { loadPresets } from '../../src/core/preset.js';
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rename(dir, join(homedir(), '.Trash', `baton-preset-${Date.now()}-${dir.split('/').pop()}`)); });
test('loadPresets rejects lead with execution true', async () => {
  const dir = await mkdtemp('/tmp/bt-preset-'); dirs.push(dir);
  await writeFile(join(dir, 'lead.yaml'), 'persona: 路由\ntools: [delegate]\nrunner: claude\nexecution: true\n');
  await expect(loadPresets(dir)).rejects.toThrow('lead-execution-forbidden');
});
test('loadPresets requires builtins and loads configured tool subset', async () => {
  const presets = await loadPresets('examples/presets');
  expect(presets.get('lead')?.execution).toBe(false);
  expect(presets.get('lead')?.tools).not.toContain('report');
  expect(presets.get('worker')?.tools).toContain('report');
});
