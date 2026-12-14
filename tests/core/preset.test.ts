import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, expect, test } from 'vitest';
import { loadPresets } from '../../src/core/preset.js';
import { createTestTempSandbox } from '../helpers/temp-sandbox.js';
const temp = createTestTempSandbox();
afterEach(() => temp.cleanupTracked());
afterAll(() => temp.cleanupRoot());
test('loadPresets rejects lead with execution true', async () => {
  const dir = await temp.makeDir('preset-');
  await writeFile(join(dir, 'lead.yaml'), 'persona: 路由\ntools: [delegate]\nrunner: claude\nexecution: true\n');
  await expect(loadPresets(dir)).rejects.toThrow('lead-execution-forbidden');
});
test('loadPresets requires builtins and loads configured tool subset', async () => {
  const presets = await loadPresets('examples/presets');
  expect(presets.get('lead')?.execution).toBe(false);
  expect(presets.get('lead')?.tools).not.toContain('report');
  expect(presets.get('worker')?.tools).toContain('report');
});
