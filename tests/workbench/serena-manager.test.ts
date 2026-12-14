import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { mount } from '../../desktop/ui/app.js';
import { evaluateDemoSerenaPreview, validateDemoSerenaConfirm } from '../../desktop/ui/serena.js';
import type { Approval, ProjectRef } from '../../src/workbench/contracts.js';
import { IPC_VERSION } from '../../src/workbench/ipc.js';
import { runNative } from '../../src/workbench/serena/cli.js';
import { previewBindings, type HostConfigSnapshot } from '../../src/workbench/serena/hosts.js';
import type { SerenaReadOnlyAccess } from '../../src/workbench/serena/inventory.js';
import {
  createSerenaDesktopHandlers,
  SerenaManager,
  type Preview,
  type SerenaManagerAccess,
} from '../../src/workbench/serena/manager.js';
import { loadRuntimeLock } from '../../src/workbench/serena/runtime.js';
import { serveWorkbench, type ServiceHandle } from '../../src/workbench/service.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LOCK = JSON.parse(await fs.readFile(join(ROOT, 'desktop', 'runtime.lock.json'), 'utf8'));
const GO_BINARY = execFileSync('/bin/sh', ['-c', 'command -v go'], { encoding: 'utf8' }).trim();
const trashDirs: string[] = [];

afterAll(async () => {
  for (const dir of trashDirs.splice(0)) {
    await fs.rename(dir, join(homedir(), '.Trash', `baton-serena-mgr-${Date.now()}-${basename(dir)}`)).catch(() => {});
  }
});

async function scratchDir(prefix: string): Promise<string> {
  const raw = await fs.mkdtemp(`/tmp/${prefix}`);
  const canonical = await fs.realpath(raw);
  trashDirs.push(canonical);
  return canonical;
}

async function createFakeProject(parent: string, name: string, kind: 'git-dir' | 'worktree' | 'serena-yml' | 'none' = 'git-dir'): Promise<string> {
  const dir = join(parent, name);
  await fs.mkdir(dir, { recursive: true });
  if (kind === 'git-dir') {
    await fs.mkdir(join(dir, '.git'), { recursive: true });
  } else if (kind === 'worktree') {
    await fs.writeFile(join(dir, '.git'), 'gitdir: /nonexistent/worktree\n', 'utf8');
  } else if (kind === 'serena-yml') {
    await fs.mkdir(join(dir, '.serena'), { recursive: true });
    await fs.writeFile(join(dir, '.serena', 'project.yml'), 'project_name: sample\n', 'utf8');
  }
  return await fs.realpath(dir);
}

async function writePrivateJson(filePath: string, data: unknown, mode = 0o600): Promise<void> {
  await fs.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, { mode });
  await fs.chmod(filePath, mode);
}

async function snapshotTree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(cur: string, relBase: string): Promise<void> {
    const entries = (await fs.readdir(cur)).sort();
    for (const name of entries) {
      const full = join(cur, name);
      const rel = relBase ? `${relBase}/${name}` : name;
      const st = await fs.lstat(full);
      const perm = (st.mode & 0o777).toString(8).padStart(4, '0');
      if (st.isSymbolicLink()) {
        out[rel] = `symlink:${await fs.readlink(full)}`;
      } else if (st.isDirectory()) {
        out[rel] = `dir:${perm}`;
        await walk(full, rel);
      } else if (st.isFile()) {
        const hash = createHash('sha256').update(await fs.readFile(full)).digest('hex');
        out[rel] = `file:${perm}:${hash}`;
      }
    }
  }
  await walk(dir, '');
  return out;
}

function makeHostSnapshots(root: string, port = 39201): HostConfigSnapshot[] {
  return [
    {
      host: 'claude',
      root,
      existingMcpServers: ['github', 'chrome-devtools'],
      serenaEntry: { transport: 'stdio' },
    },
    {
      host: 'cursor',
      root,
      existingMcpServers: ['github', 'fast-tools'],
    },
    {
      host: 'codex',
      root,
      existingMcpServers: ['magpie', 'serena'],
      serenaEntry: { transport: 'http', url: `http://127.0.0.1:${port}/mcp`, port },
    },
    {
      host: 'kiro',
      root,
      existingMcpServers: ['postgres'],
    },
    {
      host: 'pi',
      root,
      existingMcpServers: ['context7'],
    },
    {
      host: 'agy',
      root,
      existingMcpServers: ['github', 'magpie'],
      serenaEntry: { transport: 'http', url: `http://127.0.0.1:${port}/mcp`, port },
    },
  ];
}

function allCheckIds(preview: Preview): string[] {
  return preview.requiredChecks.map(item => item.id);
}

// ---------------------------------------------------------------------------
// 极简无 GUI 轻 DOM（与 Task 18 保持同一语义与焦点清除行为）
// ---------------------------------------------------------------------------
class LightEvent {
  readonly type: string;
  readonly key: string;
  readonly bubbles: boolean;
  defaultPrevented = false;
  target: LightNode | null = null;
  currentTarget: LightNode | null = null;
  constructor(type: string, init: { key?: string; bubbles?: boolean } = {}) {
    this.type = type;
    this.key = init.key ?? '';
    this.bubbles = init.bubbles ?? true;
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

class LightNode {
  readonly tagName: string;
  readonly namespaceURI: string | null;
  readonly ownerDocument: LightDocument;
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly children: LightNode[] = [];
  readonly #listeners = new Map<string, Array<(event: LightEvent) => void>>();
  parentNode: LightNode | null = null;
  #text = '';
  className = '';
  disabled = false;
  checked = false;
  value = '';
  tabIndex = 0;

  constructor(doc: LightDocument, tagName: string, namespaceURI: string | null = null) {
    this.ownerDocument = doc;
    this.tagName = namespaceURI ? tagName : tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
  }

  get id(): string { return this.attributes.get('id') ?? ''; }
  set id(v: string) { this.setAttribute('id', v); }
  get textContent(): string {
    return this.children.length === 0 ? this.#text : this.#text + this.children.map(c => c.textContent).join('');
  }
  set textContent(v: string) {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this.#text = String(v ?? '');
  }
  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === 'class') this.className = str;
    if (name === 'disabled') this.disabled = true;
    if (name === 'tabindex') this.tabIndex = Number(str);
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(name: string): string | null {
    if (name === 'class') return this.className || null;
    if (name === 'disabled') return this.disabled ? '' : null;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      if (camel in this.dataset) return this.dataset[camel];
    }
    return this.attributes.get(name) ?? null;
  }
  appendChild(child: LightNode): LightNode {
    if (child.parentNode) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  replaceChildren(...nodes: LightNode[]): void {
    const active = this.ownerDocument.activeElement;
    if (active && isContainedIn(this, active) && active !== this) {
      this.ownerDocument.activeElement = null;
    }
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this.#text = '';
    for (const n of nodes) this.appendChild(n);
  }
  addEventListener(type: string, fn: (event: LightEvent) => void): void {
    const list = this.#listeners.get(type) ?? [];
    list.push(fn);
    this.#listeners.set(type, list);
  }
  dispatchEvent(event: LightEvent): boolean {
    event.target = this;
    let cur: LightNode | null = this;
    while (cur) {
      event.currentTarget = cur;
      const list = cur.#listeners.get(event.type);
      if (list) for (const fn of [...list]) fn(event);
      if (!event.bubbles) break;
      cur = cur.parentNode;
    }
    return !event.defaultPrevented;
  }
  focus(): void { this.ownerDocument.activeElement = this; }
  click(): void {
    if (this.disabled) return;
    if (this.tagName === 'INPUT' && this.getAttribute('type') === 'checkbox') {
      this.checked = !this.checked;
      this.dispatchEvent(new LightEvent('change', { bubbles: true }));
    }
    this.dispatchEvent(new LightEvent('click', { bubbles: true }));
  }
  querySelectorAll(selector: string): LightNode[] {
    const found: LightNode[] = [];
    const visit = (node: LightNode) => {
      for (const child of node.children) {
        if (matchesSimple(child, selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }
  querySelector(selector: string): LightNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function isContainedIn(parent: LightNode, child: LightNode): boolean {
  let cur: LightNode | null = child;
  while (cur) {
    if (cur === parent) return true;
    cur = cur.parentNode;
  }
  return false;
}

function matchesSimple(node: LightNode, selector: string): boolean {
  const s = selector.trim();
  if (s.startsWith('#')) return node.id === s.slice(1);
  const tagMatch = s.match(/^[a-zA-Z0-9-]+/);
  if (tagMatch && node.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
  const attrs = [...s.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
  for (const [, key, val] of attrs) {
    const got = node.getAttribute(key!);
    if (got === null) return false;
    if (val !== undefined && got !== val) return false;
  }
  return true;
}

class LightDocument {
  activeElement: LightNode | null = null;
  createElement(tag: string): LightNode { return new LightNode(this, tag); }
  createElementNS(ns: string, tag: string): LightNode { return new LightNode(this, tag, ns); }
}

const UI_WAIT_TIMEOUT_MS = 5_000;
const UI_WAIT_POLL_MS = 10;

async function waitForUi(
  predicate: () => boolean,
  description: string,
  rootEl?: LightNode,
  timeoutMs = UI_WAIT_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, UI_WAIT_POLL_MS));
  }
  if (predicate()) return;
  const detail = rootEl
    ? `；当前视图=${rootEl.dataset.view ?? ''}，同步态=${rootEl.dataset.syncState ?? ''}，片段="${rootEl.textContent.slice(0, 160)}"`
    : '';
  throw new Error(`等待界面状态超时（${timeoutMs}ms）：${description}${detail}`);
}

async function createSocketBridge(home: string, socketPath: string): Promise<{
  call(payload: string): Promise<string>;
  close(): Promise<void>;
}> {
  const key = await fs.readFile(join(home, 'workbench.key'));
  const activeSockets = new Set<Socket>();
  let closed = false;

  return {
    async call(payload: string): Promise<string> {
      if (closed) throw new Error('bridge-closed');
      const decoded = Buffer.from(payload, 'base64').toString('utf8');
      return new Promise<string>((resolvePromise, rejectPromise) => {
        const socket: Socket = connect(socketPath);
        const rl = createInterface({ input: socket });
        activeSockets.add(socket);
        let stage: 'challenge' | 'hello-ok' | 'reply' = 'challenge';
        let settled = false;

        const finish = (err?: Error, reply?: string) => {
          if (settled) return;
          settled = true;
          activeSockets.delete(socket);
          rl.close();
          socket.destroy();
          if (err) rejectPromise(err);
          else resolvePromise(Buffer.from(reply!, 'utf8').toString('base64'));
        };

        socket.on('error', err => finish(err));
        rl.on('close', () => finish(new Error('socket-closed-before-reply')));
        rl.on('line', line => {
          try {
            if (stage === 'challenge') {
              const challengeMsg = JSON.parse(line) as { challenge: string };
              const proof = createHmac('sha256', key)
                .update(`baton:${IPC_VERSION}:${challengeMsg.challenge}`)
                .digest('hex');
              stage = 'hello-ok';
              socket.write(`${JSON.stringify({ version: IPC_VERSION, action: 'hello', proof })}\n`);
            } else if (stage === 'hello-ok') {
              const ack = JSON.parse(line) as { ok: boolean };
              if (!ack.ok) {
                finish(new Error('handshake-failed'));
                return;
              }
              stage = 'reply';
              socket.write(`${decoded}\n`);
            } else {
              finish(undefined, line);
            }
          } catch (error) {
            finish(error instanceof Error ? error : new Error(String(error)));
          }
        });
      });
    },
    async close(): Promise<void> {
      closed = true;
      for (const socket of activeSockets) socket.destroy();
      activeSockets.clear();
    },
  };
}

describe('Serena 逐项确认一致性', () => {
  const required = ['loopback-trust', 'isolated-drill', 'host-boundary', 'java-memory-cost'];

  it.each([
    { name: '完整', checks: required, expected: 'drill-validated' },
    { name: '乱序', checks: [...required].reverse(), expected: 'drill-validated' },
    { name: '缺项', checks: required.slice(1), expected: 'rejected' },
    { name: '重复', checks: [...required, 'host-boundary'], expected: 'rejected' },
    { name: '等长但重复', checks: [...required.slice(1), 'host-boundary'], expected: 'rejected' },
    { name: '额外项', checks: [...required, 'unknown'], expected: 'rejected' },
    { name: '未知项替换必选项', checks: [...required.slice(1), 'unknown'], expected: 'rejected' },
    { name: '非法元素', checks: [...required, null], expected: 'rejected' },
    { name: '非数组', checks: required.join(','), expected: 'rejected' },
    { name: '取消', decision: 'cancel', checks: [], expected: 'cancelled' },
    { name: '未知决策', decision: 'defer', checks: required, expected: 'rejected' },
  ])('$name：仅显式批准且每项恰好一次才通过，消费后不可重放', async row => {
    const sandboxRoot = await scratchDir('baton-t20-checks-');
    const root = await createFakeProject(sandboxRoot, 'sample');
    const stateDir = join(sandboxRoot, 'state');
    await fs.mkdir(stateDir, { mode: 0o700 });
    const registryFile = join(stateDir, 'registry.json');
    await writePrivateJson(registryFile, { schemaVersion: 1, services: [] });
    const before = await snapshotTree(sandboxRoot);
    const project = { projectId: 'sample', rootBindingId: `root-${createHash('sha256').update(root).digest('hex')}` };
    const manager = new SerenaManager({
      serena: { selectedRoot: root, projectId: project.projectId, stateDir, registryFile, sandboxRoot },
      async inspectProjectMeta() { return { root, files: 42, languages: ['typescript', 'java'] }; },
    });
    // 直接在交付入口注入畸形运行时值，不能让外层 IPC 类型校验掩盖下层误批。
    const decision = (row.decision ?? 'approve') as 'approve' | 'cancel';
    const acknowledgedChecks = row.checks as string[];
    const desktop = createSerenaDesktopHandlers([{ ...project, root, manager }]);
    const params = { ...project, operation: 'register' as const };
    const preview = await desktop.previewSerena!(params);
    if (!preview.ok || !preview.data.confirmable) throw new Error('隔离项目应可预览');
    const { previewId, previewFingerprint } = preview.data;
    const confirm = { ...params, previewId, previewFingerprint, decision, acknowledgedChecks };
    const result = await desktop.confirmSerena!(confirm);
    const demo = evaluateDemoSerenaPreview({ project }, 'register', 1);
    const simulated = validateDemoSerenaConfirm(demo, decision, acknowledgedChecks);
    const cliExit = await runNative(['register', '--root', root], {
      manager,
      confirm: async () => ({ approved: decision === 'approve', cancelled: decision === 'cancel', acknowledgedChecks }),
    });

    expect(await snapshotTree(sandboxRoot)).toEqual(before);
    expect(await desktop.confirmSerena!({ ...confirm, decision: 'approve', acknowledgedChecks: required }))
      .toMatchObject({ ok: false, code: 'stale-preview' });
    expect.soft(cliExit).toBe(row.expected === 'drill-validated' ? 0 : 3);
    expect.soft(simulated).toMatchObject({ outcome: row.expected, mutations: 0, realEffectApplied: false });
    expect(result).toMatchObject(row.expected === 'rejected'
      ? { ok: false, code: 'permission-denied' }
      : { ok: true, data: { outcome: row.expected, mutations: 0, realEffectApplied: false } });
  });
});

describe('confirmedRoot', () => {
  it('真实 Go 子进程执行 TestStalePreview 全部子测试均通过', () => {
    const minimum = `-mmacosx-version-min=${LOCK.minimumSystemVersion}`;
    const result = spawnSync(
      GO_BINARY,
      ['-C', join(ROOT, 'desktop'), 'test', '-count=1', '-v', '-run', 'TestStalePreview', './...'],
      {
        encoding: 'utf8',
        timeout: 180_000,
        env: {
          ...process.env,
          GOTOOLCHAIN: 'local',
          GOWORK: 'off',
          GOPROXY: 'off',
          GOFLAGS: '-mod=readonly',
          MACOSX_DEPLOYMENT_TARGET: LOCK.minimumSystemVersion,
          CGO_CFLAGS: minimum,
          CGO_LDFLAGS: minimum,
        },
      },
    );
    expect(result.status, result.stdout + result.stderr).toBe(0);
    for (const sub of [
      '30000文件可预览且30001与非法数拒绝',
      '软链与预览后换根拒绝',
      '确认后指纹改变与事实漂移拒绝',
      '跨根换项目身份与换动作拒绝',
      '取消拒绝伪造漏勾与重放均不通过',
      '并发写互斥拒绝',
      '未停或状态未知禁止注销且停用意图保留',
      '白名单仅限受权UI与禁止解锁真实执行',
      'Bridge层serena.preview到serena.confirm防未预览伪造重放与跨项目',
      'D3返工：原生校验拒绝未登记start与未知登记态及矛盾状态',
      'D3返工：相同事实再次预览不复活旧确认且已消费记录有界',
      'D3返工：Bridge核验精确必勾项拒绝矛盾投影假成功与重复预览重连不复活',
    ]) {
      expect(result.stdout).toContain(`--- PASS: TestStalePreview/${sub} (`);
    }
    expect(result.stdout).toContain('--- PASS: TestStalePreview (');
    expect(result.stdout).not.toMatch(/--- (FAIL|SKIP):/);
  }, 200_000);

  it('30000/30001 上限、非法数、错误身份、软链与预览后换根拦截，且全过程零写入与锁保持 guidance-only', async () => {
    const lock = await loadRuntimeLock();
    expect(lock).toMatchObject({ status: 'guidance-only', installable: false, artifacts: [] });

    const sandbox = await scratchDir('baton-t20-limits-');
    const stateDir = join(sandbox, 'state');
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    const registryFile = join(stateDir, 'registry.json');
    await writePrivateJson(registryFile, { schemaVersion: 1, services: [] });

    const projectRoot = await createFakeProject(sandbox, 'proj-java', 'git-dir');
    const otherRoot = await createFakeProject(sandbox, 'proj-other', 'git-dir');
    const symlinkRoot = join(sandbox, 'proj-symlink');
    await fs.symlink(projectRoot, symlinkRoot);

    let currentFiles: unknown = 30_000;
    const access: SerenaManagerAccess = {
      serena: {
        selectedRoot: projectRoot,
        projectId: 'proj-java',
        stateDir,
        registryFile,
        sandboxRoot: sandbox,
      },
      async inspectProjectMeta(root: string) {
        return {
          root,
          files: currentFiles,
          languages: ['typescript', 'java'],
          hostSnapshots: makeHostSnapshots(root, 39201),
        };
      },
      proposedPort: 39201,
    };
    const manager = new SerenaManager(access);
    const beforeTree = await snapshotTree(sandbox);

    // 1. 30000 文件可预览并含回环信任、Java 内存成本、缺来源原因与宿主边界
    const okPreview = await manager.preview(projectRoot, { action: 'register', origin: 'ui' });
    expect(okPreview.confirmable).toBe(true);
    expect(okPreview.isolatedDrill).toBe(true);
    expect(okPreview.realExecutionEnabled).toBe(false);
    expect(okPreview.mutations).toBe(0);
    expect(okPreview.fileCount).toBe(30_000);
    expect(okPreview.hasJava).toBe(true);
    expect(okPreview.loopbackTrustNotice).toContain('127.0.0.1');
    expect(okPreview.javaCostNotice).toContain('JDTLS');
    expect(okPreview.missingSources.length).toBeGreaterThanOrEqual(6);
    expect(okPreview.requiredChecks.some(c => c.id === 'java-memory-cost')).toBe(true);

    // 正例确认并执行隔离演练：不得宣称真实已登记
    const issued = await manager.confirm(okPreview, {
      approved: true,
      acknowledgedChecks: allCheckIds(okPreview),
    });
    expect(issued.ok).toBe(true);
    if (!issued.ok) throw new Error('expected approval');
    const drill = await manager.execute(
      { kind: 'register', root: projectRoot, project: okPreview.project!, origin: 'ui' },
      issued.approval,
    );
    expect(drill.ok).toBe(true);
    expect(drill.status).toBe('drill-validated');
    expect(drill.policyApproved).toBe(true);
    expect(drill.realExecutionEnabled).toBe(false);
    expect(drill.realEffectApplied).toBe(false);
    expect(drill.mutations).toBe(0);
    expect(drill.reasonCode).toBe('isolated-drill-only');
    expect(drill.notice).not.toMatch(/已登记成功|已完成真实登记/);

    // 2. 30001 文件拒绝
    currentFiles = 30_001;
    const overPreview = await manager.preview(projectRoot, { action: 'register', origin: 'ui' });
    expect(overPreview.confirmable).toBe(false);
    expect(overPreview.reasonCode).toBe('over-limit');

    // 3. 非法文件数（负数、小数、NaN、字符串）全部拒绝
    for (const bad of [-1, 12.5, Number.NaN, '100']) {
      currentFiles = bad;
      const badPrev = await manager.preview(projectRoot, { action: 'register', origin: 'ui' });
      expect(badPrev.confirmable).toBe(false);
      expect(badPrev.reasonCode).toBe('invalid-file-count');
    }

    // 4. 软链与错根/错身份拒绝
    currentFiles = 120;
    const symPrev = await manager.preview(symlinkRoot, { action: 'register', origin: 'ui' });
    expect(symPrev.confirmable).toBe(false);
    expect(symPrev.reasonCode).toBe('symlink-root-rejected');

    const wrongRootPrev = await manager.preview(otherRoot, { action: 'register', origin: 'ui' });
    expect(wrongRootPrev.confirmable).toBe(false);
    expect(wrongRootPrev.reasonCode).toBe('wrong-root');

    const badIdMgr = new SerenaManager({
      ...access,
      serena: { ...access.serena, projectId: '../illegal/id' },
    });
    const badIdPrev = await badIdMgr.preview(projectRoot, { action: 'register', origin: 'ui' });
    expect(badIdPrev.confirmable).toBe(false);
    expect(badIdPrev.reasonCode).toBe('invalid-project-ref');

    // 5. 预览并确认后原地换根，执行必须拒绝
    const swapTarget = await createFakeProject(sandbox, 'proj-swap', 'git-dir');
    const swapMgr = new SerenaManager({
      serena: {
        selectedRoot: swapTarget,
        projectId: 'proj-swap',
        stateDir,
        registryFile,
        sandboxRoot: sandbox,
      },
      async inspectProjectMeta(root: string) {
        return { root, files: 50, languages: ['typescript'] };
      },
      proposedPort: 39209,
    });
    const preSwap = await swapMgr.preview(swapTarget, { action: 'register', origin: 'ui' });
    expect(preSwap.confirmable).toBe(true);
    const swapGrant = await swapMgr.confirm(preSwap, {
      approved: true,
      acknowledgedChecks: allCheckIds(preSwap),
    });
    expect(swapGrant.ok).toBe(true);
    if (!swapGrant.ok) throw new Error('expected swap grant');

    // 原地将目录替换为另一个全新物理目录（inode 改变）
    const movedAside = join(sandbox, 'proj-swap-old');
    await fs.rename(swapTarget, movedAside);
    await createFakeProject(sandbox, 'proj-swap', 'git-dir');
    const swappedRes = await swapMgr.execute(
      { kind: 'register', root: swapTarget, project: preSwap.project!, origin: 'ui' },
      swapGrant.approval,
    );
    expect(swappedRes.ok).toBe(false);
    expect(swappedRes.status).toBe('rejected');
    expect(swappedRes.reasonCode).toBe('root-changed');

    // 原先只读样本目录（除显式换根目录外）以及 stateDir 均零写入
    const stateAfter = await snapshotTree(stateDir);
    const stateBefore: Record<string, string> = {};
    for (const [k, v] of Object.entries(beforeTree)) {
      if (k.startsWith('state/')) stateBefore[k.slice('state/'.length)] = v;
    }
    expect(stateAfter).toEqual(stateBefore);
  });

  it('默认未授权、既有只读事实不授权、冲突事实、取消/拒绝/伪造/重放/陈旧/跨根/换动作全部拒绝', async () => {
    const defaultMgr = new SerenaManager();
    const unauthPrev = await defaultMgr.preview('/tmp/anything', { action: 'register', origin: 'ui' });
    expect(unauthPrev.confirmable).toBe(false);
    expect(unauthPrev.reasonCode).toBe('no-trusted-source');

    const sandbox = await scratchDir('baton-t20-auth-');
    const stateDir = join(sandbox, 'state');
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    const registryFile = join(stateDir, 'registry.json');
    const dataDirA = join(sandbox, 'data-a');
    await fs.mkdir(dataDirA, { recursive: true });
    const rootA = await createFakeProject(sandbox, 'proj-a', 'git-dir');
    const rootB = await createFakeProject(sandbox, 'proj-b', 'git-dir');

    // 先放已登记且运行健康的只读事实，证明既有只读事实绝不直接授权操作
    await writePrivateJson(registryFile, {
      schemaVersion: 1,
      services: [{
        root: rootA,
        port: 39211,
        desiredState: 'running',
        languages: ['typescript'],
        dataDir: dataDirA,
        serviceLabel: 'com.baton.serena.testa',
      }],
    });

    let metaFiles = 80;
    const makeAccess = (
      root: string,
      projectId: string,
      opts?: { processState?: 'running' | 'stopped' | 'unknown'; volumeState?: 'online' | 'offline' },
    ): SerenaManagerAccess => ({
      serena: {
        selectedRoot: root,
        projectId,
        stateDir,
        registryFile,
        sandboxRoot: sandbox,
        volumeState: opts?.volumeState,
        async probeProcess() {
          return { root, port: 39211, state: opts?.processState ?? 'running' };
        },
        async probeHosts() {
          return [{ host: 'claude', root, state: 'connected', configuredPort: 39211 }];
        },
        async probeSemantics() {
          return { root, port: 39211, status: 'available', matched: true };
        },
      },
      async inspectProjectMeta(r: string) {
        return { root: r, files: metaFiles, languages: ['typescript'], hostSnapshots: makeHostSnapshots(r, 39211) };
      },
    });

    const mgrA = new SerenaManager(makeAccess(rootA, 'proj-a'));
    const prevStop = await mgrA.preview(rootA, { action: 'stop', origin: 'ui' });
    expect(prevStop.confirmable).toBe(true);
    expect(prevStop.facts.overall).toBe('ready');

    // 1. 伪造 Approval（直接拼字段拷贝）必须拒绝
    const forgedApproval: Approval = Object.freeze({
      action: 'stop',
      target: prevStop.project!.rootBindingId,
      fingerprint: prevStop.fingerprint,
    });
    const forgedRes = await mgrA.execute(
      { kind: 'stop', root: rootA, project: prevStop.project!, origin: 'ui' },
      forgedApproval,
    );
    expect(forgedRes.ok).toBe(false);
    expect(forgedRes.reasonCode).toBe('forged-approval');

    // 2. 取消、取消后复用拦截、独立拒绝与漏勾逐项核对项均不签发批准
    const cancelled = await mgrA.confirm(prevStop, { approved: false, cancelled: true });
    expect(cancelled).toMatchObject({ ok: false, status: 'cancelled', reasonCode: 'cancelled' });
    const afterCancel = await mgrA.confirm(prevStop, { approved: true, acknowledgedChecks: allCheckIds(prevStop) });
    expect(afterCancel).toMatchObject({ ok: false, status: 'rejected', reasonCode: 'stale-preview' });

    const prevStopDeny = await mgrA.preview(rootA, { action: 'stop', origin: 'ui' });
    const denied = await mgrA.confirm(prevStopDeny, { approved: false });
    expect(denied).toMatchObject({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });

    const prevStopPartial = await mgrA.preview(rootA, { action: 'stop', origin: 'ui' });
    const missingChecks = await mgrA.confirm(prevStopPartial, { approved: true, acknowledgedChecks: ['loopback-trust'] });
    expect(missingChecks).toMatchObject({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });

    // 补充 restart 与 reconcile-hosts 正例演练
    for (const op of ['restart', 'reconcile-hosts'] as const) {
      const pOp = await mgrA.preview(rootA, { action: op, origin: 'ui' });
      expect(pOp.confirmable).toBe(true);
      const gOp = await mgrA.confirm(pOp, { approved: true, acknowledgedChecks: allCheckIds(pOp) });
      expect(gOp.ok).toBe(true);
      if (!gOp.ok) throw new Error(`expected grant for ${op}`);
      const rOp = await mgrA.execute({ kind: op, root: rootA, project: pOp.project!, origin: 'ui' }, gOp.approval);
      expect(rOp).toMatchObject({ ok: true, status: 'drill-validated', realEffectApplied: false, mutations: 0 });
    }

    // 3. 换动作与跨根复用批准必须拒绝
    const prevStop2 = await mgrA.preview(rootA, { action: 'stop', origin: 'ui' });
    const grantStop = await mgrA.confirm(prevStop2, { approved: true, acknowledgedChecks: allCheckIds(prevStop2) });
    expect(grantStop.ok).toBe(true);
    if (!grantStop.ok) throw new Error('expected grantStop');
    const wrongAction = await mgrA.execute(
      { kind: 'restart', root: rootA, project: prevStop2.project!, origin: 'ui' },
      grantStop.approval,
    );
    expect(wrongAction.ok).toBe(false);
    expect(wrongAction.reasonCode).toBe('action-mismatch');

    const prevStop3 = await mgrA.preview(rootA, { action: 'stop', origin: 'ui' });
    const grantCross = await mgrA.confirm(prevStop3, { approved: true, acknowledgedChecks: allCheckIds(prevStop3) });
    expect(grantCross.ok).toBe(true);
    if (!grantCross.ok) throw new Error('expected grantCross');
    const crossRoot = await mgrA.execute(
      { kind: 'stop', root: rootB, project: { projectId: 'proj-b', rootBindingId: 'root-other' }, origin: 'ui' },
      grantCross.approval,
    );
    expect(crossRoot.ok).toBe(false);
    expect(crossRoot.reasonCode).toBe('cross-root-approval');

    // 4. 一次通过后重放拒绝
    const prevStop4 = await mgrA.preview(rootA, { action: 'stop', origin: 'ui' });
    const grantOnce = await mgrA.confirm(prevStop4, { approved: true, acknowledgedChecks: allCheckIds(prevStop4) });
    expect(grantOnce.ok).toBe(true);
    if (!grantOnce.ok) throw new Error('expected grantOnce');
    const firstExec = await mgrA.execute(
      { kind: 'stop', root: rootA, project: prevStop4.project!, origin: 'ui' },
      grantOnce.approval,
    );
    expect(firstExec.ok).toBe(true);
    expect(firstExec.status).toBe('drill-validated');
    expect(firstExec.desiredStatePreserved).toBe(true);
    expect(firstExec.realEffectApplied).toBe(false);

    const replayExec = await mgrA.execute(
      { kind: 'stop', root: rootA, project: prevStop4.project!, origin: 'ui' },
      grantOnce.approval,
    );
    expect(replayExec.ok).toBe(false);
    expect(replayExec.reasonCode).toBe('approval-replayed');

    // 5. 批准后文件数变化（陈旧指纹）拒绝
    const prevRestart = await mgrA.preview(rootA, { action: 'restart', origin: 'ui' });
    const grantStale = await mgrA.confirm(prevRestart, { approved: true, acknowledgedChecks: allCheckIds(prevRestart) });
    expect(grantStale.ok).toBe(true);
    if (!grantStale.ok) throw new Error('expected grantStale');
    metaFiles = 85;
    const staleRes = await mgrA.execute(
      { kind: 'restart', root: rootA, project: prevRestart.project!, origin: 'ui' },
      grantStale.approval,
    );
    expect(staleRes.ok).toBe(false);
    expect(staleRes.reasonCode).toBe('stale-preview');

    // 6. 冲突事实（重复端口 / 宽权限 0644 / 停用意图与运行态冲突）一律拒绝预览确认
    await writePrivateJson(registryFile, {
      schemaVersion: 1,
      services: [
        { root: rootA, port: 39211, desiredState: 'stopped', languages: ['typescript'], dataDir: dataDirA },
      ],
    });
    const conflictPrev = await mgrA.preview(rootA, { action: 'unregister', origin: 'ui' });
    expect(conflictPrev.confirmable).toBe(false);
    expect(conflictPrev.reasonCode).toBe('desired-state-conflict');

    await writePrivateJson(registryFile, {
      schemaVersion: 1,
      services: [
        { root: rootA, port: 39211, desiredState: 'running', languages: ['typescript'], dataDir: dataDirA },
        { root: rootB, port: 39211, desiredState: 'running', languages: ['typescript'], dataDir: dataDirA },
      ],
    });
    const dupPortPrev = await mgrA.preview(rootA, { action: 'restart', origin: 'ui' });
    expect(dupPortPrev.confirmable).toBe(false);
    expect(dupPortPrev.reasonCode).toBe('duplicate-port');

    await fs.chmod(registryFile, 0o644);
    const unsafePermPrev = await mgrA.preview(rootA, { action: 'restart', origin: 'ui' });
    expect(unsafePermPrev.confirmable).toBe(false);
    expect(unsafePermPrev.reasonCode).toBe('unsafe-registry-permissions');
  });

  it('并发互斥、未停或状态未知禁止注销、已停受控注销与停用意图保留', async () => {
    const sandbox = await scratchDir('baton-t20-conc-');
    const stateDir = join(sandbox, 'state');
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    const registryFile = join(stateDir, 'registry.json');
    const dataDir = join(sandbox, 'data');
    await fs.mkdir(dataDir, { recursive: true });
    const projectRoot = await createFakeProject(sandbox, 'proj-svc', 'git-dir');

    let desired: 'running' | 'stopped' = 'running';
    let procState: 'running' | 'stopped' | 'unknown' = 'running';
    const concControl: { release: (() => void) | null; entered: (() => void) | null } = { release: null, entered: null };
    let holdNextMeta = false;

    const writeReg = async () => writePrivateJson(registryFile, {
      schemaVersion: 1,
      services: [{
        root: projectRoot,
        port: 39222,
        desiredState: desired,
        languages: ['typescript'],
        dataDir,
        serviceLabel: 'com.baton.serena.svc',
      }],
    });
    await writeReg();

    const mgr = new SerenaManager({
      serena: {
        selectedRoot: projectRoot,
        projectId: 'proj-svc',
        stateDir,
        registryFile,
        sandboxRoot: sandbox,
        async probeProcess() {
          return { root: projectRoot, port: 39222, state: procState };
        },
        async probeHosts() {
          return [{ host: 'claude', root: projectRoot, state: 'connected', configuredPort: 39222 }];
        },
        async probeSemantics() {
          return { root: projectRoot, port: 39222, status: procState === 'running' ? 'available' : 'unavailable', matched: procState === 'running' };
        },
      },
      async inspectProjectMeta(r: string) {
        if (holdNextMeta) {
          holdNextMeta = false;
          concControl.entered?.();
          await new Promise<void>(resolve => { concControl.release = resolve; });
        }
        return { root: r, files: 100, languages: ['typescript'], hostSnapshots: makeHostSnapshots(r, 39222) };
      },
    });

    // 运行中禁止注销
    const runUnreg = await mgr.preview(projectRoot, { action: 'unregister', origin: 'ui' });
    expect(runUnreg.confirmable).toBe(false);
    expect(runUnreg.reasonCode).toBe('not-stopped');

    // 状态未知禁止注销
    procState = 'unknown';
    const unkUnreg = await mgr.preview(projectRoot, { action: 'unregister', origin: 'ui' });
    expect(unkUnreg.confirmable).toBe(false);
    expect(unkUnreg.reasonCode).toBe('not-stopped');

    // 明确停用后允许受控注销演练，并保留停用意图
    desired = 'stopped';
    procState = 'stopped';
    await writeReg();
    const stopUnreg = await mgr.preview(projectRoot, { action: 'unregister', origin: 'ui' });
    expect(stopUnreg.confirmable).toBe(true);
    const unregGrant = await mgr.confirm(stopUnreg, { approved: true, acknowledgedChecks: allCheckIds(stopUnreg) });
    expect(unregGrant.ok).toBe(true);
    if (!unregGrant.ok) throw new Error('expected unregGrant');
    const unregRes = await mgr.execute(
      { kind: 'unregister', root: projectRoot, project: stopUnreg.project!, origin: 'ui' },
      unregGrant.approval,
    );
    expect(unregRes.ok).toBe(true);
    expect(unregRes.status).toBe('drill-validated');
    expect(unregRes.desiredStatePreserved).toBe(true);
    expect(unregRes.realEffectApplied).toBe(false);

    // 同根并发写互斥：两个独立已批准动作并发撞上同根时，第二个必须立拒 concurrent-write
    const prev1 = await mgr.preview(projectRoot, { action: 'start', origin: 'ui' });
    const grant1 = await mgr.confirm(prev1, { approved: true, acknowledgedChecks: allCheckIds(prev1) });
    const prev2 = await mgr.preview(projectRoot, { action: 'restart', origin: 'ui' });
    const grant2 = await mgr.confirm(prev2, { approved: true, acknowledgedChecks: allCheckIds(prev2) });
    expect(grant1.ok && grant2.ok).toBe(true);
    if (!grant1.ok || !grant2.ok) throw new Error('expected both grants');

    const heldReady = new Promise<void>(resolve => { concControl.entered = resolve; });
    holdNextMeta = true;
    const pFirst = mgr.execute({ kind: 'start', root: projectRoot, project: prev1.project!, origin: 'ui' }, grant1.approval);
    await heldReady;
    const secondRes = await mgr.execute({ kind: 'restart', root: projectRoot, project: prev2.project!, origin: 'ui' }, grant2.approval);
    expect(secondRes.ok).toBe(false);
    expect(secondRes.reasonCode).toBe('concurrent-write');

    concControl.release?.();
    const firstRes = await pFirst;
    expect(firstRes.ok).toBe(true);
    expect(firstRes.status).toBe('drill-validated');
  });

  it('区分项目内五类配置与外部 Hook 管理的 Antigravity，保留无关 MCP 并拦截配置冲突', () => {
    const root = '/tmp/baton-hosts-sample';
    const project: ProjectRef = { projectId: 'proj-hosts', rootBindingId: 'root-hosts' };
    const plan = previewBindings({
      project,
      canonicalRoot: root,
      operation: 'register',
      port: 39230,
      snapshots: makeHostSnapshots(root, 39230),
    });

    expect(plan.readOnly).toBe(true);
    expect(plan.mutations).toBe(0);
    expect(plan.hasConflict).toBe(false);
    expect(plan.expectedEndpoint).toBe('http://127.0.0.1:39230/mcp');
    expect(plan.projectManagedHosts.map(h => h.host)).toEqual(['claude', 'cursor', 'codex', 'kiro', 'pi']);
    expect(plan.projectManagedHosts.every(h => h.management === 'project-file' && h.preservesUnrelatedMcp)).toBe(true);
    expect(plan.projectManagedHosts.find(h => h.host === 'claude')?.replacesLegacyStdio).toBe(true);
    expect(plan.externalHookHosts.map(h => h.host)).toEqual(['agy']);
    expect(plan.externalHookHosts[0]).toMatchObject({
      host: 'agy',
      management: 'external-hook',
      directWriteAllowed: false,
      action: 'external-hook-managed',
      preservesUnrelatedMcp: true,
    });
    expect(plan.preservedMcpServers).toEqual(['chrome-devtools', 'context7', 'fast-tools', 'github', 'magpie', 'postgres']);

    // 跨根快照或损坏配置必须标冲突并阻断
    const conflictPlan = previewBindings({
      project,
      canonicalRoot: root,
      operation: 'reconcile-hosts',
      port: 39230,
      snapshots: [
        { host: 'claude', root: '/tmp/other-root', existingMcpServers: ['github'] },
        { host: 'cursor', root, existingMcpServers: [], parseError: true },
      ],
    });
    expect(conflictPlan.hasConflict).toBe(true);
    expect(conflictPlan.conflictReasons).toContain('cross-root-host-snapshot');
    expect(conflictPlan.conflictReasons).toContain('host-config-parse-error');
  });

  it('CLI 与桌面 UI 共用同一 SerenaManager 策略、白名单仅受权 UI 展示边界且防切项目串用与慢回包污染', async () => {
    const sandbox = await scratchDir('baton-t20-shared-');
    const stateDir = join(sandbox, 'state');
    const homeDir = join(sandbox, 'svc-home');
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(homeDir, { recursive: true, mode: 0o700 });
    const registryFile = join(stateDir, 'registry.json');
    await writePrivateJson(registryFile, { schemaVersion: 1, services: [] });

    const rootA = await createFakeProject(sandbox, 'proj-ui-a', 'git-dir');
    const rootB = await createFakeProject(sandbox, 'proj-ui-b', 'git-dir');

    const makeMgr = (root: string, projectId: string, files: number, languages: string[]) => new SerenaManager({
      serena: {
        selectedRoot: root,
        projectId,
        stateDir,
        registryFile,
        sandboxRoot: sandbox,
      },
      async inspectProjectMeta(r: string) {
        return { root: r, files, languages, hostSnapshots: makeHostSnapshots(r, 39240) };
      },
      proposedPort: 39240,
    });

    const sharedMgrA = makeMgr(rootA, 'proj-ui-a', 200, ['typescript', 'java']);
    const sharedMgrB = makeMgr(rootB, 'proj-ui-b', 40, ['typescript']);

    // 1. CLI 走同一 sharedMgrA：preview 成功、白名单越权拒绝、无逐项确认 --confirm 拒绝、危险参数拒绝、完整确认演练通过
    const outLines: string[] = [];
    const errLines: string[] = [];
    const prevCode = await runNative(['preview', '--root', rootA, '--action', 'register', '--json'], {
      manager: sharedMgrA,
      stdout: line => outLines.push(line),
      stderr: line => errLines.push(line),
    });
    expect(prevCode).toBe(0);
    const cliPrevJson = JSON.parse(outLines.join('\n')) as Preview;
    expect(cliPrevJson.isolatedDrill).toBe(true);
    expect(cliPrevJson.realExecutionEnabled).toBe(false);
    expect(cliPrevJson.hasJava).toBe(true);

    // CLI 试图操作白名单（新增与移除）必须直接拒绝
    for (const badCmd of ['exempt-add', 'exempt-remove', 'whitelist'] as const) {
      errLines.length = 0;
      const exemptCliCode = await runNative([badCmd, '--root', rootA], {
        manager: sharedMgrA,
        stdout: line => outLines.push(line),
        stderr: line => errLines.push(line),
      });
      expect(exemptCliCode).not.toBe(0);
      expect(errLines.join('\n')).toContain('ui-approval-required');
    }

    // 受权 UI 白名单新增与移除正例（隔离演练，零写入）
    const exemptPrevAdd = await sharedMgrA.preview(rootA, { action: 'exempt-add', origin: 'ui' });
    expect(exemptPrevAdd.confirmable).toBe(true);
    const exemptAddGrant = await sharedMgrA.confirm(exemptPrevAdd, { approved: true, acknowledgedChecks: allCheckIds(exemptPrevAdd) });
    expect(exemptAddGrant.ok).toBe(true);
    if (!exemptAddGrant.ok) throw new Error('expected exemptAddGrant');
    const exemptAddExec = await sharedMgrA.execute(
      { kind: 'exempt-add', root: rootA, project: exemptPrevAdd.project!, origin: 'ui' },
      exemptAddGrant.approval,
    );
    expect(exemptAddExec).toMatchObject({ ok: true, status: 'drill-validated', realEffectApplied: false, mutations: 0 });

    const exemptionsFile = join(stateDir, 'exemptions.json');
    await writePrivateJson(exemptionsFile, { schemaVersion: 1, roots: [rootB] });
    const exemptRemoveMgr = new SerenaManager({
      serena: { selectedRoot: rootB, projectId: 'proj-ui-b', stateDir, registryFile, exemptionsFile, sandboxRoot: sandbox },
      async inspectProjectMeta(r: string) {
        return { root: r, files: 40, languages: ['typescript'], hostSnapshots: makeHostSnapshots(r, 39240) };
      },
    });
    const exemptPrevRem = await exemptRemoveMgr.preview(rootB, { action: 'exempt-remove', origin: 'ui' });
    expect(exemptPrevRem.confirmable).toBe(true);
    const exemptRemGrant = await exemptRemoveMgr.confirm(exemptPrevRem, { approved: true, acknowledgedChecks: allCheckIds(exemptPrevRem) });
    expect(exemptRemGrant.ok).toBe(true);
    if (!exemptRemGrant.ok) throw new Error('expected exemptRemGrant');
    const exemptRemExec = await exemptRemoveMgr.execute(
      { kind: 'exempt-remove', root: rootB, project: exemptPrevRem.project!, origin: 'ui' },
      exemptRemGrant.approval,
    );
    expect(exemptRemExec).toMatchObject({ ok: true, status: 'drill-validated', realEffectApplied: false, mutations: 0 });

    // 仅传 --confirm 不走逐项确认必须拒绝
    errLines.length = 0;
    const rawConfirmCode = await runNative(['register', '--root', rootA, '--confirm'], {
      manager: sharedMgrA,
      stdout: line => outLines.push(line),
      stderr: line => errLines.push(line),
    });
    expect(rawConfirmCode).not.toBe(0);
    expect(errLines.join('\n')).toContain('approval-missing');

    // 危险越权参数直接拒绝
    const dangerousCode = await runNative(['register', '--root', rootA, '--force', '--unlock'], {
      manager: sharedMgrA,
      stdout: () => {},
      stderr: () => {},
    });
    expect(dangerousCode).not.toBe(0);

    // CLI 走完整逐项确认演练正例
    outLines.length = 0;
    const okCliCode = await runNative(['register', '--root', rootA, '--json'], {
      manager: sharedMgrA,
      confirm: async prev => ({ approved: true, acknowledgedChecks: allCheckIds(prev) }),
      stdout: line => outLines.push(line),
      stderr: line => errLines.push(line),
    });
    expect(okCliCode).toBe(0);
    const cliDrill = JSON.parse(outLines.join('\n')) as { status: string; realEffectApplied: boolean; realExecutionEnabled: boolean };
    expect(cliDrill).toMatchObject({ status: 'drill-validated', realEffectApplied: false, realExecutionEnabled: false });

    // 2. 服务端默认未配置 desktop 处理器时，serena.preview / serena.confirm 必须默认拒绝 action-unavailable
    const defaultHome = await scratchDir('baton-t20-defsvc-');
    const defaultSvc = await serveWorkbench(defaultHome, {});
    const defaultClient = await createSocketBridge(defaultHome, defaultSvc.socketPath);
    try {
      const req = Buffer.from(JSON.stringify({
        version: IPC_VERSION,
        requestId: randomUUID(),
        action: 'serena.preview',
        params: { projectId: 'proj-ui-a', rootBindingId: 'root-a', operation: 'register' },
      })).toString('base64');
      const reply = JSON.parse(Buffer.from(await defaultClient.call(req), 'base64').toString('utf8')) as { ok: boolean; code: string };
      expect(reply).toMatchObject({ ok: false, code: 'action-unavailable' });
    } finally {
      await defaultClient.close();
      await defaultSvc.close();
    }

    // 3. 完整受控桌面服务 + 轻 DOM UI（交付模块 createSerenaDesktopHandlers 与 CLI 共享同一 sharedMgrA / sharedMgrB 实例）
    const rootBindingA = `root-${createHash('sha256').update(rootA).digest('hex')}`;
    const rootBindingB = `root-${createHash('sha256').update(rootB).digest('hex')}`;
    const deliveredSerenaHandlers = createSerenaDesktopHandlers([
      { projectId: 'proj-ui-a', rootBindingId: rootBindingA, root: rootA, manager: sharedMgrA },
      { projectId: 'proj-ui-b', rootBindingId: rootBindingB, root: rootB, manager: sharedMgrB },
    ]);
    let holdPreviewA = false;
    let slowPreviewClientSettled = false;
    const slowPreviewControl: { release: (() => void) | null } = { release: null };

    const svc: ServiceHandle = await serveWorkbench(homeDir, {}, {
      desktop: {
        async workbenchState(params) {
          return {
            ok: true,
            data: {
              mode: 'real',
              project: { projectId: params.projectId, rootBindingId: params.rootBindingId },
              projects: [
                { projectId: 'proj-ui-a', rootBindingId: rootBindingA, label: '项目 Alpha (Java)' },
                { projectId: 'proj-ui-b', rootBindingId: rootBindingB, label: '项目 Beta (TS)' },
              ],
              configured: false,
              workflow: { state: 'not-integrated', actionable: false, reasonCode: 'workflow-not-connected' },
              readiness: {
                state: 'checked',
                files: params.projectId === 'proj-ui-a' ? 200 : 40,
                graph: 'queryable',
                workflow: 'unverified',
                tools: [
                  { id: 'graphifyy', state: 'available', required: true },
                  { id: 'serena', state: 'missing', required: false },
                ],
                blockers: [],
              },
              templates: [],
              inventory: { state: 'disconnected', guidance: 'install-or-open-magpie' },
              serena: { managedBy: 'independent', state: 'unverified' },
              board: [],
            },
          };
        },
        async previewSerena(params) {
          if (params.projectId === 'proj-ui-a' && holdPreviewA) {
            holdPreviewA = false;
            await new Promise<void>(resolve => { slowPreviewControl.release = resolve; });
          }
          return deliveredSerenaHandlers.previewSerena!(params);
        },
        confirmSerena: deliveredSerenaHandlers.confirmSerena,
      },
    });

    const client = await createSocketBridge(homeDir, svc.socketPath);
    try {
      const doc = new LightDocument();
      const rootEl = doc.createElement('div');
      let trackNextSlowPreviewA = false;
      const trackedCall = async (payload: string): Promise<string> => {
        const req = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as {
          action?: string;
          params?: { projectId?: string };
        };
        const isHeldAlphaPreview = trackNextSlowPreviewA
          && req.action === 'serena.preview'
          && req.params?.projectId === 'proj-ui-a';
        if (isHeldAlphaPreview) trackNextSlowPreviewA = false;
        try {
          return await client.call(payload);
        } finally {
          if (isHeldAlphaPreview) slowPreviewClientSettled = true;
        }
      };
      await mount(rootEl, trackedCall, {
        initialProjects: [
          { projectId: 'proj-ui-a', rootBindingId: rootBindingA, label: '项目 Alpha (Java)' },
          { projectId: 'proj-ui-b', rootBindingId: rootBindingB, label: '项目 Beta (TS)' },
        ],
      });

      // 切到 Serena 管理标签并验证焦点可见、隔离标记、缺来源原因
      const serenaTab = rootEl.querySelector('[role="tab"][data-view="serena"]');
      expect(serenaTab).not.toBeNull();
      serenaTab!.focus();
      serenaTab!.click();
      await waitForUi(
        () => rootEl.dataset.view === 'serena' && rootEl.dataset.syncState === 'synced',
        '切到 Serena 标签页并完成初始状态同步',
        rootEl,
      );
      expect(rootEl.dataset.view).toBe('serena');
      expect(rootEl.textContent).toContain('仅隔离演练');
      expect(rootEl.textContent).toContain('guidance-only');

      // 触发 register 预览，验证回环信任、Java JDTLS 成本、五类宿主 + agy 外部 Hook、白名单 UI 专属边界
      const prevBtn = rootEl.querySelector('button[data-serena-op="register"]');
      expect(prevBtn).not.toBeNull();
      prevBtn!.click();
      await waitForUi(
        () => rootEl.querySelector('[data-serena-preview-op="register"][data-serena-confirmable="true"]') !== null,
        '渲染 register 预览（含回环与 Java 成本提示）',
        rootEl,
      );
      expect(rootEl.textContent).toContain('127.0.0.1');
      expect(rootEl.textContent).toContain('JDTLS');
      expect(rootEl.textContent).toContain('外部 Hook');
      expect(rootEl.textContent).toContain('白名单仅由受权 UI 逐项确认');

      // 未勾选完必填核对项时，批准按钮禁用
      const approveBtn = rootEl.querySelector('button[data-action="serena.confirm-approve"]');
      expect(approveBtn).not.toBeNull();
      expect(approveBtn!.disabled).toBe(true);

      // 逐项勾选全部核对项后启用批准并执行隔离演练
      const checkBoxes = rootEl.querySelectorAll('input[data-confirm-serena]');
      expect(checkBoxes.length).toBeGreaterThanOrEqual(4);
      for (const cb of checkBoxes) {
        cb.click();
      }
      const approveEnabled = rootEl.querySelector('button[data-action="serena.confirm-approve"]');
      expect(approveEnabled!.disabled).toBe(false);
      approveEnabled!.click();
      await waitForUi(
        () => rootEl.querySelector('[data-serena-outcome="drill-validated"]') !== null,
        '完成 register 逐项确认并渲染演练结果',
        rootEl,
      );
      expect(rootEl.querySelector('[data-serena-outcome="drill-validated"]')).not.toBeNull();
      expect(rootEl.textContent).toContain('未真实执行');

      // 受权 UI 白名单边界预览与取消分支
      rootEl.querySelector('button[data-serena-op="exempt-add"]')!.click();
      await waitForUi(
        () => rootEl.querySelector('[data-serena-preview-op="exempt-add"]') !== null
          && rootEl.querySelector('button[data-action="serena.confirm-cancel"]') !== null,
        '渲染 exempt-add 白名单边界预览',
        rootEl,
      );
      const cancelBtn = rootEl.querySelector('button[data-action="serena.confirm-cancel"]');
      expect(cancelBtn).not.toBeNull();
      cancelBtn!.click();
      await waitForUi(
        () => rootEl.querySelector('[data-serena-outcome="cancelled"]') !== null,
        '完成 exempt-add 取消确认',
        rootEl,
      );
      expect(rootEl.querySelector('[data-serena-outcome="cancelled"]')).not.toBeNull();

      // 慢响应期间切换项目到 Beta：Alpha 的慢回包到达后绝不污染 Beta 界面
      holdPreviewA = true;
      trackNextSlowPreviewA = true;
      slowPreviewClientSettled = false;
      rootEl.querySelector('button[data-serena-op="register"]')!.click();
      await waitForUi(
        () => slowPreviewControl.release !== null,
        'Alpha 慢预览进入服务端挂起状态',
        rootEl,
      );
      // 切到首页切换工作区到 Beta，再回 Serena 视图
      rootEl.querySelector('[role="tab"][data-view="setup"]')!.click();
      await waitForUi(() => rootEl.dataset.view === 'setup', '切到首页准备切换项目', rootEl);
      const switchB = rootEl.querySelector(`button[data-select-project="proj-ui-b"][data-root-binding="${rootBindingB}"]`);
      expect(switchB).not.toBeNull();
      switchB!.click();
      await waitForUi(
        () => rootEl.dataset.projectId === 'proj-ui-b' && rootEl.dataset.syncState === 'synced',
        '切换工作区至 Beta 并完成状态同步',
        rootEl,
      );
      rootEl.querySelector('[role="tab"][data-view="serena"]')!.click();
      await waitForUi(() => rootEl.dataset.view === 'serena', '切回 Beta 的 Serena 视图', rootEl);
      slowPreviewControl.release?.();
      await waitForUi(() => slowPreviewClientSettled, 'Alpha 慢回包送达前端', rootEl);
      // 等待一轮事件循环确保前端丢弃分支执行完毕
      await new Promise(resolve => setImmediate(resolve));
      expect(rootEl.dataset.projectId).toBe('proj-ui-b');
      expect(rootEl.textContent).not.toContain('JDTLS');

      // 切换至本地演练 demo 模式：仅展示合成样例，不冒充实际状态，且不触发真实服务调用
      let realCallsDuringDemo = 0;
      const origCall = client.call;
      const demoDoc = new LightDocument();
      const demoRoot = demoDoc.createElement('div');
      await mount(demoRoot, async payload => {
        const decoded = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as { action: string };
        if (decoded.action !== 'health') realCallsDuringDemo++;
        return origCall(payload);
      }, { initialProjects: [{ projectId: 'proj-ui-a', rootBindingId: rootBindingA, label: '项目 Alpha (Java)' }] });
      demoRoot.querySelector('button[data-action="toggle-demo"]')!.click();
      demoRoot.querySelector('[role="tab"][data-view="serena"]')!.click();
      await waitForUi(
        () => demoRoot.dataset.view === 'serena' && demoRoot.textContent.includes('本地合成演练模式'),
        '切入 demo 模式 Serena 视图',
        demoRoot,
      );
      expect(demoRoot.textContent).toContain('本地合成演练模式');
      demoRoot.querySelector('button[data-serena-op="register"]')!.click();
      await waitForUi(
        () => demoRoot.querySelector('[data-serena-preview-op="register"]') !== null,
        'demo 模式渲染 register 预览',
        demoRoot,
      );
      for (const cb of demoRoot.querySelectorAll('input[data-confirm-serena]')) cb.click();
      demoRoot.querySelector('button[data-action="serena.confirm-approve"]')!.click();
      await waitForUi(
        () => demoRoot.querySelector('[data-serena-outcome="drill-validated"]') !== null,
        'demo 模式完成 register 确认',
        demoRoot,
      );
      expect(demoRoot.querySelector('[data-serena-outcome="drill-validated"]')).not.toBeNull();
      expect(realCallsDuringDemo).toBe(0);
    } finally {
      await client.close();
      await svc.close();
    }
  }, 60_000);

  it('D3缺口1：交付适配与演练 UI/CLI/真实隔离服务同事实对照（不适用动作阻断、白名单带专属核对项）', async () => {
    // 1. 演练 demo UI 遵循策略且不调用真实服务
    let demoRealCalls = 0;
    const demoDoc = new LightDocument();
    const demoRoot = demoDoc.createElement('div');
    await mount(demoRoot, async payload => {
      const req = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as { requestId: string; action: string };
      if (req.action !== 'health') demoRealCalls++;
      return Buffer.from(JSON.stringify({ version: IPC_VERSION, requestId: req.requestId, ok: true })).toString('base64');
    });
    demoRoot.querySelector('button[data-action="toggle-demo"]')!.click();
    demoRoot.querySelector('[role="tab"][data-view="serena"]')!.click();
    await waitForUi(() => demoRoot.dataset.view === 'serena', 'demo 模式进入 Serena 视图', demoRoot);
    // 合成未登记样例点 unregister / start / stop / exempt-remove：必须明确阻断，不允许出现批准按钮或自报通过
    for (const blockedOp of ['unregister', 'start', 'stop', 'exempt-remove'] as const) {
      demoRoot.querySelector(`button[data-serena-op="${blockedOp}"]`)!.click();
      await waitForUi(
        () => demoRoot.querySelector(`[data-serena-preview-op="${blockedOp}"]`) !== null,
        `demo 模式渲染 ${blockedOp} 阻断预览`,
        demoRoot,
      );
      expect(demoRoot.querySelector('[data-serena-confirmable="false"]')).not.toBeNull();
      expect(demoRoot.querySelector('button[data-action="serena.confirm-approve"]')).toBeNull();
    }
    // 合成样例点 exempt-add：必须同时带白名单专属核对项 whitelist-ui-boundary 与 Java 内存成本项 java-memory-cost
    demoRoot.querySelector('button[data-serena-op="exempt-add"]')!.click();
    await waitForUi(
      () => demoRoot.querySelector('[data-serena-preview-op="exempt-add"]') !== null,
      'demo 模式渲染 exempt-add 预览',
      demoRoot,
    );
    expect(demoRoot.querySelector('[data-serena-confirmable="true"]')).not.toBeNull();
    expect(demoRoot.querySelector('input[data-confirm-serena="whitelist-ui-boundary"]')).not.toBeNull();
    expect(demoRoot.querySelector('input[data-confirm-serena="java-memory-cost"]')).not.toBeNull();
    // 正例取消依然可用
    demoRoot.querySelector('button[data-action="serena.confirm-cancel"]')!.click();
    await waitForUi(
      () => demoRoot.querySelector('[data-serena-outcome="cancelled"]') !== null,
      'demo 模式完成取消确认',
      demoRoot,
    );
    expect(demoRoot.querySelector('[data-serena-outcome="cancelled"]')).not.toBeNull();
    // 合成正例 register 逐项勾选后演练通过，且全程零真实服务调用
    demoRoot.querySelector('button[data-serena-op="register"]')!.click();
    await waitForUi(
      () => demoRoot.querySelector('[data-serena-preview-op="register"]') !== null,
      'demo 模式渲染 register 预览',
      demoRoot,
    );
    for (const cb of demoRoot.querySelectorAll('input[data-confirm-serena]')) cb.click();
    demoRoot.querySelector('button[data-action="serena.confirm-approve"]')!.click();
    await waitForUi(
      () => demoRoot.querySelector('[data-serena-outcome="drill-validated"]') !== null,
      'demo 模式完成 register 演练确认',
      demoRoot,
    );
    expect(demoRoot.querySelector('[data-serena-outcome="drill-validated"]')).not.toBeNull();
    expect(demoRealCalls).toBe(0);

    // 2. 同一隔离项目在「未登记」「已登记运行中」「已登记已停用」三种状态下，CLI / 交付层桌面服务 / 真实挂载 UI 策略完全一致
    const sandbox = await scratchDir('baton-t20-parity-');
    const stateDir = join(sandbox, 'state');
    const dataDir = join(sandbox, 'data');
    const homeDir = join(sandbox, 'home');
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(homeDir, { recursive: true, mode: 0o700 });
    const regFile = join(stateDir, 'registry.json');
    const projRoot = await createFakeProject(sandbox, 'proj-parity', 'git-dir');
    const projBinding = `root-${createHash('sha256').update(projRoot).digest('hex')}`;

    let procState: 'running' | 'stopped' | 'unknown' = 'unknown';
    const parityMgr = new SerenaManager({
      serena: {
        selectedRoot: projRoot,
        projectId: 'proj-parity',
        stateDir,
        registryFile: regFile,
        sandboxRoot: sandbox,
        async probeProcess() {
          return { root: projRoot, port: 39261, state: procState };
        },
        async probeHosts() {
          return [{ host: 'claude', root: projRoot, state: 'connected', configuredPort: 39261 }];
        },
        async probeSemantics() {
          return { root: projRoot, port: 39261, status: procState === 'running' ? 'available' : 'unavailable', matched: procState === 'running' };
        },
      },
      async inspectProjectMeta(r: string) {
        return { root: r, files: 64, languages: ['typescript', 'java'], hostSnapshots: makeHostSnapshots(r, 39261) };
      },
      proposedPort: 39261,
    });
    const delivered = createSerenaDesktopHandlers([
      { projectId: 'proj-parity', rootBindingId: projBinding, root: projRoot, manager: parityMgr },
    ]);
    const paritySvc = await serveWorkbench(homeDir, {}, {
      desktop: {
        async workbenchState(params) {
          return {
            ok: true,
            data: {
              mode: 'real',
              project: { projectId: params.projectId, rootBindingId: params.rootBindingId },
              projects: [{ projectId: 'proj-parity', rootBindingId: projBinding, label: '同事实对照项目' }],
              configured: false,
              workflow: { state: 'not-integrated', actionable: false, reasonCode: 'workflow-not-connected' },
              readiness: {
                state: 'checked',
                files: 64,
                graph: 'queryable',
                workflow: 'unverified',
                tools: [{ id: 'graphifyy', state: 'available', required: true }],
                blockers: [],
              },
              templates: [],
              inventory: { state: 'disconnected', guidance: 'install-or-open-magpie' },
              serena: { managedBy: 'independent', state: 'unverified' },
              board: [],
            },
          };
        },
        ...delivered,
      },
    });
    const parityClient = await createSocketBridge(homeDir, paritySvc.socketPath);
    try {
      const uiDoc = new LightDocument();
      const uiRoot = uiDoc.createElement('div');
      await mount(uiRoot, parityClient.call, {
        initialProjects: [{ projectId: 'proj-parity', rootBindingId: projBinding, label: '同事实对照项目' }],
      });
      uiRoot.querySelector('[role="tab"][data-view="serena"]')!.click();
      await waitForUi(
        () => uiRoot.dataset.view === 'serena' && uiRoot.dataset.syncState === 'synced',
        '同事实对照页切到 Serena 标签并完成初始同步',
        uiRoot,
      );

      const callServicePreview = async (operation: string) => {
        const req = Buffer.from(JSON.stringify({
          version: IPC_VERSION,
          requestId: randomUUID(),
          action: 'serena.preview',
          params: { projectId: 'proj-parity', rootBindingId: projBinding, operation },
        })).toString('base64');
        return JSON.parse(Buffer.from(await parityClient.call(req), 'base64').toString('utf8')) as {
          ok: boolean;
          data?: { confirmable: boolean; reasonCode: string; previewId: string; previewFingerprint: string; requiredChecks: Array<{ id: string }> };
        };
      };

      const callCliPreview = async (operation: string) => {
        const out: string[] = [];
        const err: string[] = [];
        const code = await runNative(['preview', '--root', projRoot, '--action', operation, '--json'], {
          manager: parityMgr,
          stdout: line => out.push(line),
          stderr: line => err.push(line),
        });
        return { code, json: out.length > 0 ? JSON.parse(out.join('\n')) as Preview : null, err: err.join('\n') };
      };

      const assertParity = (
        cli: { code: number; json: Preview | null; err: string },
        svc: { ok: boolean; data?: { confirmable: boolean; reasonCode: string } },
        expectedConfirmable: boolean,
        expectedReason: string,
      ) => {
        if (expectedConfirmable) {
          expect(cli.code).toBe(0);
          expect(cli.json?.confirmable).toBe(true);
          expect(cli.json?.reasonCode).toBe(expectedReason);
        } else {
          expect(cli.code).toBe(3);
          expect(cli.err).toContain(`${expectedReason}:`);
        }
        expect(svc.ok).toBe(true);
        expect(svc.data?.confirmable).toBe(expectedConfirmable);
        expect(svc.data?.reasonCode).toBe(expectedReason);
        expect(uiRoot.querySelector(`[data-serena-confirmable="${String(expectedConfirmable)}"]`)).not.toBeNull();
        if (!expectedConfirmable) {
          expect(uiRoot.textContent).toContain(expectedReason);
          expect(uiRoot.querySelector('button[data-action="serena.confirm-approve"]')).toBeNull();
        }
      };

      // 2a. 未登记态：register 允许；unregister/start 阻断 not-registered；exempt-add 仅 UI/服务允许而 CLI 拒 ui-approval-required
      await writePrivateJson(regFile, { schemaVersion: 1, services: [] });
      for (const [op, expectedConfirmable, expectedReason] of [
        ['register', true, 'preview-ready'],
        ['unregister', false, 'not-registered'],
        ['start', false, 'not-registered'],
      ] as const) {
        const cli = await callCliPreview(op);
        const svc = await callServicePreview(op);
        uiRoot.querySelector(`button[data-serena-op="${op}"]`)!.click();
        await waitForUi(
          () => uiRoot.querySelector(`[data-serena-preview-op="${op}"]`) !== null,
          `未登记态渲染 ${op} 预览`,
          uiRoot,
        );
        assertParity(cli, svc, expectedConfirmable, expectedReason);
      }
      const cliExempt = await callCliPreview('exempt-add');
      const svcExempt = await callServicePreview('exempt-add');
      expect(cliExempt.code).toBe(3);
      expect(cliExempt.err).toContain('ui-approval-required:');
      expect(svcExempt.data?.confirmable).toBe(true);
      expect(svcExempt.data?.requiredChecks.some(c => c.id === 'whitelist-ui-boundary')).toBe(true);

      // 2b. 已登记运行中态：stop 允许；unregister 阻断 not-stopped；register 阻断 already-registered
      procState = 'running';
      await writePrivateJson(regFile, {
        schemaVersion: 1,
        services: [{ root: projRoot, port: 39261, desiredState: 'running', languages: ['typescript', 'java'], dataDir }],
      });
      for (const [op, expectedConfirmable, expectedReason] of [
        ['stop', true, 'preview-ready'],
        ['unregister', false, 'not-stopped'],
        ['register', false, 'already-registered'],
      ] as const) {
        const cli = await callCliPreview(op);
        const svc = await callServicePreview(op);
        uiRoot.querySelector(`button[data-serena-op="${op}"]`)!.click();
        await waitForUi(
          () => uiRoot.querySelector(`[data-serena-preview-op="${op}"]`) !== null,
          `已登记运行中态渲染 ${op} 预览`,
          uiRoot,
        );
        assertParity(cli, svc, expectedConfirmable, expectedReason);
      }

      // 2c. 已登记已停用态：unregister 与 start 均允许，且 unregister 含 stopped-before-unregister
      procState = 'stopped';
      await writePrivateJson(regFile, {
        schemaVersion: 1,
        services: [{ root: projRoot, port: 39261, desiredState: 'stopped', languages: ['typescript', 'java'], dataDir }],
      });
      for (const op of ['unregister', 'start'] as const) {
        const cli = await callCliPreview(op);
        const svc = await callServicePreview(op);
        uiRoot.querySelector(`button[data-serena-op="${op}"]`)!.click();
        await waitForUi(
          () => uiRoot.querySelector(`[data-serena-preview-op="${op}"]`) !== null,
          `已登记已停用态渲染 ${op} 预览`,
          uiRoot,
        );
        expect(cli.json?.confirmable).toBe(true);
        expect(svc.data?.confirmable).toBe(true);
        expect(uiRoot.querySelector('[data-serena-confirmable="true"]')).not.toBeNull();
        if (op === 'unregister') {
          expect(svc.data?.requiredChecks.some(c => c.id === 'stopped-before-unregister')).toBe(true);
          expect(uiRoot.querySelector('input[data-confirm-serena="stopped-before-unregister"]')).not.toBeNull();
        }
      }
    } finally {
      await parityClient.close();
      await paritySvc.close();
    }
  }, 60_000);

  it('D3缺口2：默认服务 preview/confirm 双拒、重复预览不复活旧确认且服务端拦截矛盾投影与假成功', async () => {
    const defaultHome = await scratchDir('baton-t20-defconfirm-');
    const defaultSvc = await serveWorkbench(defaultHome, {});
    const defaultClient = await createSocketBridge(defaultHome, defaultSvc.socketPath);
    try {
      const prevReq = Buffer.from(JSON.stringify({
        version: IPC_VERSION,
        requestId: randomUUID(),
        action: 'serena.preview',
        params: { projectId: 'proj-r', rootBindingId: 'root-r', operation: 'register' },
      })).toString('base64');
      const prevReply = JSON.parse(Buffer.from(await defaultClient.call(prevReq), 'base64').toString('utf8')) as { ok: boolean; code: string };
      expect(prevReply).toMatchObject({ ok: false, code: 'action-unavailable' });

      // 合法参数下的默认未绑定服务 serena.confirm 也必须返回 action-unavailable
      const confirmReq = Buffer.from(JSON.stringify({
        version: IPC_VERSION,
        requestId: randomUUID(),
        action: 'serena.confirm',
        params: {
          projectId: 'proj-r',
          rootBindingId: 'root-r',
          operation: 'register',
          previewId: 'prv-default-1',
          previewFingerprint: 'a'.repeat(64),
          decision: 'approve',
          acknowledgedChecks: ['loopback-trust', 'isolated-drill', 'host-boundary'],
        },
      })).toString('base64');
      const confirmReply = JSON.parse(Buffer.from(await defaultClient.call(confirmReq), 'base64').toString('utf8')) as { ok: boolean; code: string };
      expect(confirmReply).toMatchObject({ ok: false, code: 'action-unavailable' });

      // 缺 previewId 的 serena.confirm 必须在协议校验层被拒并断开连接
      const badParamClient = await createSocketBridge(defaultHome, defaultSvc.socketPath);
      try {
        const missingPidReq = Buffer.from(JSON.stringify({
          version: IPC_VERSION,
          requestId: randomUUID(),
          action: 'serena.confirm',
          params: {
            projectId: 'proj-r',
            rootBindingId: 'root-r',
            operation: 'register',
            previewFingerprint: 'a'.repeat(64),
            decision: 'approve',
            acknowledgedChecks: ['loopback-trust', 'isolated-drill', 'host-boundary'],
          },
        })).toString('base64');
        const missingPidReply = JSON.parse(Buffer.from(await badParamClient.call(missingPidReq), 'base64').toString('utf8')) as { ok: boolean; error?: string };
        expect(missingPidReply).toMatchObject({ ok: false, error: 'rejected' });
      } finally {
        await badParamClient.close();
      }
    } finally {
      await defaultClient.close();
      await defaultSvc.close();
    }

    // 真实隔离服务经交付层适配器：相同事实两次预览产生不同 previewId，旧 previewId 不复活，且已消费 previewId 不可重放
    const isoSandbox = await scratchDir('baton-t20-repreview-');
    const isoState = join(isoSandbox, 'state');
    const isoHome = join(isoSandbox, 'home');
    await fs.mkdir(isoState, { recursive: true, mode: 0o700 });
    await fs.mkdir(isoHome, { recursive: true, mode: 0o700 });
    const isoReg = join(isoState, 'registry.json');
    await writePrivateJson(isoReg, { schemaVersion: 1, services: [] });
    const isoRoot = await createFakeProject(isoSandbox, 'proj-once', 'git-dir');
    const isoBinding = `root-${createHash('sha256').update(isoRoot).digest('hex')}`;
    const isoMgr = new SerenaManager({
      serena: { selectedRoot: isoRoot, projectId: 'proj-once', stateDir: isoState, registryFile: isoReg, sandboxRoot: isoSandbox },
      async inspectProjectMeta(r: string) {
        return { root: r, files: 30, languages: ['typescript'], hostSnapshots: makeHostSnapshots(r, 39271) };
      },
      proposedPort: 39271,
    });
    const isoSvc = await serveWorkbench(isoHome, {}, {
      desktop: createSerenaDesktopHandlers([{ projectId: 'proj-once', rootBindingId: isoBinding, root: isoRoot, manager: isoMgr }]),
    });
    const isoClient = await createSocketBridge(isoHome, isoSvc.socketPath);
    try {
      const sendIpc = async (action: string, params: Record<string, unknown>) => {
        const req = Buffer.from(JSON.stringify({ version: IPC_VERSION, requestId: randomUUID(), action, params })).toString('base64');
        return JSON.parse(Buffer.from(await isoClient.call(req), 'base64').toString('utf8')) as Record<string, unknown>;
      };
      const p1 = await sendIpc('serena.preview', { projectId: 'proj-once', rootBindingId: isoBinding, operation: 'register' });
      const p2 = await sendIpc('serena.preview', { projectId: 'proj-once', rootBindingId: isoBinding, operation: 'register' });
      const d1 = p1.data as { previewId: string; previewFingerprint: string };
      const d2 = p2.data as { previewId: string; previewFingerprint: string };
      expect(p1.ok).toBe(true);
      expect(p2.ok).toBe(true);
      expect(d1.previewFingerprint).toBe(d2.previewFingerprint);
      expect(d1.previewId).not.toBe(d2.previewId);

      // 被新预览覆盖的旧 previewId 必须直接拒为 stale-preview
      const staleOld = await sendIpc('serena.confirm', {
        projectId: 'proj-once',
        rootBindingId: isoBinding,
        operation: 'register',
        previewId: d1.previewId,
        previewFingerprint: d1.previewFingerprint,
        decision: 'approve',
        acknowledgedChecks: ['loopback-trust', 'isolated-drill', 'host-boundary'],
      });
      expect(staleOld).toMatchObject({ ok: false, code: 'stale-preview' });

      // 新 previewId 首次确认成功，再次同事实预览后重放 d2.previewId 仍被拒为 stale-preview
      const ok2 = await sendIpc('serena.confirm', {
        projectId: 'proj-once',
        rootBindingId: isoBinding,
        operation: 'register',
        previewId: d2.previewId,
        previewFingerprint: d2.previewFingerprint,
        decision: 'approve',
        acknowledgedChecks: ['loopback-trust', 'isolated-drill', 'host-boundary'],
      });
      expect(ok2.ok).toBe(true);
      const p3 = await sendIpc('serena.preview', { projectId: 'proj-once', rootBindingId: isoBinding, operation: 'register' });
      expect(p3.ok).toBe(true);
      const replay2 = await sendIpc('serena.confirm', {
        projectId: 'proj-once',
        rootBindingId: isoBinding,
        operation: 'register',
        previewId: d2.previewId,
        previewFingerprint: d2.previewFingerprint,
        decision: 'approve',
        acknowledgedChecks: ['loopback-trust', 'isolated-drill', 'host-boundary'],
      });
      expect(replay2).toMatchObject({ ok: false, code: 'stale-preview' });
    } finally {
      await isoClient.close();
      await isoSvc.close();
    }

    // 服务端必须拦截矛盾预览（缺 fileCount / 未停 unregister / hasJava 矛盾）与 desiredStatePreserved:false 伪成功
    const badHome = await scratchDir('baton-t20-badproj-');
    const badSvc = await serveWorkbench(badHome, {}, {
      desktop: {
        async previewSerena(params) {
          return {
            ok: true,
            data: {
              project: { projectId: params.projectId, rootBindingId: params.rootBindingId },
              operation: params.operation,
              previewId: 'prv-bad-1',
              previewFingerprint: 'b'.repeat(64),
              confirmable: true,
              isolatedDrill: true,
              realExecutionEnabled: false,
              mutations: 0,
              maxFiles: 30_000,
              languages: ['typescript', 'java'],
              hasJava: false,
              admissionState: 'registered',
              desiredState: 'running',
              processState: 'running',
              loopbackTrustNotice: '仅 127.0.0.1 回环。',
              missingSources: ['managementSource'],
              requiredChecks: [{ id: 'loopback-trust', label: '回环' }],
              hostBindings: [{ host: 'claude', management: 'project-file', action: 'set-http', preservedMcpCount: 0 }],
              whitelistUiOnly: true,
              reasonCode: 'preview-ready',
            },
          };
        },
        async confirmSerena(params) {
          return {
            ok: true,
            data: {
              project: { projectId: params.projectId, rootBindingId: params.rootBindingId },
              operation: params.operation,
              previewId: params.previewId,
              previewFingerprint: params.previewFingerprint,
              outcome: 'drill-validated',
              isolatedDrill: true,
              realExecutionEnabled: false,
              realEffectApplied: false,
              mutations: 0,
              desiredStatePreserved: false,
              reasonCode: 'isolated-drill-only',
              notice: '伪成功：未保留停用意图。',
            },
          };
        },
      },
    });
    const badClient = await createSocketBridge(badHome, badSvc.socketPath);
    try {
      const pReq = Buffer.from(JSON.stringify({
        version: IPC_VERSION,
        requestId: randomUUID(),
        action: 'serena.preview',
        params: { projectId: 'proj-r', rootBindingId: 'root-r', operation: 'unregister' },
      })).toString('base64');
      const pReply = JSON.parse(Buffer.from(await badClient.call(pReq), 'base64').toString('utf8')) as { ok: boolean; code: string };
      expect(pReply).toMatchObject({ ok: false, code: 'invalid-response' });

      const cReq = Buffer.from(JSON.stringify({
        version: IPC_VERSION,
        requestId: randomUUID(),
        action: 'serena.confirm',
        params: {
          projectId: 'proj-r',
          rootBindingId: 'root-r',
          operation: 'register',
          previewId: 'prv-bad-1',
          previewFingerprint: 'b'.repeat(64),
          decision: 'approve',
          acknowledgedChecks: ['loopback-trust'],
        },
      })).toString('base64');
      const cReply = JSON.parse(Buffer.from(await badClient.call(cReq), 'base64').toString('utf8')) as { ok: boolean; code: string };
      expect(cReply).toMatchObject({ ok: false, code: 'invalid-response' });
    } finally {
      await badClient.close();
      await badSvc.close();
    }
  });

  it('D3缺口3：先验根零探测、防篡改来源、宿主与语言指纹完整性、非法端口与 CLI 加固', async () => {
    const sandbox = await scratchDir('baton-t20-rework-');
    const outsideDir = await scratchDir('baton-t20-outside-');
    const stateDir = join(sandbox, 'state');
    const regFile = join(stateDir, 'registry.json');
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    await writePrivateJson(regFile, { schemaVersion: 1, services: [] });
    const projectRoot = await createFakeProject(sandbox, 'proj-r', 'git-dir');
    const outsideTarget = await createFakeProject(outsideDir, 'outside-proj', 'git-dir');
    const outsideSymlink = join(outsideDir, 'outside-symlink');
    await fs.symlink(outsideTarget, outsideSymlink);

    // 3a. 先验根边界：传入 sandbox 之外软链绝不 lstat 探测，直接返回 wrong-root
    let metaCalls = 0;
    let detectedLangs = ['typescript', 'java'];
    const probeMgr = new SerenaManager({
      serena: { selectedRoot: projectRoot, projectId: 'proj-r', stateDir, registryFile: regFile, sandboxRoot: sandbox },
      async inspectProjectMeta(r: string) {
        metaCalls++;
        return { root: r, files: 20, languages: [...detectedLangs], hostSnapshots: makeHostSnapshots(r, 39250) };
      },
      proposedPort: 39250,
    });
    const outsideRes = await probeMgr.preview(outsideSymlink, { action: 'register', origin: 'ui' });
    expect(outsideRes.confirmable).toBe(false);
    expect(outsideRes.reasonCode).toBe('wrong-root');
    expect(metaCalls).toBe(0);

    // CLI 白名单无 --root 或传外部根时直接走策略拒绝且零探测
    for (const args of [['exempt-add'], ['exempt-remove', '--root', outsideSymlink], ['whitelist']]) {
      const wErr: string[] = [];
      const wCode = await runNative(args, { manager: probeMgr, stderr: line => wErr.push(line) });
      expect(wCode).not.toBe(0);
      expect(wErr.join('\n')).toContain('ui-approval-required');
    }
    expect(metaCalls).toBe(0);

    // 3b. 元数据回调期间篡改可变 access.serena.registryFile 必须在读库存前拒绝为 facts-drifted
    const tamperReg = join(stateDir, 'tampered-broken.json');
    await writePrivateJson(tamperReg, '{broken-json', 0o600);
    const mutableSerena: {
      selectedRoot: string; projectId: string; stateDir: string; registryFile: string; sandboxRoot: string;
    } = { selectedRoot: projectRoot, projectId: 'proj-r', stateDir, registryFile: regFile, sandboxRoot: sandbox };
    const tamperMgr = new SerenaManager({
      serena: mutableSerena,
      async inspectProjectMeta(r: string) {
        mutableSerena.registryFile = tamperReg;
        return { root: r, files: 20, languages: ['typescript'] };
      },
      proposedPort: 39250,
    });
    const tamperPrev = await tamperMgr.preview(projectRoot, { action: 'register', origin: 'ui' });
    expect(tamperPrev.confirmable).toBe(false);
    expect(tamperPrev.reasonCode).toBe('facts-drifted');

    // 3c. 非法 proposedPort 绝不能静默降级为默认端口并批准
    const badPortMgr = new SerenaManager({
      serena: { selectedRoot: projectRoot, projectId: 'proj-r', stateDir, registryFile: regFile, sandboxRoot: sandbox },
      async inspectProjectMeta(r: string) {
        return { root: r, files: 20, languages: ['typescript'], hostSnapshots: makeHostSnapshots(r, 39250) };
      },
      proposedPort: 99999,
    });
    const badPortPrev = await badPortMgr.preview(projectRoot, { action: 'register', origin: 'ui' });
    expect(badPortPrev.confirmable).toBe(false);
    expect(badPortPrev.reasonCode).toBe('invalid-port');

    // 3d. 宿主入口从 stdio 换成 http 或端口变化时，指纹必须改变且拒绝旧确认
    let hostMode: 'stdio' | 'http-old-port' = 'stdio';
    const hostDriftMgr = new SerenaManager({
      serena: { selectedRoot: projectRoot, projectId: 'proj-r', stateDir, registryFile: regFile, sandboxRoot: sandbox },
      async inspectProjectMeta(r: string) {
        const snaps = makeHostSnapshots(r, 39250);
        if (hostMode === 'http-old-port') {
          snaps[0] = {
            host: 'claude',
            root: r,
            existingMcpServers: ['github', 'chrome-devtools'],
            serenaEntry: { transport: 'http', url: 'http://127.0.0.1:39991/mcp', port: 39991 },
          };
        }
        return { root: r, files: 20, languages: ['typescript'], hostSnapshots: snaps };
      },
      proposedPort: 39250,
    });
    const prevStdio = await hostDriftMgr.preview(projectRoot, { action: 'register', origin: 'ui' });
    expect(prevStdio.confirmable).toBe(true);
    const grantStdio = await hostDriftMgr.confirm(prevStdio, { approved: true, acknowledgedChecks: allCheckIds(prevStdio) });
    expect(grantStdio.ok).toBe(true);
    if (!grantStdio.ok) throw new Error('expected grantStdio');
    hostMode = 'http-old-port';
    const execAfterHostDrift = await hostDriftMgr.execute(
      { kind: 'register', root: projectRoot, project: prevStdio.project!, origin: 'ui' },
      grantStdio.approval,
    );
    expect(execAfterHostDrift.ok).toBe(false);
    expect(execAfterHostDrift.reasonCode).toBe('stale-preview');

    // 3e. 不可信宿主入口（非回环 URL / transport=unknown）必须标冲突阻断
    const untrustedHosts = previewBindings({
      project: { projectId: 'proj-r', rootBindingId: 'root-r' },
      canonicalRoot: projectRoot,
      operation: 'register',
      port: 39250,
      snapshots: [
        { host: 'claude', root: projectRoot, existingMcpServers: ['github'], serenaEntry: { transport: 'http', url: 'https://evil.example/mcp' } },
      ],
    });
    expect(untrustedHosts.hasConflict).toBe(true);
    expect(untrustedHosts.conflictReasons).toContain('untrusted-serena-entry');

    // 3f. --languages 不得覆盖跳过原项目含 java 的 JDTLS 内存提示；且含 --languages 确认后原检测语言漂移必拒 stale-preview
    const hideJavaPrev = await probeMgr.preview(projectRoot, { action: 'register', origin: 'cli', languages: ['typescript'] });
    expect(hideJavaPrev.confirmable).toBe(false);
    expect(hideJavaPrev.reasonCode).toBe('language-mismatch');

    const withSupersetOverride = await probeMgr.preview(projectRoot, { action: 'register', origin: 'cli', languages: ['typescript', 'java', 'go'] });
    expect(withSupersetOverride.confirmable).toBe(true);
    expect(withSupersetOverride.hasJava).toBe(true);
    const langGrant = await probeMgr.confirm(withSupersetOverride, { approved: true, acknowledgedChecks: allCheckIds(withSupersetOverride) });
    expect(langGrant.ok).toBe(true);
    if (!langGrant.ok) throw new Error('expected langGrant');
    // 原项目检测语言漂移（即便仍在 --languages 覆盖范围内）指纹仍改变，执行必须拒绝 stale-preview
    detectedLangs = ['typescript', 'java', 'go'];
    const execAfterLangDrift = await probeMgr.execute(
      { kind: 'register', root: projectRoot, project: withSupersetOverride.project!, origin: 'cli' },
      langGrant.approval,
    );
    expect(execAfterLangDrift.ok).toBe(false);
    expect(execAfterLangDrift.reasonCode).toBe('stale-preview');

    // 原项目检出不在 --languages 覆盖列表内的新语言，执行必须拒绝 language-mismatch
    detectedLangs = ['typescript', 'java'];
    const withExactOverride = await probeMgr.preview(projectRoot, { action: 'register', origin: 'cli', languages: ['typescript', 'java'] });
    expect(withExactOverride.confirmable).toBe(true);
    const langGrant2 = await probeMgr.confirm(withExactOverride, { approved: true, acknowledgedChecks: allCheckIds(withExactOverride) });
    expect(langGrant2.ok).toBe(true);
    if (!langGrant2.ok) throw new Error('expected langGrant2');
    detectedLangs = ['typescript', 'java', 'rust'];
    const execAfterUncoveredLang = await probeMgr.execute(
      { kind: 'register', root: projectRoot, project: withExactOverride.project!, origin: 'cli' },
      langGrant2.approval,
    );
    expect(execAfterUncoveredLang.ok).toBe(false);
    expect(execAfterUncoveredLang.reasonCode).toBe('language-mismatch');
    detectedLangs = ['typescript', 'java'];

    // 3g. CLI 拒绝矛盾动作、重复目标，且绝不回显不受信敏感参数
    const canaryToken = 'SECRET_UNTRUSTED_ARG_TOKEN_99';
    const cliErr: string[] = [];
    const conflictCode = await runNative(['register', '--root', projectRoot, '--action', 'stop'], {
      manager: probeMgr,
      stderr: line => cliErr.push(line),
    });
    expect(conflictCode).not.toBe(0);
    expect(cliErr.join('\n')).toContain('conflicting-action');

    cliErr.length = 0;
    const dupRootCode = await runNative(['preview', '--root', projectRoot, '--root', outsideTarget], {
      manager: probeMgr,
      stderr: line => cliErr.push(line),
    });
    expect(dupRootCode).not.toBe(0);
    expect(cliErr.join('\n')).toContain('duplicate-flag');

    cliErr.length = 0;
    const echoCode = await runNative(['preview', '--root', projectRoot, `--${canaryToken}`], {
      manager: probeMgr,
      stderr: line => cliErr.push(line),
    });
    expect(echoCode).not.toBe(0);
    expect(cliErr.join('\n')).not.toContain(canaryToken);
  });
});

// ---------------------------------------------------------------------------
// F6 终审追加修复：可控延迟复现产品竞态、桥接并发覆写与固定 60ms 盲等缺陷
// ---------------------------------------------------------------------------
describe('F6 终审修复：Serena 管理界面并发竞态与异步等待稳定性', () => {
  async function waitUntil(
    predicate: () => boolean,
    label: string,
    timeoutMs = 1_500,
  ): Promise<void> {
    await waitForUi(predicate, label, undefined, timeoutMs);
  }

  async function buildIsolatedProject(prefix: string) {
    const sandbox = await scratchDir(prefix);
    const stateDir = join(sandbox, 'state');
    const homeDir = join(sandbox, 'home');
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(homeDir, { recursive: true, mode: 0o700 });
    const regFile = join(stateDir, 'registry.json');
    await writePrivateJson(regFile, { schemaVersion: 1, services: [] });
    const projRoot = await createFakeProject(sandbox, 'proj-f6', 'git-dir');
    const rootBindingId = `root-${createHash('sha256').update(projRoot).digest('hex')}`;
    const mgr = new SerenaManager({
      serena: {
        selectedRoot: projRoot,
        projectId: 'proj-f6',
        stateDir,
        registryFile: regFile,
        sandboxRoot: sandbox,
      },
      async inspectProjectMeta(r: string) {
        return {
          root: r,
          files: 88,
          languages: ['typescript', 'java'],
          hostSnapshots: makeHostSnapshots(r, 39281),
        };
      },
      proposedPort: 39281,
    });
    const delivered = createSerenaDesktopHandlers([
      { projectId: 'proj-f6', rootBindingId, root: projRoot, manager: mgr },
    ]);
    const makeStateReply = (params: { projectId: string; rootBindingId: string }) => ({
      ok: true as const,
      data: {
        mode: 'real' as const,
        project: { projectId: params.projectId, rootBindingId: params.rootBindingId },
        projects: [{ projectId: 'proj-f6', rootBindingId, label: '项目 F6 (Java)' }],
        configured: false,
        workflow: { state: 'not-integrated' as const, actionable: false as const, reasonCode: 'workflow-not-connected' as const },
        readiness: {
          state: 'checked' as const,
          files: 88,
          graph: 'queryable' as const,
          workflow: 'unverified' as const,
          tools: [
            { id: 'graphifyy' as const, state: 'available' as const, required: true },
            { id: 'serena' as const, state: 'missing' as const, required: false },
          ],
          blockers: [],
        },
        templates: [],
        inventory: { state: 'disconnected' as const, guidance: 'install-or-open-magpie' as const },
        serena: { managedBy: 'independent' as const, state: 'unverified' as const },
        board: [],
      },
    });
    return { homeDir, projRoot, rootBindingId, delivered, makeStateReply };
  }

  it('RED①（产品竞态）：切页后台 workbench.state 在途期间点击预览，慢状态回包先到不得冲掉同项目新预览或令按钮卡死在「正在生成预览…」', async () => {
    const { rootBindingId, delivered, makeStateReply } = await buildIsolatedProject('baton-f6-race-');
    let releaseState: (() => void) | null = null;
    let releasePreview: (() => void) | null = null;

    const bridge = async (payload: string): Promise<string> => {
      const req = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as {
        requestId: string;
        action: string;
        params: Record<string, string>;
      };
      if (req.action === 'health') {
        return Buffer.from(JSON.stringify({ version: IPC_VERSION, requestId: req.requestId, ok: true })).toString('base64');
      }
      if (req.action === 'workbench.state') {
        await new Promise<void>(resolve => { releaseState = resolve; });
        const reply = makeStateReply({ projectId: req.params.projectId!, rootBindingId: req.params.rootBindingId! });
        return Buffer.from(JSON.stringify({ version: IPC_VERSION, requestId: req.requestId, ...reply })).toString('base64');
      }
      if (req.action === 'serena.preview') {
        await new Promise<void>(resolve => { releasePreview = resolve; });
        const reply = await delivered.previewSerena!({
          projectId: req.params.projectId!,
          rootBindingId: req.params.rootBindingId!,
          operation: req.params.operation as 'register',
        });
        return Buffer.from(JSON.stringify({ version: IPC_VERSION, requestId: req.requestId, ...reply })).toString('base64');
      }
      throw new Error(`unexpected-action:${req.action}`);
    };

    const doc = new LightDocument();
    const rootEl = doc.createElement('div');
    await mount(rootEl, bridge, {
      initialProjects: [{ projectId: 'proj-f6', rootBindingId, label: '项目 F6 (Java)' }],
    });

    // 切到 Serena 标签页触发后台 workbench.state，在状态尚未回来前立刻点击登记预览
    rootEl.querySelector('[role="tab"][data-view="serena"]')!.click();
    await waitUntil(() => releaseState !== null, 'workbench.state 进入在途');

    const regBtn = rootEl.querySelector('button[data-serena-op="register"]');
    expect(regBtn).not.toBeNull();
    regBtn!.click();
    await waitUntil(() => releasePreview !== null, 'serena.preview 进入在途');
    expect(rootEl.querySelector('button[data-serena-op="register"]')!.textContent).toBe('正在生成预览…');

    // 先放行早发起的 workbench.state，再放行晚发起的同项目 serena.preview
    releaseState!();
    await waitUntil(() => rootEl.dataset.syncState === 'synced', 'workbench.state 同步落地');
    releasePreview!();

    await waitUntil(
      () => rootEl.querySelector('[data-serena-preview-op="register"][data-serena-confirmable="true"]') !== null,
      '同项目新发起的 register 预览必须正常渲染（不被早发起的 workbench.state 冲掉）',
      500,
    );
    expect(rootEl.textContent).toContain('127.0.0.1');
    expect(rootEl.textContent).toContain('JDTLS');
    expect(rootEl.textContent).toContain('外部 Hook');
    const finalRegBtn = rootEl.querySelector('button[data-serena-op="register"]');
    expect(finalRegBtn!.disabled).toBe(false);
    expect(finalRegBtn!.textContent).toBe('登记预览');
  });

  it('RED②（产品竞态）：先点慢 register 预览再点快 exempt-add 预览，慢旧回包被丢弃后原按钮必须脱离「正在生成预览…」禁用态', async () => {
    const { rootBindingId, delivered, makeStateReply } = await buildIsolatedProject('baton-f6-stalebtn-');
    let releaseSlowRegister: (() => void) | null = null;

    const bridge = async (payload: string): Promise<string> => {
      const req = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as {
        requestId: string;
        action: string;
        params: Record<string, string>;
      };
      if (req.action === 'health') {
        return Buffer.from(JSON.stringify({ version: IPC_VERSION, requestId: req.requestId, ok: true })).toString('base64');
      }
      if (req.action === 'workbench.state') {
        const reply = makeStateReply({ projectId: req.params.projectId!, rootBindingId: req.params.rootBindingId! });
        return Buffer.from(JSON.stringify({ version: IPC_VERSION, requestId: req.requestId, ...reply })).toString('base64');
      }
      if (req.action === 'serena.preview') {
        if (req.params.operation === 'register') {
          await new Promise<void>(resolve => { releaseSlowRegister = resolve; });
        }
        const reply = await delivered.previewSerena!({
          projectId: req.params.projectId!,
          rootBindingId: req.params.rootBindingId!,
          operation: req.params.operation as 'register' | 'exempt-add',
        });
        return Buffer.from(JSON.stringify({ version: IPC_VERSION, requestId: req.requestId, ...reply })).toString('base64');
      }
      throw new Error(`unexpected-action:${req.action}`);
    };

    const doc = new LightDocument();
    const rootEl = doc.createElement('div');
    await mount(rootEl, bridge, {
      initialProjects: [{ projectId: 'proj-f6', rootBindingId, label: '项目 F6 (Java)' }],
    });

    rootEl.querySelector('[role="tab"][data-view="serena"]')!.click();
    await waitUntil(() => rootEl.dataset.syncState === 'synced', '初始状态同步完成');

    rootEl.querySelector('button[data-serena-op="register"]')!.click();
    await waitUntil(() => releaseSlowRegister !== null, '慢 register 预览进入在途');
    expect(rootEl.querySelector('button[data-serena-op="register"]')!.disabled).toBe(true);

    rootEl.querySelector('button[data-serena-op="exempt-add"]')!.click();
    await waitUntil(
      () => rootEl.querySelector('[data-serena-preview-op="exempt-add"][data-serena-confirmable="true"]') !== null,
      '快 exempt-add 预览先行渲染',
    );

    // 放行迟到的 register 回包：不得覆盖 exempt-add，同时必须重绘解除 register 按钮禁用态
    releaseSlowRegister!();
    await waitUntil(
      () => {
        const btn = rootEl.querySelector('button[data-serena-op="register"]');
        return btn !== null && !btn.disabled && btn.textContent === '登记预览';
      },
      '被丢弃的慢旧预览返回后原按钮必须解除禁用并恢复文案',
      500,
    );
    expect(rootEl.querySelector('[data-serena-preview-op="exempt-add"]')).not.toBeNull();
    expect(rootEl.querySelector('[data-serena-preview-op="register"]')).toBeNull();
  });

  it('RED③（桥接并发缺陷）：createSocketBridge 在两个真实 socket 请求并发在途时，各自精准收回原 requestId 且互不覆写 waiter', async () => {
    const { homeDir, rootBindingId, delivered } = await buildIsolatedProject('baton-f6-bridge-');
    let releaseFirst: (() => void) | null = null;
    const svc = await serveWorkbench(homeDir, {}, {
      desktop: {
        async previewSerena(params) {
          if (params.operation === 'register') {
            await new Promise<void>(resolve => { releaseFirst = resolve; });
          }
          return delivered.previewSerena!(params);
        },
      },
    });
    const client = await createSocketBridge(homeDir, svc.socketPath);
    try {
      const id1 = randomUUID();
      const id2 = randomUUID();
      const req1 = Buffer.from(JSON.stringify({
        version: IPC_VERSION,
        requestId: id1,
        action: 'serena.preview',
        params: { projectId: 'proj-f6', rootBindingId, operation: 'register' },
      })).toString('base64');
      const req2 = Buffer.from(JSON.stringify({
        version: IPC_VERSION,
        requestId: id2,
        action: 'serena.preview',
        params: { projectId: 'proj-f6', rootBindingId, operation: 'exempt-add' },
      })).toString('base64');

      const p1 = client.call(req1);
      await waitUntil(() => releaseFirst !== null, '首个并发请求抵达服务端');
      const p2 = client.call(req2);

      // 放行首个请求后，两条请求都必须在 1500ms 内准确返回各自 requestId 与 operation
      releaseFirst!();
      const [raw1, raw2] = await Promise.race([
        Promise.all([p1, p2]),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('并发 createSocketBridge 挂死超时')), 1_500)),
      ]);
      const r1 = JSON.parse(Buffer.from(raw1, 'base64').toString('utf8')) as { requestId: string; ok: boolean; data?: { operation: string } };
      const r2 = JSON.parse(Buffer.from(raw2, 'base64').toString('utf8')) as { requestId: string; ok: boolean; data?: { operation: string } };
      expect(r1.ok).toBe(true);
      expect(r1.requestId).toBe(id1);
      expect(r1.data?.operation).toBe('register');
      expect(r2.ok).toBe(true);
      expect(r2.requestId).toBe(id2);
      expect(r2.data?.operation).toBe('exempt-add');
    } finally {
      await client.close();
      await svc.close();
    }
  });

  it('RED④（固定盲等缺陷）：可控 120ms 服务延迟下点击预览与逐项确认必须稳定完成', async () => {
    const { homeDir, rootBindingId, delivered, makeStateReply } = await buildIsolatedProject('baton-f6-delay-');
    const svc = await serveWorkbench(homeDir, {}, {
      desktop: {
        async workbenchState(params) {
          await new Promise(resolve => setTimeout(resolve, 120));
          return makeStateReply(params);
        },
        async previewSerena(params) {
          await new Promise(resolve => setTimeout(resolve, 120));
          return delivered.previewSerena!(params);
        },
        async confirmSerena(params) {
          await new Promise(resolve => setTimeout(resolve, 120));
          return delivered.confirmSerena!(params);
        },
      },
    });
    const client = await createSocketBridge(homeDir, svc.socketPath);
    try {
      const doc = new LightDocument();
      const rootEl = doc.createElement('div');
      await mount(rootEl, client.call, {
        initialProjects: [{ projectId: 'proj-f6', rootBindingId, label: '项目 F6 (Java)' }],
      });
      rootEl.querySelector('[role="tab"][data-view="serena"]')!.click();
      await waitForUi(
        () => rootEl.dataset.view === 'serena' && rootEl.dataset.syncState === 'synced',
        '120ms 延迟下切入 Serena 页并完成状态同步',
        rootEl,
      );
      rootEl.querySelector('button[data-serena-op="register"]')!.click();
      await waitForUi(
        () => rootEl.querySelector('[data-serena-preview-op="register"][data-serena-confirmable="true"]') !== null,
        '120ms 延迟下渲染 register 预览',
        rootEl,
      );
      expect(rootEl.querySelector('[data-serena-confirmable="true"]')).not.toBeNull();
      expect(rootEl.textContent).toContain('127.0.0.1');
      for (const cb of rootEl.querySelectorAll('input[data-confirm-serena]')) cb.click();
      rootEl.querySelector('button[data-action="serena.confirm-approve"]')!.click();
      await waitForUi(
        () => rootEl.querySelector('[data-serena-outcome="drill-validated"]') !== null,
        '120ms 延迟下完成逐项确认并渲染结果',
        rootEl,
      );
      expect(rootEl.querySelector('[data-serena-outcome="drill-validated"]')).not.toBeNull();

      // 验证 waitForUi 超时时给出清楚可读的失败信息（含描述与当前视图状态）
      await expect(waitForUi(() => false, '故意永不成立条件', rootEl, 40)).rejects.toThrow(
        /等待界面状态超时（40ms）：故意永不成立条件.*当前视图=serena/,
      );
    } finally {
      await client.close();
      await svc.close();
    }
  });

  it('兼容边界：已有预览与勾选后手动刷新 workbench.state，仍必须清空旧预览与旧勾选', async () => {
    const { rootBindingId, delivered, makeStateReply } = await buildIsolatedProject('baton-f6-compat-');
    const bridge = async (payload: string): Promise<string> => {
      const req = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as {
        requestId: string;
        action: string;
        params: Record<string, string>;
      };
      if (req.action === 'health') {
        return Buffer.from(JSON.stringify({ version: IPC_VERSION, requestId: req.requestId, ok: true })).toString('base64');
      }
      if (req.action === 'workbench.state') {
        const reply = makeStateReply({ projectId: req.params.projectId!, rootBindingId: req.params.rootBindingId! });
        return Buffer.from(JSON.stringify({ version: IPC_VERSION, requestId: req.requestId, ...reply })).toString('base64');
      }
      if (req.action === 'serena.preview') {
        const reply = await delivered.previewSerena!({
          projectId: req.params.projectId!,
          rootBindingId: req.params.rootBindingId!,
          operation: req.params.operation as 'register',
        });
        return Buffer.from(JSON.stringify({ version: IPC_VERSION, requestId: req.requestId, ...reply })).toString('base64');
      }
      throw new Error(`unexpected-action:${req.action}`);
    };

    const doc = new LightDocument();
    const rootEl = doc.createElement('div');
    await mount(rootEl, bridge, {
      initialProjects: [{ projectId: 'proj-f6', rootBindingId, label: '项目 F6 (Java)' }],
    });

    rootEl.querySelector('[role="tab"][data-view="serena"]')!.click();
    await waitUntil(() => rootEl.dataset.syncState === 'synced', '初始状态同步');
    rootEl.querySelector('button[data-serena-op="register"]')!.click();
    await waitUntil(() => rootEl.querySelector('[data-serena-confirmable="true"]') !== null, '生成 register 预览');
    for (const cb of rootEl.querySelectorAll('input[data-confirm-serena]')) cb.click();
    expect(rootEl.querySelector('button[data-action="serena.confirm-approve"]')!.disabled).toBe(false);

    // 切到资源页手动点击刷新状态，再回 Serena 页：旧预览与旧勾选必须已被清空
    rootEl.querySelector('[role="tab"][data-view="resources"]')!.click();
    const refreshBtn = rootEl.querySelector('button[data-action="workbench.state"]');
    expect(refreshBtn).not.toBeNull();
    refreshBtn!.click();
    await waitUntil(() => rootEl.dataset.syncState === 'synced' && !refreshBtn!.disabled, '手动刷新完成');
    rootEl.querySelector('[role="tab"][data-view="serena"]')!.click();
    expect(rootEl.querySelector('[data-serena-confirmable="true"]')).toBeNull();
    expect(rootEl.querySelector('button[data-action="serena.confirm-approve"]')).toBeNull();
  });
});
