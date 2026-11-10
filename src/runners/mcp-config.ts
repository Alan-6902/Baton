import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
export async function writeMcpConfig(dir: string, node: string, socketPath: string, cli: 'claude' | 'codex' | 'pi', command = 'baton', prefix: string[] = []): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${cli}-${node.replaceAll('/', '-')}.json`);
  await writeFile(file, JSON.stringify({ mcpServers: { baton: { command, args: [...prefix, 'mcp-shim', '--node', node, '--socket', socketPath] } } }), { mode: 0o600 });
  return file;
}
