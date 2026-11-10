import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface PathOptions {
  cwd: string;
  stateDir?: string;
  configDir?: string;
}

export function resolvePaths(opts: PathOptions) {
  const workspaceId = createHash('sha256').update(opts.cwd).digest('hex').slice(0, 16);
  const stateDir = opts.stateDir ?? join(homedir(), '.local/state/baton/by-workspace', workspaceId);
  const configDir = opts.configDir ?? join(homedir(), '.config/baton');
  return {
    stateDir,
    eventsFile: join(stateDir, 'events.jsonl'),
    socketPath: join(stateDir, 'core.sock'),
    consensusDir: join(configDir, 'consensus'),
    presetsDir: join(configDir, 'presets'),
  };
}
