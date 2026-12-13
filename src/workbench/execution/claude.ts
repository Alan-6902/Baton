import { basename, isAbsolute, normalize } from 'node:path';
import type { CliAdapter, CliCapabilities, CliLaunchContext, CliResumeContext, RegisteredCommand } from './local.js';
import type { CliId } from '../schedule/types.js';
import type { Origin } from './tmux.js';

export interface SessionTarget extends CliResumeContext {
  readonly cli: CliId;
  // Claude 可预留 UUID；由宿主分配 ID 的 CLI 在取得确证前不能接续。
  readonly nativeId?: string;
  readonly workspaceBindingId: string;
  readonly rootSafe: boolean;
}

/** 由服务端注入已核验的可执行文件、能力和当前尝试的绑定；不接收来自界面的命令或授权字段。 */

export interface SessionHost {
  readonly executable: string;
  readonly version: string;
  capabilitiesFor(id: CliId, version: string): Readonly<CliCapabilities> | undefined;
  lookup(ctx: CliResumeContext): SessionTarget | undefined;
}

export const NO_CAPABILITIES: Readonly<CliCapabilities> = Object.freeze({
  discover: false, launch: false, exactResume: false, statusChannel: false,
  waitingUser: false, focusOrigin: false, rootSafe: false, gracefulStop: false,
});

const FULL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** 只构造命令，不读取会话记录、不直接执行。安装或帮助只说明参数形式，不授予能力。 */
export abstract class NativeSession implements CliAdapter {
  readonly id: CliId;
  readonly capabilities: Readonly<CliCapabilities>;
  readonly #executable: string;
  readonly #lookup: SessionHost['lookup'];

  protected constructor(id: CliId, host: SessionHost, supportedVersion: string) {
    this.id = id;
    this.#executable = host.executable;
    this.#lookup = host.lookup.bind(host);
    const known = host.version === supportedVersion && isAbsolute(host.executable) &&
      normalize(host.executable) === host.executable && basename(host.executable) === id &&
      !host.executable.includes('\0');
    const proof = known ? host.capabilitiesFor(id, host.version) : undefined;
    if (!proof) {
      this.capabilities = NO_CAPABILITIES;
      return;
    }
    const statusChannel = proof.statusChannel === true;
    this.capabilities = Object.freeze({
      discover: proof.discover === true,
      launch: proof.launch === true,
      exactResume: proof.exactResume === true,
      statusChannel,
      waitingUser: statusChannel && proof.waitingUser === true,
      focusOrigin: proof.focusOrigin === true,
      rootSafe: id === 'claude' && statusChannel && proof.rootSafe === true,
      gracefulStop: proof.gracefulStop === true,
    });
  }

  protected abstract startArgs(target: SessionTarget): readonly string[];
  protected abstract resumeArgs(nativeId: string, rootSafe: boolean): readonly string[];

  protected nativeId(target: SessionTarget): string {
    const id = target.nativeId;
    if (typeof id !== 'string' || id === target.sessionId || !FULL_UUID.test(id)) {
      throw new Error('native-session-unverified');
    }
    return id;
  }

  #target(ctx: CliResumeContext): SessionTarget {
    // 不把启动上下文中的状态授权和凭据文件位置传给会话来源。
    const { ref, workspaceRoot, sessionId } = ctx;
    const target = this.#lookup({ ref, workspaceRoot, sessionId });
    if (!target || target.cli !== this.id || typeof target.rootSafe !== 'boolean' ||
        !isAbsolute(workspaceRoot) || normalize(workspaceRoot) !== workspaceRoot || workspaceRoot.includes('\0') ||
        target.workspaceRoot !== workspaceRoot || !target.workspaceBindingId || !sessionId ||
        target.sessionId !== sessionId || target.ref.projectId !== ref.projectId || target.ref.runId !== ref.runId ||
        target.ref.taskId !== ref.taskId || target.ref.attemptId !== ref.attemptId) {
      throw new Error('session-binding-mismatch');
    }
    // 恢复上下文通常不携带角色，用服务端原绑定；显式声明时必须与它一致。
    const requestedRoot = 'rootSafe' in ctx ? ctx.rootSafe : target.rootSafe;
    if ((requestedRoot || target.rootSafe) && !this.capabilities.rootSafe) {
      throw new Error('root-execution-unsupported');
    }
    if (requestedRoot !== target.rootSafe) throw new Error('session-binding-mismatch');
    return target;
  }

  #command(target: SessionTarget, args: readonly string[]): RegisteredCommand {
    return Object.freeze({ executable: this.#executable, args: Object.freeze(args), cwd: target.workspaceRoot, interactive: true });
  }

  buildStartCommand(ctx: CliLaunchContext): RegisteredCommand {
    if (ctx.rootSafe && !this.capabilities.rootSafe) throw new Error('root-execution-unsupported');
    if (!this.capabilities.launch) throw new Error('launch-unavailable');
    const target = this.#target(ctx);
    if (target.rootSafe !== ctx.rootSafe) throw new Error('session-binding-mismatch');
    return this.#command(target, this.startArgs(target));
  }

  #resume(ctx: CliResumeContext) {
    if (!this.capabilities.exactResume) throw new Error('resume-unavailable');
    const target = this.#target(ctx);
    const nativeId = this.nativeId(target);
    const command = this.#command(target, this.resumeArgs(nativeId, target.rootSafe));
    return { nativeId, command, target };
  }

  buildResumeCommand(ctx: CliResumeContext): RegisteredCommand {
    return this.#resume(ctx).command;
  }

  // 用户显式按 ID 恢复与回到存活的 tmux 窗格是两个入口。只传原生 ID 给校验器。
  resumeOrigin(ctx: CliResumeContext, workspaceBindingId: string): Origin {
    const { nativeId, command, target } = this.#resume(ctx);
    if (target.workspaceBindingId !== workspaceBindingId) throw new Error('session-binding-mismatch');
    return {
      kind: 'resume-by-id', ref: Object.freeze({ ...target.ref }),
      resume: { sessionId: nativeId, workspaceBindingId, executable: command.executable, argv: command.args },
    };
  }
}

export const CLAUDE_VERSION = '2.1.346';
const ROOT_RESTRICTIONS = ['--tools', '', '--strict-mcp-config'] as const;

export class ClaudeSession extends NativeSession {
  constructor(host: SessionHost) {
    super('claude', host, CLAUDE_VERSION);
  }

  protected startArgs(target: SessionTarget) {
    return ['--session-id', this.nativeId(target), ...(target.rootSafe ? ROOT_RESTRICTIONS : [])];
  }

  protected resumeArgs(nativeId: string, rootSafe: boolean) {
    return ['--resume', nativeId, ...(rootSafe ? ROOT_RESTRICTIONS : [])];
  }
}
