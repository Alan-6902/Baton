import { spawnCli, type Runner, type SpawnRequest } from './types.js';
export function buildPiArgs(req: SpawnRequest): string[] {
  const args = ['-p', '--mode', 'json', '--mcp-config', req.mcpConfigPath, '--append-system-prompt', req.systemAppend];
  if (req.model) args.push('--model', req.model);
  if (req.sessionId) args.push('--session-id', req.sessionId);
  // 保留 MCP，移除全部内置工具，而不是只用 deny 封几个写工具。
  if (req.disallowExecution) args.push('--no-builtin-tools', '--exclude-tools', 'bash,edit,write');
  return [...args, req.prompt];
}
export class PiRunner implements Runner {
  name = 'pi'; capabilities = { continuable: true, outputSchema: false, mcp: true, rootSafe: true };
  spawn(req: SpawnRequest) { return spawnCli(this.name, buildPiArgs(req), req); }
}
