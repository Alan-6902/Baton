import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ClaudeSession, type SessionHost, type SessionTarget } from '../../src/workbench/execution/claude.js';
import { CodexSession } from '../../src/workbench/execution/codex.js';
import { LocalExecutor, type CliAdapter, type CliLaunchContext } from '../../src/workbench/execution/local.js';
import { createStatusChannel } from '../../src/workbench/execution/status-channel.js';
import { focusOrigin } from '../../src/workbench/execution/tmux.js';
import { createTestTempSandbox } from '../helpers/temp-sandbox.js';

const temp = createTestTempSandbox();
afterAll(() => temp.cleanupRoot());
import { RUN_PLAN_SCHEMA_VERSION, type Claim } from '../../src/workbench/schedule/types.js';

const ref = { projectId: 'project-a', runId: 'run-a', taskId: 'task-a', attemptId: 'attempt-a' };
const nativeId = '0194d2e7-41cc-7632-a8ab-9524ea54ce08';
const localId = 'sess-9911bb00aa33';
const versions = { claude: '2.1.346', codex: '0.174.0' } as const;
type Client = keyof typeof versions;

function launch(workspaceRoot: string): CliLaunchContext {
  return {
    ref, workspaceRoot, sessionId: localId, roleId: 'developer', phase: 'dev', modelGroup: 'group-a',
    rootSafe: false, processEpoch: 1, statusSocketPath: '/private/isolated/status.sock',
    attemptKeyFilePath: '/private/isolated/key', bindingId: 'binding-a',
  };
}

// 只为本测试的命令构造器提供合成注册，不将其交给真实 CLI。
function fixture(id: Client, override: Partial<SessionTarget> = {}) {
  const target: SessionTarget = {
    cli: id, ref, workspaceRoot: '/private/isolated', workspaceBindingId: 'binding-a',
    sessionId: localId, nativeId, rootSafe: false, ...override,
  };
  const host: SessionHost = {
    executable: `/private/isolated/${id}`, version: versions[id],
    capabilitiesFor: () => ({
      discover: true, launch: true, exactResume: true, statusChannel: true, waitingUser: true,
      focusOrigin: true, gracefulStop: true, rootSafe: true,
    }),
    lookup: () => target,
  };
  return { host, target };
}

const clients = [
  { id: 'claude', Session: ClaudeSession, flag: '--resume' },
  { id: 'codex', Session: CodexSession, flag: 'resume' },
] as const;

describe('checkSession', () => {
  const script = new URL('../../scripts/workbench/session-check.mjs', import.meta.url);
  for (const { id } of clients) {
    it(`${id} 只以伪进程验证参数和状态，不把夹具当作真实验证`, async () => {
      const { checkSession } = await import(script.href);
      const result = await checkSession(id, 'fixture', { trashDir: await temp.ensureTrashDir() });
      expect(result).toEqual({
        id, mode: 'fixture', exactResume: true, events: ['running', 'waiting-user', 'succeeded'],
        nativeSession: 'unverified', nativeStatusChannel: 'unverified',
      });
    });
  }
  it('真实模式、任意程序和未经确认的输入都不能启动真实 CLI', async () => {
    const { checkSession } = await import(script.href);
    await expect(checkSession('codex', 'real')).rejects.toThrow('real-session-authorization-required');
    await expect(checkSession('claude', { approved: true })).rejects.toThrow('real-session-authorization-required');
    await expect(checkSession('/bin/sh')).rejects.toThrow('unsupported-cli');
  });
});

describe('exactSession', () => {
  for (const { id, Session, flag } of clients) {
    it(`${id} 只用已关联的完整原生 ID，丢失绑定时不退回最近会话`, async () => {
      const { host } = fixture(id);
      const session = new Session(host);
      const ctx = launch('/private/isolated');
      const command = session.buildResumeCommand(ctx);
      expect(command.args).toEqual([flag, nativeId]);
      expect(command.executable).toBe(host.executable);
      expect(command.cwd).toBe(ctx.workspaceRoot);
      expect(command.env).toBeUndefined();
      const resume = { executable: command.executable, argv: command.args, workspaceBindingId: 'binding-a' };
      // 任务 8 的恢复入口必须核对原生命令中的 ID，内部鉴别 ID 不能混用。
      expect((await focusOrigin({ kind: 'resume-by-id', ref, resume: { ...resume, sessionId: localId } })).status).toBe('unlocated');
      expect(await focusOrigin(session.resumeOrigin(ctx, 'binding-a'))).toMatchObject({
        status: 'resume-ready', sessionId: nativeId, userEntry: { argv: [flag, nativeId] },
      });
      expect(() => new Session({ ...host, lookup: () => undefined }).buildResumeCommand(ctx)).toThrow();
      expect(() => session.resumeOrigin(ctx, 'other-workspace')).toThrow();
      expect(() => new Session({ ...host, executable: '/bin/sh' }).buildResumeCommand(ctx)).toThrow();
    });

    it(`${id} 拒绝短 ID、选项、跨项目、跨尝试和错误来源`, () => {
      const ctx = launch('/private/isolated');
      for (const override of [
        { nativeId: '' }, { nativeId: '--last' }, { nativeId: 'abc123' }, { nativeId: localId },
        { nativeId: '%0' }, { nativeId: `${nativeId}\n` }, { nativeId: `${nativeId} --last` },
        { ref: { ...ref, projectId: 'other' } }, { ref: { ...ref, runId: 'other' } },
        { ref: { ...ref, taskId: 'other' } }, { ref: { ...ref, attemptId: 'other' } },
        { cli: 'pi' as const }, { sessionId: 'sess-other' }, { workspaceRoot: '/other' },
      ]) {
        expect(() => new Session(fixture(id, override).host).buildResumeCommand(ctx)).toThrow();
      }
    });

    it(`${id} 版本和安装不授予能力，未证实的状态及根权限保持关闭`, () => {
      const { host } = fixture(id);
      const ctx = launch('/private/isolated');
      for (const registration of [{ ...host, version: '0.0.0' }, { ...host, capabilitiesFor: () => undefined }]) {
        const session = new Session(registration);
        expect(session.capabilities).toMatchObject({ launch: false, exactResume: false, rootSafe: false, waitingUser: false, statusChannel: false });
        expect(() => session.buildStartCommand(ctx)).toThrow();
        expect(() => session.buildResumeCommand(ctx)).toThrow();
      }
      const noEvents = new Session({ ...host, capabilitiesFor: () => ({ ...host.capabilitiesFor(id, host.version)!, statusChannel: false }) });
      expect(noEvents.capabilities.waitingUser).toBe(false);
      expect(noEvents.capabilities.rootSafe).toBe(false);
    });

    it(`${id} 只构造受控的启动参数，不夹带通道凭据或模型组`, () => {
      const session = new Session(fixture(id).host);
      const ctx = launch('/private/isolated');
      const command = session.buildStartCommand(ctx);
      expect(command.args).toEqual(id === 'claude' ? ['--session-id', nativeId] : ['--cd', ctx.workspaceRoot]);
      expect(command.interactive).toBe(true);
      expect(command.env).toBeUndefined();
      expect(JSON.stringify(command)).not.toContain(ctx.attemptKeyFilePath);
      expect(JSON.stringify(command)).not.toContain(localId);
    });

    it(`${id} 取消只停止隔离的原子进程，不生成第二次启动或接续`, async () => {
      const root = await temp.makeDirReal('c9-');
      await chmod(root, 0o700);
      const work = join(root, 'work');
      await mkdir(work, { mode: 0o700 });
      const script = join(root, 'fake.mjs');
      await writeFile(script, 'setTimeout(() => process.exit(0), 3000);', { mode: 0o600 });
      const channel = await createStatusChannel(root);
      try {
        const { host, target } = fixture(id, { workspaceRoot: work });
        let starts = 0;
        let resumes = 0;
        const session = new Session({ ...host, lookup: ctx => ({ ...target, sessionId: ctx.sessionId }) });
        // 使用真实 LocalExecutor 和鉴别通道，但只允许启动本测试创建的自退程序。
        const adapter: CliAdapter = {
          id, capabilities: session.capabilities,
          buildStartCommand(ctx) {
            starts++;
            const command = session.buildStartCommand(ctx);
            return { executable: process.execPath, args: [script, ...command.args], cwd: work, interactive: false };
          },
          buildResumeCommand(ctx) { resumes++; return session.buildResumeCommand(ctx); },
        };
        const executor = new LocalExecutor({
          home: root, tmux: { homeDir: root, socketPath: join(root, 'unused.sock') },
          adapters: new Map([[id, adapter]]), workspaceRoots: new Map([['root', work]]), statusChannel: channel,
        });
        const claim: Claim = {
          ref, backend: 'local', cli: id, workspaceBindingId: 'root', workspaceKey: `ws-${createHash('sha256').update(work).digest('hex').slice(0, 16)}`,
          versions: { planSchemaVersion: RUN_PLAN_SCHEMA_VERSION, flowId: 'flow', flowVersion: '1', teamId: 'team', teamVersion: '1', rulesVersion: '1' },
          roleId: 'developer', roleInstanceId: 'developer-1', contextId: 'ctx', phase: 'dev', modelGroup: 'group-a', rootSafe: false,
          permissions: ['read'], readScopes: ['.'], writeScopes: [], ownerEpoch: 1, requestId: randomUUID(), claimedAt: Date.now(), fresh: true,
        };
        expect((await executor.start(claim)).state).toBe('delivered');
        const builtBeforeCancel = resumes;
        const stopped = await executor.cancel(ref);
        expect(stopped).toMatchObject({ state: 'cancelled', evidence: 'stop-proven', ref });
        expect(await executor.cancel(ref)).toEqual(stopped);
        expect([starts, resumes]).toEqual([1, builtBeforeCancel]);
        expect(channel.getBinding(ref.attemptId)).toBeUndefined();
      } finally {
        await channel.close({ revokeActiveBindings: true });
        await temp.removeOwned(root);
      }
    });
  }

  it('接续不能借助与原绑定相反的根角色声明绕过限制', () => {
    const root = { ...launch('/private/isolated'), rootSafe: true };
    const codex = new CodexSession(fixture('codex').host);
    expect(() => codex.buildResumeCommand(root)).toThrow('root-execution-unsupported');
    const claude = new ClaudeSession(fixture('claude').host);
    expect(() => claude.resumeOrigin(root, 'binding-a')).toThrow('session-binding-mismatch');
  });

  it('Codex 可由已授权服务发起新会话，未取得本次原生 ID 前不能续接', () => {
    const ctx = launch('/private/isolated');
    const { host, target } = fixture('codex', { nativeId: undefined });
    let current = target;
    const codex = new CodexSession({ ...host, lookup: () => current });
    expect(codex.buildStartCommand(ctx).args).toEqual(['--cd', ctx.workspaceRoot]);
    expect(() => codex.buildResumeCommand(ctx)).toThrow('native-session-unverified');
    current = { ...target, nativeId };
    expect(codex.buildResumeCommand(ctx).args).toEqual(['resume', nativeId]);
  });

  it('Codex 即使被误配也不能作为 rootSafe 根；Claude 根必须限制工具', () => {
    const ctx = { ...launch('/private/isolated'), rootSafe: true };
    const codex = new CodexSession(fixture('codex', { rootSafe: true }).host);
    expect(codex.capabilities.rootSafe).toBe(false);
    expect(() => codex.buildStartCommand(ctx)).toThrow('root-execution-unsupported');
    expect(() => codex.buildResumeCommand(ctx)).toThrow('root-execution-unsupported');
    const claude = new ClaudeSession(fixture('claude', { rootSafe: true }).host);
    expect(claude.buildStartCommand(ctx).args).toEqual(['--session-id', nativeId, '--tools', '', '--strict-mcp-config']);
    expect(claude.buildResumeCommand(ctx).args).toEqual(['--resume', nativeId, '--tools', '', '--strict-mcp-config']);
    expect(() => claude.buildStartCommand({ ...ctx, rootSafe: false })).toThrow();
  });
});
