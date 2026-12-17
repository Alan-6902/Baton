import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createTestTempSandbox } from '../helpers/temp-sandbox.js';
import { mount } from '../../desktop/ui/app.js';
import { dispatchAction } from '../../desktop/ui/commands.js';
import { readBoard, type BoardRow } from '../../src/workbench/board/view.js';
import type { BoardSource } from '../../src/workbench/board/discovery.js';
import { CONFIG_VERSION, type LocalSource } from '../../src/workbench/config/discover.js';
import { previewConfig, type ConfigDiff, type Selection } from '../../src/workbench/config/import.js';
import { approveTeam, saveTeam } from '../../src/workbench/config/team.js';
import type { Approval, ProjectRef, Ref, StatusFrame } from '../../src/workbench/contracts.js';
import type { SessionHost } from '../../src/workbench/execution/claude.js';
import { IPC_VERSION } from '../../src/workbench/ipc.js';
import { readInventory, type InventorySource, type ResourceRef } from '../../src/workbench/resources/magpie.js';
import { applyResource, requestApproval, type LibraryOwner } from '../../src/workbench/resources/ownership.js';
import type { Observation, Team } from '../../src/workbench/schedule/types.js';
import { serveWorkbench, type ServiceHandle } from '../../src/workbench/service.js';
import { approveGraph, prepareGraph, type GraphTools } from '../../src/workbench/tools/graphify.js';
import { planInstall, type ToolId } from '../../src/workbench/tools/install.js';
import { probeProject, type ProjectAccess, type ProjectReadiness } from '../../src/workbench/tools/project.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LOCK = JSON.parse(await fs.readFile(join(ROOT, 'desktop', 'runtime.lock.json'), 'utf8'));
const GO_BINARY = execFileSync('/bin/sh', ['-c', 'command -v go'], { encoding: 'utf8' }).trim();
const SECRET_CANARY = 'SECRET_PROMPT_CANARY_18_DO_NOT_LEAK';
const temp = createTestTempSandbox();

afterAll(() => temp.cleanupRoot());

async function scratchDir(_prefix: string): Promise<string> {
  return temp.makeDir('s');
}

// ---------------------------------------------------------------------------
// 无 GUI 轻 DOM 交互环境（支持事件、焦点、属性选择器、键盘交互与表单状态）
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

class LightClassList {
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

class LightNode {
  readonly tagName: string;
  readonly namespaceURI: string | null;
  readonly ownerDocument: LightDocument;
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly classList = new LightClassList();
  readonly style: Record<string, string> = {};
  readonly children: LightNode[] = [];
  readonly #listeners = new Map<string, Array<(event: LightEvent) => void>>();
  parentNode: LightNode | null = null;
  #text = '';
  disabled = false;
  checked = false;
  value = '';
  tabIndex = 0;

  constructor(doc: LightDocument, tagName: string, namespaceURI: string | null = null) {
    this.ownerDocument = doc;
    this.tagName = namespaceURI ? tagName : tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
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
    for (const child of this.children) child.parentNode = null;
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

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === 'disabled') this.disabled = false;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      delete this.dataset[camel];
    }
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

  append(...nodes: Array<LightNode | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        const span = this.ownerDocument.createElement('span');
        span.textContent = node;
        this.appendChild(span);
      } else {
        this.appendChild(node);
      }
    }
  }

  replaceChildren(...nodes: LightNode[]): void {
    const active = this.ownerDocument.activeElement;
    if (active && isContainedIn(this, active) && active !== this) {
      this.ownerDocument.activeElement = null;
    }
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
    this.#text = '';
    for (const n of nodes) this.appendChild(n);
  }

  addEventListener(type: string, fn: (event: LightEvent) => void): void {
    const list = this.#listeners.get(type) ?? [];
    list.push(fn);
    this.#listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (event: LightEvent) => void): void {
    const list = this.#listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatchEvent(event: LightEvent): boolean {
    event.target = this;
    let cur: LightNode | null = this;
    while (cur) {
      event.currentTarget = cur;
      const list = cur.#listeners.get(event.type);
      if (list) {
        for (const fn of [...list]) fn(event);
      }
      if (!event.bubbles) break;
      cur = cur.parentNode;
    }
    return !event.defaultPrevented;
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  click(): void {
    if (this.disabled) return;
    if (this.tagName === 'INPUT' && this.getAttribute('type') === 'checkbox') {
      this.checked = !this.checked;
      this.dispatchEvent(new LightEvent('change', { bubbles: true }));
    }
    this.dispatchEvent(new LightEvent('click', { bubbles: true }));
  }

  matches(selector: string): boolean {
    return selector.split(',').some(part => matchesDescendant(this, part.trim()));
  }

  closest(selector: string): LightNode | null {
    let cur: LightNode | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector: string): LightNode[] {
    const out: LightNode[] = [];
    const walk = (node: LightNode) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): LightNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  collectAllTextAndAttributes(): string {
    const parts: string[] = [this.#text];
    for (const [k, v] of this.attributes.entries()) parts.push(`${k}=${v}`);
    for (const [k, v] of Object.entries(this.dataset)) parts.push(`data-${k}=${v}`);
    for (const child of this.children) parts.push(child.collectAllTextAndAttributes());
    return parts.join('\n');
  }
}

function isContainedIn(ancestor: LightNode, target: LightNode | null): boolean {
  let cur: LightNode | null = target;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parentNode;
  }
  return false;
}

function matchesDescendant(node: LightNode, sel: string): boolean {
  const parts = sel.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  if (!matchesSimple(node, parts[parts.length - 1])) return false;
  let cur = node.parentNode;
  for (let i = parts.length - 2; i >= 0; i--) {
    while (cur && !matchesSimple(cur, parts[i])) cur = cur.parentNode;
    if (!cur) return false;
    cur = cur.parentNode;
  }
  return true;
}

function matchesSimple(node: LightNode, sel: string): boolean {
  if (!sel) return false;
  let rest = sel;
  const tagMatch = /^[A-Za-z][A-Za-z0-9-]*/.exec(rest);
  if (tagMatch) {
    const want = tagMatch[0];
    if (node.tagName.toLowerCase() !== want.toLowerCase()) return false;
    rest = rest.slice(want.length);
  }
  while (rest.length > 0) {
    if (rest[0] === '#') {
      const m = /^#([A-Za-z0-9_-]+)/.exec(rest);
      if (!m || node.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '.') {
      const m = /^\.([A-Za-z0-9_-]+)/.exec(rest);
      if (!m || !node.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const m = /^\[([A-Za-z0-9_-]+)(?:="([^"]*)")?\]/.exec(rest);
      if (!m) return false;
      const actual = node.getAttribute(m[1]);
      if (m[2] === undefined) {
        if (actual === null) return false;
      } else if (actual !== m[2]) {
        return false;
      }
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

class LightDocument {
  activeElement: LightNode | null = null;
  createElement(tag: string): LightNode {
    return new LightNode(this, tag);
  }
  createElementNS(ns: string, tag: string): LightNode {
    return new LightNode(this, tag, ns);
  }
}

function createDomRoot() {
  const doc = new LightDocument();
  const root = doc.createElement('div');
  root.id = 'app';
  root.setAttribute('data-state', 'connecting');
  return { doc, root };
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise<void>(resolve => setImmediate(resolve));
  }
}

// ---------------------------------------------------------------------------
// 真实隔离后端：将 Task 13–16 与 serveWorkbench 装配成受控桌面服务
// ---------------------------------------------------------------------------
interface IsolatedStackOptions {
  magpieConnected?: boolean;
  delayAction?: (action: string, params: Record<string, unknown>) => Promise<void> | void;
  failAction?: (action: string, params: Record<string, unknown>) => string | undefined;
  missingSessionAttemptId?: string;
  manualFocusAttemptId?: string;
  graphRunExitCode?: number;
  extraSameIdBinding?: boolean;
}

async function createIsolatedStack(opts: IsolatedStackOptions = {}) {
  const base = await scratchDir('bt-dsk-');
  const home = join(base, 'home');
  const prefAlpha = join(base, 'pref-alpha');
  const prefBeta = join(base, 'pref-beta');
  const repoAlpha = join(base, 'repo-alpha');
  const repoBeta = join(base, 'repo-beta');
  const repoAlphaAlt = join(base, 'repo-alpha-alt');
  for (const dir of [home, prefAlpha, prefBeta, join(repoAlpha, '.git'), join(repoBeta, '.git'), join(repoAlphaAlt, '.git')]) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  }
  const realAlpha = await fs.realpath(repoAlpha);
  const realBeta = await fs.realpath(repoBeta);
  const realAlphaAlt = await fs.realpath(repoAlphaAlt);
  const bindAlpha = `root-${createHash('sha256').update(realAlpha).digest('hex')}`;
  const bindBeta = `root-${createHash('sha256').update(realBeta).digest('hex')}`;
  const bindAlphaAlt = `root-${createHash('sha256').update(realAlphaAlt).digest('hex')}`;
  const projAlpha: ProjectRef = { projectId: 'proj-alpha', rootBindingId: bindAlpha };
  const projBeta: ProjectRef = { projectId: 'proj-beta', rootBindingId: bindBeta };
  const projAlphaAlt: ProjectRef = { projectId: 'proj-alpha', rootBindingId: bindAlphaAlt };

  const projectKey = (pid: string, rid: string) => `${pid}::${rid}`;
  const projects = new Map<string, { ref: ProjectRef; root: string; preferences: string; name: string }>([
    [projectKey(projAlpha.projectId, projAlpha.rootBindingId), { ref: projAlpha, root: realAlpha, preferences: prefAlpha, name: '隔离样例项目 Alpha' }],
    [projectKey(projBeta.projectId, projBeta.rootBindingId), { ref: projBeta, root: realBeta, preferences: prefBeta, name: '隔离样例项目 Beta' }],
  ]);
  if (opts.extraSameIdBinding) {
    const prefAlphaAlt = join(base, 'pref-alpha-alt');
    await fs.mkdir(prefAlphaAlt, { recursive: true, mode: 0o700 });
    projects.set(projectKey(projAlphaAlt.projectId, projAlphaAlt.rootBindingId), {
      ref: projAlphaAlt, root: realAlphaAlt, preferences: prefAlphaAlt, name: '隔离样例项目 Alpha 另一绑定',
    });
  }

  // Task 13 真实 Magpie 受控所有者替身
  let magpieConnected = opts.magpieConnected ?? true;
  let magpieRevision = 1;
  const mcpGithub: ResourceRef = { kind: 'mcp', id: 'github', agent: 'claude', route: 'direct', localOnly: false, perCallApproval: true };
  const skillReview: ResourceRef = { kind: 'skill', id: 'code-review', agent: 'codex', route: 'shared', localOnly: false, perCallApproval: false };
  const mountedState = new Map<string, { ref: ResourceRef; enabled: boolean; mounted: boolean; verified: boolean }>([
    ['mcp:github:claude', { ref: mcpGithub, enabled: true, mounted: false, verified: false }],
    ['skill:code-review:codex', { ref: skillReview, enabled: true, mounted: true, verified: true }],
  ]);

  const magpieOwner: LibraryOwner = {
    async discover() {
      if (!magpieConnected) throw new Error('disconnected');
      return {
        revision: magpieRevision,
        resources: [...mountedState.values()].map(item => ({
          ref: item.ref, enabled: item.enabled, mounted: item.mounted,
        })),
      };
    },
    async verify(ref) {
      const entry = mountedState.get(`${ref.kind}:${ref.id}:${ref.agent}`);
      return entry?.verified ?? false;
    },
    async confirm() {
      return true;
    },
    async distribute(preview) {
      const key = `${preview.ref.kind}:${preview.ref.id}:${preview.ref.agent}`;
      const entry = mountedState.get(key);
      if (!entry) throw new Error('missing');
      entry.mounted = true;
      entry.verified = true;
      magpieRevision += 1;
    },
    async restore(preview) {
      const key = `${preview.ref.kind}:${preview.ref.id}:${preview.ref.agent}`;
      const entry = mountedState.get(key);
      if (!entry) throw new Error('missing');
      entry.mounted = false;
      entry.verified = false;
      magpieRevision += 1;
    },
  };

  // Task 16 真实受控图谱替身（在隔离项目目录下写 graphify-out/graph.json）
  const graphTools: GraphTools = {
    async query(root) {
      const stat = await fs.stat(join(root, 'graphify-out', 'graph.json')).catch(() => undefined);
      return { root, matched: Boolean(stat) };
    },
    async confirm() {
      return true;
    },
    async run(root, args) {
      if (opts.graphRunExitCode !== undefined && opts.graphRunExitCode !== 0) {
        return { root, exit: opts.graphRunExitCode };
      }
      if (args[0] === 'extract' || args[0] === 'update') {
        await fs.mkdir(join(root, 'graphify-out'), { recursive: true });
        await fs.writeFile(join(root, 'graphify-out', 'graph.json'), JSON.stringify({ nodes: [], links: [] }));
        return { root, exit: 0 };
      }
      return { root, exit: 1 };
    },
  };

  const readinessCache = new Map<string, ProjectReadiness>();
  const pendingGraphApprovals = new Map<string, { project: ProjectRef; approval: Approval; projectId: string }>();

  // Task 15 真实配置预览与保存（支持 package 导入与 local 整理双入口）
  const hostClaude: SessionHost = {
    executable: '/isolated-bin/claude',
    version: '2.1.346',
    capabilitiesFor: (id, ver) => (id === 'claude' && ver === '2.1.346'
      ? { discover: true, launch: true, exactResume: true, statusChannel: true, waitingUser: true, focusOrigin: true, rootSafe: true, gracefulStop: true }
      : undefined),
    lookup: () => undefined,
  };
  const hostCodex: SessionHost = {
    executable: '/isolated-bin/codex',
    version: '0.174.0',
    capabilitiesFor: (id, ver) => (id === 'codex' && ver === '0.174.0'
      ? { discover: true, launch: true, exactResume: true, statusChannel: true, waitingUser: true, focusOrigin: true, rootSafe: false, gracefulStop: true }
      : undefined),
    lookup: () => undefined,
  };
  const teamTemplates: Record<string, { team: Team; resources: ResourceRef[]; modelGroups: string[] }> = {
    'tpl-review-duo': {
      team: {
        id: 'tpl-review-duo',
        version: '1.0.0',
        rulesVersion: '1.0.0',
        roles: [
          { roleId: 'lead', cli: 'claude', modelGroup: 'group-default', count: 1, permissions: ['read', 'coordinate'], rootSafe: true },
          { roleId: 'reviewer', cli: 'codex', modelGroup: 'group-review', count: 2, permissions: ['read'] },
        ],
        parallelRoles: [['lead', 'reviewer']],
      },
      resources: [skillReview],
      modelGroups: ['group-default', 'group-review'],
    },
    'tpl-missing-model': {
      team: {
        id: 'tpl-missing-model',
        version: '1.0.0',
        roles: [
          { roleId: 'lead', cli: 'claude', modelGroup: 'group-unconfigured', count: 1, permissions: ['read', 'coordinate'], rootSafe: true },
        ],
      },
      resources: [],
      modelGroups: ['group-default', 'group-review'],
    },
  };

  const savedTeams = new Map<string, Team>();
  const pendingTeamPreviews = new Map<string, { diff: ConfigDiff; projectId: string; fingerprint: string; sourceKind: 'package' | 'local'; templateId: string }>();

  function makeSelection(proj: { ref: ProjectRef; preferences: string }, modelGroups: string[]): Selection {
    return {
      project: proj.ref,
      agents: ['claude', 'codex'],
      policies: [
        { roleId: 'lead', cli: 'claude', maxCount: 1, permissions: ['read', 'coordinate'], requiresRootSafe: true },
        { roleId: 'reviewer', cli: 'codex', maxCount: 2, permissions: ['read'] },
      ],
      hosts: { claude: hostClaude, codex: hostCodex },
      modelGroups,
      inventory: magpieConnected ? magpieOwner : undefined,
      preferences: proj.preferences,
      confirm: async () => true,
    };
  }

  // Task 14 真实看板数据源与隔离独立评审运行态
  const now = Date.now();
  const fixedHeadTime = now - 10_000;
  const baseRuns = new Map<string, {
    runId: string; projectId: string; rootBindingId: string; teamId: string; teamVersion: string;
    backend: 'local' | 'orca'; isolated: true; tasks: Array<{ taskId: string; roleId: string; phase: string; state: StatusFrame['state']; attemptId: string }>;
  }>();
  const activeJumpRefs = new Set<string>(['jump-wait-alpha']);
  const missingAttemptId = opts.missingSessionAttemptId ?? 'att-gone-alpha';

  const observationsByProject = new Map<string, Observation[]>([
    ['proj-alpha', [
      {
        ref: { projectId: 'proj-alpha', runId: 'run-alpha-1', taskId: 'review-spec', attemptId: 'att-wait-alpha' },
        source: 'local', roleId: 'reviewer', phase: 'review', ownerEpoch: 1,
        instance: { instanceId: 'inst-alpha-1', processEpoch: 10 },
        state: 'waiting-user', seq: 2, observedAt: now, evidence: 'verified', jumpRef: 'jump-wait-alpha',
      },
      {
        ref: { projectId: 'proj-alpha', runId: 'run-alpha-1', taskId: 'review-quality', attemptId: missingAttemptId },
        source: 'local', roleId: 'reviewer', phase: 'review', ownerEpoch: 1,
        instance: { instanceId: 'inst-alpha-2', processEpoch: 11 },
        state: 'waiting-user', seq: 2, observedAt: now, evidence: 'verified', jumpRef: 'jump-gone-alpha',
      },
      {
        ref: { projectId: 'proj-alpha', runId: 'run-alpha-1', taskId: 'summary', attemptId: 'att-up-alpha' },
        source: 'local', roleId: 'lead', phase: 'summary', ownerEpoch: 1,
        instance: { instanceId: 'inst-alpha-3', processEpoch: 12 },
        state: 'waiting-upstream', seq: 1, observedAt: now, evidence: 'verified',
      },
      {
        ref: { projectId: 'proj-alpha', runId: 'run-alpha-1', taskId: 'check-ext', attemptId: 'att-present-alpha' },
        source: 'verified-external', roleId: 'dev', phase: 'dev', ownerEpoch: 1,
        instance: { instanceId: 'inst-alpha-4', processEpoch: 13 },
        state: 'present', seq: 1, observedAt: now, evidence: 'verified',
      },
    ]],
    ['proj-beta', [
      {
        ref: { projectId: 'proj-beta', runId: 'run-beta-1', taskId: 'review-beta', attemptId: 'att-run-beta' },
        source: 'orca', roleId: 'reviewer', phase: 'review', ownerEpoch: 2,
        instance: { instanceId: 'inst-beta-1', processEpoch: 20 },
        state: 'running', seq: 3, observedAt: now, evidence: 'verified', jumpRef: 'jump-beta-1',
      },
    ]],
  ]);
  activeJumpRefs.add('jump-beta-1');

  baseRuns.set(projectKey(projAlpha.projectId, projAlpha.rootBindingId), {
    runId: 'run-alpha-1', projectId: 'proj-alpha', rootBindingId: bindAlpha,
    teamId: 'tpl-review-duo', teamVersion: '0.9.0', backend: 'local', isolated: true,
    tasks: [
      { taskId: 'review-spec', roleId: 'reviewer', phase: 'review', state: 'waiting-user', attemptId: 'att-wait-alpha' },
      { taskId: 'review-quality', roleId: 'reviewer', phase: 'review', state: 'waiting-user', attemptId: missingAttemptId },
    ],
  });

  async function projectBoardRows(projectId?: string): Promise<BoardRow[]> {
    const sources: BoardSource[] = [];
    for (const [pid, list] of observationsByProject.entries()) {
      if (projectId && pid !== projectId) continue;
      for (const obs of list) {
        sources.push({
          binding: {
            ref: obs.ref, source: obs.source, roleId: obs.roleId, phase: obs.phase,
            ownerEpoch: obs.ownerEpoch, instance: obs.instance!, jumpRef: obs.jumpRef,
          },
          capabilities: { discover: true, statusChannel: true, waitingUser: true, focusOrigin: Boolean(obs.jumpRef) },
          observe: async () => obs,
        });
      }
    }
    return readBoard(sources);
  }

  let reviewStarts = 0;
  let focusCalls: Array<Record<string, unknown>> = [];

  function resolveAuthorizedProject(projectId: string, rootBindingId: string) {
    return projects.get(projectKey(projectId, rootBindingId));
  }

  let checkCounter = 0;

  const service: ServiceHandle = await serveWorkbench(home, {}, {
    readBoard: () => projectBoardRows(),
    desktop: {
      async workbenchState(params) {
        await opts.delayAction?.('workbench.state', params);
        const failCode = opts.failAction?.('workbench.state', params);
        if (failCode) return { ok: false, code: failCode as never };
        const proj = resolveAuthorizedProject(params.projectId, params.rootBindingId);
        if (!proj) return { ok: false, code: 'project-mismatch' };
        const pkey = projectKey(proj.ref.projectId, proj.ref.rootBindingId);
        const inventory = await readInventory(magpieConnected ? magpieOwner : undefined);
        const inventoryData = inventory.state === 'connected'
          ? { state: 'connected' as const, revision: inventory.revision, resources: inventory.resources.map(r => ({ ref: { ...r.ref }, state: r.state })) }
          : inventory;
        const isPrimaryAlpha = pkey === projectKey(projAlpha.projectId, projAlpha.rootBindingId);
        const rows = isPrimaryAlpha || pkey === projectKey(projBeta.projectId, projBeta.rootBindingId)
          ? await projectBoardRows(proj.ref.projectId)
          : [];
        const readiness = readinessCache.get(pkey);
        const saved = savedTeams.get(pkey);
        const run = baseRuns.get(pkey);
        return {
          ok: true,
          data: {
            mode: 'real' as const,
            project: proj.ref,
            projects: [...projects.values()].map(p => ({ projectId: p.ref.projectId, rootBindingId: p.ref.rootBindingId, label: p.name })),
            configured: Boolean(saved && readiness?.state === 'checked' && readiness.blockers.length === 0),
            workflow: { state: 'not-integrated' as const, actionable: false as const, reasonCode: 'workflow-not-connected' as const },
            readiness: readiness
              ? {
                  state: readiness.state,
                  files: readiness.files,
                  graph: readiness.graph,
                  workflow: readiness.workflow,
                  tools: [...readiness.tools],
                  blockers: [...readiness.blockers],
                  installGuides: readiness.tools.map(t => planInstall(t.id)),
                }
              : {
                  state: 'unverified' as const,
                  graph: 'unverified' as const,
                  workflow: 'unverified' as const,
                  tools: [
                    { id: 'graphifyy' as const, state: 'unverified' as const, required: true },
                    { id: 'serena' as const, state: 'unverified' as const, required: false },
                    { id: 'magpie' as const, state: inventory.state === 'connected' ? 'available' as const : 'disconnected' as const, required: false },
                  ],
                  blockers: [],
                  installGuides: (['graphifyy', 'serena', 'magpie'] as ToolId[]).map(id => planInstall(id)),
                },
            templates: Object.values(teamTemplates).map(t => ({
              id: t.team.id,
              version: t.team.version,
              roles: t.team.roles.map(r => ({ roleId: r.roleId, cli: r.cli, modelGroup: r.modelGroup, count: r.count, rootSafe: Boolean(r.rootSafe) })),
            })),
            activeTeam: saved
              ? {
                  id: saved.id,
                  version: saved.version,
                  actualModel: 'unconfirmed' as const,
                  roles: saved.roles.map(r => ({ roleId: r.roleId, cli: r.cli, modelGroup: r.modelGroup, count: r.count, rootSafe: Boolean(r.rootSafe) })),
                }
              : undefined,
            inventory: inventoryData,
            serena: { managedBy: 'independent' as const, state: 'unverified' as const },
            run,
            board: rows,
          },
        };
      },
      async checkProject(params) {
        await opts.delayAction?.('project.check', params);
        const proj = resolveAuthorizedProject(params.projectId, params.rootBindingId);
        if (!proj) return { ok: false, code: 'project-mismatch' };
        const pkey = projectKey(proj.ref.projectId, proj.ref.rootBindingId);
        checkCounter += 1;
        const headCommit = `fe05779-${checkCounter}`;
        const access: ProjectAccess = {
          root: proj.root,
          projectId: proj.ref.projectId,
          agents: ['claude', 'codex', 'pi'],
          required: ['graphifyy', 'claude'],
          inventory: { state: magpieConnected ? 'connected' : 'disconnected' },
          async inspect(r) {
            return { root: r, files: 120, head: headCommit, headTime: fixedHeadTime, graphify: 'available', toolRevision: '1.0.0' };
          },
          async command(id) {
            if (id === 'pi') return 'missing'; // 可选 CLI 缺失，不阻断全局
            return 'available';
          },
          graph: graphTools,
        };
        const readiness = await probeProject(proj.root, access);
        readinessCache.set(pkey, readiness);
        let graphPreviewFingerprint: string | undefined;
        if (readiness.project && (readiness.graph === 'missing' || readiness.graph === 'stale')) {
          const approval = await approveGraph(readiness.project);
          graphPreviewFingerprint = approval.fingerprint;
          pendingGraphApprovals.set(approval.fingerprint, { project: readiness.project, approval, projectId: proj.ref.projectId });
        }
        return {
          ok: true,
          data: {
            project: proj.ref,
            readiness: {
              state: readiness.state,
              files: readiness.files,
              graph: readiness.graph,
              workflow: readiness.workflow,
              tools: [...readiness.tools],
              blockers: [...readiness.blockers],
              installGuides: readiness.tools.map(t => planInstall(t.id)),
              graphPreviewFingerprint,
            },
          },
        };
      },
      async prepareGraph(params) {
        await opts.delayAction?.('project.prepare-graph', params);
        const proj = resolveAuthorizedProject(params.projectId, params.rootBindingId);
        if (!proj) return { ok: false, code: 'project-mismatch' };
        const entry = pendingGraphApprovals.get(params.previewFingerprint);
        if (!entry) return { ok: false, code: 'stale-preview' };
        if (entry.projectId !== proj.ref.projectId) return { ok: false, code: 'project-mismatch' };
        pendingGraphApprovals.delete(params.previewFingerprint);
        const pkey = projectKey(proj.ref.projectId, proj.ref.rootBindingId);
        const status = await prepareGraph(entry.project, entry.approval);
        const prev = readinessCache.get(pkey);
        if (prev) {
          readinessCache.set(pkey, {
            ...prev,
            graph: status,
            blockers: prev.blockers.filter(b => !(b === 'graphifyy' && status === 'queryable')),
          });
        }
        return { ok: true, data: { project: proj.ref, graph: status } };
      },
      async previewTeam(params) {
        await opts.delayAction?.('team.preview', params);
        const proj = resolveAuthorizedProject(params.projectId, params.rootBindingId);
        if (!proj) return { ok: false, code: 'project-mismatch' };
        const tplId = params.templateId ?? 'tpl-review-duo';
        const tpl = teamTemplates[tplId];
        if (!tpl) return { ok: false, code: 'invalid-config' };
        const selection = makeSelection(proj, tpl.modelGroups);
        const source = params.sourceKind === 'package'
          ? {
              kind: 'package' as const,
              read: async () => JSON.stringify({ schemaVersion: CONFIG_VERSION, team: tpl.team, resources: tpl.resources }),
            }
          : ({
              kind: 'local',
              template: { id: tpl.team.id, version: tpl.team.version, rulesVersion: tpl.team.rulesVersion, parallelRoles: tpl.team.parallelRoles },
              hosts: {
                claude: async p => ({
                  project: p,
                  roles: tpl.team.roles.filter(r => r.cli === 'claude'),
                  resources: tpl.resources.filter(r => r.agent === 'claude'),
                }),
                codex: async p => ({
                  project: p,
                  roles: tpl.team.roles.filter(r => r.cli === 'codex'),
                  resources: tpl.resources.filter(r => r.agent === 'codex'),
                }),
              },
            } satisfies LocalSource);
        try {
          const diff = await previewConfig(source, selection);
          const fingerprint = createHash('sha256')
            .update(JSON.stringify({ project: proj.ref, sourceKind: params.sourceKind, tplId, changes: diff.changes, blocked: diff.blocked }))
            .digest('hex');
          pendingTeamPreviews.set(fingerprint, { diff, projectId: proj.ref.projectId, fingerprint, sourceKind: params.sourceKind, templateId: tplId });
          return {
            ok: true,
            data: {
              project: proj.ref,
              previewFingerprint: fingerprint,
              source: diff.source,
              team: {
                id: diff.team.id,
                version: diff.team.version,
                roles: diff.team.roles.map(r => ({ roleId: r.roleId, cli: r.cli, modelGroup: r.modelGroup, count: r.count, rootSafe: Boolean(r.rootSafe) })),
              },
              changes: [...diff.changes],
              actualModel: diff.actualModel,
              blocked: diff.blocked,
            },
          };
        } catch (error) {
          const msg = error instanceof Error ? error.message : '';
          if (msg === 'source-unavailable') return { ok: false, code: 'source-unavailable' };
          return { ok: false, code: 'invalid-config' };
        }
      },
      async applyTeam(params) {
        await opts.delayAction?.('team.apply', params);
        const proj = resolveAuthorizedProject(params.projectId, params.rootBindingId);
        if (!proj) return { ok: false, code: 'project-mismatch' };
        const cached = pendingTeamPreviews.get(params.previewFingerprint);
        if (!cached) return { ok: false, code: 'stale-preview' };
        if (cached.projectId !== proj.ref.projectId) return { ok: false, code: 'project-mismatch' };
        if (cached.diff.blocked) return { ok: false, code: 'dependency-missing' };
        pendingTeamPreviews.delete(params.previewFingerprint);
        try {
          const approval = await approveTeam(cached.diff);
          const saved = await saveTeam(cached.diff, approval);
          savedTeams.set(projectKey(proj.ref.projectId, proj.ref.rootBindingId), saved);
          return {
            ok: true,
            data: {
              project: proj.ref,
              team: {
                id: saved.id,
                version: saved.version,
                actualModel: 'unconfirmed',
                roles: saved.roles.map(r => ({ roleId: r.roleId, cli: r.cli, modelGroup: r.modelGroup, count: r.count, rootSafe: Boolean(r.rootSafe) })),
              },
            },
          };
        } catch {
          return { ok: false, code: 'stale-preview' };
        }
      },
      async applyResource(params) {
        await opts.delayAction?.('resource.apply', params);
        const proj = resolveAuthorizedProject(params.projectId, params.rootBindingId);
        if (!proj) return { ok: false, code: 'project-mismatch' };
        if (!magpieConnected) return { ok: false, code: 'source-unavailable' };
        const entry = mountedState.get(`${params.resourceKind}:${params.resourceId}:${params.agent}`);
        if (!entry) return { ok: false, code: 'source-unavailable' };
        const approved = await requestApproval(entry.ref, params.operation, magpieOwner);
        if (approved.state !== 'approved') {
          return { ok: false, code: approved.state === 'denied' ? 'permission-denied' : 'source-unavailable' };
        }
        const applied = await applyResource(entry.ref, approved.approval);
        if (applied.state !== 'verified' && applied.state !== 'applied' && applied.state !== 'registered') {
          return { ok: false, code: applied.state === 'stale' ? 'stale-preview' : 'source-unavailable' };
        }
        const inventory = await readInventory(magpieOwner);
        const inventoryData = inventory.state === 'connected'
          ? { state: 'connected' as const, revision: inventory.revision, resources: inventory.resources.map(r => ({ ref: { ...r.ref }, state: r.state })) }
          : inventory;
        return { ok: true, data: { project: proj.ref, resultState: applied.state, inventory: inventoryData } };
      },
      async startReview(params) {
        await opts.delayAction?.('review.start', params);
        const proj = resolveAuthorizedProject(params.projectId, params.rootBindingId);
        if (!proj) return { ok: false, code: 'project-mismatch' };
        const pkey = projectKey(proj.ref.projectId, proj.ref.rootBindingId);
        const saved = savedTeams.get(pkey);
        if (!saved || saved.id !== params.templateId) return { ok: false, code: 'dependency-missing' };
        reviewStarts += 1;
        const runId = `run-review-${reviewStarts}`;
        const run = {
          runId,
          projectId: proj.ref.projectId,
          rootBindingId: proj.ref.rootBindingId,
          teamId: saved.id,
          teamVersion: saved.version,
          backend: params.backend,
          isolated: true as const,
          tasks: [
            { taskId: 'review-spec', roleId: 'reviewer', phase: 'review', state: 'running' as const, attemptId: `att-spec-${reviewStarts}` },
            { taskId: 'review-quality', roleId: 'reviewer', phase: 'review', state: 'running' as const, attemptId: `att-qual-${reviewStarts}` },
          ],
        };
        baseRuns.set(pkey, run);
        const list = observationsByProject.get(proj.ref.projectId) ?? [];
        const newJump = `jump-rev-${reviewStarts}`;
        activeJumpRefs.add(newJump);
        list.push({
          ref: { projectId: proj.ref.projectId, runId, taskId: 'review-spec', attemptId: `att-spec-${reviewStarts}` },
          source: params.backend, roleId: 'reviewer', phase: 'review', ownerEpoch: 1,
          instance: { instanceId: `inst-rev-${reviewStarts}`, processEpoch: 30 + reviewStarts },
          state: 'running', seq: 1, observedAt: Date.now(), evidence: 'verified', jumpRef: newJump,
        });
        observationsByProject.set(proj.ref.projectId, list);
        return { ok: true, data: { project: proj.ref, run, board: await projectBoardRows(proj.ref.projectId) } };
      },
      async focusOrigin(params) {
        await opts.delayAction?.('board.focus', params);
        focusCalls.push({ ...params });
        const proj = resolveAuthorizedProject(params.projectId, params.rootBindingId);
        if (!proj) return { ok: false, code: 'project-mismatch' };
        const rows = await projectBoardRows(proj.ref.projectId);
        const matched = rows.find(row =>
          row.ref.projectId === params.projectId
          && row.ref.runId === params.runId
          && row.ref.taskId === params.taskId
          && row.ref.attemptId === params.attemptId
          && row.ownerEpoch === params.ownerEpoch
          && row.jumpRef === params.jumpRef);
        if (!matched) return { ok: false, code: 'project-mismatch' };
        if (!activeJumpRefs.has(params.jumpRef)) return { ok: false, code: 'session-not-found' };
        const focusState = opts.manualFocusAttemptId === matched.ref.attemptId
          ? ('manual-entry-required' as const)
          : ('focused-isolated' as const);
        return {
          ok: true,
          data: {
            project: proj.ref,
            ref: matched.ref,
            ownerEpoch: matched.ownerEpoch,
            jumpRef: params.jumpRef,
            focusState,
          },
        };
      },
    },
  });

  // 用真实 Unix socket + HMAC 握手构建给前端 mount() 的 bridge（base64 进出，与 Go Wails Bridge 协议完全一致）
  const sockets = new Set<Socket>();
  let bridgeCalls = 0;

  async function bridge(base64Payload: string): Promise<string> {
    bridgeCalls += 1;
    const rawText = Buffer.from(base64Payload, 'base64').toString('utf8');
    const socket = connect(service.socketPath);
    sockets.add(socket);
    try {
      const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
      const readLine = async () => {
        const next = await lines.next();
        if (next.done) throw new Error('service-unavailable');
        return JSON.parse(next.value);
      };
      const challenge = await readLine();
      const key = await fs.readFile(join(home, 'workbench.key'));
      const proof = createHmac('sha256', key).update(`baton:${IPC_VERSION}:${challenge.challenge}`).digest('hex');
      socket.write(`${JSON.stringify({ version: IPC_VERSION, action: 'hello', proof })}\n`);
      const ack = await readLine();
      if (!ack.ok) throw new Error('service-unavailable');
      socket.write(`${rawText}\n`);
      const reply = await readLine();
      return Buffer.from(JSON.stringify(reply), 'utf8').toString('base64');
    } finally {
      socket.destroy();
      sockets.delete(socket);
    }
  }

  return {
    home,
    service,
    bridge,
    projAlpha,
    projBeta,
    projAlphaAlt,
    getBridgeCalls: () => bridgeCalls,
    getReviewStarts: () => reviewStarts,
    getFocusCalls: () => focusCalls,
    setMagpieConnected(connected: boolean) {
      magpieConnected = connected;
    },
    mutateGithubResource(mounted: boolean, verified: boolean) {
      const entry = mountedState.get('mcp:github:claude');
      if (entry) {
        entry.mounted = mounted;
        entry.verified = verified;
        magpieRevision += 1;
      }
    },
    async close() {
      for (const s of sockets) s.destroy();
      sockets.clear();
      await service.close();
    },
  };
}

// ---------------------------------------------------------------------------
// Task 18 核心行为测试套件：firstTask
// ---------------------------------------------------------------------------
describe('firstTask', () => {
  it('真实 Go 子进程执行 TestActionScope 与 TestWindowBoundary 全部通过', async () => {
    // 使用隔离临时布局（与 shell.test.ts 相同约束），确保 Go 直连真实 Node 服务测试不依赖工作区 dist 缓存
    const contents = join(await scratchDir('bt-dsk-go-'), 'Baton.app', 'Contents');
    const nodePath = join(contents, LOCK.node.bundlePath);
    const serviceDir = join(contents, 'Resources', 'service');
    await fs.mkdir(join(contents, 'Helpers'), { recursive: true });
    await fs.mkdir(join(serviceDir, 'node_modules'), { recursive: true });
    await fs.copyFile(LOCK.node.source, nodePath, constants.COPYFILE_FICLONE);
    await fs.chmod(nodePath, 0o755);
    const tsc = spawnSync(process.execPath, [
      join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      '--pretty', 'false', '--target', 'ES2023', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
      '--strict', '--skipLibCheck', '--rootDir', join(ROOT, 'src', 'workbench'), '--outDir', serviceDir,
      join(ROOT, 'src', 'workbench', 'service.ts'),
    ], { encoding: 'utf8' });
    expect(tsc.status, tsc.stdout + tsc.stderr).toBe(0);
    await fs.writeFile(join(serviceDir, 'package.json'), '{"type":"module"}\n');
    await fs.symlink(await fs.realpath(join(ROOT, 'node_modules', 'zod')), join(serviceDir, 'node_modules', 'zod'));
    const executable = join(contents, 'MacOS', 'Baton');

    const minimum = `-mmacosx-version-min=${LOCK.minimumSystemVersion}`;
    const result = spawnSync(
      GO_BINARY,
      ['-C', join(ROOT, 'desktop'), 'test', '-count=1', '-v', '-run', 'TestActionScope|TestWindowBoundary', './...'],
      {
        encoding: 'utf8',
        timeout: 180_000,
        env: {
          HOME: homedir(),
          PATH: '/usr/bin:/bin',
          GOTOOLCHAIN: 'local',
          GOWORK: 'off',
          GOPROXY: 'off',
          GOFLAGS: '-mod=readonly',
          MACOSX_DEPLOYMENT_TARGET: LOCK.minimumSystemVersion,
          CGO_CFLAGS: minimum,
          CGO_LDFLAGS: minimum,
          BATON_TEST_EXECUTABLE: executable,
        },
      },
    );
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain('--- PASS: TestActionScope (');
    expect(result.stdout).toContain('--- PASS: TestActionScope/GoBridge直连真实独立Node服务验证默认受控状态与安全拒绝 (');
    expect(result.stdout).toContain('--- PASS: TestWindowBoundary (');
    expect(result.stdout).not.toMatch(/--- (FAIL|SKIP):/);
  }, 200_000);

  it('新手引导支持前进与返回、首屏聚焦下一步、键盘导航与离线预览，且真实连接不等于已就绪', async () => {
    // 1. 离线预览模式：无工作区时展示虚线空态卡且不泄露路径；有工作区时仍可浏览首屏引导、步骤前进返回与流程未接入说明
    const offlineEmptyDom = createDomRoot();
    await mount(offlineEmptyDom.root as never, async () => {
      throw new Error('service-unavailable /Users/secret/path');
    });
    expect(offlineEmptyDom.root.dataset.state).toBe('unavailable');
    expect(offlineEmptyDom.root.textContent).not.toContain('/Users/secret/path');
    const offlineEmptyCard = offlineEmptyDom.root.querySelector('[data-empty-workspaces="true"]');
    expect(offlineEmptyCard).not.toBeNull();
    expect(offlineEmptyDom.root.textContent).toContain('还没有工作区');
    expect(offlineEmptyCard!.querySelector('button[data-action="workspace.add"]')?.disabled).toBe(true);
    expect(offlineEmptyCard!.querySelector('button[data-action="workspace.orca.preview"]')?.disabled).toBe(true);

    const offlineDom = createDomRoot();
    await mount(offlineDom.root as never, async () => {
      throw new Error('service-unavailable /Users/secret/path');
    }, {
      initialProjects: [
        { projectId: 'proj-offline-sample', rootBindingId: 'root-offline-sample', label: '离线预览项目' },
      ],
    } as never);
    expect(offlineDom.root.dataset.state).toBe('unavailable');
    expect(offlineDom.root.textContent).not.toContain('/Users/secret/path');
    // 首屏应渲染引导区域与步骤前进按钮，突出开始下一步而非设置列表
    const step1 = offlineDom.root.querySelector('[data-step="1"]');
    expect(step1).not.toBeNull();
    const nextBtn = offlineDom.root.querySelector('button[data-nav="setup-next"]');
    expect(nextBtn).not.toBeNull();
    nextBtn!.click();
    await flushMicrotasks();
    expect(offlineDom.root.querySelector('[data-step="2"]')).not.toBeNull();
    const prevBtn = offlineDom.root.querySelector('button[data-nav="setup-prev"]');
    expect(prevBtn).not.toBeNull();
    prevBtn!.click();
    await flushMicrotasks();
    expect(offlineDom.root.querySelector('[data-step="1"]')).not.toBeNull();
    // 离线时受控检查动作必须被阻止并显示原因，且不锁死切换到流程说明/隔离演练等安全预览
    const checkBtn = offlineDom.root.querySelector('button[data-action="project.check"]');
    expect(checkBtn).not.toBeNull();
    expect(checkBtn!.disabled).toBe(true);

    // 2. 真实模式连接成功但未配置项目/团队时，必须明确标示「未就绪」而非可执行
    const stack = await createIsolatedStack();
    try {
      const onlineDom = createDomRoot();
      await mount(onlineDom.root as never, stack.bridge, {
        initialProjects: [
          { projectId: stack.projAlpha.projectId, rootBindingId: stack.projAlpha.rootBindingId, label: '隔离样例项目 Alpha' },
          { projectId: stack.projBeta.projectId, rootBindingId: stack.projBeta.rootBindingId, label: '隔离样例项目 Beta' },
        ],
      } as never);
      expect(onlineDom.root.dataset.state).toBe('connected');
      // 首次挂载严格只发送 1 次 health 请求（兼容原壳约定）
      expect(stack.getBridgeCalls()).toBe(1);
      // 明确区分服务已连接 vs 配置尚未就绪
      expect(onlineDom.root.dataset.configured).toBe('false');
      expect(onlineDom.root.textContent).toContain('尚未就绪');

      // 3. 隔离演练模式显著标注，与真实模式严格分离，演练操作不触发真实桥接调用
      const modeToggle = onlineDom.root.querySelector('button[data-action="toggle-demo"]');
      expect(modeToggle).not.toBeNull();
      modeToggle!.click();
      await flushMicrotasks();
      expect(onlineDom.root.dataset.mode).toBe('demo');
      expect(onlineDom.root.textContent).toContain('隔离演练模式');
      const callsBeforeDemo = stack.getBridgeCalls();
      const demoCheck = onlineDom.root.querySelector('button[data-action="project.check"]');
      demoCheck?.click();
      await flushMicrotasks();
      expect(stack.getBridgeCalls()).toBe(callsBeforeDemo);
      // 切回真实模式后演练结果不污染真实模式
      onlineDom.root.querySelector('button[data-action="toggle-demo"]')?.click();
      await flushMicrotasks();
      expect(onlineDom.root.dataset.mode).toBe('real');
      expect(onlineDom.root.dataset.configured).toBe('false');

      // 4. 键盘方向键切换导航并管理焦点；界面绝无对话页、日志页或自由命令输入框
      const navTab = onlineDom.root.querySelector('button[data-view="setup"]');
      expect(navTab).not.toBeNull();
      navTab!.focus();
      navTab!.dispatchEvent(new LightEvent('keydown', { key: 'ArrowRight' }));
      await flushMicrotasks();
      expect(onlineDom.root.dataset.view).toBe('team');
      expect(onlineDom.doc.activeElement?.getAttribute('data-view')).toBe('team');
      expect(onlineDom.root.querySelector('textarea')).toBeNull();
      expect(onlineDom.root.querySelector('input[type="text"]')).toBeNull();
    } finally {
      await stack.close();
    }
  });

  it('项目环境检查区分可选缺项不锁全局，支持受控图谱建图确认并拒绝过期指纹', async () => {
    const stack = await createIsolatedStack();
    try {
      const { root } = createDomRoot();
      await mount(root as never, stack.bridge, {
        initialProjects: [
          { projectId: stack.projAlpha.projectId, rootBindingId: stack.projAlpha.rootBindingId, label: '隔离样例项目 Alpha' },
        ],
      } as never);

      // 触发真实 Task 16 probeProject
      const checkBtn = root.querySelector('button[data-action="project.check"]');
      expect(checkBtn).not.toBeNull();
      checkBtn!.click();
      await vi.waitFor(() => {
        expect(root.querySelector('input[data-confirm="prepare-graph"]')).not.toBeNull();
      });

      // 核对可选缺项（serena 未核验、pi 缺失）显示原因但不锁死切换到团队/资源/看板
      expect(root.textContent).toContain('Serena');
      expect(root.textContent).toContain('未核验');
      const teamTab = root.querySelector('button[data-view="team"]');
      expect(teamTab?.disabled).toBe(false);

      // 缺图时显示建图预览与确认，勾选确认后经受控动作准备图谱进入可查询
      const graphConfirm = root.querySelector('input[data-confirm="prepare-graph"]');
      const graphBtn = root.querySelector('button[data-action="project.prepare-graph"]');
      expect(graphConfirm).not.toBeNull();
      expect(graphBtn).not.toBeNull();
      expect(graphBtn!.disabled).toBe(true);
      graphConfirm!.click();
      expect(root.querySelector('button[data-action="project.prepare-graph"]')!.disabled).toBe(false);
      root.querySelector('button[data-action="project.prepare-graph"]')!.click();
      await vi.waitFor(() => {
        expect(root.textContent).toContain('可查询');
      });

      // 直接使用伪造/过期指纹调用受控接口必须被服务端拒绝
      const stale = await dispatchAction('project.prepare-graph', {
        projectId: stack.projAlpha.projectId,
        rootBindingId: stack.projAlpha.rootBindingId,
        previewFingerprint: '0'.repeat(64),
      }, { bridge: stack.bridge });
      expect(stale).toMatchObject({ ok: false, code: 'stale-preview' });
    } finally {
      await stack.close();
    }
  });

  it('团队双入口预览区分归属与模型状态、逐项确认生效且缺模型阻止应用，资源中心保护 Magpie 断连', async () => {
    const stack = await createIsolatedStack();
    try {
      const { root } = createDomRoot();
      await mount(root as never, stack.bridge, {
        initialProjects: [
          { projectId: stack.projAlpha.projectId, rootBindingId: stack.projAlpha.rootBindingId, label: '隔离样例项目 Alpha' },
        ],
      } as never);

      // 切到团队页，先测缺失模型模板被阻止应用
      root.querySelector('button[data-view="team"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('button[data-select-template="tpl-missing-model"]')).not.toBeNull();
      });
      root.querySelector('button[data-select-template="tpl-missing-model"]')?.click();
      root.querySelector('button[data-action="team.preview-package"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('[data-team-preview="package"]')).not.toBeNull();
      });
      expect(root.textContent).toContain('实际模型：未确认');
      expect(root.querySelector('button[data-action="team.apply"]')?.disabled).toBe(true);

      // 切到合法模板，依次验证「配置包导入」与「本机整理」双入口预览，并逐项确认后应用
      root.querySelector('button[data-select-template="tpl-review-duo"]')?.click();
      root.querySelector('button[data-action="team.preview-local"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('[data-team-preview="local"]')).not.toBeNull();
      });
      expect(root.textContent).toContain('本机整理');
      expect(root.textContent).toContain('baton');
      expect(root.textContent).toContain('magpie');
      expect(root.textContent).toContain('host');
      // 未勾选确认前应用按钮不可点
      expect(root.querySelector('button[data-action="team.apply"]')?.disabled).toBe(true);
      for (const box of root.querySelectorAll('input[data-confirm-item]')) box.click();
      const applyTeamBtn = root.querySelector('button[data-action="team.apply"]');
      expect(applyTeamBtn?.disabled).toBe(false);
      applyTeamBtn!.click();
      await vi.waitFor(() => {
        expect(root.textContent).toContain('模板 tpl-review-duo');
      });
      expect(root.textContent).toContain('1.0.0');

      // 切到团队页查看已在途运行固定版本不受模板变更影响，且重放过期预览指纹会被拒绝
      root.querySelector('button[data-view="board"]')?.click();
      await vi.waitFor(() => {
        expect(root.textContent).toContain('tpl-review-duo@0.9.0');
      });
      const replayedTeam = await dispatchAction('team.apply', {
        projectId: stack.projAlpha.projectId,
        rootBindingId: stack.projAlpha.rootBindingId,
        sourceKind: 'local',
        templateId: 'tpl-review-duo',
        previewFingerprint: '0'.repeat(64),
      }, { bridge: stack.bridge });
      expect(replayedTeam).toMatchObject({ ok: false, code: 'stale-preview' });

      // 切到资源中心：检查状态分层、Serena 独立排除、确认分发升级为 verified
      root.querySelector('button[data-view="resources"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('input[data-confirm-resource="mcp:github:claude"]')).not.toBeNull();
      });
      expect(root.textContent).toContain('github');
      expect(root.textContent).toContain('已登记');
      expect(root.textContent).toContain('Serena 不进入公共资源库');
      root.querySelector('input[data-confirm-resource="mcp:github:claude"]')?.click();
      root.querySelector('button[data-apply-resource="mcp:github:claude"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('[data-resource-key="mcp:github:claude"] [data-status="verified"]')).not.toBeNull();
      });
      expect(root.textContent).toContain('已核验');

      // Magpie 断连时显示「未连接」而非空库，且切回团队页仍保留已选模板
      stack.setMagpieConnected(false);
      root.querySelector('button[data-action="workbench.state"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('[data-inventory-state="disconnected"]')).not.toBeNull();
      });
      expect(root.textContent).toContain('原版 Magpie 未连接');
      expect(root.textContent).not.toContain('资源库为空');
      root.querySelector('button[data-view="team"]')?.click();
      expect(root.textContent).toContain('tpl-review-duo');
    } finally {
      await stack.close();
    }
  });

  it('流程入口明确未接入且双端禁用，支持隔离独立评审并防双击重复提交', async () => {
    let releaseReview: (() => void) | undefined;
    const reviewGate = new Promise<void>(resolve => { releaseReview = resolve; });
    const stack = await createIsolatedStack({
      delayAction(action) {
        if (action === 'review.start') return reviewGate;
      },
    });
    try {
      const { root } = createDomRoot();
      await mount(root as never, stack.bridge, {
        initialProjects: [
          { projectId: stack.projAlpha.projectId, rootBindingId: stack.projAlpha.rootBindingId, label: '隔离样例项目 Alpha' },
        ],
      } as never);

      // 流程页明确显示未接入原因，无虚拟流程或可执行按钮
      root.querySelector('button[data-view="flow"]')?.click();
      await flushMicrotasks();
      expect(root.textContent).toContain('未接入');
      expect(root.textContent).toContain('任务 4');
      expect(root.textContent).toContain('任务 17');
      for (const btn of root.querySelectorAll('button[data-flow-action]')) {
        expect(btn.disabled).toBe(true);
      }
      // 绕过 UI 直接派发流程执行命令，前端命令守卫与后端双重拒绝
      const blockedFlow = await dispatchAction('flow.start', {
        projectId: stack.projAlpha.projectId,
        rootBindingId: stack.projAlpha.rootBindingId,
      }, { bridge: stack.bridge });
      expect(blockedFlow).toMatchObject({ ok: false, code: 'workflow-not-connected' });

      // 先预览并确认合法团队模板，再在待办/评审页发起隔离独立评审并测试快速双击防重
      root.querySelector('button[data-view="team"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('button[data-select-template="tpl-review-duo"]')).not.toBeNull();
      });
      root.querySelector('button[data-select-template="tpl-review-duo"]')?.click();
      root.querySelector('button[data-action="team.preview-package"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('[data-team-preview="package"]')).not.toBeNull();
      });
      for (const box of root.querySelectorAll('input[data-confirm-item]')) box.click();
      root.querySelector('button[data-action="team.apply"]')?.click();
      await vi.waitFor(() => {
        expect(root.textContent).toContain('模板 tpl-review-duo');
      });

      root.querySelector('button[data-view="board"]')?.click();
      const reviewBtn = root.querySelector('button[data-action="review.start"]');
      expect(reviewBtn).not.toBeNull();
      expect(reviewBtn!.disabled).toBe(false);
      // 快速连续点击两次，在首次响应回来前第二次必须被拦截
      reviewBtn!.click();
      reviewBtn!.click();
      expect(root.querySelector('button[data-action="review.start"]')?.disabled).toBe(true);
      releaseReview!();
      await vi.waitFor(() => {
        expect(stack.getReviewStarts()).toBe(1);
        expect(root.textContent).toContain('run-review-1');
      });
      expect(root.textContent).toContain('隔离受控评审');
    } finally {
      await stack.close();
    }
  });

  it('切换工作区丢弃旧项目慢响应且服务端阻止跨项目越权，待办看板支持等人精确跳转与找不到会话且守住 RF3 零正文边界', async () => {
    let releaseSlowAlpha: (() => void) | undefined;
    const slowAlphaGate = new Promise<void>(resolve => { releaseSlowAlpha = resolve; });
    const stack = await createIsolatedStack({
      delayAction(action, params) {
        if (action === 'project.check' && params.projectId === 'proj-alpha') return slowAlphaGate;
      },
    });
    try {
      const { root } = createDomRoot();
      await mount(root as never, stack.bridge, {
        initialProjects: [
          { projectId: stack.projAlpha.projectId, rootBindingId: stack.projAlpha.rootBindingId, label: '隔离样例项目 Alpha' },
          { projectId: stack.projBeta.projectId, rootBindingId: stack.projBeta.rootBindingId, label: '隔离样例项目 Beta' },
        ],
      } as never);

      // 1. 在项目 Alpha 发起慢检查后立即切到项目 Beta，放行慢响应后不能污染项目 Beta
      root.querySelector('button[data-action="project.check"]')?.click();
      root.querySelector('button[data-select-project="proj-beta"]')?.click();
      await vi.waitFor(() => {
        expect(root.dataset.projectId).toBe('proj-beta');
      });
      releaseSlowAlpha!();
      await flushMicrotasks(20);
      expect(root.dataset.projectId).toBe('proj-beta');
      expect(root.textContent).toContain('隔离样例项目 Beta');

      // 2. 跨项目越权（带项目 Beta 的 ID 配项目 Alpha 的绑定，或伪造未知项目）被服务端以 project-mismatch 拒绝
      const cross = await dispatchAction('project.check', {
        projectId: stack.projBeta.projectId,
        rootBindingId: stack.projAlpha.rootBindingId,
      }, { bridge: stack.bridge });
      expect(cross).toMatchObject({ ok: false, code: 'project-mismatch' });

      // 3. 切回项目 Alpha 打开待办看板：验证非颜色状态、等人精确跳转、找不到会话与零正文
      root.querySelector('button[data-select-project="proj-alpha"]')?.click();
      await vi.waitFor(() => {
        expect(root.dataset.projectId).toBe('proj-alpha');
      });
      root.querySelector('button[data-view="board"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('[data-status="waiting-user"] svg')).not.toBeNull();
      });
      // 校验多种状态和非颜色图形符号
      expect(root.querySelector('[data-status="waiting-user"] svg')).not.toBeNull();
      expect(root.querySelector('[data-status="waiting-upstream"]')).not.toBeNull();
      expect(root.querySelector('[data-status="present"]')).not.toBeNull();

      // 点击有效等用户条目的「返回原会话」，核对完整 Ref + ownerEpoch + jumpRef
      const validJumpBtn = root.querySelector('button[data-focus-attempt="att-wait-alpha"]');
      expect(validJumpBtn).not.toBeNull();
      validJumpBtn!.click();
      await vi.waitFor(() => {
        expect(root.textContent).toContain('已定位至原会话');
      });
      const focusCalls = stack.getFocusCalls();
      expect(focusCalls[focusCalls.length - 1]).toMatchObject({
        projectId: 'proj-alpha',
        rootBindingId: stack.projAlpha.rootBindingId,
        runId: 'run-alpha-1',
        taskId: 'review-spec',
        attemptId: 'att-wait-alpha',
        ownerEpoch: 1,
        jumpRef: 'jump-wait-alpha',
      });

      // 点击已消失会话的条目：返回 session-not-found，展示原因与工作区绑定信息，绝不猜最近窗口
      const goneJumpBtn = root.querySelector('button[data-focus-attempt="att-gone-alpha"]');
      expect(goneJumpBtn).not.toBeNull();
      goneJumpBtn!.click();
      await vi.waitFor(() => {
        expect(root.textContent).toContain('找不到对应的原会话');
      });
      expect(root.textContent).toContain('proj-alpha');

      // 仅存在（无 jumpRef）的条目不提供跳转按钮
      expect(root.querySelector('button[data-focus-attempt="att-present-alpha"]')).toBeNull();

      // RF3 零正文校验：夹带私密标记的非法请求被拒绝且 DOM 全树零泄露
      const polluted = await dispatchAction('board.focus', {
        projectId: stack.projAlpha.projectId,
        rootBindingId: stack.projAlpha.rootBindingId,
        runId: 'run-alpha-1',
        taskId: 'review-spec',
        attemptId: 'att-wait-alpha',
        ownerEpoch: 1,
        jumpRef: 'jump-wait-alpha',
        prompt: SECRET_CANARY,
      } as never, { bridge: stack.bridge });
      expect(polluted.ok).toBe(false);
      expect(root.collectAllTextAndAttributes()).not.toContain(SECRET_CANARY);
    } finally {
      await stack.close();
    }
  });

  it('页面严格保持 CSP、语义挂载容器与无障碍缩放样式，无外部字体或网络依赖', async () => {
    const html = await fs.readFile(join(ROOT, 'desktop', 'ui', 'index.html'), 'utf8');
    const css = await fs.readFile(join(ROOT, 'desktop', 'ui', 'app.css'), 'utf8');
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("script-src 'self'");
    expect(html).toContain("style-src 'self'");
    expect(html).not.toContain('unsafe-inline');
    expect(html).toContain('id="app"');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('prefers-reduced-motion');
    expect(css).toContain('prefers-color-scheme');
    expect(css).not.toMatch(/https?:\/\//i);
    expect(css).not.toMatch(/@import/i);
  });

  // -------------------------------------------------------------------------
  // D3 返工缺口专项回归：串项目隔离、不误报成功、原预览确认绑定与异步焦点保持
  // -------------------------------------------------------------------------
  it('缺口1：切项目立即清空旧快照、慢A不吞掉B、B失败不借用A、同ID不同绑定可切换、未绑定拒绝占位符且默认服务不泄readBoard', async () => {
    let releaseSlowStateA: (() => void) | undefined;
    let slowStateAGate: Promise<void> | undefined;
    let failBeta = false;
    const stack = await createIsolatedStack({
      extraSameIdBinding: true,
      delayAction(action, params) {
        if (action === 'workbench.state' && params.projectId === 'proj-alpha' && slowStateAGate) {
          return slowStateAGate;
        }
      },
      failAction(action, params) {
        if (action === 'workbench.state' && params.projectId === 'proj-beta' && failBeta) {
          return 'source-unavailable';
        }
      },
    });
    try {
      const { root } = createDomRoot();
      await mount(root as never, stack.bridge, {
        initialProjects: [
          { projectId: stack.projAlpha.projectId, rootBindingId: stack.projAlpha.rootBindingId, label: '隔离样例项目 Alpha' },
          { projectId: stack.projBeta.projectId, rootBindingId: stack.projBeta.rootBindingId, label: '隔离样例项目 Beta' },
          { projectId: stack.projAlphaAlt.projectId, rootBindingId: stack.projAlphaAlt.rootBindingId, label: '隔离样例项目 Alpha 另一绑定' },
        ],
      } as never);

      // 1. 先在 A 同步并保存团队偏好、同步待办与资源
      root.querySelector('button[data-view="team"]')?.click();
      await vi.waitFor(() => expect(root.querySelector('button[data-select-template="tpl-review-duo"]')).not.toBeNull());
      root.querySelector('button[data-select-template="tpl-review-duo"]')?.click();
      root.querySelector('button[data-action="team.preview-package"]')?.click();
      await vi.waitFor(() => expect(root.querySelector('[data-team-preview="package"]')).not.toBeNull());
      for (const box of root.querySelectorAll('input[data-confirm-item]')) box.click();
      root.querySelector('button[data-action="team.apply"]')?.click();
      await vi.waitFor(() => expect(root.textContent).toContain('模板 tpl-review-duo'));

      // 2. 切回首页，构造慢 A 刷新期间切到 B（同时先让 B 失败）
      root.querySelector('button[data-view="setup"]')?.click();
      slowStateAGate = new Promise<void>(resolve => { releaseSlowStateA = resolve; });
      failBeta = true;
      // 发起 A 的慢刷新（先去资源页点刷新再立刻切回首页切 B）
      root.querySelector('button[data-view="resources"]')?.click();
      root.querySelector('button[data-action="workbench.state"]')?.click();
      root.querySelector('button[data-view="setup"]')?.click();
      // 切到 B：必须立即清空 A 的团队/资源/运行/待办（加载前与失败后均不得借用 A 数据）
      root.querySelector(`button[data-select-project="${stack.projBeta.projectId}"][data-root-binding="${stack.projBeta.rootBindingId}"]`)?.click()
        ?? root.querySelector(`button[data-select-project="${stack.projBeta.projectId}"]`)?.click();
      expect(root.dataset.projectId).toBe('proj-beta');
      expect(root.dataset.rootBindingId).toBe(stack.projBeta.rootBindingId);
      // 加载前即已清空 A 数据
      root.querySelector('button[data-view="board"]')?.click();
      expect(root.textContent).not.toContain('run-alpha-1');
      expect(root.textContent).not.toContain('tpl-review-duo');
      expect(root.querySelector('button[data-action="review.start"]')?.disabled).toBe(true);
      // 等待 B 刷新失败回包真实落地后，仍只显示未核实且不能拿 A 数据操作
      await vi.waitFor(() => expect(root.dataset.syncState).toBe('failed'));
      expect(root.textContent).not.toContain('run-alpha-1');
      expect(root.textContent).not.toContain('tpl-review-duo');
      expect(root.querySelector('button[data-action="review.start"]')?.disabled).toBe(true);
      root.querySelector('button[data-view="resources"]')?.click();
      await vi.waitFor(() => expect(root.querySelector('[data-inventory-state="unverified"]')).not.toBeNull());

      // 3. 解除 B 失败，即使慢 A 仍在途，B 刷新不能被慢 A 的锁吞掉，必须加载出 B 自己的待办 run-beta-1
      failBeta = false;
      root.querySelector('button[data-view="resources"]')?.click();
      root.querySelector('button[data-action="workbench.state"]')?.click();
      await vi.waitFor(() => expect(root.querySelector('[data-inventory-state="connected"]')).not.toBeNull());
      root.querySelector('button[data-view="board"]')?.click();
      expect(root.textContent).toContain('run-beta-1');
      expect(root.textContent).not.toContain('run-alpha-1');
      // 放行慢 A 后，B 不被污染且按钮不留禁用态
      releaseSlowStateA?.();
      await flushMicrotasks(20);
      expect(root.dataset.projectId).toBe('proj-beta');
      expect(root.textContent).toContain('run-beta-1');
      expect(root.textContent).not.toContain('run-alpha-1');
      root.querySelector('button[data-view="setup"]')?.click();
      expect(root.querySelector('button[data-action="project.check"]')?.disabled).toBe(false);

      // 4. 同 projectId 不同 rootBindingId 切换：必须识别为不同工作区并清空旧数据
      root.querySelector(`button[data-root-binding="${stack.projAlpha.rootBindingId}"]`)?.click();
      await vi.waitFor(() => expect(root.dataset.rootBindingId).toBe(stack.projAlpha.rootBindingId));
      root.querySelector(`button[data-root-binding="${stack.projAlphaAlt.rootBindingId}"]`)?.click();
      await vi.waitFor(() => expect(root.dataset.rootBindingId).toBe(stack.projAlphaAlt.rootBindingId));
      root.querySelector('button[data-view="board"]')?.click();
      expect(root.textContent).not.toContain('run-alpha-1');

      // 5. 未绑定项目时，不能拿占位符当已授权项目向服务发起请求
      const unboundDom = createDomRoot();
      const callsBefore = stack.getBridgeCalls();
      await mount(unboundDom.root as never, stack.bridge);
      expect(stack.getBridgeCalls()).toBe(callsBefore + 1); // 仅 health
      expect(unboundDom.root.querySelector('[data-empty-workspaces="true"]')).not.toBeNull();
      expect(unboundDom.root.querySelector('button[data-action="project.check"]')).toBeNull();
      unboundDom.root.querySelector('button[data-view="team"]')?.click();
      await flushMicrotasks(10);
      expect(stack.getBridgeCalls()).toBe(callsBefore + 1); // 切页绝不拿占位符查后端
      expect(unboundDom.root.querySelector('button[data-action="team.preview-package"]')?.disabled).toBe(true);

      // 6. service.ts 默认 workbench.state 无可信绑定时不泄露 readBoard 真实行，且拒绝 demo 模式
      const rawHome = await scratchDir('bt-raw-svc-');
      const leakRow: BoardRow = {
        ref: { projectId: 'proj-secret', runId: 'run-secret', taskId: 'task-secret', attemptId: 'att-secret' },
        source: 'local', roleId: 'dev', phase: 'dev', ownerEpoch: 1,
        instance: { instanceId: 'inst-secret', processEpoch: 1 },
        state: 'waiting-user', observedAt: Date.now(), jumpRef: 'jump-secret',
      };
      const rawSvc = await serveWorkbench(rawHome, {}, { readBoard: async () => [leakRow] });
      try {
        const rawBridge = async (payload: string) => {
          const s = connect(rawSvc.socketPath);
          try {
            const itLines = createInterface({ input: s })[Symbol.asyncIterator]();
            const rd = async () => JSON.parse((await itLines.next()).value ?? '');
            const ch = await rd();
            const k = await fs.readFile(join(rawHome, 'workbench.key'));
            const pr = createHmac('sha256', k).update(`baton:${IPC_VERSION}:${ch.challenge}`).digest('hex');
            s.write(`${JSON.stringify({ version: IPC_VERSION, action: 'hello', proof: pr })}\n`);
            await rd();
            s.write(`${Buffer.from(payload, 'base64').toString('utf8')}\n`);
            return Buffer.from(JSON.stringify(await rd()), 'utf8').toString('base64');
          } finally {
            s.destroy();
          }
        };
        const demoAttempt = await dispatchAction('workbench.state', {
          projectId: 'proj-secret', rootBindingId: 'forged-root', mode: 'demo',
        }, { bridge: rawBridge });
        expect(demoAttempt).toMatchObject({ ok: false, code: 'action-unavailable' });

        const forgedReal = await dispatchAction('workbench.state', {
          projectId: 'proj-secret', rootBindingId: 'forged-root', mode: 'real',
        }, { bridge: rawBridge });
        expect(forgedReal.ok).toBe(true);
        if (forgedReal.ok) {
          expect(forgedReal.data.board).toEqual([]);
          expect(forgedReal.data.configured).toBe(false);
        }
      } finally {
        await rawSvc.close();
      }
    } finally {
      await stack.close();
    }
  });

  it('缺口2：三端拒绝缺data或引用错配的伪成功、manual-entry-required不报已定位、图谱失败不报可查询', async () => {
    // 1. 前端 dispatchAction 拒绝缺 data、缺 project、focus 同项目错 attempt/epoch/jumpRef 与伪可执行流程
    const fakeReplyBridge = (replyObj: Record<string, unknown>) => async (payload: string) => {
      const req = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
      return Buffer.from(JSON.stringify({ version: 1, requestId: req.requestId, ...replyObj }), 'utf8').toString('base64');
    };
    const noData = await dispatchAction('project.check', { projectId: 'proj-1', rootBindingId: 'root-1' }, {
      bridge: fakeReplyBridge({ ok: true }),
    });
    expect(noData).toMatchObject({ ok: false, code: 'invalid-response' });

    const wrongAttempt = await dispatchAction('board.focus', {
      projectId: 'proj-1', rootBindingId: 'root-1', runId: 'run-1', taskId: 'task-1', attemptId: 'att-1', ownerEpoch: 1, jumpRef: 'jump-1',
    }, {
      bridge: fakeReplyBridge({
        ok: true,
        data: {
          project: { projectId: 'proj-1', rootBindingId: 'root-1' },
          ref: { projectId: 'proj-1', runId: 'run-1', taskId: 'task-1', attemptId: 'att-wrong' },
          ownerEpoch: 1, jumpRef: 'jump-1', focusState: 'focused-isolated',
        },
      }),
    });
    expect(wrongAttempt).toMatchObject({ ok: false, code: 'invalid-response' });

    const spoofWorkflow = await dispatchAction('workbench.state', {
      projectId: 'proj-1', rootBindingId: 'root-1', mode: 'real',
    }, {
      bridge: fakeReplyBridge({
        ok: true,
        data: {
          mode: 'real',
          project: { projectId: 'proj-1', rootBindingId: 'root-1' },
          projects: [],
          configured: true,
          workflow: { state: 'ready', actionable: true, reasonCode: 'ok' },
          readiness: { state: 'checked', graph: 'queryable', workflow: 'unverified', tools: [], blockers: [] },
          templates: [],
          inventory: { state: 'disconnected', guidance: 'install-or-open-magpie' },
          serena: { managedBy: 'independent', state: 'unverified' },
          board: [],
        },
      }),
    });
    expect(spoofWorkflow).toMatchObject({ ok: false, code: 'invalid-response' });

    // 2. 后端 service.ts 拦截处理器返回的同项目错配引用（attemptId / ownerEpoch / jumpRef）
    const svcHome = await scratchDir('bt-mismatch-svc-');
    const badSvc = await serveWorkbench(svcHome, {}, {
      desktop: {
        async focusOrigin(params) {
          return {
            ok: true,
            data: {
              project: { projectId: params.projectId, rootBindingId: params.rootBindingId },
              ref: { projectId: params.projectId, runId: params.runId, taskId: params.taskId, attemptId: 'att-different' },
              ownerEpoch: params.ownerEpoch,
              jumpRef: params.jumpRef,
              focusState: 'focused-isolated',
            },
          };
        },
      },
    });
    try {
      const svcBridge = async (payload: string) => {
        const s = connect(badSvc.socketPath);
        try {
          const itLines = createInterface({ input: s })[Symbol.asyncIterator]();
          const rd = async () => JSON.parse((await itLines.next()).value ?? '');
          const ch = await rd();
          const k = await fs.readFile(join(svcHome, 'workbench.key'));
          const pr = createHmac('sha256', k).update(`baton:${IPC_VERSION}:${ch.challenge}`).digest('hex');
          s.write(`${JSON.stringify({ version: IPC_VERSION, action: 'hello', proof: pr })}\n`);
          await rd();
          s.write(`${Buffer.from(payload, 'base64').toString('utf8')}\n`);
          return Buffer.from(JSON.stringify(await rd()), 'utf8').toString('base64');
        } finally {
          s.destroy();
        }
      };
      const svcRejected = await dispatchAction('board.focus', {
        projectId: 'proj-1', rootBindingId: 'root-1', runId: 'run-1', taskId: 'task-1', attemptId: 'att-1', ownerEpoch: 1, jumpRef: 'jump-1',
      }, { bridge: svcBridge });
      expect(svcRejected).toMatchObject({ ok: false, code: 'invalid-response' });
    } finally {
      await badSvc.close();
    }

    // 3. UI 端：manual-entry-required 必须明确提示未自动跳转；图谱 failed 绝不误报可查询
    const stack = await createIsolatedStack({
      manualFocusAttemptId: 'att-wait-alpha',
      graphRunExitCode: 2,
    });
    try {
      const { root } = createDomRoot();
      await mount(root as never, stack.bridge, {
        initialProjects: [
          { projectId: stack.projAlpha.projectId, rootBindingId: stack.projAlpha.rootBindingId, label: '隔离样例项目 Alpha' },
        ],
      } as never);
      // 触发图谱检查并确认建图，替身返回 exit=2 -> graph='failed'
      root.querySelector('button[data-action="project.check"]')?.click();
      await vi.waitFor(() => expect(root.querySelector('input[data-confirm="prepare-graph"]')).not.toBeNull());
      root.querySelector('input[data-confirm="prepare-graph"]')?.click();
      root.querySelector('button[data-action="project.prepare-graph"]')?.click();
      await vi.waitFor(() => expect(root.querySelector('[data-status="failed"]')).not.toBeNull());
      expect(root.textContent).not.toContain('图谱现已可查询');

      // 切到看板点击返回原会话 -> 返回 manual-entry-required，不得显示「已定位至原会话」
      root.querySelector('button[data-view="board"]')?.click();
      await vi.waitFor(() => expect(root.querySelector('button[data-focus-attempt="att-wait-alpha"]')).not.toBeNull());
      root.querySelector('button[data-focus-attempt="att-wait-alpha"]')?.click();
      await vi.waitFor(() => expect(root.querySelector('[data-focus-outcome="manual"]')).not.toBeNull());
      expect(root.textContent).not.toContain('已定位至原会话');
      expect(root.textContent).toContain('未自动跳转');
    } finally {
      await stack.close();
    }
  });

  it('缺口3：资源/图谱/团队确认严格绑定原预览与修订、异步换模板不覆写且键盘切页异步取数后保持活DOM有效焦点', async () => {
    let releaseSlowPkgPreview: (() => void) | undefined;
    const slowPkgGate = new Promise<void>(resolve => { releaseSlowPkgPreview = resolve; });
    const stack = await createIsolatedStack({
      delayAction(action, params) {
        if (action === 'team.preview' && params.sourceKind === 'package') return slowPkgGate;
      },
    });
    try {
      const { doc, root } = createDomRoot();
      await mount(root as never, stack.bridge, {
        initialProjects: [
          { projectId: stack.projAlpha.projectId, rootBindingId: stack.projAlpha.rootBindingId, label: '隔离样例项目 Alpha' },
        ],
      } as never);

      // 1. 键盘切页触发异步 workbench.state 后，activeElement 必须仍在当前活 DOM 树内（不是被移除的旧节点）
      const setupTab = root.querySelector('button[data-view="setup"]');
      expect(setupTab).not.toBeNull();
      setupTab!.focus();
      setupTab!.dispatchEvent(new LightEvent('keydown', { key: 'ArrowRight' }));
      await vi.waitFor(() => expect(root.querySelector('button[data-select-template="tpl-review-duo"]')).not.toBeNull());
      expect(doc.activeElement?.getAttribute('data-view')).toBe('team');
      expect(isContainedIn(root, doc.activeElement)).toBe(true);

      // 2. 团队预览异步换来源/模板：发起慢 package 预览后立刻切 local 预览，放行慢 package 不得覆盖 local
      root.querySelector('button[data-select-template="tpl-review-duo"]')?.click();
      root.querySelector('button[data-action="team.preview-package"]')?.click();
      root.querySelector('button[data-action="team.preview-local"]')?.click();
      await vi.waitFor(() => expect(root.querySelector('[data-team-preview="local"]')).not.toBeNull());
      releaseSlowPkgPreview!();
      await flushMicrotasks(20);
      expect(root.querySelector('[data-team-preview="local"]')).not.toBeNull();
      expect(root.querySelector('[data-team-preview="package"]')).toBeNull();
      // 勾选确认后重新预览或切换模板，旧确认必须自动失效
      for (const box of root.querySelectorAll('input[data-confirm-item]')) box.click();
      expect(root.querySelector('button[data-action="team.apply"]')?.disabled).toBe(false);
      root.querySelector('button[data-action="team.preview-local"]')?.click();
      await vi.waitFor(() => expect(root.querySelector('[data-team-preview="local"]')).not.toBeNull());
      expect(root.querySelector('button[data-action="team.apply"]')?.disabled).toBe(true);

      // 3. 图谱确认绑定原指纹：勾选后重新检查得到新指纹，旧勾选必须失效
      root.querySelector('button[data-view="setup"]')?.click();
      root.querySelector('button[data-action="project.check"]')?.click();
      await vi.waitFor(() => expect(root.querySelector('input[data-confirm="prepare-graph"]')).not.toBeNull());
      root.querySelector('input[data-confirm="prepare-graph"]')?.click();
      expect(root.querySelector('button[data-action="project.prepare-graph"]')?.disabled).toBe(false);
      // 再次检查产生新 head -> 新指纹，必须重置勾选并重新禁用按钮
      root.querySelector('button[data-action="project.check"]')?.click();
      await vi.waitFor(() => expect(root.querySelector('button[data-action="project.prepare-graph"]')?.disabled).toBe(true));

      // 4. 资源确认绑定原修订与操作：勾选 distribute(r1) 后后端变为 applied(r2/restore)，刷新后旧勾选必须失效
      root.querySelector('button[data-view="resources"]')?.click();
      await vi.waitFor(() => expect(root.querySelector('input[data-confirm-resource="mcp:github:claude"]')).not.toBeNull());
      root.querySelector('input[data-confirm-resource="mcp:github:claude"]')?.click();
      expect(root.querySelector('button[data-apply-resource="mcp:github:claude"]')?.disabled).toBe(false);
      // 模拟外部修订变更：github 变为已挂载 applied(r2)，操作从 distribute 变 restore
      stack.mutateGithubResource(true, false);
      root.querySelector('button[data-action="workbench.state"]')?.click();
      await vi.waitFor(() => expect(root.textContent).toContain('r2'));
      expect(root.querySelector('input[data-confirm-resource="mcp:github:claude"]')?.checked).toBe(false);
      expect(root.querySelector('button[data-apply-resource="mcp:github:claude"]')?.disabled).toBe(true);
    } finally {
      await stack.close();
    }
  });
});
