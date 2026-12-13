import { NativeSession, type SessionHost } from './claude.js';

export const AGY_VERSION = '1.5.30';

export class AgySession extends NativeSession {
  constructor(host: SessionHost) {
    // tmux 可把无参数的单个程序名当作命令串。只接受无需转义的绝对路径。
    if (!/^\/[\p{L}\p{M}\p{N}._/@+-]+$/u.test(host.executable)) throw new Error('unsafe-executable');
    super('agy', host, AGY_VERSION);
  }

  protected startArgs() {
    // 使用受控工作目录，不切换到自动批准模式，也不隐式继续最近的会话。
    return [];
  }

  protected resumeArgs(nativeId: string) {
    return ['--conversation', nativeId];
  }
}
