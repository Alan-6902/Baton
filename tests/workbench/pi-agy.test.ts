import { createHash, randomUUID } from 'node:crypto';
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { adapterFor, capabilitiesFor } from '../../src/workbench/execution/capabilities.js';
import type { SessionHost, SessionTarget } from '../../src/workbench/execution/claude.js';
import { LocalExecutor, type CliAdapter, type CliLaunchContext } from '../../src/workbench/execution/local.js';
import { createStatusChannel } from '../../src/workbench/execution/status-channel.js';
import { focusOrigin } from '../../src/workbench/execution/tmux.js';
import { createTestTempSandbox } from '../helpers/temp-sandbox.js';

const temp = createTestTempSandbox();
afterAll(() => temp.cleanupRoot());
import { CLI_IDS, RUN_PLAN_SCHEMA_VERSION, type Claim, type CliId } from '../../src/workbench/schedule/types.js';

const profiles = [
  ['claude', '2.1.346', '--resume'],
  ['codex', '0.174.0', 'resume'],
  ['pi', '1.7.0', '--session'],
  ['agy', '1.5.30', '--conversation'],
] as const;
const ref = { projectId: 'proj', runId: 'run', taskId: 'task', attemptId: 'attempt' };
const nativeId = '0194d2e7-41cc-7632-a8ab-9524ea54ce08';
const ctx: CliLaunchContext = {
  ref, sessionId: 'sess-06b9f683c9d9', workspaceRoot: '/private/fixture', roleId: 'dev', phase: 'dev',
  modelGroup: 'group', rootSafe: false, statusSocketPath: '/private/fixture/status.sock',
  attemptKeyFilePath: '/private/fixture/attempt.key', bindingId: 'local-binding', processEpoch: 7,
};
const disabled = {
  discover: false, launch: false, exactResume: false, statusChannel: false,
  waitingUser: false, focusOrigin: false, rootSafe: false, gracefulStop: false,
};

// 合成服务端注册，绝不解析或运行用户机器上的同名程序。
function fixture(id: CliId, version: string, patch: Partial<SessionTarget> = {}): SessionHost {
  return {
    executable: `/private/fixture/${id}`, version,
    capabilitiesFor: () => ({
      discover: true, launch: true, exactResume: true, statusChannel: true,
      waitingUser: true, focusOrigin: true, rootSafe: true, gracefulStop: true,
    }),
    lookup: () => ({
      cli: id, ref, sessionId: ctx.sessionId, workspaceRoot: ctx.workspaceRoot,
      workspaceBindingId: 'root', nativeId, rootSafe: false, ...patch,
    }),
  };
}

describe('capabilityMatrix', () => {
  it('四种 CLI 仅识别精确登记版本，版本本身不能证明授权、事件或可操作性', () => {
    expect(profiles.map(([id]) => id)).toEqual(CLI_IDS);
    for (const [id, version] of profiles) {
      const known = capabilitiesFor(id, version);
      expect(known).toEqual({ ...disabled, discover: true });
      expect(Object.isFrozen(known)).toBe(true);
      expect(capabilitiesFor(id, `${version}-preview`)).toEqual(disabled);
      expect(capabilitiesFor(id, '')).toEqual(disabled);
    }
    expect(() => adapterFor('constructor' as CliId)).toThrow('unsupported-cli');
  });

  it('agy 无额外参数的新会话不把可能被 tmux 解释的路径交给启动器', () => {
    const { Session } = adapterFor('agy');
    const host = fixture('agy', '1.5.30');
    for (const executable of ['/private/two words/agy', '/private/a;b/agy', '/private/$name/agy']) {
      expect(() => new Session({ ...host, executable }).buildStartCommand(ctx)).toThrow('unsafe-executable');
    }
    expect(new Session(host).buildStartCommand(ctx).args).toEqual([]);
  });

  it('agy 未知版本不能借用其他版本的启动或接续证明', () => {
    const unknown = fixture('agy', '9.9.9');
    const lookup = vi.fn(unknown.lookup);
    const proof = vi.fn(unknown.capabilitiesFor);
    const host = { ...unknown, lookup, capabilitiesFor: proof };
    const { Session } = adapterFor('agy');
    const session = new Session(host);
    expect(capabilitiesFor('agy', host.version, host)).toEqual(disabled);
    expect(capabilitiesFor('agy', '1.5.30', host)).toEqual(disabled);
    expect(session.capabilities).toEqual(disabled);
    expect(() => session.buildStartCommand(ctx)).toThrow('launch-unavailable');
    expect(() => session.buildResumeCommand(ctx)).toThrow('resume-unavailable');
    expect(lookup).not.toHaveBeenCalled();
    expect(proof).not.toHaveBeenCalled();
  });

  for (const [id, version, flag] of profiles) {
    it(`${id} 只从同一映射选择匹配的适配器，显式恢复按可信原生 ID 定位`, async () => {
      const host = fixture(id, version);
      const entry = adapterFor(id);
      expect(entry.version).toBe(version);
      const session = new entry.Session(host);
      expect(session.id).toBe(id);
      expect(session.capabilities).toEqual(capabilitiesFor(id, version, host));
      expect(session.capabilities).toMatchObject({
        launch: true, exactResume: true, statusChannel: true, waitingUser: true,
        focusOrigin: true, gracefulStop: true, rootSafe: id === 'claude',
      });
      const start = session.buildStartCommand(ctx);
      expect(start).toMatchObject({ executable: host.executable, cwd: ctx.workspaceRoot, interactive: true });
      expect(start.args).not.toContain(flag);
      const command = session.buildResumeCommand(ctx);
      expect(command.args).toEqual([flag, nativeId]);
      expect(command.env).toBeUndefined();
      expect(await focusOrigin(session.resumeOrigin(ctx, 'root'))).toMatchObject({
        status: 'resume-ready', sessionId: nativeId, userEntry: { argv: [flag, nativeId] },
      });
      const unbound = new entry.Session(fixture(id, version, { ref: { ...ref, attemptId: 'older' } }));
      expect(() => unbound.buildResumeCommand(ctx)).toThrow('session-binding-mismatch');
    });

    it(`${id} 未确认状态源时不报告待答或根能力，不能从安装标志推断状态`, () => {
      const host = fixture(id, version);
      const facts = { ...host, capabilitiesFor: () => ({ ...host.capabilitiesFor(id, version)!, statusChannel: false }) };
      expect(capabilitiesFor(id, version, facts)).toEqual({
        discover: true, launch: true, exactResume: true, statusChannel: false,
        waitingUser: false, focusOrigin: true, rootSafe: false, gracefulStop: true,
      });
      expect(capabilitiesFor(id, version, { ...host, capabilitiesFor: () => undefined })).toEqual(disabled);
    });
  }

  for (const [id, version] of profiles.slice(2)) {
    it(`${id} 拒绝路径、短号、选择器、内部会话标识与根权限冒用`, () => {
      const { Session } = adapterFor(id);
      for (const invalid of [undefined, '', nativeId.slice(0, 8), `./${nativeId}`, `/tmp/${nativeId}.jsonl`,
        ctx.sessionId, '%0', '--continue', '--resume', `${nativeId}\n`, ` ${nativeId}`, `${nativeId} --last`]) {
        const session = new Session(fixture(id, version, { nativeId: invalid }));
        expect(() => session.buildResumeCommand(ctx)).toThrow('native-session-unverified');
      }
      const root = new Session(fixture(id, version, { rootSafe: true }));
      expect(root.capabilities.rootSafe).toBe(false);
      expect(() => root.buildStartCommand({ ...ctx, rootSafe: true })).toThrow('root-execution-unsupported');
      expect(() => root.buildResumeCommand(ctx)).toThrow('root-execution-unsupported');
    });

    it(`${id} 诊断仅验证伪进程与本次通道，不授予真实会话能力`, async () => {
      const { checkSession } = await import(new URL('../../scripts/workbench/session-check.mjs', import.meta.url).href);
      await expect(checkSession(id, 'fixture', { trashDir: await temp.ensureTrashDir() })).resolves.toEqual({
        id, mode: 'fixture', exactResume: true, events: ['running', 'waiting-user', 'succeeded'],
        nativeSession: 'unverified', nativeStatusChannel: 'unverified',
      });
      await expect(checkSession(id, 'real')).rejects.toThrow('real-session-authorization-required');
      expect(capabilitiesFor(id, version).statusChannel).toBe(false);
    });

    it(`${id} 无事件时自退伪程序即使退出码为 0 也不能推断成功`, async () => {
      const home = await temp.makeDirReal('p0-');
      await chmod(home, 0o700);
      const channel = await createStatusChannel(home);
      try {
        const script = join(home, 'silent.mjs');
        await writeFile(script, 'setTimeout(() => process.exit(0), 150);', { mode: 0o600 });
        const host = fixture(id, version);
        const { Session } = adapterFor(id);
        const session = new Session({
          ...host, capabilitiesFor: () => ({ ...disabled, discover: true, launch: true }),
          lookup: request => ({ ...request, cli: id, workspaceBindingId: 'root', rootSafe: false }),
        });
        const adapter: CliAdapter = {
          id, capabilities: session.capabilities,
          buildStartCommand(request) {
            const command = session.buildStartCommand(request);
            return { ...command, executable: process.execPath, args: [script, ...command.args], interactive: false };
          },
        };
        const executor = new LocalExecutor({
          home, statusChannel: channel, adapters: new Map([[id, adapter]]),
          workspaceRoots: new Map([['root', home]]), tmux: { homeDir: home, socketPath: join(home, 'unused.sock') },
        });
        const claim: Claim = {
          ref, backend: 'local', cli: id, workspaceBindingId: 'root', workspaceKey: `ws-${createHash('sha256').update(home).digest('hex').slice(0, 16)}`,
          versions: { planSchemaVersion: RUN_PLAN_SCHEMA_VERSION, flowId: 'flow', flowVersion: '1', teamId: 'team', teamVersion: '1', rulesVersion: '1' },
          roleId: 'dev', roleInstanceId: 'dev-1', contextId: 'context', phase: 'dev', modelGroup: 'group', rootSafe: false,
          permissions: ['read'], readScopes: ['.'], writeScopes: [], ownerEpoch: 1, requestId: randomUUID(), claimedAt: Date.now(), fresh: true,
        };
        expect((await executor.start(claim)).state).toBe('delivered');
        await vi.waitFor(async () => expect(await executor.inspectProcessPresence(ref)).toBe('exited'));
        expect(channel.getBinding(ref.attemptId)?.lastSeq()).toBe(0);
        expect(await executor.observe(ref)).toMatchObject({ state: 'unknown', evidence: 'unverified', seq: 0 });
      } finally {
        await channel.close({ revokeActiveBindings: true });
        await temp.removeOwned(home);
      }
    });
  }
});
