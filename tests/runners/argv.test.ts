import { mkdtemp, readFile, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { buildClaudeArgs } from '../../src/runners/claude.js';
import { buildCodexArgs } from '../../src/runners/codex.js';
import { buildPiArgs } from '../../src/runners/pi.js';
import { writeMcpConfig } from '../../src/runners/mcp-config.js';
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rename(dir, join(homedir(), '.Trash', `baton-argv-${Date.now()}-${dir.split('/').pop()}`)); });
const req = { cwd: '/work', prompt: '任务', systemAppend: '身份', mcpConfigPath: '/cfg.json', disallowExecution: false };
test('claude argv snapshot with and without disallowExecution', () => {
  expect(buildClaudeArgs(req).join('|')).toMatchInlineSnapshot('"-p|任务|--output-format|stream-json|--verbose|--strict-mcp-config|--mcp-config|/cfg.json|--append-system-prompt|身份"');
  const root = buildClaudeArgs({ ...req, disallowExecution: true, sessionId: 'session' });
  expect(root).toContain('--tools'); expect(root[root.indexOf('--tools') + 1]).toBe('');
  expect(root).toContain('--disallowedTools'); expect(root).toContain('--resume');
});
test('codex argv snapshot', () => {
  expect(buildCodexArgs(req, ['-c', 'mcp_servers.baton.command="baton"'])).toEqual(['exec', '--json', '--skip-git-repo-check', '-c', 'mcp_servers.baton.command="baton"', '-c', 'developer_instructions="身份"', '任务']);
  expect(() => buildCodexArgs({ ...req, disallowExecution: true }, [])).toThrow('root-execution-unsupported');
  expect(buildCodexArgs({ ...req, sessionId: 'session' }, []).slice(-3)).toEqual(['resume', 'session', '任务']);
});
test('pi argv snapshot', () => {
  expect(buildPiArgs(req).join('|')).toMatchInlineSnapshot('"-p|--mode|json|--mcp-config|/cfg.json|--append-system-prompt|身份|任务"');
  expect(buildPiArgs({ ...req, disallowExecution: true })).toContain('--no-builtin-tools');
});
test('mcp config for claude/pi contains shim command with node and socket', async () => {
  const dir = await mkdtemp('/tmp/bt-config-'); dirs.push(dir);
  for (const cli of ['claude', 'pi'] as const) {
    const file = await writeMcpConfig(dir, 'lead/a', '/tmp/core.sock', cli);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ mcpServers: { baton: { command: 'baton', args: ['mcp-shim', '--node', 'lead/a', '--socket', '/tmp/core.sock'] } } });
  }
});
