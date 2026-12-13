import { AGY_VERSION, AgySession } from './agy.js';
import { CLAUDE_VERSION, ClaudeSession, NO_CAPABILITIES, type NativeSession, type SessionHost } from './claude.js';
import { CODEX_VERSION, CodexSession } from './codex.js';
import { PI_VERSION, PiSession } from './pi.js';
import type { CliCapabilities } from './local.js';
import type { CliId } from '../schedule/types.js';

export type Capabilities = Readonly<CliCapabilities>;
type Adapter = Readonly<{ version: string; Session: new (host: SessionHost) => NativeSession }>;

const ADAPTERS: Readonly<Record<CliId, Adapter>> = Object.freeze({
  claude: Object.freeze({ version: CLAUDE_VERSION, Session: ClaudeSession }),
  codex: Object.freeze({ version: CODEX_VERSION, Session: CodexSession }),
  pi: Object.freeze({ version: PI_VERSION, Session: PiSession }),
  agy: Object.freeze({ version: AGY_VERSION, Session: AgySession }),
});
const DISCOVER_ONLY = Object.freeze({ ...NO_CAPABILITIES, discover: true });

export function adapterFor(id: CliId): Adapter {
  if (typeof id !== 'string' || !Object.hasOwn(ADAPTERS, id)) throw new Error('unsupported-cli');
  return ADAPTERS[id];
}

/** 精确版本只能识别适配器。操作能力必须另外来自本次运行的受信服务端注册。 */
export function capabilitiesFor(id: CliId, version: string, host?: SessionHost): Capabilities {
  const entry = adapterFor(id);
  if (entry.version !== version) return NO_CAPABILITIES;
  if (!host) return DISCOVER_ONLY;
  if (host.version !== version) return NO_CAPABILITIES;
  return new entry.Session(host).capabilities;
}
