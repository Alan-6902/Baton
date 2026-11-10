import { readFileSync } from 'node:fs';
import { spawnCli, type Runner, type SpawnRequest } from './types.js';
export function buildCodexArgs(req: SpawnRequest, config: string[]): string[] {
  // read-only 沙箱不移除 apply_patch；用户已决定 Codex 首版只作职能节点。
  if (req.disallowExecution) throw new Error('root-execution-unsupported');
  const args = ['exec', '--json', '--skip-git-repo-check', ...config, '-c', `developer_instructions=${JSON.stringify(req.systemAppend)}`];
  if (req.model) args.push('--model', req.model);
  if (req.sessionId) args.push('resume', req.sessionId);
  return [...args, req.prompt];
}
export class CodexRunner implements Runner {
  name = 'codex'; capabilities = { continuable: true, outputSchema: false, mcp: true, rootSafe: false };
  spawn(req: SpawnRequest) {
    const config = JSON.parse(readFileSync(req.mcpConfigPath, 'utf8')) as { mcpServers: { baton: { command: string; args: string[] } } };
    const server = config.mcpServers.baton;
    return spawnCli(this.name, buildCodexArgs(req, ['-c', `mcp_servers.baton.command=${JSON.stringify(server.command)}`, '-c', `mcp_servers.baton.args=${JSON.stringify(server.args)}`]), req);
  }
}
