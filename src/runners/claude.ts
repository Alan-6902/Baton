import { spawnCli, type Runner, type SpawnRequest } from './types.js';
export function buildClaudeArgs(req: SpawnRequest): string[] {
  // stream-json 需要 verbose；plan 不是沙箱；根只保留显式 MCP 协作工具。
  const args = ['-p', req.prompt, '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--mcp-config', req.mcpConfigPath, '--append-system-prompt', req.systemAppend];
  if (req.model) { if (!req.model.startsWith('claude-')) throw new Error('model-full-name-required'); args.push('--model', req.model); }
  if (req.outputSchema) args.push('--json-schema', JSON.stringify(req.outputSchema));
  if (req.sessionId) args.push('--resume', req.sessionId);
  if (req.disallowExecution) args.push('--tools', '', '--disallowedTools', 'Edit Write MultiEdit NotebookEdit Bash');
  return args;
}
export class ClaudeRunner implements Runner {
  name = 'claude'; capabilities = { continuable: true, outputSchema: true, mcp: true, rootSafe: true };
  spawn(req: SpawnRequest) { return spawnCli(this.name, buildClaudeArgs(req), req); }
}
