import { spawn } from 'node:child_process';
import { expect, test } from 'vitest';

test('shim exits non-zero when socket missing', async () => {
  const path = `/tmp/baton-missing-${process.pid}.sock`;
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/shim/index.ts', '--node', 'lead', '--socket', path], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk.toString(); });
  const code = await new Promise<number | null>(resolve => child.on('close', resolve));
  expect(code).toBe(2);
  expect(stderr).toContain(path);
  expect(stderr).toContain('baton core socket not found');
});
