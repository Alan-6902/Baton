import { NativeSession, type SessionHost } from './claude.js';

export const PI_VERSION = '1.7.0';

export class PiSession extends NativeSession {
  constructor(host: SessionHost) {
    super('pi', host, PI_VERSION);
  }

  protected startArgs() {
    // 新会话不使用可能打开旧会话的 --session-id，也不启用全文 JSON 流。
    return ['--mode', 'text'];
  }

  protected resumeArgs(nativeId: string) {
    // Pi 还接受路径和前缀；只传共用校验器已核实的完整原生 UUID。
    return ['--session', nativeId];
  }
}
