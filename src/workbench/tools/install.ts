import type { CliId } from '../schedule/types.js';

export type ToolId = 'graphifyy' | 'serena' | 'magpie' | 'tmux' | CliId;
export interface InstallPreview {
  readonly id: ToolId;
  readonly guidance: string;
  readonly requiresApproval: true;
  readonly state: 'preview';
}

const guidance: Readonly<Record<ToolId, string>> = Object.freeze({
  graphifyy: '核对 graphifyy 包和 graphify 命令；仅本地代码建图，确认后另行执行。',
  serena: '等待原生运行时核验；项目登记、启动和回环信任须单独确认。',
  magpie: '由原版 Magpie 管理模型与公共资源，先检查连接和宿主验证结果。',
  tmux: '核实本机 tmux 命令；仅为受控会话使用独立服务。',
  claude: '核对 Claude Code 版本、状态通道与根角色限制。',
  codex: '核对 Codex 版本和会话身份，不默认授予根角色。',
  pi: '核对 Pi 版本和精确会话标识。',
  agy: '核对 Antigravity CLI 版本和精确会话标识。',
});

export function planInstall(id: ToolId): InstallPreview {
  if (typeof id !== 'string' || !Object.hasOwn(guidance, id)) throw new Error('unsupported-tool');
  return Object.freeze({ id, guidance: guidance[id], requiresApproval: true, state: 'preview' });
}
