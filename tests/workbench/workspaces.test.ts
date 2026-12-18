import { createHmac } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { mount } from '../../desktop/ui/app.js';
import { dispatchAction } from '../../desktop/ui/commands.js';
import { IPC_VERSION } from '../../src/workbench/ipc.js';
import { createWorkspaceDesktopHandlers, serveWorkbench, type ServiceHandle } from '../../src/workbench/service.js';
import {
  createWorkspaceService,
  formatSafeWorkspaceLocation,
  ORCA_PREVIEW_MAX_TOTAL_TIMEOUT_MS,
  ORCA_REPO_LIST_TIMEOUT_MS,
  ORCA_WORKTREE_LIST_TIMEOUT_MS,
  projectIdForRealRoot,
  UNSELECTED_PROJECT_ID,
  UNSELECTED_ROOT_BINDING_ID,
  workspaceKeyForRealRoot,
  type OrcaCliAdapter,
  type OrcaCliExecOptions,
} from '../../src/workbench/workspaces.js';
import { createTestTempSandbox } from '../helpers/temp-sandbox.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

const temp = createTestTempSandbox();
afterAll(() => temp.cleanupRoot());

// 极简内存 DOM（与 app-icon.test.ts 一致）
class LightEvent {
  readonly type: string;
  readonly key?: string;
  defaultPrevented = false;
  constructor(type: string, opts: { key?: string } = {}) {
    this.type = type;
    this.key = opts.key;
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

class LightElement {
  readonly tagName: string;
  readonly ownerDocument: LightDocument;
  parentNode: LightElement | null = null;
  children: LightElement[] = [];
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  disabled = false;
  checked = false;
  scrollTop = 0;
  private text = '';
  private listeners = new Map<string, Array<(e: any) => void>>();

  constructor(doc: LightDocument, tag: string) {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
  }
  get className(): string {
    return this.attrs.get('class') ?? '';
  }
  set className(val: string) {
    this.attrs.set('class', val);
  }
  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  set id(val: string) {
    this.attrs.set('id', val);
  }
  get textContent(): string {
    if (this.children.length === 0) return this.text;
    return this.text + this.children.map(c => c.textContent).join('');
  }
  set textContent(val: string) {
    this.children = [];
    this.text = String(val ?? '');
  }
  setAttribute(name: string, val: string): void {
    this.attrs.set(name, String(val));
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      this.dataset[camel] = String(val);
    }
  }
  getAttribute(name: string): string | null {
    if (name === 'disabled') return this.disabled ? '' : null;
    return this.attrs.get(name) ?? null;
  }
  appendChild(child: LightElement | { nodeType: 3; textContent: string }): void {
    if ('nodeType' in child && child.nodeType === 3) {
      this.text += child.textContent;
      return;
    }
    const el = child as LightElement;
    el.parentNode = this;
    this.children.push(el);
  }
  replaceChildren(...nodes: Array<LightElement | { nodeType: 3; textContent: string }>): void {
    this.children = [];
    this.text = '';
    for (const node of nodes) this.appendChild(node);
  }
  addEventListener(type: string, fn: (e: any) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatchEvent(ev: LightEvent): void {
    if ((ev.type === 'click' || ev.type === 'change') && this.disabled) return;
    if (ev.type === 'change' && this.tagName === 'INPUT' && this.getAttribute('type') === 'checkbox') {
      this.checked = !this.checked;
    }
    for (const fn of this.listeners.get(ev.type) ?? []) fn(ev);
  }
  click(): void {
    this.dispatchEvent(new LightEvent('click'));
  }
  toggleChange(): void {
    this.dispatchEvent(new LightEvent('change'));
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
  }
  matches(selector: string): boolean {
    const attrMatches = [...selector.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
    const withoutAttrs = selector.replace(/\[[^\]]+\]/g, '');
    const tagPart = withoutAttrs.replace(/#[^\s.#[]+/g, '').replace(/\.[^\s.#[]+/g, '').trim();
    const idMatch = withoutAttrs.match(/#([^\s.#[]+)/);
    const classMatches = [...withoutAttrs.matchAll(/\.([^\s.#[]+)/g)].map(m => m[1]);
    if (tagPart && this.tagName !== tagPart.toUpperCase()) return false;
    if (idMatch && this.id !== idMatch[1]) return false;
    const classes = this.className.split(/\s+/).filter(Boolean);
    for (const cls of classMatches) if (!classes.includes(cls)) return false;
    for (const [, name, expected] of attrMatches) {
      const val = this.getAttribute(name);
      if (expected === undefined ? val === null : val !== expected) return false;
    }
    return true;
  }
  querySelectorAll(selector: string): LightElement[] {
    const out: LightElement[] = [];
    const walk = (node: LightElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): LightElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class LightDocument {
  activeElement: LightElement | null = null;
  createElement(tag: string): LightElement {
    return new LightElement(this, tag);
  }
  createElementNS(_ns: string, tag: string): LightElement {
    return new LightElement(this, tag);
  }
  createTextNode(text: string): { nodeType: 3; textContent: string } {
    return { nodeType: 3, textContent: text };
  }
  querySelector(): LightElement | null {
    return null;
  }
}

async function makeGitRepo(parent: string, name: string, branch = 'main'): Promise<string> {
  const dir = join(parent, name);
  await fs.mkdir(join(dir, '.git'), { recursive: true });
  await fs.writeFile(join(dir, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`, 'utf8');
  return fs.realpath(dir);
}

async function makeGitWorktree(mainRepo: string, wtParent: string, wtDirName: string, wtName: string, branch: string): Promise<string> {
  const gitWorktreeDir = join(mainRepo, '.git', 'worktrees', wtName);
  await fs.mkdir(gitWorktreeDir, { recursive: true });
  await fs.writeFile(join(gitWorktreeDir, 'HEAD'), `ref: refs/heads/${branch}\n`, 'utf8');
  const wtDir = join(wtParent, wtDirName);
  await fs.mkdir(wtDir, { recursive: true });
  await fs.writeFile(join(wtDir, '.git'), `gitdir: ${gitWorktreeDir}\n`, 'utf8');
  return fs.realpath(wtDir);
}

async function createWorkbenchSocketStack(opts: {
  home?: string;
  currentHome?: string;
  orca?: OrcaCliAdapter;
  now?: () => number;
  previewTtlMs?: number;
  picker?: () => Promise<{ cancelled: true } | { cancelled: false; path: string }>;
} = {}) {
  const home = opts.home ?? await temp.makeDir('ws-svc-');
  const workspaces = createWorkspaceService(home, {
    currentHome: opts.currentHome,
    orca: opts.orca,
    now: opts.now,
    previewTtlMs: opts.previewTtlMs,
  });
  const service: ServiceHandle = await serveWorkbench(home, {}, {
    desktop: createWorkspaceDesktopHandlers(workspaces),
  });
  const key = await fs.readFile(join(home, 'workbench.key'));

  async function sendRaw(reqObj: Record<string, unknown>): Promise<Record<string, unknown>> {
    const socket: Socket = connect(service.socketPath);
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
    try {
      const challengeMsg = JSON.parse((await lines.next()).value as string) as { challenge: string };
      const proof = createHmac('sha256', key).update(`baton:${IPC_VERSION}:${challengeMsg.challenge}`).digest('hex');
      socket.write(`${JSON.stringify({ version: IPC_VERSION, action: 'hello', proof })}\n`);
      const authMsg = JSON.parse((await lines.next()).value as string) as { ok: boolean };
      expect(authMsg.ok).toBe(true);
      socket.write(`${JSON.stringify(reqObj)}\n`);
      return JSON.parse((await lines.next()).value as string) as Record<string, unknown>;
    } finally {
      socket.destroy();
    }
  }

  // 模拟 Go 桥：窗口对 workspace.add 只传 {mode:'real'}，由桥调用系统目录选择器再转发 path 给服务
  const bridge = async (encodedPayload: string): Promise<string> => {
    const reqObj = JSON.parse(Buffer.from(encodedPayload, 'base64').toString('utf8')) as {
      version: number;
      requestId: string;
      action: string;
      params: Record<string, unknown>;
    };
    if (reqObj.action === 'workspace.add') {
      expect(Object.keys(reqObj.params)).toEqual(['mode']);
      if (!opts.picker) {
        return Buffer.from(JSON.stringify({
          version: IPC_VERSION,
          requestId: reqObj.requestId,
          ok: false,
          code: 'action-unavailable',
        }), 'utf8').toString('base64');
      }
      const picked = await opts.picker();
      if (picked.cancelled) {
        return Buffer.from(JSON.stringify({
          version: IPC_VERSION,
          requestId: reqObj.requestId,
          ok: true,
          data: { outcome: 'cancelled', notice: '已取消选择工作区目录。' },
        }), 'utf8').toString('base64');
      }
      const reply = await sendRaw({
        ...reqObj,
        params: { mode: 'real', path: picked.path },
      });
      return Buffer.from(JSON.stringify(reply), 'utf8').toString('base64');
    }
    const reply = await sendRaw(reqObj);
    return Buffer.from(JSON.stringify(reply), 'utf8').toString('base64');
  };

  return {
    home,
    workspaces,
    service,
    bridge,
    sendRaw,
    close: () => service.close(),
  };
}

describe('workspaces and orca sync', () => {
  it('启动自动同步，离线及不完整列表保留，归档隐藏，恢复原分组和顺序且不动手动目录', async () => {
    const home = await temp.makeDir('sidebar-auto-');
    const manual = await makeGitRepo(home, 'Manual', 'main');
    const paths = [await makeGitRepo(home, 'One', 'main'), await makeGitRepo(home, 'Two', 'main')];
    let online = true;
    let items = paths.map(path => ({ path, hostId: 'local', isArchived: false }));
    const stack = await createWorkbenchSocketStack({ currentHome: home, orca: {
      findBinary: async () => online ? '/orca' : null,
      exec: async (_, args) => ({ stderr: '', stdout: JSON.stringify({ ok: true, result: args[0] === 'repo'
        ? { repos: [] } : { worktrees: items, totalCount: 2 } }) }),
    } });
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k), setItem: (k: string, v: string) => storage.set(k, v) });
    const root = new LightDocument().createElement('div');
    const start = () => mount(root as never, stack.bridge, { autoLoadWorkspaces: true, autoSyncOrca: true });
    const ids = () => root.querySelectorAll('[data-workspace-item]').map(el => el.getAttribute('data-workspace-item'));
    const [one, two] = paths.map(path => projectIdForRealRoot(path));
    const local = projectIdForRealRoot(manual);
    try {
      await start();
      expect(ids()).toEqual([one, two]);
      expect(root.dataset.projectId).toBe(one);
      expect(root.querySelector(`button[data-remove-project="${one}"]`)).toBeNull();
      await stack.workspaces.addWorkspace(manual);
      await start();
      expect(ids()).toEqual([one, two, local]);
      expect(root.querySelector('.ws-organize')).toBeNull();
      root.querySelector('button[title="添加项目或分组"]')!.click();
      root.querySelector('button[data-new-group]')!.click();
      (root.querySelector('input[aria-label="分组名称"]') as any).value = '常用';
      root.querySelector('button[title="保存分组"]')!.click();
      const headings = root.querySelectorAll('.ws-heading');
      const source = headings.find(el => el.querySelector('button[title="Two"]'))!;
      const target = headings.find(el => el.querySelector('button[title="常用"]'))!;
      source.dispatchEvent(Object.assign(new LightEvent('dragstart'), { dataTransfer: { setData: vi.fn() } }));
      target.dispatchEvent(Object.assign(new LightEvent('drop'), { currentTarget: { classList: { remove: vi.fn() } } }));
      expect(ids()).toEqual([one, local, two]);
      root.querySelector('button[title="管理 One"]')!.click();
      root.querySelector('button[title="移到 常用"]')!.click();
      expect(ids()).toEqual([local, two, one]);
      online = false;
      await start();
      expect(ids()).toEqual([local, two, one]);
      online = true;
      const all = items;
      items = [];
      await start();
      expect(ids()).toEqual([local, two, one]);
      items = [all[0]!, { ...all[1]!, isArchived: true }];
      await start();
      expect(ids()).toEqual([local, one]);
      items = all;
      await start();
      expect(ids()).toEqual([local, two, one]);
      root.querySelector('button[title="常用"]')!.click();
      await start();
      expect(ids()).toEqual([local]);
      expect(root.dataset.projectId).toBe(local);
      expect([...storage.values()].join('')).not.toContain(home);
    } finally {
      vi.unstubAllGlobals();
      await stack.close();
    }
  });
  it('工作区路径脱敏、稳定键复用、添加/取消/非git拒绝/重复幂等/移除及重启保留', async () => {
    const fakeHome = await temp.makeDir('fake-home-');
    const repoMain = await makeGitRepo(fakeHome, 'alpha-repo', 'main');
    const wtDir = await makeGitWorktree(repoMain, fakeHome, 'alpha-wt', 'feat-x', 'feature/x');
    const nonGitDir = join(fakeHome, 'plain-folder');
    await fs.mkdir(nonGitDir, { recursive: true });
    const symlinkToMain = join(fakeHome, 'alpha-link');
    await fs.symlink(repoMain, symlinkToMain);

    // 验证脱敏规则：home 下 ~/...，其它用户目录只留目录名，其它非 /Users/ 路径原样
    expect(formatSafeWorkspaceLocation(repoMain, fakeHome)).toBe('~/alpha-repo');
    expect(formatSafeWorkspaceLocation('/Users/alice/projects/secret-app', '/Users/bob')).toBe('secret-app');
    expect(formatSafeWorkspaceLocation('/opt/work/service-a', '/Users/bob')).toBe('/opt/work/service-a');
    expect(formatSafeWorkspaceLocation('/Users/bob/code/baton', '/Users/bob')).toBe('~/code/baton');

    let nextPick: { cancelled: true } | { cancelled: false; path: string } = { cancelled: true };
    const stack = await createWorkbenchSocketStack({
      currentHome: fakeHome,
      picker: async () => nextPick,
    });

    try {
      // 1. 取消选择
      const cancelled = await dispatchAction('workspace.add', { mode: 'real' }, { bridge: stack.bridge });
      expect(cancelled.ok).toBe(true);
      if (cancelled.ok) expect(cancelled.data.outcome).toBe('cancelled');

      // 2. 窗口直接传 path 必须被 commands.js 拦截
      const forged = await dispatchAction('workspace.add', { mode: 'real', path: repoMain }, { bridge: stack.bridge });
      expect(forged).toMatchObject({ ok: false, code: 'bridge-rejected' });

      // 3. 非 git 目录被拒
      nextPick = { cancelled: false, path: nonGitDir };
      const rejectedNonGit = await dispatchAction('workspace.add', { mode: 'real' }, { bridge: stack.bridge });
      expect(rejectedNonGit).toMatchObject({ ok: false, code: 'invalid-root' });

      // 4. 添加普通 git 仓
      nextPick = { cancelled: false, path: repoMain };
      const addedMain = await dispatchAction('workspace.add', { mode: 'real' }, { bridge: stack.bridge });
      expect(addedMain.ok).toBe(true);
      if (!addedMain.ok) throw new Error('expected ok');
      expect(addedMain.data.outcome).toBe('added');
      expect(addedMain.data.workspace.projectId).toBe(projectIdForRealRoot(repoMain));
      expect(addedMain.data.workspace.rootBindingId).toBe(workspaceKeyForRealRoot(repoMain));
      expect(addedMain.data.workspace.label).toBe('alpha-repo');
      expect(addedMain.data.workspace.location).toBe('~/alpha-repo');
      expect(JSON.stringify(addedMain.data)).not.toContain('/Users/');

      // 持久化文件权限为 0600
      const stat = await fs.stat(join(stack.home, 'workspaces.json'));
      expect(stat.mode & 0o777).toBe(0o600);

      // 5. 重复添加（通过指向同一真实路径的软链）幂等返回已有记录
      nextPick = { cancelled: false, path: symlinkToMain };
      const duplicate = await dispatchAction('workspace.add', { mode: 'real' }, { bridge: stack.bridge });
      expect(duplicate.ok).toBe(true);
      if (duplicate.ok) {
        expect(duplicate.data.outcome).toBe('existing');
        expect(duplicate.data.projects).toHaveLength(1);
        expect(duplicate.data.workspace.rootBindingId).toBe(workspaceKeyForRealRoot(repoMain));
      }

      // 6. 添加 git worktree：显示名为「仓库名 · 分支」
      nextPick = { cancelled: false, path: wtDir };
      const addedWt = await dispatchAction('workspace.add', { mode: 'real' }, { bridge: stack.bridge });
      expect(addedWt.ok).toBe(true);
      if (addedWt.ok) {
        const tree = new LightDocument().createElement('div');
        await mount(tree as never, stack.bridge, { autoLoadWorkspaces: true });
        expect(tree.querySelectorAll('[data-repository]')).toHaveLength(1);
        expect(tree.querySelectorAll('.side-ws-label').map(el => el.textContent)).toEqual(['main', 'feature/x']);
        tree.querySelector('button[title="alpha-repo"]')!.click();
        expect(tree.querySelectorAll('[data-workspace-item]')).toHaveLength(0);
        expect(tree.dataset.projectId).toBe(projectIdForRealRoot(wtDir));
        expect(addedWt.data.workspace.label).toBe('alpha-repo · feature/x');
        expect(addedWt.data.projects).toHaveLength(2);
      }

      // 7. workbench.state：返回列表、capabilities；未选时自动选中上次项；未知项目回落未选
      const stateAuto = await dispatchAction('workbench.state', {
        projectId: UNSELECTED_PROJECT_ID,
        rootBindingId: UNSELECTED_ROOT_BINDING_ID,
        mode: 'real',
      }, { bridge: stack.bridge });
      expect(stateAuto.ok).toBe(true);
      if (stateAuto.ok) {
        expect(stateAuto.data.project.rootBindingId).toBe(workspaceKeyForRealRoot(wtDir));
        expect(stateAuto.data.projects).toHaveLength(2);
        expect(stateAuto.data.capabilities).toContain('workspace.add');
        expect(stateAuto.data.capabilities).toContain('workspace.orca.preview');
        expect(stateAuto.data.capabilities).not.toContain('project.check');
        expect(JSON.stringify(stateAuto.data)).not.toContain('/Users/');
      }

      const stateFallback = await dispatchAction('workbench.state', {
        projectId: 'proj-nonexistent',
        rootBindingId: 'ws-nonexistent',
        mode: 'real',
      }, { bridge: stack.bridge });
      expect(stateFallback.ok).toBe(true);
      if (stateFallback.ok) {
        expect(stateFallback.data.project).toEqual({
          projectId: UNSELECTED_PROJECT_ID,
          rootBindingId: UNSELECTED_ROOT_BINDING_ID,
        });
      }

      // 8. 移除工作区：仅改列表，不碰磁盘目录
      const removed = await dispatchAction('workspace.remove', {
        projectId: projectIdForRealRoot(wtDir),
        rootBindingId: workspaceKeyForRealRoot(wtDir),
      }, { bridge: stack.bridge });
      expect(removed.ok).toBe(true);
      if (removed.ok) {
        expect(removed.data.outcome).toBe('removed');
        expect(removed.data.projects).toHaveLength(1);
        expect(removed.data.project.rootBindingId).toBe(workspaceKeyForRealRoot(repoMain));
      }
      expect((await fs.stat(wtDir)).isDirectory()).toBe(true);
    } finally {
      await stack.close();
    }

    // 9. 重启服务后仍记住剩余工作区与选中项
    const restarted = await createWorkbenchSocketStack({ home: stack.home, currentHome: fakeHome });
    try {
      const stateAfterRestart = await dispatchAction('workbench.state', {
        projectId: UNSELECTED_PROJECT_ID,
        rootBindingId: UNSELECTED_ROOT_BINDING_ID,
        mode: 'real',
      }, { bridge: restarted.bridge });
      expect(stateAfterRestart.ok).toBe(true);
      if (stateAfterRestart.ok) {
        expect(stateAfterRestart.data.projects).toHaveLength(1);
        expect(stateAfterRestart.data.project.rootBindingId).toBe(workspaceKeyForRealRoot(repoMain));
      }
    } finally {
      await restarted.close();
    }
  });

  it('Orca 同步预览与导入：覆盖未安装、未运行、超时、非法JSON、过滤、三分类、过期与伪造ID拒绝', async () => {
    const fakeHome = await temp.makeDir('orca-home-');
    const repoA = await makeGitRepo(fakeHome, 'RepoA', 'main');
    const wtB = await makeGitWorktree(repoA, fakeHome, 'RepoA-v2', 'v2', 'feature/v2');
    const repoC = await makeGitRepo(fakeHome, 'RepoC', 'dev');
    const repoArchived = await makeGitRepo(fakeHome, 'RepoArchived', 'main');
    const repoRemote = await makeGitRepo(fakeHome, 'RepoRemote', 'main');
    const plainDir = join(fakeHome, 'not-git');
    await fs.mkdir(plainDir, { recursive: true });

    let nowMs = 1_700_000_000_000;
    let binaryPath: string | undefined = undefined;
    let execImpl: (binary: string, args: readonly string[], options: OrcaCliExecOptions) => Promise<{ stdout: string; stderr: string }> =
      async () => ({ stdout: '', stderr: '' });
    const seenExecOpts: OrcaCliExecOptions[] = [];

    const stack = await createWorkbenchSocketStack({
      currentHome: fakeHome,
      now: () => nowMs,
      previewTtlMs: 60_000,
      orca: {
        findBinary: async () => binaryPath,
        exec: async (binary, args, options) => {
          seenExecOpts.push(options);
          return execImpl(binary, args, options);
        },
      },
    });

    try {
      // 1. Orca 不存在 → not-installed
      const notInstalled = await dispatchAction('workspace.orca.preview', {}, { bridge: stack.bridge });
      expect(notInstalled.ok).toBe(true);
      if (notInstalled.ok) {
        expect(notInstalled.data.orcaState).toBe('not-installed');
        expect(notInstalled.data.candidates).toEqual([]);
        expect(notInstalled.data.previewId).toBeUndefined();
      }

      // 2. Orca 非零退出（未运行） → not-running
      binaryPath = '/Applications/Orca.app/Contents/Resources/bin/orca';
      execImpl = async () => {
        const err = Object.assign(new Error('orca not running'), { code: 1 });
        throw err;
      };
      const notRunning = await dispatchAction('workspace.orca.preview', {}, { bridge: stack.bridge });
      expect(notRunning.ok).toBe(true);
      if (notRunning.ok) {
        expect(notRunning.data.orcaState).toBe('not-running');
      }
      // 校验最小环境变量与超时预算（worktree list 为 12s，且最坏总耗时严格小于 Go 桥接 20s）
      expect(seenExecOpts.at(-1)?.env.HOME).toBe(fakeHome);
      expect(seenExecOpts.at(-1)?.env.PATH).toBe('/usr/bin:/bin:/usr/sbin:/sbin');
      expect(seenExecOpts.at(-1)?.timeout).toBe(ORCA_WORKTREE_LIST_TIMEOUT_MS);
      expect(seenExecOpts.at(-1)?.maxBuffer).toBe(8 * 1024 * 1024);

      const bridgeSrc = await fs.readFile(join(ROOT, 'desktop', 'bridge.go'), 'utf8');
      const timeoutMatch = /orcaPreviewIOTimeout\s*=\s*(\d+)\s*\*\s*time\.Second/.exec(bridgeSrc);
      expect(timeoutMatch).not.toBeNull();
      const bridgeTimeoutMs = Number(timeoutMatch![1]) * 1000;
      expect(ORCA_WORKTREE_LIST_TIMEOUT_MS + ORCA_REPO_LIST_TIMEOUT_MS).toBe(ORCA_PREVIEW_MAX_TOTAL_TIMEOUT_MS);
      expect(ORCA_PREVIEW_MAX_TOTAL_TIMEOUT_MS).toBeLessThan(bridgeTimeoutMs);

      // 3. 超时 → failed
      execImpl = async () => {
        const err = Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' });
        throw err;
      };
      const timedOut = await dispatchAction('workspace.orca.preview', {}, { bridge: stack.bridge });
      expect(timedOut.ok).toBe(true);
      if (timedOut.ok) expect(timedOut.data.orcaState).toBe('failed');

      // 4. 非法 JSON → failed
      execImpl = async () => ({ stdout: '{broken-json', stderr: '' });
      const badJson = await dispatchAction('workspace.orca.preview', {}, { bridge: stack.bridge });
      expect(badJson.ok).toBe(true);
      if (badJson.ok) expect(badJson.data.orcaState).toBe('failed');

      // 5. 正常返回（真实 Orca 对象形态 hostScope + 顶层 id/_meta + repoIconIds）：过滤非 local / archived / bare / 非 git；首次均为 new，并导入 repoA 与 wtB
      execImpl = async (_bin, args) => {
        if (args[0] === 'repo') {
          return {
            stdout: JSON.stringify({
              id: 'req-repo-1',
              ok: true,
              _meta: { durationMs: 4 },
              result: {
                repos: [
                  { id: 'repo-1', displayName: 'RepoA', path: repoA },
                  { id: 'repo-2', displayName: 'RepoC', path: repoC },
                ],
                repoIconIds: { 'repo-1': 'icon-a', 'repo-2': null },
              },
            }),
            stderr: '',
          };
        }
        return {
          stdout: JSON.stringify({
            id: 'req-wt-1',
            ok: true,
            _meta: { durationMs: 9, cliVersion: '1.0.0' },
            result: {
              hostScope: {
                hostIds: ['local'],
                omittedHostIds: ['ssh:box'],
                omittedHostSelectors: [{ hostId: 'ssh:box', selector: null }],
              },
              totalCount: 6,
              truncated: false,
              worktrees: [
                { path: repoA, branch: 'refs/heads/main', displayName: 'RepoA', hostId: 'local', repoId: 'repo-1', isMainWorktree: true, isArchived: false, isBare: false },
                { path: wtB, branch: 'refs/heads/feature/v2', displayName: 'RepoA-v2', hostId: 'local', repoId: 'repo-1', isMainWorktree: false, isArchived: false, isBare: false },
                { path: repoArchived, branch: 'refs/heads/main', displayName: 'RepoArchived', hostId: 'local', repoId: 'repo-arch', isMainWorktree: true, isArchived: true, isBare: false },
                { path: repoRemote, branch: 'refs/heads/main', displayName: 'RepoRemote', hostId: 'ssh:box', repoId: 'repo-rem', isMainWorktree: true, isArchived: false, isBare: false },
                { path: plainDir, branch: '', displayName: 'not-git', hostId: 'local', repoId: 'repo-plain', isMainWorktree: true, isArchived: false, isBare: false },
                { path: repoC, branch: 'refs/heads/dev', displayName: 'RepoC', hostId: 'local', repoId: 'repo-2', isMainWorktree: true, isArchived: false, isBare: true },
              ],
            },
          }),
          stderr: '',
        };
      };

      const preview1 = await dispatchAction('workspace.orca.preview', {}, { bridge: stack.bridge });
      expect(preview1.ok).toBe(true);
      if (!preview1.ok) throw new Error('expected ok');
      // 校验两次 CLI 分别使用 12s 和 <=4s 预算，且总和严格小于 Go 桥接 20s
      expect(seenExecOpts.at(-2)?.timeout).toBe(ORCA_WORKTREE_LIST_TIMEOUT_MS);
      expect(seenExecOpts.at(-1)?.timeout).toBeLessThanOrEqual(ORCA_REPO_LIST_TIMEOUT_MS);
      expect(preview1.data.orcaState).toBe('ready');
      expect(preview1.data.candidates).toHaveLength(2);
      expect(preview1.data.candidates.every((c: any) => c.status === 'new')).toBe(true);
      expect(preview1.data.candidates.map((c: any) => c.label)).toEqual(['RepoA · main', 'RepoA · feature/v2']);
      expect(JSON.stringify(preview1.data)).not.toContain('/Users/');

      // 伪造 candidateId 被拒
      const forgedCand = await dispatchAction('workspace.orca.import', {
        previewId: preview1.data.previewId,
        candidateIds: ['c-forged000000'],
      }, { bridge: stack.bridge });
      expect(forgedCand).toMatchObject({ ok: false, code: 'service-rejected' });

      // 正常导入两项
      const imported1 = await dispatchAction('workspace.orca.import', {
        previewId: preview1.data.previewId,
        candidateIds: preview1.data.candidates.map((c: any) => c.candidateId),
      }, { bridge: stack.bridge });
      expect(imported1.ok).toBe(true);
      if (imported1.ok) {
        expect(imported1.data.outcome).toBe('imported');
        expect(imported1.data.addedCount).toBe(2);
        expect(imported1.data.projects).toHaveLength(2);
        expect(JSON.stringify(imported1.data)).not.toContain('/Users/');
      }

      // 同一 previewId 重放被拒为 stale-preview
      const replay = await dispatchAction('workspace.orca.import', {
        previewId: preview1.data.previewId,
        candidateIds: [],
      }, { bridge: stack.bridge });
      expect(replay).toMatchObject({ ok: false, code: 'stale-preview' });

      // 6. 二次预览（真实对象形态）：repoA 为 existing，wtB 从 Orca 消失标为 missing，repoC（非 bare）为 new
      execImpl = async (_bin, args) => {
        if (args[0] === 'repo') {
          return {
            stdout: JSON.stringify({
              id: 'req-repo-2',
              ok: true,
              _meta: { durationMs: 3 },
              result: {
                repos: [
                  { id: 'repo-1', displayName: 'RepoA', path: repoA },
                  { id: 'repo-2', displayName: 'RepoC', path: repoC },
                ],
                repoIconIds: {},
              },
            }),
            stderr: '',
          };
        }
        return {
          stdout: JSON.stringify({
            id: 'req-wt-2',
            ok: true,
            _meta: { durationMs: 8 },
            result: {
              hostScope: {
                hostIds: ['local'],
                omittedHostIds: ['ssh:box'],
                omittedHostSelectors: [{ hostId: 'ssh:box', selector: null }],
              },
              totalCount: 2,
              truncated: false,
              worktrees: [
                { path: repoA, branch: 'refs/heads/main', displayName: 'RepoA', hostId: 'local', repoId: 'repo-1', isMainWorktree: true, isArchived: false, isBare: false },
                { path: repoC, branch: 'refs/heads/dev', displayName: 'RepoC', hostId: 'local', repoId: 'repo-2', isMainWorktree: true, isArchived: false, isBare: false },
              ],
            },
          }),
          stderr: '',
        };
      };

      const preview2 = await dispatchAction('workspace.orca.preview', {}, { bridge: stack.bridge });
      expect(preview2.ok).toBe(true);
      if (!preview2.ok) throw new Error('expected ok');
      const byStatus = new Map<string, any>();
      for (const c of preview2.data.candidates) byStatus.set(c.status, c);
      expect(byStatus.get('existing')?.label).toBe('RepoA · main');
      expect(byStatus.get('new')?.label).toBe('RepoC · dev');
      expect(byStatus.get('missing')?.label).toBe('RepoA · feature/v2');

      // 过期 previewId 被拒
      nowMs += 120_000;
      const expired = await dispatchAction('workspace.orca.import', {
        previewId: preview2.data.previewId,
        candidateIds: [byStatus.get('new').candidateId],
      }, { bridge: stack.bridge });
      expect(expired).toMatchObject({ ok: false, code: 'stale-preview' });

      // 重新预览并导入 new + 移除 missing
      const preview3 = await dispatchAction('workspace.orca.preview', {}, { bridge: stack.bridge });
      expect(preview3.ok).toBe(true);
      if (!preview3.ok) throw new Error('expected ok');
      const newItem = preview3.data.candidates.find((c: any) => c.status === 'new');
      const missingItem = preview3.data.candidates.find((c: any) => c.status === 'missing');
      const imported3 = await dispatchAction('workspace.orca.import', {
        previewId: preview3.data.previewId,
        candidateIds: [newItem.candidateId],
        removeCandidateIds: [missingItem.candidateId],
      }, { bridge: stack.bridge });
      expect(imported3.ok).toBe(true);
      if (imported3.ok) {
        expect(imported3.data.addedCount).toBe(1);
        expect(imported3.data.removedCount).toBe(1);
        expect(imported3.data.projects.map((p: any) => p.label)).toEqual(['RepoA · main', 'RepoC · dev']);
      }
    } finally {
      await stack.close();
    }
  });

  it('侧栏工作区列表与选中态、空态双按钮、Orca 同步对话框（新增全勾/失效不勾）、移除与未接入说明卡', async () => {
    const fakeHome = await temp.makeDir('ui-ws-home-');
    const repo1 = await makeGitRepo(fakeHome, 'Baton', 'feature/v1.0');
    const repo2 = await makeGitRepo(fakeHome, 'SideProject', 'main');
    const repoGone = await makeGitRepo(fakeHome, 'OldRepo', 'legacy');

    let orcaRound = 1;
    const stack = await createWorkbenchSocketStack({
      currentHome: fakeHome,
      picker: async () => ({ cancelled: false, path: repo1 }),
      orca: {
        findBinary: async () => '/Applications/Orca.app/Contents/Resources/bin/orca',
        exec: async (_bin, args) => {
          if (args[0] === 'repo') {
            return {
              stdout: JSON.stringify({
                id: 'ui-repo-list',
                ok: true,
                _meta: { durationMs: 2 },
                result: {
                  repos: [
                    { id: 'r2', displayName: 'SideProject', path: repo2 },
                    { id: 'r3', displayName: 'OldRepo', path: repoGone },
                  ],
                  repoIconIds: { r2: 'ic-2' },
                },
              }),
              stderr: '',
            };
          }
          const worktrees = orcaRound === 1
            ? [
                { path: repo2, branch: 'refs/heads/main', displayName: 'SideProject', hostId: 'local', repoId: 'r2', isMainWorktree: true, isArchived: false, isBare: false },
                { path: repoGone, branch: '', displayName: 'OldRepo', hostId: 'local', repoId: 'r3', isMainWorktree: true, isArchived: false, isBare: false },
              ]
            : [
                { path: repo2, branch: 'refs/heads/main', displayName: 'SideProject', hostId: 'local', repoId: 'r2', isMainWorktree: true, isArchived: false, isBare: false },
              ];
          return {
            stdout: JSON.stringify({
              id: `ui-wt-list-${orcaRound}`,
              ok: true,
              _meta: { durationMs: 5 },
              result: {
                hostScope: {
                  hostIds: ['local'],
                  omittedHostIds: ['ssh:offsite'],
                  omittedHostSelectors: [{ hostId: 'ssh:offsite', selector: null }],
                },
                totalCount: worktrees.length,
                truncated: false,
                worktrees,
              },
            }),
            stderr: '',
          };
        },
      },
    });

    try {
      const doc = new LightDocument();
      const root = doc.createElement('div');
      await mount(root as never, stack.bridge, { autoLoadWorkspaces: true });

      // 空工作区时：侧栏显示空态弱化说明，主体渲染 .lib-empty 虚线空态卡与两个入口按钮
      expect(root.querySelector('[data-sidebar-workspaces="empty"]')).not.toBeNull();
      const emptyCard = root.querySelector('[data-empty-workspaces="true"]');
      expect(emptyCard).not.toBeNull();
      expect(emptyCard!.className).toContain('lib-empty');
      expect(emptyCard!.textContent).toContain('还没有工作区');
      const addBtn = emptyCard!.querySelector('button[data-action="workspace.add"]');
      const syncBtn = emptyCard!.querySelector('button[data-action="workspace.orca.preview"]');
      expect(addBtn).not.toBeNull();
      expect(syncBtn).not.toBeNull();
      expect(addBtn!.disabled).toBe(false);
      expect(syncBtn!.disabled).toBe(false);

      // 点击空态「添加工作区」后：工作区出现在侧栏且进入选中态（.side-ws-row.active）
      const repo1Id = projectIdForRealRoot(repo1);
      const repo2Id = projectIdForRealRoot(repo2);
      const repoGoneId = projectIdForRealRoot(repoGone);
      addBtn!.click();
      await vi.waitFor(() => {
        const sideList = root.querySelector('[data-sidebar-workspaces="true"]');
        expect(sideList).not.toBeNull();
        expect(sideList!.querySelector(`button[data-select-project="${repo1Id}"]`)).not.toBeNull();
      });
      const sideList1 = root.querySelector('[data-sidebar-workspaces="true"]')!;
      const wsBtn1 = sideList1.querySelector(`button[data-select-project="${repo1Id}"]`);
      expect(wsBtn1!.getAttribute('aria-pressed')).toBe('true');
      expect(wsBtn1!.getAttribute('title')).toMatch(/^~\//);
      expect(wsBtn1!.getAttribute('title')).not.toContain('/Users/');
      expect(root.querySelector(`[data-workspace-item="${repo1Id}"]`)!.className).toContain('active');
      // 第一步不再存在旧 chip 选择器，概览与未接入功能页展示 .pm-idle 说明卡并禁用未接入按钮
      expect(root.querySelector('[data-unintegrated-notice="true"]')).not.toBeNull();
      expect(root.querySelector('[data-unintegrated-notice="true"]')!.textContent).toContain('此功能尚未接入本机服务');
      expect(root.querySelector('button[data-action="project.check"]')?.disabled).toBe(true);

      // 切到未接入的功能页（如团队模板）：顶部展示统一 .pm-idle 说明卡且动作按钮禁用
      root.querySelector('button[data-view="team"]')!.click();
      await vi.waitFor(() => {
        expect(root.dataset.view).toBe('team');
      });
      const teamNotice = root.querySelector('.pm-idle[data-unintegrated-notice="true"]');
      expect(teamNotice).not.toBeNull();
      expect(teamNotice!.textContent).toContain('此功能尚未接入本机服务');
      expect(root.querySelector('button[data-action="team.preview-package"]')?.disabled).toBe(true);

      // 点击侧栏「从 Orca 同步」：打开标准模态对话框，新增项默认全勾
      root.querySelector('button[title="添加项目或分组"]')!.click();
      const wsGroup = root.querySelector('[data-nav-group="workspaces"]')!;
      wsGroup.querySelector('button[data-action="workspace.orca.preview"]')!.click();
      await vi.waitFor(() => {
        const modal = root.querySelector('[data-orca-modal="true"]');
        expect(modal).not.toBeNull();
        expect(modal!.querySelector('[data-orca-candidates="true"]')).not.toBeNull();
      });
      const addBoxes = root.querySelectorAll('input[data-orca-add]');
      expect(addBoxes.length).toBe(2);
      for (const box of addBoxes) {
        expect(box.checked).toBe(true);
      }

      // 确认导入所选
      root.querySelector('button[data-action="workspace.orca.import"]')!.click();
      await vi.waitFor(() => {
        expect(root.querySelector(`button[data-select-project="${repo2Id}"]`)).not.toBeNull();
        expect(root.querySelector(`button[data-select-project="${repoGoneId}"]`)).not.toBeNull();
      });
      expect(root.querySelector('[data-orca-modal="true"]')).toBeNull();

      // 第二轮 Orca 同步：OldRepo 在 Orca 中消失 -> 出现「已存在」和「已失效」，已失效默认不勾
      orcaRound = 2;
      root.querySelector('button[title="添加项目或分组"]')!.click();
      root.querySelector('[data-nav-group="workspaces"]')!.querySelector('button[data-action="workspace.orca.preview"]')!.click();
      await vi.waitFor(() => {
        expect(root.querySelector('[data-orca-status="missing"]')).not.toBeNull();
      });
      expect(root.querySelector('[data-orca-status="existing"]')).not.toBeNull();
      const removeBox = root.querySelector('input[data-orca-remove]');
      expect(removeBox).not.toBeNull();
      expect(removeBox!.checked).toBe(false);
      // 取消关闭对话框
      root.querySelector('button[data-action="workspace.orca.dismiss"]')!.click();
      expect(root.querySelector('[data-orca-modal="true"]')).toBeNull();

      // 点击侧栏行尾移除按钮移除第一个工作区
      const removeBtn = root.querySelector(`button[data-remove-project="${repo1Id}"]`);
      expect(removeBtn).not.toBeNull();
      removeBtn!.click();
      await vi.waitFor(() => {
        expect(root.querySelector(`button[data-select-project="${repo1Id}"]`)).toBeNull();
      });
      expect(root.querySelector(`button[data-select-project="${repo2Id}"]`)).not.toBeNull();
      expect(root.textContent).not.toContain('/Users/');
    } finally {
      await stack.close();
    }
  });

  it('Orca 同步对话框：未安装与未运行时展示对应说明且不提供导入，action-unavailable 走温和 Toast 提示', async () => {
    const fakeHome = await temp.makeDir('ui-orca-states-');
    const repo = await makeGitRepo(fakeHome, 'Alpha', 'main');

    // 1. Orca 未安装
    const stackNotInstalled = await createWorkbenchSocketStack({
      currentHome: fakeHome,
      orca: { findBinary: async () => null },
    });
    try {
      const doc = new LightDocument();
      const root = doc.createElement('div');
      await mount(root as never, stackNotInstalled.bridge, { autoLoadWorkspaces: true });
      root.querySelector('[data-empty-workspaces="true"]')!.querySelector('button[data-action="workspace.orca.preview"]')!.click();
      await vi.waitFor(() => {
        expect(root.querySelector('[data-orca-state="not-installed"]')).not.toBeNull();
      });
      expect(root.querySelector('[data-orca-preview="true"]')!.textContent).toContain('未检测到本机安装的 Orca');
      expect(root.querySelector('button[data-action="workspace.orca.import"]')).toBeNull();
    } finally {
      await stackNotInstalled.close();
    }

    // 2. Orca 未运行
    const stackNotRunning = await createWorkbenchSocketStack({
      currentHome: fakeHome,
      orca: {
        findBinary: async () => '/Applications/Orca.app/Contents/Resources/bin/orca',
        exec: async () => {
          const err: any = new Error('not running');
          err.code = 1;
          err.stderr = 'runtime_unavailable';
          throw err;
        },
      },
    });
    try {
      const doc = new LightDocument();
      const root = doc.createElement('div');
      await mount(root as never, stackNotRunning.bridge, { autoLoadWorkspaces: true });
      root.querySelector('[data-empty-workspaces="true"]')!.querySelector('button[data-action="workspace.orca.preview"]')!.click();
      await vi.waitFor(() => {
        expect(root.querySelector('[data-orca-state="not-running"]')).not.toBeNull();
      });
      expect(root.querySelector('[data-orca-preview="true"]')!.textContent).toContain('Orca 当前未运行');
      expect(root.querySelector('button[data-action="workspace.orca.import"]')).toBeNull();
    } finally {
      await stackNotRunning.close();
    }

    // 3. 未下发 capabilities 情况下触发 action-unavailable：底部 Toast 以 info 级别温和提示「该功能在当前版本尚未接入」
    const stackUnavailable = await createWorkbenchSocketStack({
      currentHome: fakeHome,
      picker: async () => ({ cancelled: false, path: repo }),
    });
    try {
      const doc = new LightDocument();
      const root = doc.createElement('div');
      await mount(root as never, stackUnavailable.bridge, {
        initialProjects: [
          { projectId: projectIdForRealRoot(repo), rootBindingId: workspaceKeyForRealRoot(repo), label: 'Alpha · main' },
        ],
      });
      const checkBtn = root.querySelector('button[data-action="project.check"]');
      expect(root.querySelector('button[data-action="project.check"]')?.disabled).toBe(false);
      checkBtn!.click();
      await vi.waitFor(() => {
        const toast = root.querySelector('[data-toast="true"]');
        expect(toast?.textContent).toBe('该功能在当前版本尚未接入');
        expect(toast?.getAttribute('data-toast-tone')).toBe('info');
      });
    } finally {
      await stackUnavailable.close();
    }
  });

  it('Orca 列表解析兼容真实对象/旧字符串/缺省 hostScope，严拒畸形响应，且未覆盖本机时不误标已有工作区失效', async () => {
    const fakeHome = await temp.makeDir('orca-compat-home-');
    const localRepo = await makeGitRepo(fakeHome, 'LocalApp', 'main');
    const emptyBranchRepo = await makeGitRepo(fakeHome, 'DetachedApp', 'release/1.0');
    const remoteRepo = await makeGitRepo(fakeHome, 'RemoteApp', 'main');

    let worktreePayload: unknown = {};
    let repoPayload: unknown = {
      id: 'repo-req-1',
      ok: true,
      _meta: { source: 'cli' },
      result: {
        repos: [
          { id: 'r-local', displayName: 'LocalApp', path: localRepo },
          { id: 'r-empty', displayName: null, path: emptyBranchRepo },
        ],
        repoIconIds: { 'r-local': 'icon-1', 'r-empty': null },
      },
    };

    const stack = await createWorkbenchSocketStack({
      currentHome: fakeHome,
      orca: {
        findBinary: async () => '/Applications/Orca.app/Contents/Resources/bin/orca',
        exec: async (_bin, args) => ({
          stdout: JSON.stringify(args[0] === 'repo' ? repoPayload : worktreePayload),
          stderr: '',
        }),
      },
    });

    try {
      // 1. 当前 Orca 真实对象形态（含非空 omittedHostSelectors 与 selector: null、额外字段、混合 host、空 branch）
      worktreePayload = {
        id: 'wt-req-obj',
        ok: true,
        _meta: { protocol: 2, elapsedMs: 11 },
        result: {
          hostScope: {
            hostIds: ['local', 'ssh:dev-box'],
            omittedHostIds: ['ssh:offline-box'],
            omittedHostSelectors: [
              { hostId: 'ssh:offline-box', selector: null, reason: 'disconnected' },
              { hostId: 'ssh:prod-box', selector: 'env:prod' },
            ],
            scopeMode: 'explicit',
          },
          totalCount: 3,
          truncated: false,
          extraField: { ignored: true },
          worktrees: [
            {
              path: localRepo,
              branch: 'refs/heads/main',
              displayName: 'LocalApp',
              hostId: 'local',
              repoId: 'r-local',
              isMainWorktree: true,
              isArchived: false,
              isBare: false,
              extraItemField: 'ok',
            },
            {
              path: emptyBranchRepo,
              branch: '',
              displayName: 'DetachedApp',
              hostId: 'local',
              repoId: 'r-empty',
              isMainWorktree: true,
              isArchived: false,
              isBare: false,
            },
            {
              path: remoteRepo,
              branch: 'refs/heads/main',
              displayName: 'RemoteApp',
              hostId: 'ssh:dev-box',
              repoId: 'r-remote',
              isMainWorktree: true,
              isArchived: false,
              isBare: false,
            },
          ],
        },
      };

      const objPreview = await dispatchAction('workspace.orca.preview', {}, { bridge: stack.bridge });
      expect(objPreview.ok).toBe(true);
      if (!objPreview.ok) throw new Error('expected ok');
      expect(objPreview.data.orcaState).toBe('ready');
      expect(objPreview.data.candidates).toHaveLength(2);
      expect(objPreview.data.candidates.map((c: any) => c.label)).toEqual([
        'LocalApp · main',
        'DetachedApp · release/1.0',
      ]);
      expect(JSON.stringify(objPreview.data)).not.toContain('/Users/');

      // 导入第一个本机工作区，后续验证范围未覆盖本机时绝不误标失效
      const importRes = await dispatchAction('workspace.orca.import', {
        previewId: objPreview.data.previewId,
        candidateIds: [objPreview.data.candidates[0].candidateId],
      }, { bridge: stack.bridge });
      expect(importRes.ok).toBe(true);
      if (importRes.ok) expect(importRes.data.addedCount).toBe(1);

      // 2. 兼容历史字符串 hostScope: 'local'
      worktreePayload = {
        ok: true,
        result: {
          hostScope: 'local',
          totalCount: 1,
          truncated: false,
          worktrees: [
            { path: localRepo, branch: 'refs/heads/main', displayName: 'LocalApp', hostId: 'local', repoId: 'r-local', isMainWorktree: true, isArchived: false, isBare: false },
          ],
        },
      };
      const legacyStrPreview = await dispatchAction('workspace.orca.preview', {}, { bridge: stack.bridge });
      expect(legacyStrPreview.ok).toBe(true);
      if (legacyStrPreview.ok) {
        expect(legacyStrPreview.data.orcaState).toBe('ready');
        expect(legacyStrPreview.data.candidates).toHaveLength(1);
        expect(legacyStrPreview.data.candidates[0].status).toBe('existing');
      }

      // 3. 兼容缺省 hostScope（undefined）
      worktreePayload = {
        ok: true,
        result: {
          truncated: false,
          worktrees: [
            { path: localRepo, branch: '', displayName: 'LocalApp', hostId: 'local', repoId: 'r-local', isMainWorktree: true, isArchived: false, isBare: false },
          ],
        },
      };
      const omittedScopePreview = await dispatchAction('workspace.orca.preview', {}, { bridge: stack.bridge });
      expect(omittedScopePreview.ok).toBe(true);
      if (omittedScopePreview.ok) {
        expect(omittedScopePreview.data.orcaState).toBe('ready');
        expect(omittedScopePreview.data.candidates).toHaveLength(1);
        expect(omittedScopePreview.data.candidates[0].status).toBe('existing');
      }

      // 4. 畸形响应严格拒绝（不得用 any 吞掉解析失败）
      const malformedPayloads: unknown[] = [
        { ok: false, result: { worktrees: [] } },
        { ok: true, result: { hostScope: 123, worktrees: [] } },
        { ok: true, result: { hostScope: null, worktrees: [] } },
        { ok: true, result: { hostScope: ['local'], worktrees: [] } },
        { ok: true, result: { hostScope: { hostIds: ['local'], omittedHostSelectors: ['ssh:box'] }, worktrees: [] } },
        { ok: true, result: { hostScope: { hostIds: ['local'], omittedHostIds: [42] }, worktrees: [] } },
        { ok: true, result: { hostScope: { hostIds: ['local'], omittedHostSelectors: [{ hostId: 123, selector: null }] }, worktrees: [] } },
        { ok: true, result: { hostScope: { hostIds: ['local'] }, truncated: 'false', worktrees: [] } },
        { ok: true, result: { hostScope: { hostIds: ['local'] }, worktrees: 'not-array' } },
        { ok: true, result: { hostScope: { hostIds: ['local'] }, worktrees: [{ path: '', hostId: 'local' }] } },
        { ok: true, result: { hostScope: { hostIds: ['local'] }, worktrees: [{ path: localRepo, hostId: 'local', isArchived: 'true' }] } },
      ];
      for (const bad of malformedPayloads) {
        worktreePayload = bad;
        const badRes = await dispatchAction('workspace.orca.preview', {}, { bridge: stack.bridge });
        expect(badRes.ok).toBe(true);
        if (badRes.ok) {
          expect(badRes.data.orcaState, `malformed=${JSON.stringify(bad)}`).toBe('failed');
          expect(badRes.data.candidates).toEqual([]);
          expect(badRes.data.previewId).toBeUndefined();
        }
      }

      // 5. 返回范围未覆盖本机时，不可把范围外的已有本机 Orca 工作区误标为 missing 或移除
      const nonLocalScopes: unknown[] = [
        {
          hostIds: ['ssh:dev-box'],
          omittedHostIds: ['local'],
          omittedHostSelectors: [{ hostId: 'local', selector: null }],
        },
        {
          hostIds: ['ssh:dev-box'],
          omittedHostIds: [],
          omittedHostSelectors: [],
        },
        {
          hostIds: ['local'],
          omittedHostIds: ['local'],
          omittedHostSelectors: [],
        },
        {
          hostIds: ['local'],
          omittedHostIds: [],
          omittedHostSelectors: [{ hostId: 'local', selector: null }],
        },
        'ssh:dev-box',
      ];
      for (const scope of nonLocalScopes) {
        worktreePayload = {
          id: 'wt-req-nonlocal',
          ok: true,
          result: {
            hostScope: scope,
            totalCount: 1,
            truncated: false,
            worktrees: [
              { path: remoteRepo, branch: 'refs/heads/main', displayName: 'RemoteApp', hostId: 'ssh:dev-box', repoId: 'r-remote', isMainWorktree: true, isArchived: false, isBare: false },
            ],
          },
        };
        const outOfScopePreview = await dispatchAction('workspace.orca.preview', {}, { bridge: stack.bridge });
        expect(outOfScopePreview.ok).toBe(true);
        if (outOfScopePreview.ok) {
          expect(outOfScopePreview.data.orcaState, `scope=${JSON.stringify(scope)}`).toBe('ready');
          expect(outOfScopePreview.data.candidates.some((c: any) => c.status === 'missing')).toBe(false);
          expect(outOfScopePreview.data.candidates).toEqual([]);
        }
      }

      // 6. 覆盖本机且 truncated: true 时，磁盘仍有效的已有本机工作区继续受截断保护不被误标 missing
      worktreePayload = {
        ok: true,
        result: {
          hostScope: { hostIds: ['local'], omittedHostIds: [], omittedHostSelectors: [] },
          totalCount: 10001,
          truncated: true,
          worktrees: [],
        },
      };
      const truncatedPreview = await dispatchAction('workspace.orca.preview', {}, { bridge: stack.bridge });
      expect(truncatedPreview.ok).toBe(true);
      if (truncatedPreview.ok) {
        expect(truncatedPreview.data.orcaState).toBe('ready');
        expect(truncatedPreview.data.truncated).toBe(true);
        expect(truncatedPreview.data.candidates).toEqual([]);
      }

      // 7. 覆盖本机且 truncated: false 时，真正消失的本机 Orca 工作区仍正常标为 missing
      worktreePayload = {
        ok: true,
        result: {
          hostScope: { hostIds: ['local'], omittedHostIds: [], omittedHostSelectors: [] },
          totalCount: 0,
          truncated: false,
          worktrees: [],
        },
      };
      const coveredMissingPreview = await dispatchAction('workspace.orca.preview', {}, { bridge: stack.bridge });
      expect(coveredMissingPreview.ok).toBe(true);
      if (coveredMissingPreview.ok) {
        expect(coveredMissingPreview.data.orcaState).toBe('ready');
        expect(coveredMissingPreview.data.candidates).toHaveLength(1);
        expect(coveredMissingPreview.data.candidates[0].status).toBe('missing');
        expect(coveredMissingPreview.data.candidates[0].label).toBe('LocalApp · main');
      }
    } finally {
      await stack.close();
    }
  });

  it('桌面三栏布局：左侧工作区长列表与原底栏、中央内容区、右侧独立功能栏分离，独立滚动且键盘导航不改当前工作区', async () => {
    const projects = Array.from({ length: 20 }, (_, i) => {
      const idx = String(i + 1).padStart(2, '0');
      const pid = `proj-synth-${idx}`;
      const rid = `ws-synth-${idx}`;
      return {
        projectId: pid,
        rootBindingId: rid,
        label: `synth-repo-${idx} · main`,
        location: `~/work/synth-repo-${idx}`,
        source: 'orca',
      };
    });

    const doc = new LightDocument();
    const root = doc.createElement('div');
    await mount(root as never, async (payload: string) => {
      const req = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as {
        action: string;
        requestId: string;
        params?: Record<string, unknown>;
      };
      if (req.action === 'health') {
        return Buffer.from(JSON.stringify({ version: 1, requestId: req.requestId, ok: true }), 'utf8').toString('base64');
      }
      if (req.action === 'workbench.state') {
        const wantedProj = typeof req.params?.projectId === 'string' && projects.some(p => p.projectId === req.params?.projectId)
          ? projects.find(p => p.projectId === req.params?.projectId)!
          : projects[0];
        return Buffer.from(JSON.stringify({
          version: 1,
          requestId: req.requestId,
          ok: true,
          data: {
            mode: 'real',
            project: { projectId: wantedProj.projectId, rootBindingId: wantedProj.rootBindingId },
            projects,
            capabilities: ['health', 'workbench.state', 'workspace.add', 'workspace.remove', 'workspace.orca.preview', 'workspace.orca.import'],
            configured: false,
            workflow: { state: 'not-integrated', actionable: false, reasonCode: 'workflow-not-connected' },
            readiness: { state: 'unverified', graph: 'unverified', workflow: 'unverified', tools: [], blockers: [] },
            templates: [],
            inventory: { state: 'disconnected', guidance: 'install-or-open-magpie' },
            serena: { managedBy: 'independent', state: 'unverified' },
            board: [],
          },
        }), 'utf8').toString('base64');
      }
      return Buffer.from(JSON.stringify({
        version: 1,
        requestId: req.requestId,
        ok: false,
        code: 'action-unavailable',
        message: '未接入',
      }), 'utf8').toString('base64');
    }, { autoLoadWorkspaces: true });

    // 1. 三栏结构顺序：左工作区侧栏 -> 中内容列 -> 右功能栏
    const appShell = root.querySelector('.app-shell')!;
    expect(appShell.children.map(c => c.getAttribute('data-layout-region'))).toEqual([
      'workspace-sidebar',
      'main-content',
      'feature-rail',
    ]);

    const leftSidebar = root.querySelector('[data-layout-region="workspace-sidebar"]')!;
    const mainCol = root.querySelector('[data-layout-region="main-content"]')!;
    const rightRail = root.querySelector('[data-layout-region="feature-rail"]')!;

    // 左侧保留 Baton 标题、添加/同步按钮、20 个工作区长列表与原底栏（应用图标 + 连接状态），且不含功能组菜单
    expect(leftSidebar.querySelector('.side-brand')?.textContent).toBe('Baton');
    expect(leftSidebar.querySelector('button[title="添加项目或分组"]')).not.toBeNull();
    expect(leftSidebar.querySelector('button[data-action="workspace.orca.preview"]')).toBeNull();
    expect(leftSidebar.querySelectorAll('[data-workspace-item]')).toHaveLength(20);
    expect(leftSidebar.querySelector('button[data-view="appearance"][data-open-appearance="true"]')).not.toBeNull();
    expect(leftSidebar.querySelector('.side-status')?.getAttribute('data-connection-status')).toBe('connected');
    expect(leftSidebar.querySelector('[data-nav-group="features"]')).toBeNull();
    expect(leftSidebar.querySelectorAll('button[data-view]')).toHaveLength(1); // 仅底栏应用图标

    // 右侧独立功能栏只渲染 9 个原功能菜单，不重复渲染，且均带可访问名称与悬停提示
    const expectedFeatureIds = ['setup', 'team', 'flow', 'resources', 'board', 'serena', 'knowledge', 'sync', 'devices'];
    const rightNavBtns = rightRail.querySelectorAll('button[data-view]');
    expect(rightNavBtns.map(b => b.getAttribute('data-view'))).toEqual(expectedFeatureIds);
    for (const btn of rightNavBtns) {
      expect(btn.getAttribute('aria-label')).toBeTruthy();
      expect(btn.getAttribute('title')).toBe(btn.getAttribute('aria-label'));
    }
    expect(rightRail.querySelector('[data-nav-group="workspaces"]')).toBeNull();
    expect(rightRail.querySelector('button[data-view="appearance"]')).toBeNull();

    // 全局视图导航按钮恰好 10 个（无重复菜单），中央有面包屑、操作区与内容
    expect(root.querySelectorAll('button[data-view]')).toHaveLength(10);
    expect(mainCol.querySelector('.crumb')?.textContent).toContain('synth-repo-01 · main');
    expect(mainCol.querySelector('button[data-action="toggle-demo"]')).not.toBeNull();
    expect(mainCol.querySelector('#workbench-main')).not.toBeNull();

    // 2. 先切换选中第 12 个工作区，并在三个滚动容器设置独立 scrollTop
    root.querySelector('button[data-select-project="proj-synth-12"]')!.click();
    await vi.waitFor(() => {
      expect(root.dataset.projectId).toBe('proj-synth-12');
    });
    const sideScroll = root.querySelector('.side-scroll')!;
    const railScroll = root.querySelector('.rail-scroll')!;
    const viewArea = root.querySelector('.view')!;
    sideScroll.scrollTop = 340;
    railScroll.scrollTop = 48;
    viewArea.scrollTop = 180;

    // 3. 点击右侧功能菜单切视图：不改变当前选中工作区，左侧工作区列表与右侧功能栏滚位独立保持，主视图切页归零
    const flush = () => new Promise<void>(r => setTimeout(r, 0));
    root.querySelector('[data-layout-region="feature-rail"]')!.querySelector('button[data-view="flow"]')!.click();
    await flush();
    expect(root.dataset.view).toBe('flow');
    expect(root.dataset.projectId).toBe('proj-synth-12');
    expect(root.querySelector('button[data-select-project="proj-synth-12"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('[data-layout-region="feature-rail"]')!.querySelector('button[data-view="flow"]')?.getAttribute('aria-current')).toBe('page');
    expect(root.querySelector('.side-scroll')?.scrollTop).toBe(340);
    expect(root.querySelector('.rail-scroll')?.scrollTop).toBe(48);
    expect(root.querySelector('.view')?.scrollTop).toBe(0);

    // 4. 键盘导航：ArrowDown / ArrowUp / Home / End 与焦点恢复，且不改变当前工作区
    const flowBtn = root.querySelector('button[data-view="flow"]')!;
    flowBtn.focus();
    flowBtn.dispatchEvent(new LightEvent('keydown', { key: 'ArrowDown' }));
    await flush();
    expect(root.dataset.view).toBe('resources');
    expect(doc.activeElement?.getAttribute('data-view')).toBe('resources');
    expect(root.dataset.projectId).toBe('proj-synth-12');
    expect(root.querySelector('.side-scroll')?.scrollTop).toBe(340);

    doc.activeElement!.dispatchEvent(new LightEvent('keydown', { key: 'End' }));
    await flush();
    expect(root.dataset.view).toBe('appearance');
    expect(doc.activeElement?.getAttribute('data-view')).toBe('appearance');
    expect(root.dataset.projectId).toBe('proj-synth-12');

    doc.activeElement!.dispatchEvent(new LightEvent('keydown', { key: 'Home' }));
    await flush();
    expect(root.dataset.view).toBe('setup');
    expect(doc.activeElement?.getAttribute('data-view')).toBe('setup');
    expect(root.dataset.projectId).toBe('proj-synth-12');

    doc.activeElement!.dispatchEvent(new LightEvent('keydown', { key: 'ArrowUp' }));
    await flush();
    expect(root.dataset.view).toBe('appearance');
    expect(doc.activeElement?.getAttribute('data-view')).toBe('appearance');

    // 5. 验证样式定义右侧功能栏、独立拖动区与窄窗紧凑图标轨
    const css = await fs.readFile(join(ROOT, 'desktop', 'ui', 'app.css'), 'utf8');
    expect(css).toContain('--rail-w:');
    expect(css).toContain('.feature-rail');
    expect(css).toContain('.rail-top');
    expect(css).toContain('.rail-scroll');
    expect(css).toMatch(/@media\s*\(max-width:\s*859px\)/);
  });
});
