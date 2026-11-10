import { expect, test } from 'vitest';
import { loadPresets } from '../../src/core/preset.js';
import { identityText } from '../../src/core/identity.js';
import { buildClaudeArgs } from '../../src/runners/claude.js';
import { ConsensusStore } from '../../src/consensus/store.js';
const node = { name: 'lead/a', parent: 'lead', preset: 'worker', runner: 'claude', depth: 1, children: [], state: 'idle' as const };
test('identityText for child mentions parent, name, lead and report/consensus_query only', async () => {
  const presets = await loadPresets('examples/presets');
  const text = identityText(node, presets.get('worker')!);
  expect(text).toContain('lead/a'); expect(text).toContain('lead');
  expect(text).toContain('report('); expect(text).toContain('consensus_query(');
});
test('identityText and spawn systemAppend never contain any consensus value', async () => {
  const presets = await loadPresets('examples/presets'), store = await ConsensusStore.load('examples/consensus');
  for (const name of ['lead', 'worker']) {
    const preset = presets.get(name)!;
    const text = identityText(name === 'lead' ? { ...node, name: 'lead', parent: undefined, depth: 0 } : node, preset);
    for (const topic of ['hr', 'env']) for (const row of store.query({ topic })) expect(text).not.toContain(row.value);
  }
});
test('lead spawn request sets disallowExecution true', async () => {
  const preset = (await loadPresets('examples/presets')).get('lead')!;
  const args = buildClaudeArgs({ cwd: '/work', prompt: '', systemAppend: identityText({ ...node, name: 'lead', parent: undefined }, preset), mcpConfigPath: '/cfg', disallowExecution: !preset.execution });
  expect(args[args.indexOf('--tools') + 1]).toBe('');
  expect(args).toContain('--disallowedTools');
});
