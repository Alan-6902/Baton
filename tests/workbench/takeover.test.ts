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
import { evaluateDemoTakeoverPreview, validateDemoTakeoverConfirm } from '../../desktop/ui/takeover.js';
import type { Approval, ProjectRef } from '../../src/workbench/contracts.js';
import { IPC_VERSION } from '../../src/workbench/ipc.js';
import { runNative } from '../../src/workbench/serena/cli.js';
import type { SerenaFacts } from '../../src/workbench/serena/inventory.js';
import { resumeDesired, type ResumeDesiredInput, type ResumeProjectEntry } from '../../src/workbench/serena/resume.js';
import { loadRuntimeLock } from '../../src/workbench/serena/runtime.js';
import {
  applyTakeover,
  confirmTakeoverPlan,
  confirmTakeoverRollback,
  createTakeoverDesktopHandlers,
  planTakeover,
  rollbackTakeover,
  type OwnerFacts,
  type PostHandoffChange,
  type TakeoverPlan,
} from '../../src/workbench/serena/takeover.js';
import { serveWorkbench } from '../../src/workbench/service.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LOCK = JSON.parse(await fs.readFile(join(ROOT, 'desktop', 'runtime.lock.json'), 'utf8'));
const GO_BINARY = execFileSync('/bin/sh', ['-c', 'command -v go'], { encoding: 'utf8' }).trim();
const trashDirs: string[] = [];

afterAll(async () => {
  for (const dir of trashDirs.splice(0)) {
    await fs.rename(dir, join(homedir(), '.Trash', `baton-takeover-${Date.now()}-${basename(dir)}`)).catch(() => {});
  }
});

async function scratchDir(prefix: string): Promise<string> {
  const raw = await fs.mkdtemp(`/tmp/${prefix}`);
  const canonical = await fs.realpath(raw);
  trashDirs.push(canonical);
  return canonical;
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

function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function makeProjectRef(projectId: string, canonicalRoot: string): ProjectRef {
  return Object.freeze({
    projectId,
    rootBindingId: `root-${sha256Hex(canonicalRoot)}`,
  });
}

function makeReadyFacts(project: ProjectRef, overrides?: Partial<SerenaFacts>): SerenaFacts {
  const base: SerenaFacts = {
    readOnly: true,
    mutations: 0,
    rootState: 'valid',
    project,
    overall: 'ready',
    reasonCode: 'verified',
    admission: {
      state: 'registered',
      port: 39301,
      desiredState: 'running',
      languages: ['typescript'],
      serviceLabel: 'com.baton.serena.project.alpha',
      preservedRecord: true,
    },
    process: { state: 'running', observedVia: 'trusted-probe' },
    hostConnection: {
      state: 'connected',
      hosts: [{ host: 'claude', state: 'connected', configuredPort: 39301 }],
    },
    semantics: { state: 'available' },
  };
  return Object.freeze({ ...base, ...overrides });
}

function makeValidOwnerFacts(project: ProjectRef, canonicalRoot: string, overrides?: Partial<OwnerFacts>): OwnerFacts {
  const base: OwnerFacts = {
    schemaVersion: 1,
    activeOwner: 'proxy-rs',
    ownerEpoch: 3,
    cliOwner: 'proxy-rs',
    cliBinaryRef: 'isolated://cli/legacy-serena-native',
    candidateBatonExecutorRef: 'isolated://baton/serena-manager-drill',
    loginResumeItems: [
      {
        id: 'login-resume-main',
        label: 'com.proxy-rs.serena.resume',
        owner: 'proxy-rs',
        enabled: true,
        targetExecutorRef: 'isolated://cli/legacy-serena-native',
      },
    ],
    projectServiceLabels: [
      {
        root: canonicalRoot,
        projectId: project.projectId,
        serviceLabel: 'com.baton.serena.project.alpha',
        port: 39301,
        desiredState: 'running',
        owner: 'proxy-rs',
      },
    ],
    stopWriteProof: {
      verifiedBy: 'independent-audit',
      legacyVersion: '0.9.42-stopwrite',
      startupWriteDisabled: true,
      restartWillNotOverwrite: true,
      updateWillNotOverwrite: true,
      evidenceDigest: sha256Hex(`audit:${project.rootBindingId}`),
      issuedForRootBindingId: project.rootBindingId,
    },
    prestateSnapshot: {
      snapshotId: 'snap-pre-001',
      capturedAt: 1_760_000_000_000,
      digest: sha256Hex(`snapshot:${canonicalRoot}`),
      verified: true,
      preservesRegistry: true,
      preservesPorts: true,
      preservesDesiredState: true,
      preservesIndexes: true,
      preservesLocks: true,
      preservesWhitelist: true,
    },
    preservedState: {
      registryDigest: sha256Hex('registry-v1'),
      ports: [39301],
      desiredStates: { [project.projectId]: 'running' },
      indexDigests: [sha256Hex('index-alpha')],
      lockDigests: [sha256Hex('lock-alpha')],
      whitelistRoots: [canonicalRoot],
    },
  };
  return Object.freeze({ ...base, ...overrides });
}

function allPlanChecks(plan: TakeoverPlan): string[] {
  return plan.requiredChecks.map(c => c.id);
}

// ---------------------------------------------------------------------------
// 极简无 GUI 轻 DOM 与本地 Unix Socket 客户端（仅用于隔离测试）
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
  preventDefault(): void { this.defaultPrevented = true; }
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

async function flushUi(): Promise<void> {
  for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 10));
}

async function createSocketBridge(home: string, socketPath: string): Promise<{
  call(payload: string): Promise<string>;
  close(): Promise<void>;
}> {
  const key = await fs.readFile(join(home, 'workbench.key'));
  const socket: Socket = connect(socketPath);
  const rl = createInterface({ input: socket });
  const queue: string[] = [];
  let waiter: ((line: string) => void) | null = null;
  rl.on('line', line => {
    if (waiter) {
      const resolve = waiter;
      waiter = null;
      resolve(line);
    } else {
      queue.push(line);
    }
  });
  const nextLine = () => queue.length > 0
    ? Promise.resolve(queue.shift()!)
    : new Promise<string>(resolve => { waiter = resolve; });

  const challengeMsg = JSON.parse(await nextLine()) as { challenge: string };
  const proof = createHmac('sha256', key).update(`baton:${IPC_VERSION}:${challengeMsg.challenge}`).digest('hex');
  socket.write(`${JSON.stringify({ version: IPC_VERSION, action: 'hello', proof })}\n`);
  const ack = JSON.parse(await nextLine()) as { ok: boolean };
  if (!ack.ok) throw new Error('handshake-failed');

  return {
    async call(payload: string): Promise<string> {
      const decoded = Buffer.from(payload, 'base64').toString('utf8');
      socket.write(`${decoded}\n`);
      const reply = await nextLine();
      return Buffer.from(reply, 'utf8').toString('base64');
    },
    async close(): Promise<void> {
      rl.close();
      socket.destroy();
    },
  };
}

describe('oneManager', () => {
  it('无停写证明、伪造或导入证明、旧版重启更新可覆写、双管理双恢复、旧应用包依赖与未验证快照均阻断仅预览', async () => {
    const root = '/tmp/baton-t21-block-alpha';
    const project = makeProjectRef('proj-tk-block', root);
    const facts = makeReadyFacts(project);

    // 1. 缺少旧方停写证明：仅允许预览，不可确认切换
    const noProof = planTakeover(facts, makeValidOwnerFacts(project, root, { stopWriteProof: undefined }));
    expect(noProof.previewOnly).toBe(true);
    expect(noProof.confirmable).toBe(false);
    expect(noProof.reasonCode).toBe('missing-stop-write-proof');
    expect(noProof.isolatedDrill).toBe(true);
    expect(noProof.realExecutionEnabled).toBe(false);

    // 2. UI/CLI/环境变量/单纯导入包等不可信证明一律拒绝
    for (const source of ['ui-flag', 'cli-flag', 'env-var', 'imported-bundle', 'unknown'] as const) {
      const badProofOwner = makeValidOwnerFacts(project, root, {
        stopWriteProof: {
          verifiedBy: source,
          legacyVersion: '0.9.42',
          startupWriteDisabled: true,
          restartWillNotOverwrite: true,
          updateWillNotOverwrite: true,
          evidenceDigest: sha256Hex(`fake:${source}`),
          issuedForRootBindingId: project.rootBindingId,
        },
      });
      const plan = planTakeover(facts, badProofOwner);
      expect(plan.previewOnly).toBe(true);
      expect(plan.confirmable).toBe(false);
      expect(plan.reasonCode).toBe('unverified-stop-write-proof');
    }

    // 3. 旧版重启或更新可再次覆写 CLI / 登录恢复项必须阻断
    const restartRisk = planTakeover(facts, makeValidOwnerFacts(project, root, {
      stopWriteProof: {
        ...makeValidOwnerFacts(project, root).stopWriteProof!,
        restartWillNotOverwrite: false,
      },
    }));
    expect(restartRisk.confirmable).toBe(false);
    expect(restartRisk.reasonCode).toBe('legacy-reassert-risk');

    const updateRisk = planTakeover(facts, makeValidOwnerFacts(project, root, {
      stopWriteProof: {
        ...makeValidOwnerFacts(project, root).stopWriteProof!,
        updateWillNotOverwrite: false,
      },
    }));
    expect(updateRisk.confirmable).toBe(false);
    expect(updateRisk.reasonCode).toBe('legacy-reassert-risk');

    // 4. 双恢复项与恢复项/逐项目服务标识混淆必须阻断
    const dualResume = planTakeover(facts, makeValidOwnerFacts(project, root, {
      loginResumeItems: [
        { id: 'r1', label: 'com.proxy-rs.serena.resume', owner: 'proxy-rs', enabled: true, targetExecutorRef: 'isolated://cli/old' },
        { id: 'r2', label: 'local.baton.serena.resume', owner: 'baton', enabled: true, targetExecutorRef: 'isolated://baton/new' },
      ],
    }));
    expect(dualResume.confirmable).toBe(false);
    expect(dualResume.dualResumeDetected).toBe(true);
    expect(dualResume.reasonCode).toBe('dual-resume-items-detected');

    const labelCollision = planTakeover(facts, makeValidOwnerFacts(project, root, {
      loginResumeItems: [
        { id: 'r1', label: 'com.baton.serena.project.alpha', owner: 'proxy-rs', enabled: true, targetExecutorRef: 'isolated://cli/old' },
      ],
    }));
    expect(labelCollision.confirmable).toBe(false);
    expect(labelCollision.reasonCode).toBe('service-label-collision');

    // 5. 双管理权、依赖 Proxy RS App 包、未验证快照与尝试解锁真实执行均阻断
    const dualOwner = planTakeover(facts, makeValidOwnerFacts(project, root, { activeOwner: 'both' }));
    expect(dualOwner.confirmable).toBe(false);
    expect(dualOwner.reasonCode).toBe('dual-manager-detected');

    const appBundleDep = planTakeover(facts, makeValidOwnerFacts(project, root, {
      candidateBatonExecutorRef: '/Applications/Proxy RS.app/Contents/Resources/serena-native',
    }));
    expect(appBundleDep.confirmable).toBe(false);
    expect(appBundleDep.reasonCode).toBe('legacy-app-bundle-dependency');

    const badSnapshot = planTakeover(facts, makeValidOwnerFacts(project, root, {
      prestateSnapshot: { ...makeValidOwnerFacts(project, root).prestateSnapshot!, verified: false },
    }));
    expect(badSnapshot.confirmable).toBe(false);
    expect(badSnapshot.reasonCode).toBe('unverified-prestate-snapshot');

    const tryReal = planTakeover(facts, makeValidOwnerFacts(project, root, { realExecutionRequested: true }));
    expect(tryReal.confirmable).toBe(false);
    expect(tryReal.reasonCode).toBe('real-management-disabled');

    // 6. 阻断计划绝不能获得确认，也不能凭伪造 Approval 进入 applyTakeover
    const blockedConfirm = confirmTakeoverPlan(noProof, { approved: true, decision: 'approve', acknowledgedChecks: ['isolated-drill-only'] });
    expect(blockedConfirm.ok).toBe(false);
    const fakeApproval: Approval = Object.freeze({ action: 'apply-takeover', target: project.rootBindingId, fingerprint: noProof.fingerprint });
    const forcedApply = await applyTakeover(noProof, fakeApproval);
    expect(forcedApply.status).toBe('rejected');
    expect(forcedApply.realEffectApplied).toBe(false);
    expect(forcedApply.mutations).toBe(0);
  });

  it('正例交接演练逐步验证单管理权与唯一恢复项、沿用原登记端口索引锁白名单且隔离目录零写入', async () => {
    const lock = await loadRuntimeLock();
    expect(lock).toMatchObject({ status: 'guidance-only', installable: false, artifacts: [] });

    const sandbox = await scratchDir('baton-t21-pos-');
    const stateDir = join(sandbox, 'state');
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(join(stateDir, 'registry.json'), '{"schemaVersion":1,"services":[]}\n', { mode: 0o600 });
    await fs.writeFile(join(stateDir, 'exemptions.json'), '{"schemaVersion":1,"roots":[]}\n', { mode: 0o600 });
    const beforeTree = await snapshotTree(sandbox);

    const project = makeProjectRef('proj-tk-ok', sandbox);
    const facts = makeReadyFacts(project);
    const owner = makeValidOwnerFacts(project, sandbox);

    const plan = planTakeover(facts, owner);
    expect(plan.previewOnly).toBe(false);
    expect(plan.confirmable).toBe(true);
    expect(plan.stopWriteVerified).toBe(true);
    expect(plan.singleOwnerVerified).toBe(true);
    expect(plan.dualResumeDetected).toBe(false);
    expect(plan.prestateSnapshotVerified).toBe(true);
    expect(plan.isolatedDrill).toBe(true);
    expect(plan.realExecutionEnabled).toBe(false);
    expect(plan.mutations).toBe(0);
    expect(plan.steps).toEqual([
      'verify-previous-stop-write',
      'snapshot-prestate',
      'handover-cli',
      'handover-login-resume',
      'enable-baton-owner',
    ]);
    expect(plan.rollbackOrder).toEqual([
      'revoke-baton-owner',
      'restore-previous-login-resume',
      'restore-previous-cli',
      'verify-single-owner-restored',
    ]);

    const issued = confirmTakeoverPlan(plan, {
      approved: true,
      decision: 'approve',
      acknowledgedChecks: allPlanChecks(plan),
    });
    expect(issued.ok).toBe(true);
    if (!issued.ok) throw new Error('expected takeover approval');

    const receipt = await applyTakeover(plan, issued.approval);
    expect(receipt.status).toBe('drill-validated');
    expect(receipt.reasonCode).toBe('isolated-drill-only');
    expect(receipt.isolatedDrill).toBe(true);
    expect(receipt.realExecutionEnabled).toBe(false);
    expect(receipt.realEffectApplied).toBe(false);
    expect(receipt.mutations).toBe(0);
    expect(receipt.desiredStatePreserved).toBe(true);
    expect(receipt.singleOwnerInvariantHeld).toBe(true);
    expect(receipt.dualWriteDetected).toBe(false);
    expect(receipt.dualResumeDetected).toBe(false);
    expect(receipt.resultingOwner).toBe('baton');
    expect(receipt.resultingCliOwner).toBe('baton');
    expect(receipt.resultingOwnerEpoch).toBe(owner.ownerEpoch + 1);
    expect(receipt.completedSteps).toEqual(plan.steps);
    expect(receipt.stepTrace.length).toBe(5);
    expect(receipt.stepTrace.every(s => s.singleOwnerInvariantHeld && s.activeWriters <= 1 && s.enabledResumeCount <= 1)).toBe(true);
    expect(receipt.preservedState).toEqual(owner.preservedState);

    // 隔离目录操作前后零写入
    expect(await snapshotTree(sandbox)).toEqual(beforeTree);
  });

  it('交接任一步骤中断或旧版反扑立即暂停保快照，逆序回退先撤新权再复旧方、保留后续合法改动且支持失败再恢复', async () => {
    const root = '/tmp/baton-t21-interrupt';
    const project = makeProjectRef('proj-tk-int', root);
    const facts = makeReadyFacts(project);
    const owner = makeValidOwnerFacts(project, root);

    // 1. 逐个中断点演练：每一步中断均暂停且绝不双管理/双恢复，且均可经逆序回退恢复旧方单权
    for (const failStep of [
      'verify-previous-stop-write',
      'snapshot-prestate',
      'handover-cli',
      'handover-login-resume',
      'enable-baton-owner',
    ]) {
      const plan = planTakeover(facts, owner);
      const issued = confirmTakeoverPlan(plan, { approved: true, decision: 'approve', acknowledgedChecks: allPlanChecks(plan) });
      expect(issued.ok).toBe(true);
      if (!issued.ok) throw new Error('expected approval');

      const paused = await applyTakeover(plan, issued.approval, { injectFailureAtStep: failStep });
      expect(paused.status).toBe('paused-for-rollback');
      expect(paused.failedStep).toBe(failStep);
      expect(paused.singleOwnerInvariantHeld).toBe(true);
      expect(paused.dualWriteDetected).toBe(false);
      expect(paused.dualResumeDetected).toBe(false);
      expect(paused.preservedState).toEqual(owner.preservedState);

      const rbConfirm = confirmTakeoverRollback(paused, {
        approved: true,
        decision: 'approve',
        acknowledgedChecks: ['revoke-new-owner-first', 'preserve-post-handoff-changes', 'isolated-drill-only'],
      });
      expect(rbConfirm.ok).toBe(true);
      if (!rbConfirm.ok) throw new Error('expected rollback approval');

      const rb = await rollbackTakeover(paused, rbConfirm.approval);
      expect(rb.ok).toBe(true);
      expect(rb.status).toBe('drill-validated');
      expect(rb.singleOwnerInvariantHeld).toBe(true);
      expect(rb.dualResumeDetected).toBe(false);
      expect(rb.restoredOwner).toBe('proxy-rs');
      expect(rb.mutations).toBe(0);
      expect(rb.realEffectApplied).toBe(false);
    }

    // 2. 交接途中检测到旧版重启反扑：立即暂停并阻断为 legacy-reassert-risk
    const reassertPlan = planTakeover(facts, owner);
    const reassertGrant = confirmTakeoverPlan(reassertPlan, { approved: true, decision: 'approve', acknowledgedChecks: allPlanChecks(reassertPlan) });
    expect(reassertGrant.ok).toBe(true);
    if (!reassertGrant.ok) throw new Error('expected reassertGrant');
    const reasserted = await applyTakeover(reassertPlan, reassertGrant.approval, {
      async inspectCurrent() {
        return { legacyReasserted: true };
      },
    });
    expect(reasserted.status).toBe('paused-for-rollback');
    expect(reasserted.reasonCode).toBe('legacy-reassert-risk');
    expect(reasserted.singleOwnerInvariantHeld).toBe(true);

    // 3. 完整交接后产生合法后续更改：逆序回退先撤新权再复旧方，保留后续合法更改且不覆盖
    const fullPlan = planTakeover(facts, owner);
    const fullGrant = confirmTakeoverPlan(fullPlan, { approved: true, decision: 'approve', acknowledgedChecks: allPlanChecks(fullPlan) });
    expect(fullGrant.ok).toBe(true);
    if (!fullGrant.ok) throw new Error('expected fullGrant');
    const fullReceipt = await applyTakeover(fullPlan, fullGrant.approval);
    expect(fullReceipt.status).toBe('drill-validated');

    const postChanges: PostHandoffChange[] = [
      { changeId: 'chg-1', projectId: project.projectId, kind: 'desired-state', owner: 'baton', summary: '用户主动停用 proj-tk-int' },
    ];
    // 3a. 先模拟回退中途失败：停在安全零双写暂停态并标记 retryable=true
    const rbFailGrant = confirmTakeoverRollback(fullReceipt, {
      approved: true,
      decision: 'approve',
      acknowledgedChecks: ['revoke-new-owner-first', 'preserve-post-handoff-changes', 'isolated-drill-only'],
    });
    expect(rbFailGrant.ok).toBe(true);
    if (!rbFailGrant.ok) throw new Error('expected rbFailGrant');
    const rbFailed = await rollbackTakeover(fullReceipt, rbFailGrant.approval, {
      injectRollbackFailureAtStep: 'restore-previous-cli',
      async inspectCurrent() {
        return { activeOwner: 'baton', postHandoffChanges: postChanges };
      },
    });
    expect(rbFailed.ok).toBe(false);
    expect(rbFailed.reasonCode).toBe('rollback-failed-paused');
    expect(rbFailed.retryable).toBe(true);
    expect(rbFailed.singleOwnerInvariantHeld).toBe(true);
    expect(rbFailed.dualResumeDetected).toBe(false);
    expect(rbFailed.rollbackStepsExecuted[0]).toBe('revoke-baton-owner');

    // 3b. 再次确认后重试回退：严格先撤新权再复旧方，并完整保留后续合法更改
    const rbRetryGrant = confirmTakeoverRollback(fullReceipt, {
      approved: true,
      decision: 'approve',
      acknowledgedChecks: ['revoke-new-owner-first', 'preserve-post-handoff-changes', 'isolated-drill-only'],
    });
    expect(rbRetryGrant.ok).toBe(true);
    if (!rbRetryGrant.ok) throw new Error('expected rbRetryGrant');
    const rbSuccess = await rollbackTakeover(fullReceipt, rbRetryGrant.approval, {
      async inspectCurrent() {
        return { activeOwner: 'none', postHandoffChanges: postChanges };
      },
    });
    expect(rbSuccess.ok).toBe(true);
    expect(rbSuccess.rollbackStepsExecuted).toEqual([
      'revoke-baton-owner',
      'restore-previous-login-resume',
      'restore-previous-cli',
      'verify-single-owner-restored',
    ]);
    expect(rbSuccess.preservedPostChanges).toEqual(postChanges);
    expect(rbSuccess.restoredOwner).toBe('proxy-rs');

    // 3c. 存在不可安全合并的冲突后续变更时，拒绝静默覆盖
    const conflictPlan = planTakeover(facts, owner);
    const conflictGrant = confirmTakeoverPlan(conflictPlan, { approved: true, decision: 'approve', acknowledgedChecks: allPlanChecks(conflictPlan) });
    expect(conflictGrant.ok).toBe(true);
    if (!conflictGrant.ok) throw new Error('expected conflictGrant');
    const conflictReceipt = await applyTakeover(conflictPlan, conflictGrant.approval);
    const rbConfGrant = confirmTakeoverRollback(conflictReceipt, {
      approved: true,
      decision: 'approve',
      acknowledgedChecks: ['revoke-new-owner-first', 'preserve-post-handoff-changes', 'isolated-drill-only'],
    });
    expect(rbConfGrant.ok).toBe(true);
    if (!rbConfGrant.ok) throw new Error('expected rbConfGrant');
    const rbConf = await rollbackTakeover(conflictReceipt, rbConfGrant.approval, {
      async inspectCurrent() {
        return {
          activeOwner: 'baton',
          postHandoffChanges: [
            { changeId: 'chg-conflict', projectId: project.projectId, kind: 'port', owner: 'external-unverified', conflict: true, summary: '外部端口变更冲突' },
          ],
        };
      },
    });
    expect(rbConf.ok).toBe(false);
    expect(rbConf.reasonCode).toBe('post-handoff-change-conflict');
  });

  it('错归属、过期伪造重放凭据、精确逐项确认（拒重复多余非法与未知决策）及并发互斥全部拒绝', async () => {
    const root = '/tmp/baton-t21-sec';
    const project = makeProjectRef('proj-tk-sec', root);
    const facts = makeReadyFacts(project);
    const owner = makeValidOwnerFacts(project, root);

    // 1. 精确逐项确认：重复项、多余项、缺项、未知决策、取消均不批准
    const pChecks = planTakeover(facts, owner);
    const reqChecks = allPlanChecks(pChecks);
    // 重复勾选项（原数组长度不同或去重后碰巧相等）
    const dupRes = confirmTakeoverPlan(pChecks, { approved: true, decision: 'approve', acknowledgedChecks: [...reqChecks, reqChecks[0]!] });
    expect(dupRes).toMatchObject({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });

    const pExtra = planTakeover(facts, owner);
    const extraRes = confirmTakeoverPlan(pExtra, { approved: true, decision: 'approve', acknowledgedChecks: [...allPlanChecks(pExtra), 'extra-check'] });
    expect(extraRes).toMatchObject({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });

    const pUnknownDec = planTakeover(facts, owner);
    const unknownDec = confirmTakeoverPlan(pUnknownDec, { approved: true, decision: 'yes', acknowledgedChecks: allPlanChecks(pUnknownDec) });
    expect(unknownDec).toMatchObject({ ok: false, status: 'rejected', reasonCode: 'permission-denied' });

    const pCancel = planTakeover(facts, owner);
    const cancelled = confirmTakeoverPlan(pCancel, { approved: false, cancelled: true, decision: 'cancel' });
    expect(cancelled).toMatchObject({ ok: false, status: 'cancelled', reasonCode: 'cancelled' });
    // 取消后同 plan 不可复活
    const reviveCancel = confirmTakeoverPlan(pCancel, { approved: true, decision: 'approve', acknowledgedChecks: allPlanChecks(pCancel) });
    expect(reviveCancel).toMatchObject({ ok: false, status: 'rejected', reasonCode: 'stale-plan' });

    // 2. 相同事实再次预览淘汰旧 planId，旧 plan 不可确认
    const p1 = planTakeover(facts, owner);
    const p2 = planTakeover(facts, owner);
    expect(p1.planId).not.toBe(p2.planId);
    expect(p1.fingerprint).toBe(p2.fingerprint);
    const staleOld = confirmTakeoverPlan(p1, { approved: true, decision: 'approve', acknowledgedChecks: allPlanChecks(p1) });
    expect(staleOld).toMatchObject({ ok: false, status: 'rejected', reasonCode: 'stale-plan' });

    // 3. 伪造 Approval 与重放一次性 Approval 拒绝
    const forged: Approval = Object.freeze({ action: 'apply-takeover', target: project.rootBindingId, fingerprint: p2.fingerprint });
    const forgedApply = await applyTakeover(p2, forged);
    expect(forgedApply.status).toBe('rejected');
    expect(forgedApply.reasonCode).toBe('forged-approval');

    const grant2 = confirmTakeoverPlan(p2, { approved: true, decision: 'approve', acknowledgedChecks: allPlanChecks(p2) });
    expect(grant2.ok).toBe(true);
    if (!grant2.ok) throw new Error('expected grant2');
    const first = await applyTakeover(p2, grant2.approval);
    expect(first.status).toBe('drill-validated');
    const replay = await applyTakeover(p2, grant2.approval);
    expect(replay.status).toBe('rejected');
    expect(replay.reasonCode).toBe('approval-replayed');

    // 4. 错归属回退拒绝
    const rbGrant = confirmTakeoverRollback(first, {
      approved: true,
      decision: 'approve',
      acknowledgedChecks: ['revoke-new-owner-first', 'preserve-post-handoff-changes', 'isolated-drill-only'],
    });
    expect(rbGrant.ok).toBe(true);
    if (!rbGrant.ok) throw new Error('expected rbGrant');
    const wrongOwnerRb = await rollbackTakeover(first, rbGrant.approval, {
      async inspectCurrent() {
        return { activeOwner: 'unknown' };
      },
    });
    expect(wrongOwnerRb.ok).toBe(false);
    expect(wrongOwnerRb.reasonCode).toBe('wrong-owner');

    // 5. 同目标并发交接互斥拒绝
    const pConc1 = planTakeover(facts, owner);
    const gConc1 = confirmTakeoverPlan(pConc1, { approved: true, decision: 'approve', acknowledgedChecks: allPlanChecks(pConc1) });
    const pConc2 = planTakeover(facts, owner);
    const gConc2 = confirmTakeoverPlan(pConc2, { approved: true, decision: 'approve', acknowledgedChecks: allPlanChecks(pConc2) });
    expect(gConc1.ok && gConc2.ok).toBe(true);
    if (!gConc1.ok || !gConc2.ok) throw new Error('expected concurrent grants');

    const concGate: { entered: (() => void) | null; release: (() => void) | null } = { entered: null, release: null };
    let holdOnce = true;
    const entered = new Promise<void>(r => { concGate.entered = r; });
    const held = applyTakeover(pConc1, gConc1.approval, {
      async inspectCurrent() {
        if (holdOnce) {
          holdOnce = false;
          concGate.entered?.();
          await new Promise<void>(r => { concGate.release = r; });
        }
        return {};
      },
    });
    await entered;
    const concRejected = await applyTakeover(pConc2, gConc2.approval);
    expect(concRejected.status).toBe('rejected');
    expect(concRejected.reasonCode).toBe('concurrent-takeover');
    concGate.release?.();
    const heldDone = await held;
    expect(heldDone.status).toBe('drill-validated');
  });

  it('RF4登录恢复：仅恢复已核实运行项，主动停用不唤醒，离线/缺失/无权限/未知不注销不清空，防双恢复与重复登录', async () => {
    // 1. 默认无参调用安全拒绝，不扫本机
    const noSource = await resumeDesired();
    expect(noSource.ok).toBe(false);
    expect(noSource.reasonCode).toBe('no-trusted-source');
    expect(noSource.realEffectApplied).toBe(false);
    expect(noSource.mutations).toBe(0);

    const rootRun = '/tmp/baton-t21-res-run';
    const projRun = makeProjectRef('proj-res-run', rootRun);
    const batonOwner = makeValidOwnerFacts(projRun, rootRun, {
      activeOwner: 'baton',
      cliOwner: 'baton',
      loginResumeItems: [
        {
          id: 'baton-login-resume',
          label: 'local.baton.serena.resume',
          owner: 'baton',
          enabled: true,
          targetExecutorRef: 'isolated://baton/serena-manager-drill',
        },
      ],
    });

    const projects: ResumeProjectEntry[] = [
      {
        projectId: 'proj-running',
        root: rootRun,
        serviceLabel: 'com.baton.serena.project.running',
        port: 39311,
        admissionState: 'registered',
        desiredState: 'running',
        volumeState: 'online',
        rootState: 'verified',
        permissionsOk: true,
        hasWhitelist: false,
        hasIndexes: true,
        hasLocks: true,
      },
      {
        projectId: 'proj-stopped',
        root: '/tmp/baton-t21-res-stop',
        serviceLabel: 'com.baton.serena.project.stopped',
        port: 39312,
        admissionState: 'registered',
        desiredState: 'stopped',
        volumeState: 'online',
        rootState: 'verified',
        permissionsOk: true,
        hasWhitelist: true,
        hasIndexes: true,
        hasLocks: true,
      },
      {
        projectId: 'proj-offline',
        root: '/Volumes/ExtDisk/proj-offline',
        serviceLabel: 'com.baton.serena.project.offline',
        port: 39313,
        admissionState: 'registered',
        desiredState: 'running',
        volumeState: 'offline',
        rootState: 'missing',
        permissionsOk: true,
        hasWhitelist: true,
        hasIndexes: true,
        hasLocks: true,
      },
      {
        projectId: 'proj-missing',
        root: '/tmp/baton-t21-res-missing',
        serviceLabel: 'com.baton.serena.project.missing',
        port: 39314,
        admissionState: 'registered',
        desiredState: 'running',
        volumeState: 'online',
        rootState: 'missing',
        permissionsOk: true,
        hasWhitelist: false,
        hasIndexes: true,
        hasLocks: true,
      },
      {
        projectId: 'proj-noperm',
        root: '/tmp/baton-t21-res-noperm',
        serviceLabel: 'com.baton.serena.project.noperm',
        port: 39315,
        admissionState: 'registered',
        desiredState: 'running',
        volumeState: 'online',
        rootState: 'permission-denied',
        permissionsOk: false,
        hasWhitelist: false,
        hasIndexes: true,
        hasLocks: true,
      },
      {
        projectId: 'proj-unknown',
        root: '/tmp/baton-t21-res-unknown',
        serviceLabel: 'com.baton.serena.project.unknown',
        port: 39316,
        admissionState: 'unknown',
        desiredState: 'unknown',
        volumeState: 'online',
        rootState: 'unknown',
        permissionsOk: true,
        hasWhitelist: true,
        hasIndexes: true,
        hasLocks: true,
      },
    ];

    // 2. 双恢复项、引用旧 App 包或请求真实执行一律阻断且 0 唤醒
    const dualInput: ResumeDesiredInput = {
      loginSessionId: 'login-dual-1',
      owner: {
        ...batonOwner,
        loginResumeItems: [
          ...batonOwner.loginResumeItems,
          { id: 'old-resume', label: 'com.proxy-rs.serena.resume', owner: 'proxy-rs', enabled: true, targetExecutorRef: 'isolated://cli/old' },
        ],
      },
      projects,
    };
    const dualRes = await resumeDesired(dualInput);
    expect(dualRes.ok).toBe(false);
    expect(dualRes.reasonCode).toBe('dual-resume-items-detected');
    expect(dualRes.wokenProjects).toEqual([]);

    const realReq = await resumeDesired({ loginSessionId: 'login-real-1', owner: batonOwner, projects, realExecutionRequested: true });
    expect(realReq.ok).toBe(false);
    expect(realReq.reasonCode).toBe('real-management-disabled');

    // 3. 隔离正例：仅已核实运行项入 wokenProjects，主动停用不唤醒，异常项全部保留原端口/索引/锁/白名单且不注销
    const okRes = await resumeDesired({ loginSessionId: 'login-ok-1', owner: batonOwner, projects });
    expect(okRes.ok).toBe(true);
    expect(okRes.status).toBe('drill-validated');
    expect(okRes.isolatedDrill).toBe(true);
    expect(okRes.realExecutionEnabled).toBe(false);
    expect(okRes.realEffectApplied).toBe(false);
    expect(okRes.mutations).toBe(0);
    expect(okRes.uniqueLoginResumeLabel).toBe('local.baton.serena.resume');
    expect(okRes.wokenProjects.map(p => p.projectId)).toEqual(['proj-running']);
    expect(okRes.wokenProjects[0]).toMatchObject({ decision: 'drill-would-resume', realStarted: false, preservedPort: 39311 });
    expect(okRes.skippedProjects.map(p => p.projectId)).toEqual(['proj-stopped']);
    expect(okRes.skippedProjects[0]).toMatchObject({ decision: 'skipped-stopped', reasonCode: 'intentionally-stopped', preservedDesiredState: 'stopped', preservedWhitelist: true });
    expect(okRes.preservedProjects.map(p => p.projectId)).toEqual(['proj-offline', 'proj-missing', 'proj-noperm', 'proj-unknown']);
    expect(okRes.preservedProjects.every(p => !p.unregistered && !p.cleared && p.preservedIndexes && p.preservedLocks)).toBe(true);

    // 4. 重复登录恢复幂等拦截
    const dupLogin = await resumeDesired({ loginSessionId: 'login-ok-1', owner: batonOwner, projects });
    expect(dupLogin.ok).toBe(false);
    expect(dupLogin.reasonCode).toBe('duplicate-login-resume');
    expect(dupLogin.wokenProjects).toEqual([]);
  });

  it('CLI、交付桌面适配服务与桌面 UI 交接面板行为一致，默认服务双拒，演练 UI 零真实调用且文档齐全', async () => {
    // 1. 交付文档检查
    const docText = await fs.readFile(join(ROOT, 'docs', 'workbench', 'serena-handoff.md'), 'utf8');
    expect(docText).toContain('# 交接及回退');
    expect(docText).toContain('isSerenaSender');
    expect(docText).toContain('逆序');
    expect(docText).toContain('未迁入');

    // 2. 默认未绑定 serveWorkbench 对 serena.takeover.preview 与 serena.takeover.confirm 双拒 action-unavailable
    const defHome = await scratchDir('baton-t21-defsvc-');
    const defSvc = await serveWorkbench(defHome, {});
    const defClient = await createSocketBridge(defHome, defSvc.socketPath);
    try {
      const sendRaw = async (action: string, params: Record<string, unknown>) => {
        const req = Buffer.from(JSON.stringify({ version: IPC_VERSION, requestId: randomUUID(), action, params })).toString('base64');
        return JSON.parse(Buffer.from(await defClient.call(req), 'base64').toString('utf8')) as Record<string, unknown>;
      };
      expect(await sendRaw('serena.takeover.preview', {
        projectId: 'proj-1',
        rootBindingId: 'root-1',
        operation: 'plan-takeover',
      })).toMatchObject({ ok: false, code: 'action-unavailable' });
      expect(await sendRaw('serena.takeover.confirm', {
        projectId: 'proj-1',
        rootBindingId: 'root-1',
        operation: 'apply-takeover',
        previewId: 'tkp-default-1',
        previewFingerprint: 'a'.repeat(64),
        decision: 'approve',
        acknowledgedChecks: ['isolated-drill-only'],
      })).toMatchObject({ ok: false, code: 'action-unavailable' });
    } finally {
      await defClient.close();
      await defSvc.close();
    }

    // 3. CLI、交付桌面适配服务与挂载 UI 同事实对照（缺停写证明阻断 + 合成完整证明正例演练）
    const sandbox = await scratchDir('baton-t21-parity-');
    const homeDir = join(sandbox, 'home');
    await fs.mkdir(homeDir, { recursive: true, mode: 0o700 });
    const project = makeProjectRef('proj-tk-ui', sandbox);
    let includeProof = false;
    const inspectFacts = async () => makeReadyFacts(project);
    const inspectOwner = async () => makeValidOwnerFacts(project, sandbox, includeProof ? {} : { stopWriteProof: undefined });

    // CLI 缺停写证明拒绝且不回显不受信参数
    const canary = 'SECRET_TK_CANARY_88';
    const cliErr: string[] = [];
    const badFlagCode = await runNative(['takeover-preview', `--${canary}`], { stderr: l => cliErr.push(l) });
    expect(badFlagCode).not.toBe(0);
    expect(cliErr.join('\n')).not.toContain(canary);

    cliErr.length = 0;
    const blockedCliCode = await runNative(['takeover-preview', '--root', sandbox], {
      takeover: { inspectFacts, inspectOwner },
      stderr: l => cliErr.push(l),
    });
    expect(blockedCliCode).toBe(3);
    expect(cliErr.join('\n')).toContain('missing-stop-write-proof');

    // 真实隔离桌面服务 + 交付层适配器 createTakeoverDesktopHandlers + 轻 DOM UI
    const deliveredTakeover = createTakeoverDesktopHandlers([
      { projectId: project.projectId, rootBindingId: project.rootBindingId, root: sandbox, inspectFacts, inspectOwner },
    ]);
    const svc = await serveWorkbench(homeDir, {}, {
      desktop: {
        async workbenchState(params) {
          return {
            ok: true,
            data: {
              mode: 'real',
              project: { projectId: params.projectId, rootBindingId: params.rootBindingId },
              projects: [{ projectId: project.projectId, rootBindingId: project.rootBindingId, label: '交接演练项目' }],
              configured: false,
              workflow: { state: 'not-integrated', actionable: false, reasonCode: 'workflow-not-connected' },
              readiness: { state: 'checked', files: 42, graph: 'queryable', workflow: 'unverified', tools: [], blockers: [] },
              templates: [],
              inventory: { state: 'disconnected', guidance: 'install-or-open-magpie' },
              serena: { managedBy: 'independent', state: 'unverified' },
              board: [],
            },
          };
        },
        ...deliveredTakeover,
      },
    });
    const client = await createSocketBridge(homeDir, svc.socketPath);
    try {
      const uiDoc = new LightDocument();
      const uiRoot = uiDoc.createElement('div');
      await mount(uiRoot, client.call, {
        initialProjects: [{ projectId: project.projectId, rootBindingId: project.rootBindingId, label: '交接演练项目' }],
      });
      uiRoot.querySelector('[role="tab"][data-view="serena"]')!.click();
      await flushUi();

      // 缺停写证明时 UI 交接预览明确阻断，不显示批准按钮
      const tkPrevBtn = uiRoot.querySelector('button[data-takeover-op="apply-takeover"]');
      expect(tkPrevBtn).not.toBeNull();
      tkPrevBtn!.click();
      await flushUi();
      expect(uiRoot.querySelector('[data-takeover-confirmable="false"]')).not.toBeNull();
      expect(uiRoot.textContent).toContain('missing-stop-write-proof');
      expect(uiRoot.querySelector('button[data-action="takeover.confirm-approve"]')).toBeNull();

      // 补齐合成停写证明：CLI 与 UI 同事实均允许隔离演练确认
      includeProof = true;
      const cliOut: string[] = [];
      const okCliCode = await runNative(['takeover', '--root', sandbox, '--json'], {
        takeover: { inspectFacts, inspectOwner },
        confirmTakeover: async p => ({ approved: true, decision: 'approve', acknowledgedChecks: allPlanChecks(p) }),
        stdout: l => cliOut.push(l),
        stderr: l => cliErr.push(l),
      });
      expect(okCliCode).toBe(0);
      expect(JSON.parse(cliOut.join('\n'))).toMatchObject({ status: 'drill-validated', realEffectApplied: false, mutations: 0 });

      tkPrevBtn!.click();
      await flushUi();
      expect(uiRoot.querySelector('[data-takeover-confirmable="true"]')).not.toBeNull();
      const checks = uiRoot.querySelectorAll('input[data-confirm-takeover]');
      expect(checks.length).toBeGreaterThanOrEqual(4);
      for (const cb of checks) cb.click();
      const approveBtn = uiRoot.querySelector('button[data-action="takeover.confirm-approve"]');
      expect(approveBtn).not.toBeNull();
      expect(approveBtn!.disabled).toBe(false);
      approveBtn!.click();
      await flushUi();
      expect(uiRoot.querySelector('[data-takeover-outcome="drill-validated"]')).not.toBeNull();

      // 真实隔离 socket 路径：交接完成后可经交付适配器演练逆序回退，且重复预览/取消/重复项/多余项均不可绕过
      const sendTk = async (action: string, params: Record<string, unknown>) => {
        const req = Buffer.from(JSON.stringify({ version: IPC_VERSION, requestId: randomUUID(), action, params })).toString('base64');
        return JSON.parse(Buffer.from(await client.call(req), 'base64').toString('utf8')) as Record<string, unknown>;
      };

      // CLI 错 --root 必须直接拒为 wrong-root
      cliErr.length = 0;
      const wrongRootCli = await runNative(['takeover-preview', '--root', '/tmp/baton-t21-other-root'], {
        takeover: { inspectFacts, inspectOwner },
        stderr: l => cliErr.push(l),
      });
      expect(wrongRootCli).toBe(3);
      expect(cliErr.join('\n')).toContain('wrong-root');

      // 重复预览淘汰旧 previewId；重复勾选项与额外勾选项均拒为 permission-denied；取消后不复活
      const sp1 = await sendTk('serena.takeover.preview', { projectId: project.projectId, rootBindingId: project.rootBindingId, operation: 'apply-takeover' });
      const sp2 = await sendTk('serena.takeover.preview', { projectId: project.projectId, rootBindingId: project.rootBindingId, operation: 'apply-takeover' });
      const sd1 = sp1.data as { previewId: string; previewFingerprint: string; requiredChecks: Array<{ id: string }> };
      const sd2 = sp2.data as { previewId: string; previewFingerprint: string; requiredChecks: Array<{ id: string }> };
      expect(sd1.previewId).not.toBe(sd2.previewId);
      expect(await sendTk('serena.takeover.confirm', {
        projectId: project.projectId, rootBindingId: project.rootBindingId, operation: 'apply-takeover',
        previewId: sd1.previewId, previewFingerprint: sd1.previewFingerprint, decision: 'approve',
        acknowledgedChecks: sd1.requiredChecks.map(c => c.id),
      })).toMatchObject({ ok: false, code: 'stale-preview' });

      const ids2 = sd2.requiredChecks.map(c => c.id);
      expect(await sendTk('serena.takeover.confirm', {
        projectId: project.projectId, rootBindingId: project.rootBindingId, operation: 'apply-takeover',
        previewId: sd2.previewId, previewFingerprint: sd2.previewFingerprint, decision: 'approve',
        acknowledgedChecks: [...ids2.slice(0, -1), ids2[0]],
      })).toMatchObject({ ok: false, code: 'permission-denied' });

      const spCancel = await sendTk('serena.takeover.preview', { projectId: project.projectId, rootBindingId: project.rootBindingId, operation: 'apply-takeover' });
      const sdCancel = spCancel.data as { previewId: string; previewFingerprint: string; requiredChecks: Array<{ id: string }> };
      expect(await sendTk('serena.takeover.confirm', {
        projectId: project.projectId, rootBindingId: project.rootBindingId, operation: 'apply-takeover',
        previewId: sdCancel.previewId, previewFingerprint: sdCancel.previewFingerprint, decision: 'cancel',
        acknowledgedChecks: [],
      })).toMatchObject({ ok: true, data: { outcome: 'cancelled', reasonCode: 'cancelled' } });
      expect(await sendTk('serena.takeover.confirm', {
        projectId: project.projectId, rootBindingId: project.rootBindingId, operation: 'apply-takeover',
        previewId: sdCancel.previewId, previewFingerprint: sdCancel.previewFingerprint, decision: 'approve',
        acknowledgedChecks: sdCancel.requiredChecks.map(c => c.id),
      })).toMatchObject({ ok: false, code: 'stale-preview' });

      // 对前面 UI 成功演练的交接执行交付适配层逆序回退预览与确认，回退后再预览应无回执可回退
      const rbPrev = await sendTk('serena.takeover.preview', { projectId: project.projectId, rootBindingId: project.rootBindingId, operation: 'rollback-takeover' });
      const rbData = rbPrev.data as { confirmable: boolean; previewId: string; previewFingerprint: string; requiredChecks: Array<{ id: string }> };
      expect(rbPrev.ok).toBe(true);
      expect(rbData.confirmable).toBe(true);
      const rbDone = await sendTk('serena.takeover.confirm', {
        projectId: project.projectId, rootBindingId: project.rootBindingId, operation: 'rollback-takeover',
        previewId: rbData.previewId, previewFingerprint: rbData.previewFingerprint, decision: 'approve',
        acknowledgedChecks: rbData.requiredChecks.map(c => c.id),
      });
      expect(rbDone).toMatchObject({ ok: true, data: { outcome: 'drill-validated', singleOwnerInvariantHeld: true, dualResumeDetected: false, mutations: 0 } });
      const rbAgain = await sendTk('serena.takeover.preview', { projectId: project.projectId, rootBindingId: project.rootBindingId, operation: 'rollback-takeover' });
      expect((rbAgain.data as { confirmable: boolean; reasonCode: string })).toMatchObject({ confirmable: false, reasonCode: 'no-rollback-receipt' });
    } finally {
      await client.close();
      await svc.close();
    }

    // 4. demo 模式演练 UI 零真实调用且严格遵循精确逐项匹配 + 拒绝未知决策
    const demoPrevBlocked = evaluateDemoTakeoverPreview({ project: { projectId: 'demo-p', rootBindingId: 'demo-r' } }, 'apply-takeover', 1);
    expect(demoPrevBlocked.confirmable).toBe(false);
    expect(demoPrevBlocked.reasonCode).toBe('missing-stop-write-proof');

    const demoPrevReady = evaluateDemoTakeoverPreview(
      { project: { projectId: 'demo-p', rootBindingId: 'demo-r' }, takeoverProofReady: true },
      'apply-takeover',
      2,
    );
    expect(demoPrevReady.confirmable).toBe(true);
    const demoIds = demoPrevReady.requiredChecks.map((c: { id: string }) => c.id);
    expect(validateDemoTakeoverConfirm(demoPrevReady, 'approve', [...demoIds, demoIds[0]])).toMatchObject({ outcome: 'rejected' });
    expect(validateDemoTakeoverConfirm(demoPrevReady, 'unknown-decision', demoIds)).toMatchObject({ outcome: 'rejected' });
    expect(validateDemoTakeoverConfirm(demoPrevReady, 'cancel', [])).toMatchObject({ outcome: 'cancelled' });
    expect(validateDemoTakeoverConfirm(demoPrevReady, 'approve', demoIds)).toMatchObject({ outcome: 'drill-validated', realEffectApplied: false, mutations: 0 });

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
    await flushUi();
    demoRoot.querySelector('button[data-takeover-op="apply-takeover"]')!.click();
    await flushUi();
    expect(demoRoot.querySelector('[data-takeover-confirmable="false"]')).not.toBeNull();
    expect(demoRoot.querySelector('button[data-action="takeover.confirm-approve"]')).toBeNull();
    expect(demoRealCalls).toBe(0);
  }, 60_000);

  it('真实无缓存 Go 子进程执行全量 desktop 测试（含既有 26 子测试与新增交接 Bridge 校验）全部通过', () => {
    const minimum = `-mmacosx-version-min=${LOCK.minimumSystemVersion}`;
    const result = spawnSync(
      GO_BINARY,
      ['-C', join(ROOT, 'desktop'), 'test', '-count=1', '-v', './...'],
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
      'TestDetached/两次启动只有一个窗口管理者',
      'TestWindowBoundary/窗口资源内嵌且与固定清单一致',
      'TestWindowBoundary/协议常量与包内布局符合版本锁',
      'TestActionScope/GoBridge直连真实独立Node服务验证默认受控状态与安全拒绝',
      'TestStalePreview/30000文件可预览且30001与非法数拒绝',
      'TestStalePreview/D3返工：Bridge核验精确必勾项拒绝矛盾投影假成功与重复预览重连不复活',
      'TestTakeoverBridgeConfirm/交接预览与逐项确认阻断未停写伪成功重复额外及重放断线不复活',
    ]) {
      expect(result.stdout).toContain(`--- PASS: ${sub} (`);
    }
    expect(result.stdout).not.toMatch(/--- (FAIL|SKIP):/);
  }, 200_000);
});
