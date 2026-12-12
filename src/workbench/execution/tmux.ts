import { execFile, execFileSync } from 'node:child_process';
import { accessSync, constants as fsConstants, lstatSync } from 'node:fs';
import { basename, dirname, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import type { Ref } from '../contracts.js';
import { checkPrivateDirectory } from '../storage.js';

const execFileAsync = promisify(execFile);

const DEFAULT_TMUX_BIN = '/opt/homebrew/bin/tmux';
const MAX_SOCKET_BYTES = 103;
const SAFE_EXEC_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const DISALLOWED_SHELLS = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'csh', 'tcsh', 'fish', 'osascript',
]);
const DISALLOWED_RESUME_FLAGS = new Set([
  '--last', '-l', '--continue', '-c', '--latest', '--recent',
]);
const PANE_FORMAT =
  '#{pid}\t#{session_id}\t#{session_name}\t#{window_id}\t#{pane_id}\t#{pane_pid}\t#{pane_dead}\t#{pane_dead_status}\t#{window_active}\t#{pane_active}';

export const FOCUS_STATUSES = Object.freeze([
  'focused',
  'selection-required',
  'resume-ready',
  'manual-entry-required',
  'tmux-unavailable',
  'unlocated',
] as const);

export const FOCUS_MODES = Object.freeze([
  'attach-origin',
  'resume-by-id',
  'coordinator-session',
  'user-entry',
] as const);

export const FOCUS_REASON_CODES = Object.freeze([
  'multiple-candidates',
  'pane-reused',
  'server-replaced',
  'pane-missing',
  'session-exited',
  'identity-mismatch',
  'socket-unavailable',
  'tmux-missing',
  'coordinator-missing',
  'invalid-resume-args',
  'unverifiable',
] as const);

export type FocusStatus = (typeof FOCUS_STATUSES)[number];
export type FocusMode = (typeof FOCUS_MODES)[number];
export type FocusReasonCode = (typeof FOCUS_REASON_CODES)[number];

export interface TmuxOriginBinding {
  readonly socketPath: string;
  readonly serverPid: number;
  readonly serverStartedAt: string;
  readonly sessionId: string;
  readonly sessionName: string;
  readonly windowId: string;
  readonly paneId: string;
  readonly panePid: number;
  readonly paneStartedAt: string;
  readonly projectId: string;
  readonly workspaceKey: string;
  readonly ref: Readonly<Ref>;
  readonly ownerEpoch: number;
  readonly instanceId: string;
  readonly processEpoch: number;
  readonly jumpRef?: string;
}

export interface UserEntryCommand {
  readonly mode: FocusMode;
  readonly executable: string;
  readonly argv: readonly string[];
}

export interface ResumeDescriptor {
  readonly sessionId: string;
  readonly executable: string;
  readonly argv: readonly string[];
  readonly workspaceBindingId: string;
}

export interface CoordinatorOrigin {
  readonly coordinatorSessionId: string;
  readonly workspaceBindingId: string;
  readonly projectId: string;
  readonly workspaceKey: string;
  readonly tmux?: TmuxOriginBinding;
}

export type Origin =
  | {
      readonly kind: 'tmux';
      readonly expectedProjectId: string;
      readonly expectedWorkspaceKey: string;
      readonly candidates: readonly TmuxOriginBinding[];
      readonly resumeOnExit?: ResumeDescriptor;
    }
  | {
      readonly kind: 'headless';
      readonly ref: Readonly<Ref>;
      readonly expectedProjectId: string;
      readonly expectedWorkspaceKey: string;
      readonly coordinator?: CoordinatorOrigin;
    }
  | {
      readonly kind: 'resume-by-id';
      readonly ref: Readonly<Ref>;
      readonly resume: ResumeDescriptor;
    }
  | {
      readonly kind: 'external-terminal';
      readonly ref: Readonly<Ref>;
      readonly projectId: string;
      readonly workspaceBindingId: string;
      readonly sessionId?: string;
      readonly entrySupported: boolean;
      readonly guidance: string;
    };

export interface FocusOriginOptions {
  readonly tmuxBin?: string;
  readonly homeDir?: string;
}

export interface TmuxGuidance {
  readonly prerequisite: 'tmux';
  readonly summary: string;
  readonly manualSteps: readonly string[];
  readonly takesOverUserTerminal: false;
}

export interface FocusResult {
  readonly status: FocusStatus;
  readonly mode?: FocusMode;
  readonly reasonCode?: FocusReasonCode;
  readonly verifiedActive?: boolean;
  readonly interactiveTerminal?: boolean;
  readonly matched?: {
    readonly socketPath: string;
    readonly serverPid: number;
    readonly sessionId: string;
    readonly windowId: string;
    readonly paneId: string;
    readonly panePid: number;
  };
  readonly candidates?: readonly {
    readonly sessionId: string;
    readonly windowId: string;
    readonly paneId: string;
    readonly jumpRef?: string;
    readonly attemptId: string;
  }[];
  readonly coordinatorSessionId?: string;
  readonly workspaceBindingId?: string;
  readonly sessionId?: string;
  readonly canResumeById?: boolean;
  readonly resumeAction?: UserEntryCommand;
  readonly userEntry?: UserEntryCommand;
  readonly guidance?: TmuxGuidance | string;
}

export interface TmuxPaneInspection {
  readonly status:
    | 'alive'
    | 'exited'
    | 'pane-reused'
    | 'server-replaced'
    | 'pane-missing'
    | 'socket-unavailable'
    | 'tmux-missing';
  readonly serverPid?: number;
  readonly panePid?: number;
  readonly paneStartedAt?: string;
  readonly exitStatus?: number;
  readonly windowActive?: boolean;
  readonly paneActive?: boolean;
}

export interface TmuxControllerConfig {
  readonly socketPath: string;
  readonly tmuxBin?: string;
  readonly homeDir: string;
}

export interface TmuxStartRequest {
  readonly config: TmuxControllerConfig;
  readonly sessionName: string;
  readonly cwd: string;
  readonly executable: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly projectId: string;
  readonly workspaceKey: string;
  readonly ref: Readonly<Ref>;
  readonly ownerEpoch: number;
  readonly instanceId: string;
  readonly processEpoch: number;
  readonly jumpRef?: string;
}

interface ParsedPaneRow {
  readonly serverPid: number;
  readonly sessionId: string;
  readonly sessionName: string;
  readonly windowId: string;
  readonly paneId: string;
  readonly panePid: number;
  readonly paneDead: boolean;
  readonly exitStatus?: number;
  readonly windowActive: boolean;
  readonly paneActive: boolean;
}

function buildCleanTmuxEnv(homeDir: string): NodeJS.ProcessEnv {
  // 显式丢弃继承的 TMUX / TMUX_PANE / TMUX_TMPDIR，绝不接触用户的默认 tmux 服务。
  return {
    PATH: SAFE_EXEC_PATH,
    HOME: homeDir,
    TERM: 'xterm-256color',
    LANG: 'C.UTF-8',
  };
}

function resolveTmuxBinary(custom?: string): string | undefined {
  const candidates = custom ? [custom] : [DEFAULT_TMUX_BIN, '/usr/local/bin/tmux', '/usr/bin/tmux'];
  for (const candidate of candidates) {
    if (!isAbsolute(candidate) || candidate.includes('\0')) continue;
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}

async function assertSafeSocketPath(socketPath: string): Promise<void> {
  if (!isAbsolute(socketPath) || socketPath.includes('\0') || Buffer.byteLength(socketPath) > MAX_SOCKET_BYTES) {
    throw new Error('invalid-tmux-socket');
  }
  await checkPrivateDirectory(dirname(socketPath));
  try {
    const info = lstatSync(socketPath);
    if (!info.isSocket() || info.uid !== process.getuid!()) {
      throw new Error('unsafe-tmux-socket');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function hasOwnedSocket(socketPath: string): boolean {
  if (!isAbsolute(socketPath) || socketPath.includes('\0')) return false;
  try {
    const info = lstatSync(socketPath);
    return info.isSocket() && info.uid === process.getuid!();
  } catch {
    return false;
  }
}

function parsePaneRow(line: string): ParsedPaneRow | undefined {
  const parts = line.split('\t');
  if (parts.length < 10) return undefined;
  const serverPid = Number(parts[0]);
  const panePid = Number(parts[5]);
  if (!Number.isSafeInteger(serverPid) || serverPid <= 0) return undefined;
  if (!Number.isSafeInteger(panePid) || panePid <= 0) return undefined;
  const paneDead = parts[6] === '1';
  const exitRaw = parts[7];
  const exitStatus = exitRaw !== '' && Number.isSafeInteger(Number(exitRaw)) ? Number(exitRaw) : undefined;
  return {
    serverPid,
    sessionId: parts[1],
    sessionName: parts[2],
    windowId: parts[3],
    paneId: parts[4],
    panePid,
    paneDead,
    exitStatus,
    windowActive: parts[8] === '1',
    paneActive: parts[9] === '1',
  };
}

// 仅查询进程 PID 与启动时间，绝不读取命令行参数（args/command），防止泄露任何外部进程参数。
export function readProcessStartTime(pid: number): string | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  try {
    const output = execFileSync('/bin/ps', ['-o', 'pid=,lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { PATH: '/bin:/usr/bin', LANG: 'C', LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!output) return undefined;
    const match = output.match(/^(\d+)\s+(.+)$/);
    if (!match || Number(match[1]) !== pid) return undefined;
    return match[2].replace(/\s+/g, ' ').trim();
  } catch {
    return undefined;
  }
}

export function isSameProcessAlive(pid: number, expectedStartedAt: string): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !expectedStartedAt) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const actual = readProcessStartTime(pid);
  return actual !== undefined && actual === expectedStartedAt;
}

async function execIsolatedTmux(
  tmuxBin: string,
  socketPath: string,
  homeDir: string,
  args: readonly string[],
): Promise<string> {
  // 永远显式传入 -S <专属绝对 socket> 与 -f /dev/null，绝不接触默认 tmux 服务或用户配置文件。
  const { stdout } = await execFileAsync(
    tmuxBin,
    ['-S', socketPath, '-f', '/dev/null', ...args],
    {
      env: buildCleanTmuxEnv(homeDir),
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    },
  );
  return stdout.trim();
}

function validateResumeDescriptor(resume: ResumeDescriptor): UserEntryCommand | undefined {
  if (!ID_PATTERN.test(resume.sessionId) || !ID_PATTERN.test(resume.workspaceBindingId)) {
    return undefined;
  }
  if (!isAbsolute(resume.executable) || resume.executable.includes('\0')) return undefined;
  if (DISALLOWED_SHELLS.has(basename(resume.executable))) return undefined;
  if (resume.argv.length === 0) return undefined;
  let containsExactSessionId = false;
  for (const arg of resume.argv) {
    if (arg.includes('\0')) return undefined;
    if (DISALLOWED_RESUME_FLAGS.has(arg)) return undefined;
    if (arg === resume.sessionId) containsExactSessionId = true;
  }
  if (!containsExactSessionId) return undefined;
  return {
    mode: 'resume-by-id',
    executable: resume.executable,
    argv: Object.freeze([...resume.argv]),
  };
}

function makeTmuxGuidance(): TmuxGuidance {
  return Object.freeze({
    prerequisite: 'tmux',
    summary: '未检测到受支持的 tmux 可执行文件，无法自动附着或定位原交互会话。',
    manualSteps: Object.freeze([
      '在当前机器通过受支持的包管理器手动安装 tmux',
      '安装完成后回到 Baton 复查项目工具环境，再按原会话入口重新打开',
    ]),
    takesOverUserTerminal: false,
  });
}

export async function startTmuxSession(request: TmuxStartRequest): Promise<TmuxOriginBinding> {
  const tmuxBin = resolveTmuxBinary(request.config.tmuxBin);
  if (!tmuxBin) throw new Error('tmux-missing');
  await assertSafeSocketPath(request.config.socketPath);
  await checkPrivateDirectory(request.config.homeDir);

  if (!ID_PATTERN.test(request.sessionName)) throw new Error('invalid-session-name');
  if (!isAbsolute(request.executable) || DISALLOWED_SHELLS.has(basename(request.executable))) {
    throw new Error('disallowed-executable');
  }

  const envArgs: string[] = [];
  for (const [key, value] of Object.entries(request.env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || value.includes('\0')) {
      throw new Error('invalid-env');
    }
    envArgs.push('-e', `${key}=${value}`);
  }

  const output = await execIsolatedTmux(
    tmuxBin,
    request.config.socketPath,
    request.config.homeDir,
    [
      'new-session',
      '-d',
      '-s',
      request.sessionName,
      '-c',
      request.cwd,
      '-P',
      '-F',
      PANE_FORMAT,
      ...envArgs,
      '--',
      request.executable,
      ...request.args,
    ],
  );

  const row = parsePaneRow(output);
  if (!row) throw new Error('tmux-launch-unparseable');

  // 立即采集服务进程和窗格根进程启动时间，并开启 remain-on-exit 便于准确观察自然退出。
  const serverStartedAt = readProcessStartTime(row.serverPid) ?? '';
  const paneStartedAt = readProcessStartTime(row.panePid) ?? '';
  try {
    await execIsolatedTmux(
      tmuxBin,
      request.config.socketPath,
      request.config.homeDir,
      ['set-option', '-p', '-t', row.paneId, 'remain-on-exit', 'on'],
    );
  } catch {
    // 若极短生命周期进程在设置前已退出，不影响已记录的绑定结构。
  }

  return Object.freeze({
    socketPath: request.config.socketPath,
    serverPid: row.serverPid,
    serverStartedAt,
    sessionId: row.sessionId,
    sessionName: row.sessionName,
    windowId: row.windowId,
    paneId: row.paneId,
    panePid: row.panePid,
    paneStartedAt,
    projectId: request.projectId,
    workspaceKey: request.workspaceKey,
    ref: Object.freeze({ ...request.ref }),
    ownerEpoch: request.ownerEpoch,
    instanceId: request.instanceId,
    processEpoch: request.processEpoch,
    ...(request.jumpRef !== undefined ? { jumpRef: request.jumpRef } : {}),
  });
}

export async function inspectTmuxPane(
  binding: TmuxOriginBinding,
  options?: FocusOriginOptions,
): Promise<TmuxPaneInspection> {
  const tmuxBin = resolveTmuxBinary(options?.tmuxBin);
  if (!tmuxBin) return { status: 'tmux-missing' };
  if (!hasOwnedSocket(binding.socketPath)) return { status: 'socket-unavailable' };

  const homeDir = options?.homeDir ?? dirname(binding.socketPath);
  let output: string;
  try {
    output = await execIsolatedTmux(tmuxBin, binding.socketPath, homeDir, [
      'list-panes',
      '-a',
      '-F',
      PANE_FORMAT,
    ]);
  } catch {
    return { status: 'socket-unavailable' };
  }

  if (!output) return { status: 'socket-unavailable' };
  const rows = output
    .split('\n')
    .map(parsePaneRow)
    .filter((row): row is ParsedPaneRow => row !== undefined);
  if (rows.length === 0) return { status: 'socket-unavailable' };

  const currentServerPid = rows[0].serverPid;
  const currentServerStartedAt = readProcessStartTime(currentServerPid);
  if (
    currentServerPid !== binding.serverPid ||
    !binding.serverStartedAt ||
    currentServerStartedAt !== binding.serverStartedAt
  ) {
    return { status: 'server-replaced', serverPid: currentServerPid };
  }

  const matched = rows.find(
    row =>
      row.sessionId === binding.sessionId &&
      row.windowId === binding.windowId &&
      row.paneId === binding.paneId,
  );
  if (!matched) {
    return { status: 'pane-missing', serverPid: currentServerPid };
  }

  if (matched.panePid !== binding.panePid) {
    return {
      status: 'pane-reused',
      serverPid: currentServerPid,
      panePid: matched.panePid,
      paneStartedAt: readProcessStartTime(matched.panePid),
    };
  }

  if (matched.paneDead) {
    return {
      status: 'exited',
      serverPid: currentServerPid,
      panePid: matched.panePid,
      exitStatus: matched.exitStatus,
      windowActive: matched.windowActive,
      paneActive: matched.paneActive,
    };
  }

  const currentPaneStartedAt = readProcessStartTime(matched.panePid);
  if (!currentPaneStartedAt) {
    return {
      status: 'exited',
      serverPid: currentServerPid,
      panePid: matched.panePid,
    };
  }
  if (binding.paneStartedAt && currentPaneStartedAt !== binding.paneStartedAt) {
    return {
      status: 'pane-reused',
      serverPid: currentServerPid,
      panePid: matched.panePid,
      paneStartedAt: currentPaneStartedAt,
    };
  }

  return {
    status: 'alive',
    serverPid: currentServerPid,
    panePid: matched.panePid,
    paneStartedAt: currentPaneStartedAt,
    windowActive: matched.windowActive,
    paneActive: matched.paneActive,
  };
}

export async function killTmuxServer(config: TmuxControllerConfig): Promise<void> {
  const tmuxBin = resolveTmuxBinary(config.tmuxBin);
  if (!tmuxBin) return;
  if (!hasOwnedSocket(config.socketPath)) return;
  await checkPrivateDirectory(dirname(config.socketPath));
  try {
    await execIsolatedTmux(tmuxBin, config.socketPath, config.homeDir, ['kill-server']);
  } catch {
    // 专属服务已经退出时视为完成。
  }
}

export async function focusOrigin(
  origin: Origin,
  options?: FocusOriginOptions,
): Promise<FocusResult> {
  if (origin.kind === 'resume-by-id') {
    const resumeEntry = validateResumeDescriptor(origin.resume);
    if (!resumeEntry) {
      return { status: 'unlocated', reasonCode: 'invalid-resume-args' };
    }
    return {
      status: 'resume-ready',
      mode: 'resume-by-id',
      sessionId: origin.resume.sessionId,
      workspaceBindingId: origin.resume.workspaceBindingId,
      userEntry: resumeEntry,
    };
  }

  if (origin.kind === 'external-terminal') {
    if (
      !origin.entrySupported ||
      !ID_PATTERN.test(origin.projectId) ||
      !ID_PATTERN.test(origin.workspaceBindingId) ||
      !origin.guidance.trim()
    ) {
      return { status: 'unlocated', reasonCode: 'unverifiable' };
    }
    return {
      status: 'manual-entry-required',
      mode: 'user-entry',
      workspaceBindingId: origin.workspaceBindingId,
      ...(origin.sessionId !== undefined ? { sessionId: origin.sessionId } : {}),
      guidance: origin.guidance,
    };
  }

  if (origin.kind === 'headless') {
    if (!origin.coordinator) {
      return {
        status: 'unlocated',
        reasonCode: 'coordinator-missing',
        interactiveTerminal: false,
      };
    }
    if (
      origin.coordinator.projectId !== origin.expectedProjectId ||
      origin.coordinator.workspaceKey !== origin.expectedWorkspaceKey
    ) {
      return {
        status: 'unlocated',
        reasonCode: 'identity-mismatch',
        interactiveTerminal: false,
      };
    }
    if (origin.coordinator.tmux) {
      const delegated = await focusOrigin(
        {
          kind: 'tmux',
          expectedProjectId: origin.expectedProjectId,
          expectedWorkspaceKey: origin.expectedWorkspaceKey,
          candidates: [origin.coordinator.tmux],
        },
        options,
      );
      if (delegated.status !== 'focused') {
        return { ...delegated, interactiveTerminal: false };
      }
      return {
        ...delegated,
        mode: 'coordinator-session',
        coordinatorSessionId: origin.coordinator.coordinatorSessionId,
        workspaceBindingId: origin.coordinator.workspaceBindingId,
        interactiveTerminal: false,
      };
    }
    return {
      status: 'focused',
      mode: 'coordinator-session',
      coordinatorSessionId: origin.coordinator.coordinatorSessionId,
      workspaceBindingId: origin.coordinator.workspaceBindingId,
      interactiveTerminal: false,
    };
  }

  // kind === 'tmux'
  const tmuxBin = resolveTmuxBinary(options?.tmuxBin);
  if (!tmuxBin) {
    return {
      status: 'tmux-unavailable',
      reasonCode: 'tmux-missing',
      guidance: makeTmuxGuidance(),
    };
  }

  if (origin.candidates.length === 0) {
    return { status: 'unlocated', reasonCode: 'pane-missing' };
  }

  const validAlive: TmuxOriginBinding[] = [];
  let failureReason: FocusReasonCode | undefined;

  for (const candidate of origin.candidates) {
    if (
      candidate.projectId !== origin.expectedProjectId ||
      candidate.workspaceKey !== origin.expectedWorkspaceKey
    ) {
      failureReason ??= 'identity-mismatch';
      continue;
    }
    const inspected = await inspectTmuxPane(candidate, {
      tmuxBin,
      homeDir: options?.homeDir,
    });
    if (inspected.status === 'alive') {
      validAlive.push(candidate);
      continue;
    }
    if (inspected.status === 'pane-reused') failureReason = 'pane-reused';
    else if (inspected.status === 'server-replaced') failureReason ??= 'server-replaced';
    else if (inspected.status === 'exited') failureReason ??= 'session-exited';
    else if (inspected.status === 'pane-missing') failureReason ??= 'pane-missing';
    else if (inspected.status === 'socket-unavailable') failureReason ??= 'socket-unavailable';
    else failureReason ??= 'unverifiable';
  }

  if (validAlive.length >= 2) {
    return {
      status: 'selection-required',
      reasonCode: 'multiple-candidates',
      candidates: validAlive.map(item => ({
        sessionId: item.sessionId,
        windowId: item.windowId,
        paneId: item.paneId,
        ...(item.jumpRef !== undefined ? { jumpRef: item.jumpRef } : {}),
        attemptId: item.ref.attemptId,
      })),
    };
  }

  if (validAlive.length === 0) {
    const reasonCode = failureReason ?? 'unverifiable';
    if (reasonCode === 'session-exited' && origin.resumeOnExit) {
      const resumeAction = validateResumeDescriptor(origin.resumeOnExit);
      if (resumeAction) {
        return {
          status: 'unlocated',
          reasonCode,
          canResumeById: true,
          resumeAction,
        };
      }
    }
    return { status: 'unlocated', reasonCode };
  }

  const winner = validAlive[0];
  const homeDir = options?.homeDir ?? dirname(winner.socketPath);
  try {
    await execIsolatedTmux(tmuxBin, winner.socketPath, homeDir, [
      'select-window',
      '-t',
      winner.windowId,
    ]);
    await execIsolatedTmux(tmuxBin, winner.socketPath, homeDir, [
      'select-pane',
      '-t',
      winner.paneId,
    ]);
  } catch {
    return { status: 'unlocated', reasonCode: 'socket-unavailable' };
  }

  // 切焦点后再次回查核验确实成为活跃窗口与窗格，且进程未被中途替换。
  const confirmed = await inspectTmuxPane(winner, { tmuxBin, homeDir });
  if (confirmed.status !== 'alive' || !confirmed.windowActive || !confirmed.paneActive) {
    const reason: FocusReasonCode =
      confirmed.status === 'pane-reused'
        ? 'pane-reused'
        : confirmed.status === 'server-replaced'
          ? 'server-replaced'
          : 'unverifiable';
    return { status: 'unlocated', reasonCode: reason };
  }

  return {
    status: 'focused',
    mode: 'attach-origin',
    verifiedActive: true,
    interactiveTerminal: true,
    matched: {
      socketPath: winner.socketPath,
      serverPid: winner.serverPid,
      sessionId: winner.sessionId,
      windowId: winner.windowId,
      paneId: winner.paneId,
      panePid: winner.panePid,
    },
    userEntry: {
      mode: 'attach-origin',
      executable: tmuxBin,
      argv: ['-S', winner.socketPath, '-f', '/dev/null', 'attach-session', '-t', winner.sessionId],
    },
  };
}
