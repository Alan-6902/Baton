// Serena 兼容 CLI：仅做参数解析、预览与安全拒绝/隔离演练，与 UI 共用同一 SerenaManager 受控策略；
// 不修改原 CLI 入口，不运行本机真实 serena-native，不写盘，白名单严格禁止 CLI 越权操作。
import type { SerenaManagementOperation } from './hosts.js';
import {
  SerenaManager,
  SERENA_MANAGEMENT_OPERATIONS,
  type ConfirmDecision,
  type Preview,
} from './manager.js';

export interface NativeCliContext {
  readonly manager?: SerenaManager;
  readonly confirm?: (preview: Preview) => Promise<ConfirmDecision>;
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
}

const OPERATION_SET = new Set<string>(SERENA_MANAGEMENT_OPERATIONS);
const WHITELIST_COMMANDS = new Set(['exempt', 'whitelist', 'exempt-add', 'exempt-remove']);
const FORBIDDEN_FLAGS = new Set([
  '--force',
  '-f',
  '--yes',
  '-y',
  '--skip-confirm',
  '--bypass',
  '--exec',
  '--shell',
  '--real',
  '--unlock',
  '--allow-real',
]);

interface ParsedArgs {
  readonly command: string;
  readonly root?: string;
  readonly action?: SerenaManagementOperation;
  readonly languages?: readonly string[];
  readonly json: boolean;
  readonly confirmFlag: boolean;
}

function parseNativeArgv(argv: readonly string[]): { ok: true; value: ParsedArgs } | { ok: false; code: string; message: string } {
  if (!Array.isArray(argv) || argv.length === 0) {
    return { ok: false, code: 'invalid-argv', message: '缺少子命令（支持 preview、register、start、stop、restart、unregister、reconcile-hosts）。' };
  }
  const command = argv[0]!;
  if (typeof command !== 'string' || command.length === 0 || /[\r\n\0]/.test(command)) {
    return { ok: false, code: 'invalid-argv', message: '非法子命令。' };
  }

  let root: string | undefined;
  let action: SerenaManagementOperation | undefined;
  let languages: string[] | undefined;
  let json = false;
  let confirmFlag = false;

  for (let i = 1; i < argv.length; i++) {
    const token = argv[i]!;
    if (typeof token !== 'string' || /[\r\n\0]/.test(token)) {
      return { ok: false, code: 'invalid-argv', message: '参数包含非法控制字符。' };
    }
    if (FORBIDDEN_FLAGS.has(token)) {
      return { ok: false, code: 'forbidden-flag', message: '检测到禁止使用的越权或绕过确认参数。' };
    }
    if (token === '--json') {
      if (json) return { ok: false, code: 'duplicate-flag', message: '检测到重复的命令行标志。' };
      json = true;
    } else if (token === '--confirm') {
      if (confirmFlag) return { ok: false, code: 'duplicate-flag', message: '检测到重复的命令行标志。' };
      confirmFlag = true;
    } else if (token === '--root') {
      if (root !== undefined) return { ok: false, code: 'duplicate-flag', message: '检测到重复的 --root 目标参数。' };
      const next = argv[++i];
      if (!next || next.startsWith('--')) {
        return { ok: false, code: 'missing-root', message: '--root 缺少项目绝对路径参数。' };
      }
      root = next;
    } else if (token === '--action') {
      if (action !== undefined) return { ok: false, code: 'duplicate-flag', message: '检测到重复的 --action 参数。' };
      const next = argv[++i];
      if (!next || !OPERATION_SET.has(next)) {
        return { ok: false, code: 'invalid-action', message: '--action 参数不在受控白名单内。' };
      }
      action = next as SerenaManagementOperation;
    } else if (token === '--languages') {
      if (languages !== undefined) return { ok: false, code: 'duplicate-flag', message: '检测到重复的 --languages 参数。' };
      const next = argv[++i];
      if (!next || next.startsWith('--')) {
        return { ok: false, code: 'invalid-languages', message: '--languages 缺少逗号分隔语言列表。' };
      }
      const parsedLangs = next.split(',').map((s: string) => s.trim()).filter(Boolean);
      if (parsedLangs.length === 0) {
        return { ok: false, code: 'invalid-languages', message: '--languages 不能为空。' };
      }
      languages = parsedLangs;
    } else {
      return { ok: false, code: 'unknown-flag', message: '检测到不支持的命令行参数。' };
    }
  }

  // 非 preview 子命令不允许再携带 --action，防止相互矛盾的双重动作声明
  if (command !== 'preview' && action !== undefined) {
    return { ok: false, code: 'conflicting-action', message: '具体动作子命令不可同时指定 --action 参数。' };
  }
  // preview 子命令不接受 --confirm
  if (command === 'preview' && confirmFlag) {
    return { ok: false, code: 'conflicting-action', message: '只读预览子命令不接受 --confirm 标志。' };
  }

  return {
    ok: true,
    value: { command, root, action, languages, json, confirmFlag },
  };
}

function formatPreviewText(preview: Preview): string {
  const lines = [
    `[隔离演练预览] 动作=${preview.action} 可确认=${preview.confirmable ? '是' : '否'} 真实管理=未启用`,
    `原因码=${preview.reasonCode} 指纹=${preview.fingerprint}`,
    `文件数=${preview.fileCount ?? '未知'}/${preview.maxFiles} 语言=${preview.languages.join(',') || '未识别'}`,
    `回环信任：${preview.loopbackTrustNotice}`,
  ];
  if (preview.javaCostNotice) lines.push(`Java 成本：${preview.javaCostNotice}`);
  lines.push(`缺来源原因（guidance-only）：${preview.missingSources.join(', ')}`);
  return lines.join('\n');
}

/**
 * 兼容旧 serena-native 命令行入口：与桌面 UI 严格共用同一 SerenaManager 策略，
 * 仅做参数解析、预览、受控确认演练与安全拒绝；永远不执行真实写入或外部命令。
 */
export async function runNative(argv: string[], context?: NativeCliContext): Promise<number> {
  const stdout = context?.stdout ?? (() => {});
  const stderr = context?.stderr ?? (() => {});
  const manager = context?.manager ?? new SerenaManager();

  const parsed = parseNativeArgv(argv);
  if (!parsed.ok) {
    stderr(`${parsed.code}: ${parsed.message}`);
    return 2;
  }

  const { command, root, action, languages, json } = parsed.value;

  if (WHITELIST_COMMANDS.has(command)) {
    // 直接走 SerenaManager 策略门禁拒绝白名单 CLI 越权（零磁盘探测，不传占位路径，无同分支三元式）
    const mappedOp: SerenaManagementOperation = command === 'exempt-remove' ? 'exempt-remove' : 'exempt-add';
    const check = await manager.preview('', { action: mappedOp, origin: 'cli' });
    stderr(`${check.reasonCode}: 白名单仅允许通过受权桌面 UI 逐项确认展示边界，CLI 命令不可越权修改。`);
    return 3;
  }

  if (command === 'preview') {
    if (!root) {
      stderr('missing-root: preview 子命令必须显式指定 --root <规范绝对路径>。');
      return 2;
    }
    const targetOp: SerenaManagementOperation = action ?? 'register';
    const preview = await manager.preview(root, { action: targetOp, origin: 'cli', languages });
    if (!preview.confirmable) {
      stderr(`${preview.reasonCode}: 预览未通过安全门禁（隔离演练模式，真实管理未启用）。`);
      return 3;
    }
    stdout(json ? JSON.stringify(preview) : formatPreviewText(preview));
    return 0;
  }

  if (!OPERATION_SET.has(command)) {
    stderr('unknown-command: 不支持的子命令。');
    return 2;
  }

  if (!root) {
    stderr('missing-root: 管理动作子命令必须显式指定 --root <规范绝对路径>。');
    return 2;
  }

  const operation = command as SerenaManagementOperation;
  const preview = await manager.preview(root, { action: operation, origin: 'cli', languages });
  if (!preview.confirmable || !preview.canonicalRoot || !preview.project) {
    stderr(`${preview.reasonCode}: 动作 ${operation} 未通过前置门禁，已拒绝。`);
    return 3;
  }

  // 即使传入 --confirm 标志，缺少显式交互逐项确认回调也绝不放行或伪造批准。
  if (typeof context?.confirm !== 'function') {
    stderr('approval-missing: 仅传命令行标志不产生授权，必须完成逐项确认（且当前仅为隔离演练，真实管理未启用）。');
    return 3;
  }

  let decision: ConfirmDecision;
  try {
    decision = await context.confirm(preview);
  } catch {
    stderr('cancelled: 逐项确认中断，未执行任何变更。');
    return 3;
  }

  const issued = await manager.confirm(preview, decision);
  if (!issued.ok) {
    stderr(`${issued.reasonCode}: ${issued.status === 'cancelled' ? '已取消确认，未执行变更。' : '逐项确认未通过，已拒绝。'}`);
    return 3;
  }

  const result = await manager.execute(
    {
      kind: operation,
      root: preview.canonicalRoot,
      project: preview.project,
      origin: 'cli',
    },
    issued.approval,
  );

  if (!result.ok) {
    stderr(`${result.reasonCode}: ${result.notice}`);
    return 3;
  }

  stdout(
    json
      ? JSON.stringify(result)
      : `[隔离演练通过] 动作=${result.action} 状态=${result.status} 真实生效=否 写入次数=0\n${result.notice}`,
  );
  return 0;
}
