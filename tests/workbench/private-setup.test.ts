import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { mount } from '../../desktop/ui/app.js';
import { dispatchAction } from '../../desktop/ui/commands.js';
import { renderKnowledge } from '../../desktop/ui/knowledge.js';
import { renderSync } from '../../desktop/ui/sync.js';
import { renderDevices } from '../../desktop/ui/devices.js';
import { IPC_VERSION } from '../../src/workbench/ipc.js';
import { serveWorkbench, type ServiceHandle } from '../../src/workbench/service.js';
import {
  KNOWLEDGE_SCHEMA_VERSION,
  type PortableEntry,
  type PortableSet,
} from '../../src/workbench/knowledge/sources.js';
import {
  createLocalKeyStore,
  sealSnapshot,
} from '../../src/workbench/sync/snapshot.js';
import {
  createSimulatedPrivateStore,
  GitHubStore,
} from '../../src/workbench/sync/github.js';
import {
  authorizePublish,
  publish,
  verifyOwnerFromRemote,
} from '../../src/workbench/sync/publisher.js';
import {
  bindDestination,
  createBindingStore,
} from '../../src/workbench/sync/bindings.js';
import { createRestoreStore } from '../../src/workbench/sync/restore.js';
import { syncOnce } from '../../src/workbench/sync/auto.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const GO_BINARY = execFileSync('/bin/sh', ['-c', 'command -v go'], { encoding: 'utf8' }).trim();
const PASSWORD_CANARY = 'P@ssw0rd_CANARY_26_NEVER_PERSIST_9917';

const tempDirs: string[] = [];
const activeServices: ServiceHandle[] = [];

function createSandbox(prefix = 'bt26-'): string {
  const dir = realpathSync(mkdtempSync(join('/tmp', prefix)));
  tempDirs.push(dir);
  return dir;
}

function createPrivateDir(parent: string, name: string): string {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

afterEach(async () => {
  while (activeServices.length > 0) {
    const svc = activeServices.pop()!;
    await svc.close().catch(() => {});
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 轻量无 GUI DOM 夹具（带前端持久化哨兵）
// ---------------------------------------------------------------------------
class MiniEvent {
  readonly type: string;
  readonly key: string;
  defaultPrevented = false;
  target: MiniNode | null = null;
  currentTarget: MiniNode | null = null;

  constructor(type: string, init: { key?: string } = {}) {
    this.type = type;
    this.key = init.key ?? '';
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

class MiniClassList {
  readonly #set = new Set<string>();
  add(...names: string[]): void {
    for (const n of names) if (n) this.#set.add(n);
  }
  remove(...names: string[]): void {
    for (const n of names) this.#set.delete(n);
  }
  contains(name: string): boolean {
    return this.#set.has(name);
  }
  toString(): string {
    return [...this.#set].join(' ');
  }
}

class MiniNode {
  readonly tagName: string;
  readonly ownerDocument: MiniDocument;
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly classList = new MiniClassList();
  readonly children: MiniNode[] = [];
  readonly #listeners = new Map<string, Array<(ev: MiniEvent) => void>>();
  parentNode: MiniNode | null = null;
  #text = '';
  disabled = false;
  checked = false;
  value = '';
  tabIndex = 0;

  constructor(doc: MiniDocument, tagName: string) {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
  }

  get id(): string {
    return this.attributes.get('id') ?? '';
  }
  set id(v: string) {
    this.setAttribute('id', v);
  }

  get className(): string {
    return this.classList.toString();
  }
  set className(v: string) {
    for (const cls of this.classList.toString().split(/\s+/)) if (cls) this.classList.remove(cls);
    for (const cls of v.split(/\s+/)) if (cls) this.classList.add(cls);
  }

  get textContent(): string {
    if (this.children.length === 0) return this.#text;
    return this.#text + this.children.map(c => c.textContent).join('');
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
    if (name === 'class') return this.className;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      if (camel in this.dataset) return this.dataset[camel]!;
    }
    return this.attributes.get(name) ?? null;
  }

  appendChild(child: MiniNode): MiniNode {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...items: Array<MiniNode | string>): void {
    for (const item of items) {
      if (typeof item === 'string') {
        const span = new MiniNode(this.ownerDocument, '#text');
        span.#text = item;
        this.appendChild(span);
      } else if (item) {
        this.appendChild(item);
      }
    }
  }

  replaceChildren(...items: Array<MiniNode | string>): void {
    const detach = (n: MiniNode): void => {
      if (this.ownerDocument.activeElement === n) this.ownerDocument.activeElement = null;
      for (const c of n.children) detach(c);
      n.parentNode = null;
    };
    for (const c of this.children) detach(c);
    this.children.length = 0;
    this.#text = '';
    this.append(...items);
  }

  addEventListener(type: string, fn: (ev: MiniEvent) => void): void {
    const list = this.#listeners.get(type) ?? [];
    list.push(fn);
    this.#listeners.set(type, list);
  }

  dispatchEvent(ev: MiniEvent): boolean {
    ev.target = this;
    let cur: MiniNode | null = this;
    while (cur) {
      ev.currentTarget = cur;
      for (const fn of cur.#listeners.get(ev.type) ?? []) {
        fn(ev);
      }
      cur = cur.parentNode;
    }
    return !ev.defaultPrevented;
  }

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent(new MiniEvent('click'));
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  querySelectorAll(selector: string): MiniNode[] {
    const results: MiniNode[] = [];
    const matchOne = (node: MiniNode): boolean => {
      const parts = selector.match(/^([a-z0-9_-]+)?((?:\[[^\]]+\])*)$/i);
      if (!parts) return false;
      const [, tag, attrsPart] = parts;
      if (tag && node.tagName.toLowerCase() !== tag.toLowerCase()) return false;
      if (attrsPart) {
        for (const m of attrsPart.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)) {
          const [, k, expected] = m;
          const actual = node.getAttribute(k!);
          if (actual === null) return false;
          if (expected !== undefined && actual !== expected) return false;
        }
      }
      return true;
    };
    const walk = (n: MiniNode): void => {
      for (const c of n.children) {
        if (matchOne(c)) results.push(c);
        walk(c);
      }
    };
    walk(this);
    return results;
  }

  querySelector(selector: string): MiniNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class MiniDocument {
  activeElement: MiniNode | null = null;
  cookieWriteCount = 0;
  #cookie = '';

  get cookie(): string {
    return this.#cookie;
  }
  set cookie(v: string) {
    this.cookieWriteCount += 1;
    this.#cookie = v;
  }

  createElement(tag: string): MiniNode {
    return new MiniNode(this, tag);
  }

  createElementNS(_ns: string, tag: string): MiniNode {
    return new MiniNode(this, tag);
  }

  createTextNode(text: string): MiniNode {
    const node = new MiniNode(this, '#text');
    node.textContent = text;
    return node;
  }
}

const UI_WAIT_TIMEOUT_MS = 5_000;
const UI_WAIT_POLL_MS = 10;

async function waitForUi(
  predicate: () => boolean,
  description: string,
  rootEl?: MiniNode,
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

/** 通过真实 Unix socket 握手把桌面 base64 bridge 载荷转发给 serveWorkbench。 */
function createSocketBridge(socketPath: string, keyFilePath: string): (payloadBase64: string) => Promise<string> {
  return async (payloadBase64: string): Promise<string> => {
    const rawReq = Buffer.from(payloadBase64, 'base64').toString('utf8');
    const keyBuf = readFileSync(keyFilePath);

    return new Promise<string>((resolvePromise, rejectPromise) => {
      const socket: Socket = connect(socketPath);
      const rl = createInterface({ input: socket });
      let stage: 'challenge' | 'hello-ok' | 'reply' = 'challenge';
      let settled = false;

      const finish = (err?: Error, reply?: string) => {
        if (settled) return;
        settled = true;
        rl.close();
        socket.destroy();
        if (err) rejectPromise(err);
        else resolvePromise(Buffer.from(reply!, 'utf8').toString('base64'));
      };

      socket.on('error', err => finish(err));
      rl.on('error', err => finish(err instanceof Error ? err : new Error(String(err))));
      rl.on('close', () => finish(new Error('socket-closed-before-reply')));
      rl.on('line', line => {
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (stage === 'challenge') {
            const challenge = String(msg.challenge ?? '');
            const proof = createHmac('sha256', keyBuf)
              .update(`baton:${IPC_VERSION}:${challenge}`)
              .digest('hex');
            socket.write(`${JSON.stringify({ version: IPC_VERSION, action: 'hello', proof })}\n`);
            stage = 'hello-ok';
          } else if (stage === 'hello-ok') {
            if (msg.ok !== true) {
              finish(new Error('handshake-failed'));
              return;
            }
            stage = 'reply';
            socket.write(`${rawReq}\n`);
          } else {
            finish(undefined, line);
          }
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });
  };
}

function makeSyntheticEntry(
  source: PortableEntry['source'],
  logicalId: string,
  relativePath: string,
  content: string,
): PortableEntry {
  const bytes = new Uint8Array(Buffer.from(content, 'utf8'));
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  return {
    id: `${source}:${logicalId}:${relativePath}`,
    source,
    logicalId,
    relativePath,
    kind: 'markdown',
    mediaType: 'text/markdown',
    sizeBytes: bytes.byteLength,
    digest,
    bytes,
  };
}

function makePortableSet(entries: readonly PortableEntry[]): PortableSet {
  const sorted = [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const summaryMap = new Map<string, { source: PortableEntry['source']; logicalId: string; count: number; bytes: number }>();
  for (const e of sorted) {
    const k = `${e.source}:${e.logicalId}`;
    const prev = summaryMap.get(k);
    if (prev) {
      prev.count += 1;
      prev.bytes += e.sizeBytes;
    } else {
      summaryMap.set(k, { source: e.source, logicalId: e.logicalId, count: 1, bytes: e.sizeBytes });
    }
  }
  return {
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    status: 'ready',
    manifest: {
      schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
      entries: sorted.map(({ bytes: _b, ...meta }) => meta),
      sourceSummaries: [...summaryMap.values()].map(s => ({
        source: s.source,
        logicalId: s.logicalId,
        entryCount: s.count,
        totalBytes: s.bytes,
      })),
      deduplicatedCount: 0,
      excluded: [],
      oversizedAttachments: [],
      conflicts: [],
      blockedSources: [],
    },
    entries: sorted,
    deduplicated: [],
    excluded: [],
    oversizedAttachments: [],
    conflicts: [],
    blockedSources: [],
  };
}

function hex64(seed: string): string {
  return createHash('sha256').update(seed).digest('hex');
}

describe('newMac', () => {
  it('不连个人仓库也能使用内置流程说明与桌面工作台，Task 18 流程入口双端保持未接入', async () => {
    const sandbox = createSandbox();
    const home = createPrivateDir(sandbox, 'svc-home');
    const project = { projectId: 'proj-newmac', rootBindingId: 'root-newmac' };

    const service = await serveWorkbench(home, {}, {
      desktop: {
        workbenchState: async () => ({
          ok: true,
          data: {
            mode: 'real',
            project,
            projects: [{ ...project, label: '新机项目' }],
            configured: false,
            workflow: { state: 'not-integrated', actionable: false, reasonCode: 'workflow-not-connected' },
            readiness: {
              state: 'unverified',
              graph: 'unverified',
              workflow: 'unverified',
              tools: [
                { id: 'graphifyy', state: 'unverified', required: true },
                { id: 'serena', state: 'unverified', required: false },
                { id: 'magpie', state: 'disconnected', required: false },
              ],
              blockers: [],
            },
            templates: [],
            inventory: { state: 'disconnected', guidance: 'install-or-open-magpie' },
            serena: { managedBy: 'independent', state: 'unverified' },
            board: [],
          },
        }),
        syncState: async () => ({
          ok: true,
          data: {
            project,
            isolatedDrill: true,
            connected: false,
            repo: {
              repoKey: 'unconfigured',
              visibility: 'unconfigured',
              mode: 'receive-only',
              initialized: false,
              remoteHeadOid: null,
              lastValidSnapshotId: null,
            },
            keyHandle: { present: false, handleId: null, unlocked: false, storage: 'local-handle-only' },
            knowledge: { sources: [] },
            sync: {
              status: 'disconnected',
              decrypted: false,
              applied: false,
              paused: false,
              postRestoreRecheckRequired: false,
              agentConfiguredBySync: false,
              serenaAdmissionMigrated: false,
              lastValidSnapshotId: null,
              interruptedSourceKeys: [],
              sources: [],
            },
            devices: {
              ownerState: 'uninitialized',
              remoteProofVerified: false,
              clientToggleIgnored: true,
              currentOwnerDeviceId: null,
              currentOwnerEpoch: 0,
              thisDeviceId: 'new-mac',
              thisDeviceRole: 'receiver-only',
              lostOldDeviceDetected: false,
              transferInProgress: false,
              activeWriterCount: 0,
              realPublishVerified: false,
              serenaAdmissionMigrated: false,
              localAuthMigrated: false,
            },
          },
        }),
      },
    });
    activeServices.push(service);

    const bridge = createSocketBridge(service.socketPath, join(home, 'workbench.key'));
    const doc = new MiniDocument();
    const root = doc.createElement('div');
    await mount(root, bridge, { initialProjects: [{ ...project, label: '新机项目' }] });
    await waitForUi(() => root.dataset.state === 'connected', '新机桌面挂载并连接服务', root);

    // 不连私库即可查看工作流说明页
    const flowTab = root.querySelector('button[data-view="flow"]');
    expect(flowTab).not.toBeNull();
    flowTab!.click();
    await waitForUi(
      () => root.dataset.view === 'flow' && root.textContent.includes('未接入'),
      '切到工作流说明页并渲染未接入提示',
      root,
    );
    expect(root.dataset.view).toBe('flow');
    expect(root.textContent).toContain('未接入');

    // Task 18 流程入口双端保持阻断
    const blockedFlow = await dispatchAction('flow.start', { ...project }, { bridge, expectedProject: project });
    expect(blockedFlow.ok).toBe(false);

    // 切到同步页确认无私库提示且不阻塞工作台
    const syncTab = root.querySelector('button[data-view="sync"]');
    expect(syncTab).not.toBeNull();
    syncTab!.click();
    await waitForUi(
      () => root.dataset.view === 'sync' && root.textContent.includes('无需配置私人同步'),
      '切到同步页并完成无私库同步状态渲染',
      root,
    );
    expect(root.dataset.view).toBe('sync');
    expect(root.textContent).toContain('无需配置私人同步');
  });

  it('知识来源、范围与绑定先预览再确认，未解密不应用，首次仅接收并借 Task 22-25 替身零误写恢复且要求重做环境检查', async () => {
    const sandbox = createSandbox();
    const home = createPrivateDir(sandbox, 'svc-home');
    const syncStateDir = createPrivateDir(sandbox, 'sync-state');
    const vaultDir = join(sandbox, 'new-mac-vault');
    mkdirSync(vaultDir, { recursive: true });
    writeFileSync(join(vaultDir, 'local-only.md'), 'keep-my-local-note', 'utf8');
    writeFileSync(join(vaultDir, 'shared.md'), 'local-version-before-sync', 'utf8');

    // 用 Task 23 + Task 24 真实隔离替身准备远端加密快照
    const keyStore = createLocalKeyStore();
    const key = keyStore.registerRawKey('local-handle-01', Buffer.alloc(32, 0x4b));
    const harness = createSimulatedPrivateStore({
      owner: 'isolated-user',
      repo: 'private-notes',
      visibility: 'private',
      initialized: true,
      initialOwnerDeviceId: 'old-mac',
    });
    const pubStore = new GitHubStore({
      target: { owner: 'isolated-user', repo: 'private-notes' },
      store: harness.store,
      mode: 'isolated-publish-drill',
      deviceId: 'old-mac',
      writeCredential: harness.getDeviceCredential('old-mac'),
    });
    const portableSet = makePortableSet([
      makeSyntheticEntry('obsidian', 'vault-main', 'welcome.md', '# Restored Welcome'),
      makeSyntheticEntry('obsidian', 'vault-main', 'shared.md', '# Remote Shared Version'),
      makeSyntheticEntry('personal-memory', 'mem-interrupted', 'note.md', '# Retryable Note'),
    ]);
    const sealed = await sealSnapshot(portableSet, key);
    const proof = await verifyOwnerFromRemote(pubStore, 'old-mac', harness.getDeviceCredential('old-mac'));
    const head = await pubStore.fetchHead();
    await publish(sealed, authorizePublish(proof, head), pubStore);
    harness.resetWriteCallCounts();

    const receiverStore = new GitHubStore({
      target: { owner: 'isolated-user', repo: 'private-notes' },
      store: harness.store,
      mode: 'receive-only',
    });
    const bindingStore = createBindingStore(createPrivateDir(syncStateDir, 'bindings'));
    const restoreStore = createRestoreStore(createPrivateDir(syncStateDir, 'restore'));

    // 模拟桌面服务背后的隔离状态机（全替身、零真实远端、零钥匙串）
    const project = { projectId: 'proj-sync', rootBindingId: 'root-sync' };
    let connected = false;
    let decrypted = false;
    let applied = false;
    let postRestoreRecheckRequired = false;
    let projectRechecked = false;
    let boundVault = false;
    let latestPreviewFp = '';
    let lastValidSnapshotId: string | null = null;
    let remoteHeadOid: string | null = null;
    let latestSources: Array<{
      sourceKey: string;
      source: 'personal-memory' | 'project-memory' | 'obsidian' | 'magpie-memory' | 'portable-config';
      logicalId: string;
      status: 'applied' | 'applied-with-conflicts' | 'staged-awaiting-binding' | 'blocked-identity-changed' | 'interrupted' | 'failed';
      appliedCount: number;
      keptLocalCount: number;
      conflictCount: number;
      baselineAdvanced: boolean;
      retryable: boolean;
      errorCode?: string;
      conflicts: Array<{
        entryKey: string;
        relativePath: string;
        reason: 'both-modified' | 'remote-deleted' | 'local-deleted-remote-modified' | 'path-collision';
        artifactLabel: string;
        localPreserved: true;
        resolved: boolean;
      }>;
    }> = [];

    const service = await serveWorkbench(home, {}, {
      desktop: {
        workbenchState: async () => ({
          ok: true,
          data: {
            mode: 'real',
            project,
            projects: [{ ...project, label: '新机恢复项目' }],
            configured: false,
            workflow: { state: 'not-integrated', actionable: false, reasonCode: 'workflow-not-connected' },
            readiness: {
              state: projectRechecked ? 'checked' : 'unverified',
              graph: projectRechecked ? 'queryable' : 'unverified',
              workflow: 'unverified',
              tools: [
                { id: 'graphifyy', state: projectRechecked ? 'available' : 'unverified', required: true },
                { id: 'serena', state: 'unverified', required: false },
                { id: 'magpie', state: 'disconnected', required: false },
              ],
              blockers: [],
            },
            templates: [],
            inventory: { state: 'disconnected', guidance: 'install-or-open-magpie' },
            serena: { managedBy: 'independent', state: 'unverified' },
            board: [],
          },
        }),
        checkProject: async () => {
          projectRechecked = true;
          postRestoreRecheckRequired = false;
          return {
            ok: true,
            data: {
              project,
              readiness: {
                state: 'checked',
                graph: 'queryable',
                workflow: 'unverified',
                tools: [
                  { id: 'graphifyy', state: 'available', required: true },
                  { id: 'serena', state: 'unverified', required: false },
                  { id: 'magpie', state: 'disconnected', required: false },
                ],
                blockers: [],
              },
            },
          };
        },
        syncState: async () => ({
          ok: true,
          data: {
            project,
            isolatedDrill: true,
            connected,
            repo: {
              repoKey: connected ? 'isolated-user/private-notes' : 'unconfigured',
              visibility: connected ? 'private' : 'unconfigured',
              mode: 'receive-only',
              initialized: connected,
              remoteHeadOid,
              lastValidSnapshotId,
            },
            keyHandle: {
              present: decrypted,
              handleId: decrypted ? 'local-handle-01' : null,
              unlocked: decrypted,
              storage: 'local-handle-only',
            },
            knowledge: {
              sources: [
                {
                  sourceKey: 'obsidian:vault-main',
                  source: 'obsidian',
                  logicalId: 'vault-main',
                  status: 'ready',
                  bindingStatus: boundVault ? 'bound' : 'unbound',
                  bindingLabel: boundVault ? 'new-mac-vault' : null,
                  entryCount: 2,
                  ...(latestPreviewFp ? { previewFingerprint: latestPreviewFp } : {}),
                },
                {
                  sourceKey: 'magpie-memory:native',
                  source: 'magpie-memory',
                  logicalId: 'native',
                  status: 'blocked',
                  bindingStatus: 'unbound',
                  bindingLabel: null,
                  entryCount: 0,
                  blockedReason: 'magpie-unsplittable',
                },
              ],
            },
            sync: {
              status: !connected
                ? 'disconnected'
                : !decrypted
                  ? 'staged-locked'
                  : latestSources.some(s => s.conflictCount > 0)
                    ? 'conflict'
                    : applied
                      ? 'restored'
                      : 'staged-awaiting-binding',
              decrypted,
              applied,
              paused: false,
              postRestoreRecheckRequired,
              agentConfiguredBySync: false,
              serenaAdmissionMigrated: false,
              lastValidSnapshotId,
              interruptedSourceKeys: latestSources.filter(s => s.retryable).map(s => s.sourceKey),
              sources: latestSources,
            },
            devices: {
              ownerState: 'active',
              remoteProofVerified: false,
              clientToggleIgnored: true,
              currentOwnerDeviceId: 'old-mac',
              currentOwnerEpoch: 1,
              thisDeviceId: 'new-mac',
              thisDeviceRole: 'receiver-only',
              lostOldDeviceDetected: false,
              transferInProgress: false,
              activeWriterCount: 1,
              realPublishVerified: false,
              serenaAdmissionMigrated: false,
              localAuthMigrated: false,
            },
          },
        }),
        previewKnowledge: async params => {
          if (params.sourceKey === 'magpie-memory:native') {
            return {
              ok: true,
              data: {
                project,
                sourceKey: params.sourceKey,
                source: 'magpie-memory',
                logicalId: 'native',
                operation: params.operation,
                previewFingerprint: hex64('blocked-magpie'),
                confirmable: false,
                entryCount: 0,
                blockedReason: 'magpie-unsplittable',
                bindingStatus: 'unbound',
                candidateLabels: [],
                warningNotice: '该来源无法安全拆分凭据，已阻断同步。',
              },
            };
          }
          latestPreviewFp = hex64(`${params.sourceKey}:${params.operation}:v1`);
          return {
            ok: true,
            data: {
              project,
              sourceKey: params.sourceKey,
              source: 'obsidian',
              logicalId: 'vault-main',
              operation: params.operation,
              previewFingerprint: latestPreviewFp,
              confirmable: true,
              entryCount: 2,
              bindingStatus: boundVault ? 'bound' : 'unbound',
              candidateLabels: ['new-mac-vault'],
              warningNotice: '确认后仅绑定所选隔离目录，不迁移本机准入或宿主配置。',
            },
          };
        },
        confirmKnowledge: async params => {
          if (!latestPreviewFp || params.previewFingerprint !== latestPreviewFp) {
            return { ok: false, code: 'preview-required' };
          }
          if (params.decision === 'approve' && params.sourceKey === 'obsidian:vault-main') {
            await bindingStore.save(bindDestination('obsidian:vault-main', vaultDir, { confirmed: true }));
            boundVault = true;
            return {
              ok: true,
              data: {
                project,
                sourceKey: params.sourceKey,
                operation: params.operation,
                previewFingerprint: params.previewFingerprint,
                outcome: 'applied',
                reasonCode: 'binding-confirmed',
                notice: '已完成隔离目录绑定确认。',
              },
            };
          }
          return {
            ok: true,
            data: {
              project,
              sourceKey: params.sourceKey,
              operation: params.operation,
              previewFingerprint: params.previewFingerprint,
              outcome: 'cancelled',
              reasonCode: 'cancelled',
              notice: '已取消绑定确认。',
            },
          };
        },
        connectSync: async params => {
          if (params.operation === 'connect-receive-only') {
            connected = true;
            decrypted = false;
            applied = false;
            const headInfo = await receiverStore.fetchHead();
            remoteHeadOid = headInfo.headOid;
            return {
              ok: true,
              data: {
                project,
                operation: params.operation,
                mode: 'receive-only',
                connected: true,
                decrypted: false,
                applied: false,
                realPublishVerified: false,
                reasonCode: 'connected-receive-only',
                notice: '已按仅接收模式连接隔离私库，尚未解密前不会应用任何文件。',
              },
            };
          }
          if (params.operation === 'unlock-with-handle') {
            if (!connected || params.keyHandleId !== 'local-handle-01') {
              return { ok: false, code: 'decryption-required' };
            }
            decrypted = true;
            return {
              ok: true,
              data: {
                project,
                operation: params.operation,
                mode: 'receive-only',
                connected: true,
                decrypted: true,
                applied: false,
                realPublishVerified: false,
                reasonCode: 'unlocked-with-local-handle',
                notice: '已使用本机不透明密钥句柄完成验证，口令未进入前端持久化。',
              },
            };
          }
          connected = false;
          decrypted = false;
          applied = false;
          return {
            ok: true,
            data: {
              project,
              operation: params.operation,
              mode: 'receive-only',
              connected: false,
              decrypted: false,
              applied: false,
              realPublishVerified: false,
              reasonCode: 'disconnected',
              notice: '已断开私库连接。',
            },
          };
        },
        syncAction: async params => {
          if (!decrypted && (params.operation === 'restore' || params.operation === 'retry-source')) {
            return { ok: false, code: 'decryption-required' };
          }
          if (params.operation === 'restore') {
            const run = await syncOnce({
              accountConnected: true,
              mode: 'receive-only',
              stateDir: syncStateDir,
              store: receiverStore,
              decryptKey: key,
              bindingStore,
              restoreStore,
            });
            lastValidSnapshotId = run.snapshotId;
            applied = true;
            postRestoreRecheckRequired = true;
            latestSources = run.sources.map(src => ({
              sourceKey: src.sourceKey,
              source: src.source,
              logicalId: src.logicalId,
              status:
                src.sourceKey === 'personal-memory:mem-interrupted'
                  ? 'interrupted'
                  : src.status === 'blocked-sync-overlap' || src.status === 'blocked-unsafe-destination'
                    ? 'failed'
                    : src.status,
              appliedCount: src.appliedCount,
              keptLocalCount: src.keptLocalCount,
              conflictCount: src.conflicts.length,
              baselineAdvanced: src.baselineAdvanced,
              retryable: src.sourceKey === 'personal-memory:mem-interrupted' || src.status === 'failed',
              ...(src.sourceKey === 'personal-memory:mem-interrupted' ? { errorCode: 'download-interrupted' } : {}),
              conflicts: src.conflicts.map(c => ({
                entryKey: `${c.sourceKey}:${c.relativePath}`,
                relativePath: c.relativePath,
                reason: c.reason,
                artifactLabel: 'conflict-copy',
                localPreserved: true as const,
                resolved: false,
              })),
            }));
            return {
              ok: true,
              data: {
                project,
                operation: params.operation,
                outcome: run.conflicts.length > 0 ? 'conflict' : 'applied',
                decrypted: true,
                applied: true,
                postRestoreRecheckRequired: true,
                agentConfiguredBySync: false,
                serenaAdmissionMigrated: false,
                reasonCode: run.conflicts.length > 0 ? 'restored-with-conflicts' : 'restored',
                notice: '恢复完成并保留本地差异；同步成功不代表 Agent 已配置，请重新执行环境检查。',
              },
            };
          }
          if (params.operation === 'resolve-conflict') {
            latestSources = latestSources.map(src => ({
              ...src,
              conflicts: src.conflicts.map(c =>
                c.entryKey === params.conflictKey ? { ...c, resolved: true } : c,
              ),
              conflictCount: src.conflicts.filter(c => c.entryKey !== params.conflictKey && !c.resolved).length,
            }));
            return {
              ok: true,
              data: {
                project,
                operation: params.operation,
                ...(params.sourceKey ? { sourceKey: params.sourceKey } : {}),
                outcome: 'applied',
                decrypted: true,
                applied: true,
                postRestoreRecheckRequired,
                agentConfiguredBySync: false,
                serenaAdmissionMigrated: false,
                reasonCode: 'conflict-resolved',
                notice: '已按选择保留本地版本并标记冲突已处理。',
              },
            };
          }
          return {
            ok: true,
            data: {
              project,
              operation: params.operation,
              ...(params.sourceKey ? { sourceKey: params.sourceKey } : {}),
              outcome: params.operation === 'pause' ? 'paused' : 'resumed',
              decrypted,
              applied,
              postRestoreRecheckRequired,
              agentConfiguredBySync: false,
              serenaAdmissionMigrated: false,
              reasonCode: 'ok',
              notice: '同步状态已更新。',
            },
          };
        },
      },
    });
    activeServices.push(service);

    const bridge = createSocketBridge(service.socketPath, join(home, 'workbench.key'));

    // 1. 首次连接私库：必须强制仅接收、未解密、零应用
    const conn = await dispatchAction(
      'sync.connect',
      { ...project, operation: 'connect-receive-only', repoKey: 'isolated-user/private-notes' },
      { bridge, expectedProject: project },
    );
    expect(conn.ok).toBe(true);
    expect(conn.ok && conn.data.mode).toBe('receive-only');
    expect(conn.ok && conn.data.decrypted).toBe(false);
    expect(conn.ok && conn.data.applied).toBe(false);

    // 2. 未解密直接尝试恢复：必须阻断，本地目录零新增写入
    const lockedRestore = await dispatchAction(
      'sync.action',
      { ...project, operation: 'restore' },
      { bridge, expectedProject: project },
    );
    expect(lockedRestore.ok).toBe(false);
    expect(!lockedRestore.ok && lockedRestore.code).toBe('decryption-required');
    expect(existsSync(join(vaultDir, 'welcome.md'))).toBe(false);

    // 3. 知识绑定先预览再确认：跳过预览直接确认必须被拒
    const skipPreview = await dispatchAction(
      'knowledge.confirm',
      {
        ...project,
        sourceKey: 'obsidian:vault-main',
        operation: 'bind-preview',
        previewFingerprint: hex64('forged-fp'),
        decision: 'approve',
      },
      { bridge, expectedProject: project },
    );
    expect(skipPreview.ok).toBe(false);

    // 先预览再确认绑定
    const prevBind = await dispatchAction(
      'knowledge.preview',
      { ...project, sourceKey: 'obsidian:vault-main', operation: 'bind-preview' },
      { bridge, expectedProject: project },
    );
    expect(prevBind.ok).toBe(true);
    const confirmBind = await dispatchAction(
      'knowledge.confirm',
      {
        ...project,
        sourceKey: 'obsidian:vault-main',
        operation: 'bind-preview',
        previewFingerprint: prevBind.ok ? prevBind.data.previewFingerprint : '',
        decision: 'approve',
      },
      { bridge, expectedProject: project },
    );
    expect(confirmBind.ok).toBe(true);

    // 4. 通过本机不透明句柄解锁（零明文口令）并恢复
    const unlock = await dispatchAction(
      'sync.connect',
      { ...project, operation: 'unlock-with-handle', keyHandleId: 'local-handle-01' },
      { bridge, expectedProject: project },
    );
    expect(unlock.ok).toBe(true);

    const restored = await dispatchAction(
      'sync.action',
      { ...project, operation: 'restore' },
      { bridge, expectedProject: project },
    );
    expect(restored.ok).toBe(true);
    expect(restored.ok && restored.data.postRestoreRecheckRequired).toBe(true);
    expect(restored.ok && restored.data.agentConfiguredBySync).toBe(false);
    expect(restored.ok && restored.data.serenaAdmissionMigrated).toBe(false);

    // 验证实际隔离磁盘结果：新笔记恢复、本地新增保留、双改保留本地不覆盖、远端零写入
    expect(readFileSync(join(vaultDir, 'welcome.md'), 'utf8')).toBe('# Restored Welcome');
    expect(readFileSync(join(vaultDir, 'local-only.md'), 'utf8')).toBe('keep-my-local-note');
    expect(readFileSync(join(vaultDir, 'shared.md'), 'utf8')).toBe('local-version-before-sync');
    expect(harness.getWriteCallCounts().total).toBe(0);

    // 5. 挂载完整桌面 UI：验证三页呈现、冲突处理与恢复后重做环境检查
    const doc = new MiniDocument();
    const root = doc.createElement('div');
    await mount(root, bridge, { initialProjects: [{ ...project, label: '新机恢复项目' }] });
    await waitForUi(() => root.dataset.state === 'connected', '新机恢复项目挂载并连接服务', root);

    root.querySelector('button[data-view="knowledge"]')!.click();
    await waitForUi(
      () => root.dataset.view === 'knowledge' && root.textContent.includes('obsidian:vault-main'),
      '切到知识来源页并加载受控同步状态',
      root,
    );
    expect(root.textContent).toContain('obsidian:vault-main');
    expect(root.textContent).toContain('magpie-unsplittable');

    root.querySelector('button[data-view="sync"]')!.click();
    await waitForUi(
      () => root.dataset.view === 'sync'
        && root.textContent.includes('obsidian:vault-main')
        && root.textContent.includes('personal-memory:mem-interrupted'),
      '切到同步页并加载来源状态与恢复提示',
      root,
    );
    expect(root.textContent).toContain('obsidian:vault-main');
    expect(root.textContent).toContain('personal-memory:mem-interrupted');
    expect(root.textContent).toContain('同步成功不代表 Agent 已配置');
    expect(root.textContent).toContain('重做环境检查');

    // 点击按来源冲突处理按钮
    const resolveBtn = root.querySelector('button[data-sync-op="resolve-conflict"]');
    expect(resolveBtn).not.toBeNull();
    resolveBtn!.click();
    await waitForUi(
      () => root.textContent.includes('已处理'),
      '点击冲突处理后完成同步动作与状态刷新',
      root,
    );
    expect(root.textContent).toContain('已处理');

    // 点击重做环境检查，触发真实 project.check
    const recheckBtn = root.querySelector('button[data-action="sync-recheck-env"]');
    expect(recheckBtn).not.toBeNull();
    recheckBtn!.click();
    await waitForUi(
      () => projectRechecked,
      '点击重做环境检查并完成 project.check 调用',
      root,
    );
    expect(projectRechecked).toBe(true);
  });

  it('设备切换页按远端独占证明展示权限、明确提示转移中与旧设备丢失、支持停发且绝不迁移 Serena 或本机授权', async () => {
    const doc = new MiniDocument();

    // 1. 转移中 + 旧设备丢失 + 未经远端证明（即便尝试给假 clientToggle 也不得视为有效发布权）
    const ownerView = {
      doc,
      project: { projectId: 'proj-dev', rootBindingId: 'root-dev' },
      devices: {
        ownerState: 'transferring' as const,
        remoteProofVerified: false,
        clientToggleIgnored: true as const,
        currentOwnerDeviceId: 'lost-old-mac',
        currentOwnerEpoch: 2,
        thisDeviceId: 'new-mac',
        thisDeviceRole: 'receiver-only' as const,
        lostOldDeviceDetected: true,
        transferInProgress: true,
        activeWriterCount: 1,
        realPublishVerified: false as const,
        serenaAdmissionMigrated: false as const,
        localAuthMigrated: false as const,
      },
      preview: {
        operation: 'preview-transfer',
        previewFingerprint: hex64('transfer-preview'),
        localDiffCount: 3,
        willAutoPublishLocalDiffs: false as const,
        serenaAdmissionMigrated: false as const,
        localAuthMigrated: false as const,
        notice: '切换发布端前须先撤销旧设备远端写权，不自动发布旧私有差异。',
      },
      busy: false,
      disabled: false,
      handlers: {
        onDeviceAction: () => {},
      },
    };

    const panel = renderDevices(ownerView);
    const text = panel.textContent;
    expect(text).toContain('发布权转移中');
    expect(text).toContain('旧设备丢失');
    expect(text).toContain('远端独占证明');
    expect(text).toContain('不迁移 Serena 登记');
    expect(text).toContain('真实发布未验证');
    expect(text).toContain('3');
    expect(panel.querySelector('button[data-device-op="suspend-publishing"]')).not.toBeNull();
    expect(panel.querySelector('button[data-device-op="revoke-lost-device"]')).not.toBeNull();

    // 2. renderKnowledge 与 renderSync 独立可渲染、零 innerHTML
    const kPanel = renderKnowledge({
      doc,
      connected: false,
      sources: [
        {
          sourceKey: 'obsidian:vault-a',
          source: 'obsidian',
          logicalId: 'vault-a',
          status: 'ready',
          bindingStatus: 'ambiguous',
          bindingLabel: null,
          entryCount: 4,
        },
      ],
      preview: null,
      busy: false,
      disabled: false,
      handlers: { onPreview: () => {}, onConfirm: () => {} },
    });
    expect(kPanel.textContent).toContain('obsidian:vault-a');
    expect(kPanel.textContent).toContain('同名');

    const sPanel = renderSync({
      doc,
      connected: true,
      repo: {
        repoKey: 'isolated-user/private-notes',
        visibility: 'private',
        mode: 'receive-only',
        initialized: true,
        remoteHeadOid: 'a'.repeat(40),
        lastValidSnapshotId: 'snap-valid-1',
      },
      keyHandle: { present: false, handleId: null, unlocked: false, storage: 'local-handle-only' },
      sync: {
        status: 'staged-locked',
        decrypted: false,
        applied: false,
        paused: false,
        postRestoreRecheckRequired: false,
        agentConfiguredBySync: false,
        serenaAdmissionMigrated: false,
        lastValidSnapshotId: 'snap-valid-1',
        interruptedSourceKeys: [],
        sources: [],
      },
      busy: false,
      disabled: false,
      handlers: { onConnect: () => {}, onSyncAction: () => {}, onRecheckEnv: () => {} },
    });
    expect(sPanel.textContent).toContain('仅接收');
    expect(sPanel.textContent).toContain('未解密');
    const restoreBtn = sPanel.querySelector('button[data-sync-op="restore"]');
    expect(restoreBtn?.disabled).toBe(true);

    // 3. 通过真实 Unix socket 验证 devices.action 预览→确认交接、远端撤销与停发
    const sandbox = createSandbox();
    const home = createPrivateDir(sandbox, 'svc-dev-home');
    const proj = { projectId: 'proj-dev', rootBindingId: 'root-dev' };
    let transferFp = '';
    const svc = await serveWorkbench(home, {}, {
      desktop: {
        devicesAction: async params => {
          if (params.operation === 'preview-transfer') {
            transferFp = hex64('dev-transfer-v1');
            return {
              ok: true,
              data: {
                project: proj,
                operation: 'preview-transfer',
                ownerState: 'transferring',
                remoteProofVerified: false,
                realPublishVerified: false,
                transferInProgress: true,
                lostOldDeviceHandled: false,
                previewFingerprint: transferFp,
                localDiffCount: 2,
                willAutoPublishLocalDiffs: false,
                serenaAdmissionMigrated: false,
                localAuthMigrated: false,
                outcome: 'previewed',
                reasonCode: 'transfer-preview-ready',
                notice: '请核对本地 2 项私有差异，不自动上传。',
              },
            };
          }
          if (params.operation === 'confirm-transfer') {
            if (!transferFp || params.previewFingerprint !== transferFp) {
              return { ok: false, code: 'preview-required' };
            }
            return {
              ok: true,
              data: {
                project: proj,
                operation: 'confirm-transfer',
                ownerState: 'active',
                remoteProofVerified: true,
                realPublishVerified: false,
                transferInProgress: false,
                lostOldDeviceHandled: true,
                previewFingerprint: transferFp,
                localDiffCount: 2,
                willAutoPublishLocalDiffs: false,
                serenaAdmissionMigrated: false,
                localAuthMigrated: false,
                outcome: 'applied',
                reasonCode: 'isolated-transfer-verified',
                notice: '隔离替身交接完成，未迁移 Serena 与本机授权。',
              },
            };
          }
          return {
            ok: true,
            data: {
              project: proj,
              operation: params.operation,
              ownerState: params.operation === 'suspend-publishing' ? 'suspended' : 'transferring',
              remoteProofVerified: false,
              realPublishVerified: false,
              transferInProgress: params.operation === 'revoke-lost-device',
              lostOldDeviceHandled: params.operation === 'revoke-lost-device',
              localDiffCount: 0,
              willAutoPublishLocalDiffs: false,
              serenaAdmissionMigrated: false,
              localAuthMigrated: false,
              outcome: 'applied',
              reasonCode: 'ok',
              notice: '设备权限状态已更新。',
            },
          };
        },
      },
    });
    activeServices.push(svc);
    const devBridge = createSocketBridge(svc.socketPath, join(home, 'workbench.key'));

    const unpreviewedConfirm = await dispatchAction(
      'devices.action',
      { ...proj, operation: 'confirm-transfer', targetDeviceId: 'new-mac', previewFingerprint: hex64('wrong'), decision: 'approve' },
      { bridge: devBridge, expectedProject: proj },
    );
    expect(unpreviewedConfirm.ok).toBe(false);

    const previewRes = await dispatchAction(
      'devices.action',
      { ...proj, operation: 'preview-transfer', targetDeviceId: 'new-mac' },
      { bridge: devBridge, expectedProject: proj },
    );
    expect(previewRes.ok).toBe(true);
    expect(previewRes.ok && previewRes.data.willAutoPublishLocalDiffs).toBe(false);
    expect(previewRes.ok && previewRes.data.realPublishVerified).toBe(false);

    const confirmRes = await dispatchAction(
      'devices.action',
      {
        ...proj,
        operation: 'confirm-transfer',
        targetDeviceId: 'new-mac',
        previewFingerprint: previewRes.ok ? previewRes.data.previewFingerprint : '',
        decision: 'approve',
      },
      { bridge: devBridge, expectedProject: proj },
    );
    expect(confirmRes.ok).toBe(true);
    expect(confirmRes.ok && confirmRes.data.serenaAdmissionMigrated).toBe(false);
    expect(confirmRes.ok && confirmRes.data.localAuthMigrated).toBe(false);

    const suspendRes = await dispatchAction(
      'devices.action',
      { ...proj, operation: 'suspend-publishing' },
      { bridge: devBridge, expectedProject: proj },
    );
    expect(suspendRes.ok).toBe(true);
    expect(suspendRes.ok && suspendRes.data.ownerState).toBe('suspended');
  });

  it('任何密码绝不进入 localStorage、sessionStorage、IndexedDB、cookie、URL、错误详情或诊断，且静态边界保持纯净', async () => {
    const sandbox = createSandbox();
    const home = createPrivateDir(sandbox, 'svc-home');
    const project = { projectId: 'proj-sec', rootBindingId: 'root-sec' };

    // 安装前端持久化哨兵
    let localStorageWrites = 0;
    let sessionStorageWrites = 0;
    let indexedDbOpens = 0;
    const localMap = new Map<string, string>();
    const sessionMap = new Map<string, string>();

    const origLocalDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const origSessionDesc = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    const origIdbDesc = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    const origLocDesc = Object.getOwnPropertyDescriptor(globalThis, 'location');

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        setItem(k: string, v: string) {
          localStorageWrites += 1;
          localMap.set(k, v);
        },
        getItem: (k: string) => localMap.get(k) ?? null,
      },
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      writable: true,
      value: {
        setItem(k: string, v: string) {
          sessionStorageWrites += 1;
          sessionMap.set(k, v);
        },
        getItem: (k: string) => sessionMap.get(k) ?? null,
      },
    });
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: {
        open() {
          indexedDbOpens += 1;
          throw new Error('indexedDB must not be accessed');
        },
      },
    });
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      writable: true,
      value: { href: 'wails://baton.local/' },
    });

    try {
      const service = await serveWorkbench(home, {}, {});
      activeServices.push(service);
      const bridge = createSocketBridge(service.socketPath, join(home, 'workbench.key'));

      const secretPayloads: Array<{ action: string; params: Record<string, unknown> }> = [
        {
          action: 'sync.connect',
          params: {
            ...project,
            operation: 'unlock-with-handle',
            keyHandleId: 'local-handle-01',
            password: PASSWORD_CANARY,
          },
        },
        {
          action: 'sync.connect',
          params: {
            ...project,
            operation: 'unlock-with-handle',
            passphrase: PASSWORD_CANARY,
          },
        },
        {
          action: 'sync.connect',
          params: {
            ...project,
            operation: 'connect-receive-only',
            repoKey: `https://user:${PASSWORD_CANARY}@github.com/org/private.git`,
          },
        },
        {
          action: 'devices.action',
          params: {
            ...project,
            operation: 'preview-transfer',
            targetDeviceId: 'new-mac',
            token: PASSWORD_CANARY,
          },
        },
      ];

      for (const item of secretPayloads) {
        const res = await dispatchAction(item.action, item.params, {
          bridge,
          expectedProject: project,
        });
        expect(res.ok).toBe(false);
        expect(JSON.stringify(res)).not.toContain(PASSWORD_CANARY);
      }

      const doc = new MiniDocument();
      const root = doc.createElement('div');
      await mount(root, bridge, { initialProjects: [{ ...project, label: '安全项目' }] });
      await waitForUi(() => root.dataset.state === 'connected', '安全边界测试挂载并连接服务', root);

      // 持久化、cookie、URL、DOM 与错误详情全部零密码泄露
      expect(localStorageWrites).toBe(0);
      expect(sessionStorageWrites).toBe(0);
      expect(indexedDbOpens).toBe(0);
      expect(doc.cookieWriteCount).toBe(0);
      expect(doc.cookie).toBe('');
      expect(String((globalThis as { location?: { href?: string } }).location?.href ?? '')).not.toContain(PASSWORD_CANARY);
      expect(root.textContent).not.toContain(PASSWORD_CANARY);
    } finally {
      if (origLocalDesc) Object.defineProperty(globalThis, 'localStorage', origLocalDesc);
      else delete (globalThis as Record<string, unknown>).localStorage;
      if (origSessionDesc) Object.defineProperty(globalThis, 'sessionStorage', origSessionDesc);
      else delete (globalThis as Record<string, unknown>).sessionStorage;
      if (origIdbDesc) Object.defineProperty(globalThis, 'indexedDB', origIdbDesc);
      else delete (globalThis as Record<string, unknown>).indexedDB;
      if (origLocDesc) Object.defineProperty(globalThis, 'location', origLocDesc);
      else delete (globalThis as Record<string, unknown>).location;
    }

    // 静态安全红线：三页与 app/commands 零 innerHTML、零前端持久化 API、零外部网络/字体、零 Task 17 模块
    const uiFiles = [
      'desktop/ui/knowledge.js',
      'desktop/ui/sync.js',
      'desktop/ui/devices.js',
      'desktop/ui/app.js',
      'desktop/ui/commands.js',
    ];
    for (const rel of uiFiles) {
      const code = readFileSync(join(ROOT, rel), 'utf8');
      expect(code, `${rel} 不得使用 innerHTML`).not.toMatch(/\.innerHTML\b|outerHTML\b|insertAdjacentHTML\b/);
      expect(code, `${rel} 不得访问前端持久化存储`).not.toMatch(/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|document\.cookie/);
      expect(code, `${rel} 不得引入 Task 17 流程模块`).not.toMatch(/flows\/(gates|progress|actions)/);
      expect(code, `${rel} 不得包含外部字体或远程脚本 URL`).not.toMatch(/https?:\/\/fonts\.|https?:\/\/cdn\./i);
    }

    // service.ts 严守四文件编译锁，不得直接运行时导入 knowledge/sync/flows 子目录
    const serviceSrc = readFileSync(join(ROOT, 'src/workbench/service.ts'), 'utf8');
    expect(serviceSrc).not.toMatch(/from\s+['"]\.\/(knowledge|sync|flows)\//);
  });

  it('真实离线 Go Bridge 测试通过：验证内嵌资产清单、版本锁动作白名单与零密码投影', () => {
    const result = spawnSync(
      GO_BINARY,
      ['-C', join(ROOT, 'desktop'), 'test', '-count=1', '-v', '-run', 'TestWindowBoundary|TestPrivateSetupBridgeScope', './...'],
      {
        encoding: 'utf8',
        timeout: 120_000,
        env: {
          HOME: homedir(),
          PATH: `/usr/local/bin:/usr/bin:/bin`,
          GOTOOLCHAIN: 'local',
          GOWORK: 'off',
          GOPROXY: 'off',
          GOFLAGS: '-mod=readonly',
          MACOSX_DEPLOYMENT_TARGET: '13.5',
          CGO_CFLAGS: '-mmacosx-version-min=13.5',
          CGO_LDFLAGS: '-mmacosx-version-min=13.5',
        },
      },
    );
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain('--- PASS: TestWindowBoundary');
    expect(result.stdout).toContain('--- PASS: TestPrivateSetupBridgeScope');
    expect(result.stdout).not.toMatch(/--- (FAIL|SKIP):/);
  }, 150_000);
});

describe('F5 终审修复：未连接私库时桌面文案不夸大内置工作流能力', () => {
  it('RED：未连接私库时 sync 与 knowledge 页不含「正常使用内置工作流」，且明确说明内置流程入口尚未接入', () => {
    const doc = new MiniDocument();

    const syncContainer = doc.createElement('div');
    const syncPanel = renderSync({ doc, connected: false }, syncContainer);
    const syncText = syncPanel.textContent;
    expect(syncText).not.toContain('正常使用内置工作流');
    expect(syncText).toContain('内置流程入口尚未接入');
    expect(syncText).toContain('无需配置私人同步');

    const knowledgeContainer = doc.createElement('div');
    const knowledgePanel = renderKnowledge({ doc, connected: false, sources: [] }, knowledgeContainer);
    const knowledgeText = knowledgePanel.textContent;
    expect(knowledgeText).not.toContain('正常使用内置工作流');
    expect(knowledgeText).not.toContain('不影响内置流程浏览');
    expect(knowledgeText).toContain('内置流程说明浏览');

    // 兼容：连接后的文案保持不变
    const syncConnected = renderSync({ doc, connected: true }, syncContainer).textContent;
    expect(syncConnected).toContain('首次连接固定为仅接收模式');
    const knowledgeConnected = renderKnowledge({ doc, connected: true, sources: [] }, knowledgeContainer).textContent;
    expect(knowledgeConnected).toContain('已连接隔离私库');
  });
});
