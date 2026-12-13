import { NativeSession, type SessionHost, type SessionTarget } from './claude.js';

export const CODEX_VERSION = '0.174.0';

export class CodexSession extends NativeSession {
  constructor(host: SessionHost) {
    // 只读沙箱不能证明没有执行工具；任何版本都不能作为无执行权限的根。
    super('codex', host, CODEX_VERSION);
  }

  protected startArgs(target: SessionTarget) {
    // 原生会话号由 Codex 自己分配，不把 Baton 内部编号当成原生 ID。
    return ['--cd', target.workspaceRoot];
  }

  protected resumeArgs(nativeId: string) {
    return ['resume', nativeId];
  }
}
