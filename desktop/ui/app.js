// 窗口主入口：首次加载严格只经 Bridge.Call 发送一次固定健康请求；兼容极简壳挂载与完整桌面工作台交互。
import {
  BUILTIN_APP_ICONS,
  createDefaultAppIconState,
  DEFAULT_APP_ICON_ID,
  describeAppIcon,
  renderAppearance,
} from './appearance.js';
import { createSidebar } from './workspace-sidebar.js';
import { renderBoard } from './board.js';
import {
  callWailsBridge,
  createDemoSnapshot,
  dispatchAction,
  el,
  IPC_VERSION,
  messageForCode,
  requestId,
} from './commands.js';
import { renderDevices } from './devices.js';
import { renderFlow } from './flow.js';
import { renderKnowledge } from './knowledge.js';
import { renderSetup } from './onboarding.js';
import { renderResources } from './resources.js';
import { evaluateDemoSerenaPreview, renderSerena, validateDemoSerenaConfirm } from './serena.js';
import { renderSync } from './sync.js';
import { evaluateDemoTakeoverPreview, validateDemoTakeoverConfirm } from './takeover.js';
import { renderTeam } from './team.js';

const STATES = Object.freeze({
  connecting: '正在连接本机任务服务…',
  connected: '已连接本机任务服务',
  unavailable: '暂时无法连接本机任务服务',
});

const PRIMARY_VIEWS = Object.freeze([
  { id: 'setup', label: '概览' },
  { id: 'team', label: '团队模板' },
  { id: 'flow', label: '工作流说明' },
  { id: 'resources', label: '资源中心' },
  { id: 'board', label: '待办与评审' },
  { id: 'serena', label: 'Serena 管理' },
  { id: 'knowledge', label: '知识来源' },
  { id: 'sync', label: '私人同步' },
  { id: 'devices', label: '设备切换' },
]);

const VIEWS = Object.freeze([
  ...PRIMARY_VIEWS,
  { id: 'appearance', label: '应用图标' },
]);

const VIEW_REQUIRED_CAPABILITIES = Object.freeze({
  setup: Object.freeze(['project.check']),
  team: Object.freeze(['team.preview', 'team.apply']),
  flow: Object.freeze([]),
  resources: Object.freeze(['resource.apply']),
  board: Object.freeze(['review.start', 'board.focus']),
  serena: Object.freeze(['serena.preview', 'serena.confirm']),
  knowledge: Object.freeze(['sync.state', 'knowledge.preview', 'knowledge.confirm']),
  sync: Object.freeze(['sync.state', 'sync.connect', 'sync.action']),
  devices: Object.freeze(['sync.state', 'devices.action']),
  appearance: Object.freeze([]),
});

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * 原创 16×16 线性导航图标（描边 1.6，零外部素材，零 innerHTML）。
 * @param {any} doc
 * @param {string} viewId
 * @returns {any}
 */
function navIconSvg(doc, viewId) {
  const create = typeof doc.createElementNS === 'function'
    ? (/** @type {string} */ tag) => doc.createElementNS(SVG_NS, tag)
    : (/** @type {string} */ tag) => doc.createElement(tag);
  const svg = create('svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'nav-ic');

  const add = (/** @type {string} */ tag, /** @type {Record<string, string>} */ attrs) => {
    const node = create(tag);
    node.setAttribute('fill', 'none');
    node.setAttribute('stroke', 'currentColor');
    node.setAttribute('stroke-width', '1.6');
    node.setAttribute('stroke-linecap', 'round');
    node.setAttribute('stroke-linejoin', 'round');
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.appendChild(node);
  };

  switch (viewId) {
    case 'setup':
      add('rect', { x: '2.5', y: '2.5', width: '4.5', height: '4.5', rx: '1.1' });
      add('rect', { x: '9', y: '2.5', width: '4.5', height: '4.5', rx: '1.1' });
      add('rect', { x: '2.5', y: '9', width: '4.5', height: '4.5', rx: '1.1' });
      add('rect', { x: '9', y: '9', width: '4.5', height: '4.5', rx: '1.1' });
      break;
    case 'team':
      add('circle', { cx: '6', cy: '5.3', r: '2.2' });
      add('path', { d: 'M2.3 13c.4-2.1 1.9-3.3 3.7-3.3s3.3 1.2 3.7 3.3' });
      add('path', { d: 'M10.4 3.8a2 2 0 0 1 0 3.6' });
      add('path', { d: 'M11.5 9.9c1.2.3 2.1 1.2 2.4 3.1' });
      break;
    case 'flow':
      add('circle', { cx: '4', cy: '4', r: '1.5' });
      add('circle', { cx: '4', cy: '12', r: '1.5' });
      add('circle', { cx: '12', cy: '8', r: '1.5' });
      add('path', { d: 'M5.5 4.7L10.5 7.2' });
      add('path', { d: 'M5.5 11.3L10.5 8.8' });
      break;
    case 'resources':
      add('path', { d: 'M8 2.4L13.5 5.4 8 8.4 2.5 5.4Z' });
      add('path', { d: 'M2.5 8.3L8 11.3 13.5 8.3' });
      add('path', { d: 'M2.5 11L8 14 13.5 11' });
      break;
    case 'board':
      add('rect', { x: '2.5', y: '2.5', width: '11', height: '11', rx: '2' });
      add('path', { d: 'M5.2 6.3l1.3 1.3 2.3-2.4' });
      add('path', { d: 'M5.2 10.3h5.6' });
      break;
    case 'serena':
      add('path', { d: 'M5.4 4.5L2.2 8l3.2 3.5' });
      add('path', { d: 'M10.6 4.5L13.8 8l-3.2 3.5' });
      add('path', { d: 'M9 3.6L7 12.4' });
      break;
    case 'knowledge':
      add('path', { d: 'M2.5 3.6h3.8A1.7 1.7 0 0 1 8 5.3v7.5a1.5 1.5 0 0 0-1.5-1.3h-4V3.6Z' });
      add('path', { d: 'M13.5 3.6H9.7A1.7 1.7 0 0 0 8 5.3v7.5a1.5 1.5 0 0 1 1.5-1.3h4V3.6Z' });
      break;
    case 'sync':
      add('path', { d: 'M12.6 6.2A4.8 4.8 0 0 0 4 5.2' });
      add('path', { d: 'M4 3v2.5h2.5' });
      add('path', { d: 'M3.4 9.8A4.8 4.8 0 0 0 12 10.8' });
      add('path', { d: 'M12 13v-2.5H9.5' });
      break;
    default:
      add('path', { d: 'M2.2 10.8V4.2a1.2 1.2 0 0 1 1.2-1.2h6.8a1.2 1.2 0 0 1 1.2 1.2v1.6' });
      add('path', { d: 'M1.6 11h6.6' });
      add('rect', { x: '9.5', y: '6.2', width: '4.3', height: '6.8', rx: '1' });
      break;
  }
  return svg;
}

/**
 * 原创小型线性操作图标（14×14 / 15×15，描边 1.6）。
 * @param {any} doc
 * @param {'plus' | 'sync' | 'close' | 'folder'} kind
 * @param {string} [className]
 * @returns {any}
 */
function uiIconSvg(doc, kind, className = '') {
  const create = typeof doc.createElementNS === 'function'
    ? (/** @type {string} */ tag) => doc.createElementNS(SVG_NS, tag)
    : (/** @type {string} */ tag) => doc.createElement(tag);
  const svg = create('svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);

  const addPath = (/** @type {string} */ d) => {
    const p = create('path');
    p.setAttribute('d', d);
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '1.6');
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(p);
  };

  if (kind === 'plus') {
    addPath('M8 3.2v9.6');
    addPath('M3.2 8h9.6');
  } else if (kind === 'branch') {
    addPath('M4 3v8m0 0c0-5 8-2 8-7M6 13a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM14 3a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z');
  } else if (kind === 'home') {
    addPath('M2 7l6-5 6 5v7H2ZM7 14V9h2v5');
  } else if (kind === 'group') {
    addPath('M2 2v10h4M2 5h4M7 3h3l1 1h3v3H7ZM7 10h3l1 1h3v3H7Z');
  } else if (kind === 'sync') {
    addPath('M12.6 6.2A4.8 4.8 0 0 0 4 5.2');
    addPath('M4 3v2.5h2.5');
    addPath('M3.4 9.8A4.8 4.8 0 0 0 12 10.8');
    addPath('M12 13v-2.5H9.5');
  } else if (kind === 'close') {
    addPath('M4.5 4.5l7 7');
    addPath('M11.5 4.5l-7 7');
  } else {
    addPath('M2.2 4.6a1.2 1.2 0 0 1 1.2-1.2h2.8l1.2 1.3h5.2a1.2 1.2 0 0 1 1.2 1.2v5.4a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V4.6Z');
  }
  return svg;
}

/**
 * 构造无私库默认隔离视图快照（零网络、零凭据、零自动发布）。
 * @param {{ projectId: string, rootBindingId: string }} project
 */
function createDefaultPrivateSyncState(project) {
  return {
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
  };
}

/**
 * @param {any} root
 * @returns {boolean}
 */
function isDomContainer(root) {
  return Boolean(root && root.ownerDocument && typeof root.ownerDocument.createElement === 'function' && typeof root.replaceChildren === 'function');
}

const UNSELECTED_PROJECT_ID = 'proj-unselected';
const UNSELECTED_ROOT_BINDING_ID = 'root-unselected';

/**
 * 组合完整项目标识与规范根绑定键，避免同 projectId 不同 rootBindingId 混淆。
 * @param {string} projectId
 * @param {string} rootBindingId
 * @returns {string}
 */
function projectScopeKey(projectId, rootBindingId) {
  return `${projectId}::${rootBindingId}`;
}

/**
 * 为指定工作区创建全新未核实快照（不含任何旧项目团队、资源、运行或待办数据）。
 * @param {{ projectId: string, rootBindingId: string }} selected
 * @param {Array<{ projectId: string, rootBindingId: string, label: string }>} projects
 * @returns {any}
 */
function createUnverifiedProjectSnapshot(selected, projects) {
  return {
    mode: 'real',
    project: { projectId: selected.projectId, rootBindingId: selected.rootBindingId },
    projects: projects.map(p => ({ ...p })),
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
      installGuides: [
        { id: 'graphifyy', guidance: '核对 graphifyy 包和 graphify 命令；仅本地代码建图，确认后另行执行。', requiresApproval: true, state: 'preview' },
        { id: 'serena', guidance: '等待原生运行时核验；项目登记、启动和回环信任须单独确认。', requiresApproval: true, state: 'preview' },
        { id: 'magpie', guidance: '由原版 Magpie 管理模型与公共资源，先检查连接和宿主验证结果。', requiresApproval: true, state: 'preview' },
      ],
    },
    templates: [],
    activeTeam: undefined,
    inventory: { state: 'disconnected', guidance: 'install-or-open-magpie' },
    serena: { managedBy: 'independent', state: 'unverified' },
    run: undefined,
    board: [],
  };
}

/**
 * @param {Array<{ projectId: string, rootBindingId: string, label: string }>} projects
 * @returns {any}
 */
function createOfflineRealSnapshot(projects) {
  const primary = projects[0] ?? { projectId: UNSELECTED_PROJECT_ID, rootBindingId: UNSELECTED_ROOT_BINDING_ID };
  return createUnverifiedProjectSnapshot({ projectId: primary.projectId, rootBindingId: primary.rootBindingId }, projects);
}

/**
 * 判断节点是否在指定根容器内（同时兼容浏览器 DOM 与测试轻 DOM）。
 * @param {any} container
 * @param {any} node
 * @returns {boolean}
 */
function isWithinRoot(container, node) {
  let cur = node;
  while (cur) {
    if (cur === container) return true;
    cur = cur.parentNode ?? null;
  }
  return false;
}

/**
 * 捕获当前聚焦元素的稳定选择器，供整树重绘后恢复活 DOM 焦点。
 * @param {any} root
 * @param {any} active
 * @returns {string | null}
 */
function captureFocusSelector(root, active) {
  if (!active || active === root || !isWithinRoot(root, active)) return null;
  const attr = (/** @type {string} */ name) => (typeof active.getAttribute === 'function' ? active.getAttribute(name) : null);
  const view = attr('data-view');
  if (view) return `button[data-view="${view}"]`;
  const selectProj = attr('data-select-project');
  const rootBinding = attr('data-root-binding');
  if (selectProj && rootBinding) return `button[data-select-project="${selectProj}"][data-root-binding="${rootBinding}"]`;
  const removeProj = attr('data-remove-project');
  const removeBinding = attr('data-remove-binding');
  if (removeProj && removeBinding) return `button[data-remove-project="${removeProj}"][data-remove-binding="${removeBinding}"]`;
  const wsEntry = attr('data-workspace-entry');
  const actionVal = attr('data-action');
  if (wsEntry && actionVal) return `button[data-action="${actionVal}"][data-workspace-entry="${wsEntry}"]`;
  const pairs = [
    ['data-action', 'button'],
    ['data-nav', 'button'],
    ['data-goto-step', 'button'],
    ['data-goto-view', 'button'],
    ['data-select-template', 'button'],
    ['data-select-backend', 'button'],
    ['data-confirm', 'input'],
    ['data-confirm-item', 'input'],
    ['data-confirm-resource', 'input'],
    ['data-apply-resource', 'button'],
    ['data-focus-attempt', 'button'],
    ['data-serena-op', 'button'],
    ['data-confirm-serena', 'input'],
    ['data-takeover-op', 'button'],
    ['data-confirm-takeover', 'input'],
    ['data-orca-add', 'input'],
    ['data-orca-remove', 'input'],
    ['data-icon-id', 'button'],
    ['data-icon-filter', 'button'],
    ['data-open-appearance', 'button'],
  ];
  for (const [key, tag] of pairs) {
    const val = attr(key);
    if (val !== null) return `${tag}[${key}="${val}"]`;
  }
  if (active.id) return `#${active.id}`;
  return null;
}

/**
 * 生成图谱准备确认令牌（绑定完整项目、图谱状态与预览指纹）。
 * @param {{ projectId: string, rootBindingId: string }} proj
 * @param {any} readiness
 * @returns {string | null}
 */
function makeGraphConfirmToken(proj, readiness) {
  const fp = readiness?.graphPreviewFingerprint;
  if (!fp || (readiness.graph !== 'missing' && readiness.graph !== 'stale')) return null;
  return `${projectScopeKey(proj.projectId, proj.rootBindingId)}::${readiness.graph}::${fp}`;
}

/**
 * 生成团队逐项确认令牌（绑定完整项目、来源、模板、版本、预览指纹与条目序号）。
 * @param {{ projectId: string, rootBindingId: string }} proj
 * @param {any} preview
 * @param {number} idx
 * @returns {string}
 */
function makeTeamConfirmToken(proj, preview, idx) {
  return `${projectScopeKey(proj.projectId, proj.rootBindingId)}::${preview.source}::${preview.team.id}::${preview.team.version}::${preview.previewFingerprint}::${idx}`;
}

/**
 * 生成资源确认令牌（绑定完整项目、修订号、资源引用、当前状态与预期动作）。
 * @param {{ projectId: string, rootBindingId: string }} proj
 * @param {number} revision
 * @param {any} entry
 * @param {'distribute' | 'restore'} operation
 * @returns {string}
 */
function makeResourceConfirmToken(proj, revision, entry, operation) {
  const ref = entry.ref;
  return `${projectScopeKey(proj.projectId, proj.rootBindingId)}::r${revision}::${ref.kind}:${ref.id}:${ref.agent}::${entry.state}::${operation}`;
}

/**
 * 生成 Serena 原生逐项确认令牌（绑定完整项目、动作、预览指纹与核对项 ID）。
 * @param {{ projectId: string, rootBindingId: string }} proj
 * @param {any} preview
 * @param {string} checkId
 * @returns {string}
 */
function makeSerenaConfirmToken(proj, preview, checkId) {
  return `${projectScopeKey(proj.projectId, proj.rootBindingId)}::${preview.previewId ?? ''}::${preview.operation}::${preview.previewFingerprint}::${checkId}`;
}

/**
 * @param {{ textContent: string, dataset: Record<string, string> }} root
 * @param {keyof typeof STATES} state
 */
function renderPlain(root, state) {
  root.dataset.state = state;
  root.textContent = STATES[state];
}

/**
 * @param {any} root
 * @param {(payload: string) => Promise<string>} [bridge]
 * @param {...any} rest
 */
export async function mount(root, bridge = callWailsBridge, ...rest) {
  const domMode = isDomContainer(root);
  if (!domMode) {
    renderPlain(root, 'connecting');
    const id = requestId();
    try {
      const request = btoa(JSON.stringify({ version: IPC_VERSION, requestId: id, action: 'health', params: {} }));
      const reply = JSON.parse(atob(await bridge(request)));
      renderPlain(root, reply?.version === IPC_VERSION && reply.requestId === id && reply.ok === true ? 'connected' : 'unavailable');
    } catch {
      renderPlain(root, 'unavailable');
    }
    return;
  }

  /** @type {any} */
  const opts = rest[0] ?? {};
  const initialProjects = Array.isArray(opts.initialProjects) ? opts.initialProjects : [];

  // 支持只读 URL ?theme=light|dark 覆盖（配合 :root[data-theme="light|dark"]，不持久化）
  try {
    const search = globalThis.location?.search;
    if (typeof search === 'string' && search.length > 1) {
      const themeParam = new URLSearchParams(search).get('theme');
      if ((themeParam === 'light' || themeParam === 'dark') && root.ownerDocument?.documentElement?.dataset) {
        root.ownerDocument.documentElement.dataset.theme = themeParam;
      }
    }
  } catch {
    // 忽略测试环境无 location 的情况
  }

  /**
   * 为当前视图代次构造隔离的在途锁键，避免旧项目慢请求阻断或污染新项目控件。
   * @param {string} action
   * @param {...any} lockRest
   * @returns {string}
   */
  function scopedLockKey(action, ...lockRest) {
    const extra = lockRest[0] !== undefined && lockRest[0] !== '' ? `:${String(lockRest[0])}` : '';
    return `${state.viewToken}:${action}${extra}`;
  }

  /** @type {any} */
  const state = Object.assign({
    connection: 'connecting',
    mode: 'real',
    view: 'setup',
    setupStep: 1,
    viewToken: 0,
    stateRefreshToken: 0,
    teamPreviewToken: 0,
    serenaPreviewToken: 0,
    takeoverPreviewToken: 0,
    projectSyncState: 'unverified',
    inflight: new Set(),
    syncedProjects: new Set(),
    realSnapshot: createOfflineRealSnapshot(initialProjects),
    demoSnapshot: createDemoSnapshot(),
    selectedTemplateId: /** @type {any} */ (undefined),
    teamPreview: /** @type {any} */ (null),
    teamConfirmedTokens: new Set(),
    graphConfirmedToken: /** @type {string | null} */ (null),
    resourceConfirmedTokens: new Set(),
    serenaPreview: /** @type {any} */ (null),
    serenaOutcome: /** @type {any} */ (null),
    serenaConfirmedTokens: new Set(),
    takeoverPreview: /** @type {any} */ (null),
    takeoverOutcome: /** @type {any} */ (null),
    takeoverConfirmedTokens: new Set(),
    appIcon: createDefaultAppIconState(false),
    demoAppIcon: createDefaultAppIconState(true),
    appIconFilter: 'all',
    orcaModalOpen: false,
    orcaSyncPreview: /** @type {any} */ (null),
    orcaSelectedAddIds: new Set(),
    orcaSelectedRemoveIds: new Set(),
    privateSyncState: /** @type {any} */ (createDefaultPrivateSyncState(createOfflineRealSnapshot(initialProjects).project)),
    knowledgePreview: /** @type {any} */ (null),
    devicePreview: /** @type {any} */ (null),
    reviewBackend: 'local',
    focusOutcome: /** @type {any} */ (null),
    banner: /** @type {any} */ (null),
    get snapshot() {
      return state.mode === 'demo' ? state.demoSnapshot : state.realSnapshot;
    },
    get hasAuthorizedProject() {
      if (state.mode === 'demo') return true;
      const cur = state.realSnapshot.project;
      if (!cur || cur.projectId === UNSELECTED_PROJECT_ID || cur.rootBindingId === UNSELECTED_ROOT_BINDING_ID) {
        return false;
      }
      return (state.realSnapshot.projects ?? []).some((/** @type {any} */ p) => (
        p.projectId === cur.projectId && p.rootBindingId === cur.rootBindingId
      ));
    },
    /**
     * @param {string} action
     * @param {...any} busyRest
     */
    isBusy(action, ...busyRest) {
      if (action === 'workbench.state') {
        return state.inflight.has(scopedLockKey('workbench.state', String(state.stateRefreshToken)));
      }
      return state.inflight.has(scopedLockKey(action, busyRest[0]));
    },
    isTeamPreviewBusy(/** @type {string} */ sourceKind, /** @type {string} */ templateId) {
      return state.inflight.has(scopedLockKey('team.preview', `${sourceKind}:${templateId || ''}`));
    },
    graphConfirmToken() {
      const snap = state.snapshot;
      return makeGraphConfirmToken(snap.project, snap.readiness);
    },
    isGraphConfirmed() {
      const tok = state.graphConfirmToken();
      return tok !== null && state.graphConfirmedToken === tok;
    },
    teamConfirmToken(/** @type {any} */ preview, /** @type {number} */ idx) {
      return makeTeamConfirmToken(state.snapshot.project, preview, idx);
    },
    isTeamItemConfirmed(/** @type {any} */ preview, /** @type {number} */ idx) {
      return state.teamConfirmedTokens.has(makeTeamConfirmToken(state.snapshot.project, preview, idx));
    },
    resourceConfirmToken(/** @type {number} */ revision, /** @type {any} */ entry, /** @type {'distribute' | 'restore'} */ operation) {
      return makeResourceConfirmToken(state.snapshot.project, revision, entry, operation);
    },
    isResourceConfirmed(/** @type {number} */ revision, /** @type {any} */ entry, /** @type {'distribute' | 'restore'} */ operation) {
      return state.resourceConfirmedTokens.has(makeResourceConfirmToken(state.snapshot.project, revision, entry, operation));
    },
    serenaConfirmToken(/** @type {any} */ preview, /** @type {string} */ checkId) {
      return makeSerenaConfirmToken(state.snapshot.project, preview, checkId);
    },
    isSerenaCheckConfirmed(/** @type {any} */ preview, /** @type {string} */ checkId) {
      return state.serenaConfirmedTokens.has(makeSerenaConfirmToken(state.snapshot.project, preview, checkId));
    },
    takeoverConfirmToken(/** @type {any} */ preview, /** @type {string} */ checkId) {
      return `takeover::${makeSerenaConfirmToken(state.snapshot.project, preview, checkId)}`;
    },
    isTakeoverCheckConfirmed(/** @type {any} */ preview, /** @type {string} */ checkId) {
      return state.takeoverConfirmedTokens.has(`takeover::${makeSerenaConfirmToken(state.snapshot.project, preview, checkId)}`);
    },
    /**
     * 判断指定服务端动作在当前真实能力清单中是否未接入（未上报 capabilities 或演练模式时返回 false）。
     * @param {string} action
     * @returns {boolean}
     */
    isActionUnavailable(action) {
      if (state.mode === 'demo') return false;
      const caps = state.realSnapshot.capabilities;
      if (!Array.isArray(caps)) return false;
      return !caps.includes(action);
    },
    /**
     * 判断指定视图的核心后端动作是否均尚未接入本机服务。
     * @param {string} viewId
     * @returns {boolean}
     */
    isViewUnintegrated(viewId) {
      if (state.mode === 'demo') return false;
      const caps = state.realSnapshot.capabilities;
      if (!Array.isArray(caps)) return false;
      if (viewId === 'setup' && (state.realSnapshot.projects ?? []).length === 0) return false;
      const required = Object.prototype.hasOwnProperty.call(VIEW_REQUIRED_CAPABILITIES, viewId)
        ? VIEW_REQUIRED_CAPABILITIES[/** @type {keyof typeof VIEW_REQUIRED_CAPABILITIES} */ (viewId)]
        : [];
      if (!required || required.length === 0) return false;
      return required.every(act => !caps.includes(act));
    },
  });

  function currentProjectRef() {
    const p = state.snapshot.project;
    return { projectId: p.projectId, rootBindingId: p.rootBindingId };
  }

  function clearPendingConfirmations() {
    state.teamConfirmedTokens.clear();
    state.graphConfirmedToken = null;
    state.resourceConfirmedTokens.clear();
    state.serenaConfirmedTokens.clear();
    state.takeoverConfirmedTokens.clear();
  }

  function resetTransientSelection() {
    state.teamPreview = null;
    state.serenaPreview = null;
    state.serenaOutcome = null;
    state.takeoverPreview = null;
    state.takeoverOutcome = null;
    state.knowledgePreview = null;
    state.devicePreview = null;
    state.privateSyncState = createDefaultPrivateSyncState(state.snapshot.project);
    clearPendingConfirmations();
    state.focusOutcome = null;
  }

  /** @type {any} */
  let toastTimer = null;
  let toastRemainingMs = 0;
  let toastStartedAt = 0;
  let toastPaused = false;

  function clearToastTimer() {
    if (toastTimer !== null) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
  }

  function removeToastElement() {
    const existing = typeof root.querySelector === 'function' ? root.querySelector('[data-toast="true"]') : null;
    if (!existing) return;
    if (typeof existing.remove === 'function') {
      existing.remove();
      return;
    }
    if (Array.isArray(root.children)) {
      const idx = root.children.indexOf(existing);
      if (idx >= 0) root.children.splice(idx, 1);
      existing.parentNode = null;
      return;
    }
    renderApp();
  }

  function scheduleToastDismiss(/** @type {number} */ delayMs) {
    clearToastTimer();
    toastRemainingMs = delayMs;
    toastStartedAt = Date.now();
    toastPaused = false;
    const handle = setTimeout(() => {
      toastTimer = null;
      toastRemainingMs = 0;
      if (state.banner) {
        state.banner = null;
        removeToastElement();
      }
    }, delayMs);
    if (handle && typeof handle === 'object' && typeof handle.unref === 'function') {
      handle.unref();
    }
    toastTimer = handle;
  }

  function pauseToastTimer() {
    if (!state.banner || toastPaused || toastTimer === null) return;
    const elapsed = Date.now() - toastStartedAt;
    toastRemainingMs = Math.max(400, toastRemainingMs - elapsed);
    clearToastTimer();
    toastPaused = true;
  }

  function resumeToastTimer() {
    if (!state.banner || !toastPaused) return;
    scheduleToastDismiss(Math.max(400, toastRemainingMs));
  }

  function dismissToast() {
    clearToastTimer();
    toastRemainingMs = 0;
    toastPaused = false;
    state.banner = null;
  }

  function setBanner(/** @type {'info' | 'ok' | 'warn' | 'danger'} */ tone, /** @type {string} */ text) {
    state.banner = { tone, text };
    const duration = tone === 'warn' || tone === 'danger' ? 8000 : 3500;
    scheduleToastDismiss(duration);
  }

  /**
   * 对未接入的受控动作按普通提示呈现，不显示成系统故障。
   * @param {{ code?: string, message: string }} result
   */
  function setActionErrorBanner(result) {
    if (result.code === 'action-unavailable') {
      setBanner('info', messageForCode('action-unavailable'));
      return;
    }
    setBanner('warn', result.message);
  }

  /**
   * 更新真实工作区列表与当前选中项，并保留最近一次核实的 capabilities 列表。
   * @param {{ projectId: string, rootBindingId: string }} nextProject
   * @param {Array<any>} nextProjects
   * @param {Array<string> | undefined} nextCapabilities
   */
  function applyWorkspaceUpdate(nextProject, nextProjects, nextCapabilities = state.realSnapshot.capabilities) {
    const prev = state.realSnapshot.project;
    const projectChanged = prev.projectId !== nextProject.projectId || prev.rootBindingId !== nextProject.rootBindingId;
    if (projectChanged) {
      state.viewToken += 1;
      state.teamPreviewToken += 1;
      state.serenaPreviewToken += 1;
      state.takeoverPreviewToken += 1;
      resetTransientSelection();
      state.selectedTemplateId = undefined;
      state.projectSyncState = 'unverified';
      state.syncedProjects.delete(projectScopeKey(nextProject.projectId, nextProject.rootBindingId));
      const fresh = createUnverifiedProjectSnapshot(nextProject, nextProjects);
      if (Array.isArray(nextCapabilities)) {
        fresh.capabilities = [...nextCapabilities];
      }
      state.realSnapshot = fresh;
    } else {
      state.realSnapshot = {
        ...state.realSnapshot,
        project: { projectId: nextProject.projectId, rootBindingId: nextProject.rootBindingId },
        projects: nextProjects.map((/** @type {any} */ p) => ({ ...p })),
        ...(Array.isArray(nextCapabilities) ? { capabilities: [...nextCapabilities] } : {}),
      };
    }
  }

  const organizer = createSidebar(renderApp, message => setBanner('warn', message));
  const syncIntervalMs = 60_000;
  const importLimit = 500;
  let autoSyncing = false;
  let pendingReload = false;
  async function syncSidebar() {
    const idle = () => state.mode === 'real' && state.connection === 'connected'
      && !state.orcaModalOpen && !state.inflight.size && !root.ownerDocument.hidden;
    if (autoSyncing || !idle() || state.isActionUnavailable('workspace.orca.preview')
      || state.isActionUnavailable('workspace.orca.import')) return;
    autoSyncing = true;
    const token = state.viewToken;
    try {
      // 上次导入过程中切换过项目时，以服务端列表为准，不能回放旧项目的应答。
      if (pendingReload) {
        await loadInitialWorkspaces();
        if (!idle() || token !== state.viewToken) return;
        pendingReload = false;
      }
      const preview = await dispatchAction('workspace.orca.preview', {}, { bridge });
      if (!preview.ok || !idle() || token !== state.viewToken || preview.data.orcaState !== 'ready') return;
      const { candidates, previewId, truncated } = preview.data;
      // 与桥接层单次导入上限一致，超出的项目留到下次同步。
      const ids = status => candidates.filter(c => c.status === status).slice(0, importLimit).map(c => c.candidateId);
      const candidateIds = ids('new');
      const removeCandidateIds = truncated ? [] : ids('missing');
      if (!candidateIds.length && !removeCandidateIds.length) return;
      const result = await dispatchAction('workspace.orca.import', { previewId, candidateIds, removeCandidateIds }, { bridge });
      if (!result.ok || !idle() || token !== state.viewToken) {
        pendingReload = true;
        return;
      }
      const { project, projects } = result.data;
      const current = currentProjectRef();
      const selected = projects.find(p => p.rootBindingId === current.rootBindingId && p.projectId === current.projectId);
      applyWorkspaceUpdate(selected ? current : project, projects);
      renderApp();
      if (!selected && state.hasAuthorizedProject) await refreshState();
    } finally {
      autoSyncing = false;
    }
  }

  async function loadInitialWorkspaces() {
    if (state.mode !== 'real' || state.connection !== 'connected') return;
    const reqProj = currentProjectRef();
    const token = state.viewToken;
    const result = await dispatchAction(
      'workbench.state',
      { projectId: reqProj.projectId, rootBindingId: reqProj.rootBindingId, mode: 'real' },
      { bridge, inflight: state.inflight, lockKey: scopedLockKey('workbench.state', 'init') },
    );
    if (state.mode !== 'real' || state.viewToken !== token) return;
    if (result.ok && result.data) {
      state.realSnapshot = result.data;
      state.projectSyncState = 'synced';
      if (state.hasAuthorizedProject) {
        state.syncedProjects.add(projectScopeKey(result.data.project.projectId, result.data.project.rootBindingId));
      }
      renderApp();
    }
  }

  /**
   * 仅在视图代次、运行模式、项目 ID 与根绑定 ID 四者全部匹配时才允许落地异步结果。
   * @param {number} token
   * @param {string} mode
   * @param {{ projectId: string, rootBindingId: string }} proj
   * @returns {boolean}
   */
  function stillCurrent(token, mode, proj) {
    const cur = state.snapshot.project;
    return state.viewToken === token
      && state.mode === mode
      && cur.projectId === proj.projectId
      && cur.rootBindingId === proj.rootBindingId;
  }

  function guardAuthorizedRealAction() {
    if (state.connection !== 'connected') {
      setBanner('warn', messageForCode('service-unavailable'));
      renderApp();
      return false;
    }
    if (!state.hasAuthorizedProject) {
      setBanner('warn', '尚未绑定已授权项目，已阻止向本机任务服务发起请求。');
      renderApp();
      return false;
    }
    return true;
  }

  async function refreshState() {
    if (state.mode === 'demo') {
      setBanner('info', '隔离演练模式：已刷新本地合成样例状态，未触碰真实服务。');
      renderApp();
      return;
    }
    if (!guardAuthorizedRealAction()) return;
    const proj = currentProjectRef();
    const token = state.viewToken;
    state.stateRefreshToken += 1;
    const refreshSeq = state.stateRefreshToken;
    const teamTokenAtStart = state.teamPreviewToken;
    const serenaTokenAtStart = state.serenaPreviewToken;
    const takeoverTokenAtStart = state.takeoverPreviewToken;
    const lockKey = scopedLockKey('workbench.state', String(refreshSeq));
    state.projectSyncState = 'loading';
    const promise = dispatchAction(
      'workbench.state',
      { projectId: proj.projectId, rootBindingId: proj.rootBindingId, mode: 'real' },
      { bridge, expectedProject: proj, inflight: state.inflight, lockKey },
    );
    renderApp();
    const result = await promise;
    if (!stillCurrent(token, 'real', proj) || state.stateRefreshToken !== refreshSeq) return;
    if (result.ok && result.data) {
      state.realSnapshot = result.data;
      state.graphConfirmedToken = null;
      state.resourceConfirmedTokens.clear();
      if (state.teamPreviewToken === teamTokenAtStart) {
        state.teamPreview = null;
        state.teamConfirmedTokens.clear();
      }
      if (state.serenaPreviewToken === serenaTokenAtStart) {
        state.serenaPreview = null;
        state.serenaPreviewToken += 1;
        state.serenaConfirmedTokens.clear();
      }
      if (state.takeoverPreviewToken === takeoverTokenAtStart) {
        state.takeoverConfirmedTokens.clear();
      }
      state.projectSyncState = 'synced';
      state.syncedProjects.add(projectScopeKey(proj.projectId, proj.rootBindingId));
      const templates = result.data.templates ?? [];
      if (!state.selectedTemplateId || !templates.some((/** @type {any} */ t) => t.id === state.selectedTemplateId)) {
        state.selectedTemplateId = templates[0]?.id;
      }
      setBanner('ok', '已同步当前受控项目的最新状态投影。');
    } else if (!result.ok) {
      clearPendingConfirmations();
      state.projectSyncState = 'failed';
      state.teamPreview = null;
      state.teamPreviewToken += 1;
      state.serenaPreview = null;
      state.serenaPreviewToken += 1;
      state.takeoverPreview = null;
      state.takeoverPreviewToken += 1;
      state.syncedProjects.delete(projectScopeKey(proj.projectId, proj.rootBindingId));
      state.realSnapshot = createUnverifiedProjectSnapshot(proj, state.realSnapshot.projects ?? []);
      setActionErrorBanner(result);
    }
    renderApp();
  }

  async function ensureSyncedForCurrentProject() {
    if (state.mode !== 'real' || state.connection !== 'connected' || !state.hasAuthorizedProject) return;
    const proj = currentProjectRef();
    const scope = projectScopeKey(proj.projectId, proj.rootBindingId);
    if (state.syncedProjects.has(scope)) return;
    if (state.isBusy('workbench.state') && state.projectSyncState === 'loading') return;
    await refreshState();
  }

  async function refreshSyncState() {
    if (state.mode === 'demo') {
      renderApp();
      return;
    }
    if (!guardAuthorizedRealAction()) return;
    const proj = currentProjectRef();
    const token = state.viewToken;
    const result = await dispatchAction(
      'sync.state',
      { projectId: proj.projectId, rootBindingId: proj.rootBindingId },
      { bridge, expectedProject: proj, inflight: state.inflight, lockKey: scopedLockKey('sync.state') },
    );
    if (!stillCurrent(token, 'real', proj)) return;
    if (result.ok && result.data) {
      state.privateSyncState = result.data;
    } else if (!result.ok && result.code !== 'duplicate-request' && result.code !== 'action-unavailable') {
      setActionErrorBanner(result);
    }
    renderApp();
  }

  function syncDocumentFavicon(/** @type {string} */ href) {
    const doc = root.ownerDocument;
    if (!doc || typeof doc.querySelector !== 'function') return;
    const link = doc.querySelector('link[rel="icon"]');
    if (link && typeof link.setAttribute === 'function') {
      link.setAttribute('href', href);
    }
  }

  async function refreshAppIconState() {
    if (state.mode === 'demo') {
      renderApp();
      return;
    }
    const token = state.viewToken;
    const result = await dispatchAction(
      'app.icon.state',
      {},
      { bridge, inflight: state.inflight, lockKey: scopedLockKey('app.icon.state') },
    );
    if (state.viewToken !== token || state.mode !== 'real') return;
    if (result.ok && result.data) {
      state.appIcon = { ...result.data, loaded: true };
      syncDocumentFavicon(result.data.previewPath);
    } else if (!result.ok && result.code !== 'duplicate-request' && result.code !== 'action-unavailable') {
      setActionErrorBanner(result);
    }
    renderApp();
  }

  const handlers = {
    setSetupStep(/** @type {number} */ nextStep) {
      state.setupStep = nextStep;
      renderApp();
    },
    /**
     * @param {string} nextView
     * @param {...any} viewRest
     */
    async setView(nextView, ...viewRest) {
      const moveFocus = Boolean(viewRest[0]);
      state.view = nextView;
      renderApp(moveFocus ? `button[data-view="${nextView}"]` : undefined);
      if (nextView === 'team' || nextView === 'resources' || nextView === 'board' || nextView === 'serena') {
        await ensureSyncedForCurrentProject();
      } else if (nextView === 'knowledge' || nextView === 'sync' || nextView === 'devices') {
        if (!state.isActionUnavailable('sync.state')) {
          await refreshSyncState();
        }
      } else if (nextView === 'appearance') {
        await refreshAppIconState();
      }
    },
    setAppIconFilter(/** @type {string} */ filter) {
      if (filter !== 'all' && filter !== 'pixel' && filter !== 'tech') return;
      state.appIconFilter = filter;
      renderApp();
    },
    async selectAppIcon(/** @type {string} */ iconId) {
      if (state.mode === 'demo') {
        const found = BUILTIN_APP_ICONS.find(item => item.id === iconId);
        if (!found) return;
        state.demoAppIcon = {
          ...state.demoAppIcon,
          mode: 'builtin',
          iconId: found.id,
          isDefault: found.id === DEFAULT_APP_ICON_ID,
          previewPath: found.assetPath,
        };
        setBanner('info', `隔离演练：已预览切换内置图标「${found.label}」（未修改真实应用图标）。`);
        renderApp();
        return;
      }
      const token = state.viewToken;
      const promise = dispatchAction(
        'app.icon.select',
        { iconId },
        { bridge, inflight: state.inflight, lockKey: scopedLockKey('app.icon.select') },
      );
      renderApp();
      const result = await promise;
      if (state.viewToken !== token || state.mode !== 'real') return;
      if (result.ok && result.data) {
        state.appIcon = { ...result.data.state, loaded: true };
        syncDocumentFavicon(result.data.state.previewPath);
        setBanner(result.data.state.finderIcon === 'failed' ? 'warn' : 'ok', result.data.notice);
      } else if (!result.ok) {
        setActionErrorBanner(result);
      }
      renderApp();
    },
    async uploadCustomIcon() {
      if (state.mode === 'demo') {
        setBanner('warn', '隔离演练模式不读取本机文件，请退出隔离演练后再上传自定义图片。');
        renderApp();
        return;
      }
      const token = state.viewToken;
      const promise = dispatchAction(
        'app.icon.upload',
        {},
        { bridge, inflight: state.inflight, lockKey: scopedLockKey('app.icon.upload') },
      );
      renderApp();
      const result = await promise;
      if (state.viewToken !== token || state.mode !== 'real') return;
      if (result.ok && result.data) {
        state.appIcon = { ...result.data.state, loaded: true };
        syncDocumentFavicon(result.data.state.previewPath);
        const level = result.data.outcome === 'cancelled'
          ? 'info'
          : (result.data.state.finderIcon === 'failed' ? 'warn' : 'ok');
        setBanner(level, result.data.notice);
      } else if (!result.ok) {
        setActionErrorBanner(result);
      }
      renderApp();
    },
    async resetAppIcon() {
      if (state.mode === 'demo') {
        state.demoAppIcon = {
          ...state.demoAppIcon,
          mode: 'builtin',
          iconId: DEFAULT_APP_ICON_ID,
          isDefault: true,
          previewPath: '/icons/pixel-01.png',
        };
        setBanner('info', '隔离演练：已恢复默认内置图标预览（像素指挥官 01）。');
        renderApp();
        return;
      }
      const token = state.viewToken;
      const promise = dispatchAction(
        'app.icon.reset',
        {},
        { bridge, inflight: state.inflight, lockKey: scopedLockKey('app.icon.reset') },
      );
      renderApp();
      const result = await promise;
      if (state.viewToken !== token || state.mode !== 'real') return;
      if (result.ok && result.data) {
        state.appIcon = { ...result.data.state, loaded: true };
        syncDocumentFavicon(result.data.state.previewPath);
        setBanner(result.data.state.finderIcon === 'failed' ? 'warn' : 'ok', result.data.notice);
      } else if (!result.ok) {
        setActionErrorBanner(result);
      }
      renderApp();
    },
    async selectProject(/** @type {{ projectId: string, rootBindingId: string, label: string }} */ proj) {
      if (state.mode === 'demo') return;
      const cur = state.realSnapshot.project;
      if (proj.projectId === cur.projectId && proj.rootBindingId === cur.rootBindingId) return;
      const prevCaps = state.realSnapshot.capabilities;
      state.viewToken += 1;
      state.teamPreviewToken += 1;
      state.serenaPreviewToken += 1;
      resetTransientSelection();
      state.selectedTemplateId = undefined;
      state.projectSyncState = 'unverified';
      state.syncedProjects.delete(projectScopeKey(proj.projectId, proj.rootBindingId));
      const fresh = createUnverifiedProjectSnapshot(
        { projectId: proj.projectId, rootBindingId: proj.rootBindingId },
        state.realSnapshot.projects ?? [],
      );
      if (Array.isArray(prevCaps)) {
        fresh.capabilities = [...prevCaps];
      }
      state.realSnapshot = fresh;
      setBanner('info', `已切换受控工作区：${proj.label}（旧项目快照已清空，正在核实当前绑定）`);
      renderApp();
      if (state.connection === 'connected' && state.hasAuthorizedProject) {
        await refreshState();
      }
    },
    async addWorkspace() {
      if (state.mode === 'demo') {
        setBanner('info', '隔离演练模式不会读取本机目录，请退出隔离演练后再添加工作区。');
        renderApp();
        return;
      }
      if (state.connection !== 'connected') {
        setBanner('warn', messageForCode('service-unavailable'));
        renderApp();
        return;
      }
      const token = state.viewToken;
      const promise = dispatchAction(
        'workspace.add',
        { mode: 'real' },
        { bridge, inflight: state.inflight, lockKey: scopedLockKey('workspace.add') },
      );
      renderApp();
      const result = await promise;
      if (state.mode !== 'real' || state.viewToken !== token) return;
      if (result.ok && result.data) {
        if (result.data.outcome === 'cancelled') {
          setBanner('info', result.data.notice);
        } else {
          state.orcaModalOpen = false;
          state.orcaSyncPreview = null;
          state.orcaSelectedAddIds.clear();
          state.orcaSelectedRemoveIds.clear();
          applyWorkspaceUpdate(result.data.project, result.data.projects);
          setBanner('ok', result.data.notice);
        }
      } else if (!result.ok) {
        setActionErrorBanner(result);
      }
      renderApp();
    },
    async removeWorkspace(/** @type {{ projectId: string, rootBindingId: string, label?: string }} */ proj) {
      if (state.mode === 'demo') {
        setBanner('info', '隔离演练模式不会修改真实工作区列表。');
        renderApp();
        return;
      }
      if (state.connection !== 'connected') {
        setBanner('warn', messageForCode('service-unavailable'));
        renderApp();
        return;
      }
      const token = state.viewToken;
      const lockExtra = projectScopeKey(proj.projectId, proj.rootBindingId);
      const promise = dispatchAction(
        'workspace.remove',
        { projectId: proj.projectId, rootBindingId: proj.rootBindingId },
        { bridge, inflight: state.inflight, lockKey: scopedLockKey('workspace.remove', lockExtra) },
      );
      renderApp();
      const result = await promise;
      if (state.mode !== 'real' || state.viewToken !== token) return;
      if (result.ok && result.data) {
        state.orcaModalOpen = false;
        state.orcaSyncPreview = null;
        state.orcaSelectedAddIds.clear();
        state.orcaSelectedRemoveIds.clear();
        applyWorkspaceUpdate(result.data.project, result.data.projects);
        setBanner(result.data.outcome === 'removed' ? 'ok' : 'info', result.data.notice);
      } else if (!result.ok) {
        setActionErrorBanner(result);
      }
      renderApp();
    },
    async previewOrcaWorkspaces() {
      if (state.mode === 'demo') {
        setBanner('info', '隔离演练模式不会读取本机 Orca 工作区，请退出隔离演练后再同步。');
        renderApp();
        return;
      }
      if (state.connection !== 'connected') {
        setBanner('warn', messageForCode('service-unavailable'));
        renderApp();
        return;
      }
      const token = state.viewToken;
      state.orcaModalOpen = true;
      state.orcaSyncPreview = null;
      state.orcaSelectedAddIds.clear();
      state.orcaSelectedRemoveIds.clear();
      const promise = dispatchAction(
        'workspace.orca.preview',
        {},
        { bridge, inflight: state.inflight, lockKey: scopedLockKey('workspace.orca.preview') },
      );
      renderApp();
      const result = await promise;
      if (state.mode !== 'real' || state.viewToken !== token) return;
      if (result.ok && result.data) {
        state.orcaModalOpen = true;
        state.orcaSyncPreview = result.data;
        state.orcaSelectedAddIds.clear();
        state.orcaSelectedRemoveIds.clear();
        if (result.data.orcaState === 'ready') {
          for (const item of result.data.candidates) {
            if (item.status === 'new') {
              state.orcaSelectedAddIds.add(item.candidateId);
            }
          }
        }
      } else if (!result.ok) {
        state.orcaModalOpen = false;
        setActionErrorBanner(result);
      }
      renderApp();
    },
    toggleOrcaAddCandidate(/** @type {string} */ candidateId) {
      if (state.orcaSelectedAddIds.has(candidateId)) {
        state.orcaSelectedAddIds.delete(candidateId);
      } else {
        state.orcaSelectedAddIds.add(candidateId);
      }
      renderApp();
    },
    toggleOrcaRemoveCandidate(/** @type {string} */ candidateId) {
      if (state.orcaSelectedRemoveIds.has(candidateId)) {
        state.orcaSelectedRemoveIds.delete(candidateId);
      } else {
        state.orcaSelectedRemoveIds.add(candidateId);
      }
      renderApp();
    },
    dismissOrcaPreview() {
      state.orcaModalOpen = false;
      state.orcaSyncPreview = null;
      state.orcaSelectedAddIds.clear();
      state.orcaSelectedRemoveIds.clear();
      renderApp();
    },
    async importOrcaWorkspaces() {
      if (state.mode === 'demo') return;
      if (state.connection !== 'connected') {
        setBanner('warn', messageForCode('service-unavailable'));
        renderApp();
        return;
      }
      const preview = state.orcaSyncPreview;
      if (!preview || preview.orcaState !== 'ready' || !preview.previewId) {
        setBanner('warn', messageForCode('stale-preview'));
        renderApp();
        return;
      }
      const candidateIds = [...state.orcaSelectedAddIds];
      const removeCandidateIds = [...state.orcaSelectedRemoveIds];
      const token = state.viewToken;
      const params = removeCandidateIds.length > 0
        ? { previewId: preview.previewId, candidateIds, removeCandidateIds }
        : { previewId: preview.previewId, candidateIds };
      const promise = dispatchAction(
        'workspace.orca.import',
        params,
        { bridge, inflight: state.inflight, lockKey: scopedLockKey('workspace.orca.import') },
      );
      renderApp();
      const result = await promise;
      if (state.mode !== 'real' || state.viewToken !== token) return;
      if (result.ok && result.data) {
        state.orcaModalOpen = false;
        state.orcaSyncPreview = null;
        state.orcaSelectedAddIds.clear();
        state.orcaSelectedRemoveIds.clear();
        applyWorkspaceUpdate(result.data.project, result.data.projects);
        setBanner(result.data.outcome === 'imported' ? 'ok' : 'info', result.data.notice);
      } else if (!result.ok) {
        if (result.code === 'stale-preview') {
          state.orcaModalOpen = false;
          state.orcaSyncPreview = null;
          state.orcaSelectedAddIds.clear();
          state.orcaSelectedRemoveIds.clear();
        }
        setActionErrorBanner(result);
      }
      renderApp();
    },
    toggleDemoMode() {
      state.viewToken += 1;
      state.teamPreviewToken += 1;
      state.serenaPreviewToken += 1;
      resetTransientSelection();
      state.mode = state.mode === 'demo' ? 'real' : 'demo';
      state.selectedTemplateId = state.snapshot.templates?.[0]?.id;
      setBanner(
        state.mode === 'demo' ? 'warn' : 'info',
        state.mode === 'demo'
          ? '已进入隔离演练模式：以下均为合成样例，不会向真实项目或任务服务写入。'
          : '已切回真实工作台模式：仅展示本机受控服务核实的事实。',
      );
      renderApp();
    },
    refreshState,
    async checkProject() {
      if (state.mode === 'demo') {
        state.demoSnapshot = {
          ...state.demoSnapshot,
          readiness: {
            ...state.demoSnapshot.readiness,
            state: 'checked',
            graph: 'missing',
          },
        };
        state.graphConfirmedToken = null;
        setBanner('info', '隔离演练：已刷新合成项目环境状态（未访问真实磁盘或命令）。');
        renderApp();
        return;
      }
      if (!guardAuthorizedRealAction()) return;
      const proj = currentProjectRef();
      const token = state.viewToken;
      state.graphConfirmedToken = null;
      const promise = dispatchAction(
        'project.check',
        { projectId: proj.projectId, rootBindingId: proj.rootBindingId },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: scopedLockKey('project.check') },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj)) return;
      state.graphConfirmedToken = null;
      if (result.ok && result.data) {
        state.realSnapshot = {
          ...state.realSnapshot,
          readiness: result.data.readiness,
          configured: Boolean(state.realSnapshot.activeTeam && result.data.readiness.state === 'checked' && result.data.readiness.blockers.length === 0),
        };
        setBanner('ok', '已完成当前项目只读环境检查。');
      } else if (!result.ok) {
        setActionErrorBanner(result);
      }
      renderApp();
    },
    toggleGraphConfirm(/** @type {string} */ expectedToken) {
      const currentToken = state.graphConfirmToken();
      if (!currentToken || currentToken !== expectedToken) {
        state.graphConfirmedToken = null;
      } else if (state.graphConfirmedToken === currentToken) {
        state.graphConfirmedToken = null;
      } else {
        state.graphConfirmedToken = currentToken;
      }
      renderApp();
    },
    async prepareGraph() {
      const fp = state.snapshot.readiness?.graphPreviewFingerprint;
      if (!state.isGraphConfirmed() || !fp) {
        state.graphConfirmedToken = null;
        setBanner('warn', messageForCode('permission-denied'));
        renderApp();
        return;
      }
      if (state.mode === 'demo') {
        state.demoSnapshot = {
          ...state.demoSnapshot,
          readiness: { ...state.demoSnapshot.readiness, graph: 'queryable', blockers: [] },
        };
        state.graphConfirmedToken = null;
        setBanner('info', '隔离演练：合成图谱状态已切换为可查询。');
        renderApp();
        return;
      }
      if (!guardAuthorizedRealAction()) return;
      const proj = currentProjectRef();
      const token = state.viewToken;
      state.graphConfirmedToken = null;
      const promise = dispatchAction(
        'project.prepare-graph',
        { projectId: proj.projectId, rootBindingId: proj.rootBindingId, previewFingerprint: fp },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: scopedLockKey('project.prepare-graph') },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj)) return;
      state.graphConfirmedToken = null;
      if (result.ok && result.data) {
        const nextGraph = result.data.graph;
        const blockers = (state.realSnapshot.readiness.blockers ?? []).filter((/** @type {string} */ b) => !(b === 'graphifyy' && nextGraph === 'queryable'));
        state.realSnapshot = {
          ...state.realSnapshot,
          readiness: {
            ...state.realSnapshot.readiness,
            graph: nextGraph,
            blockers,
            graphPreviewFingerprint: undefined,
          },
          configured: Boolean(state.realSnapshot.activeTeam && state.realSnapshot.readiness.state === 'checked' && blockers.length === 0),
        };
        if (nextGraph === 'queryable') {
          setBanner('ok', '已完成受控图谱准备，图谱现已可查询。');
        } else if (nextGraph === 'failed') {
          setBanner('danger', '受控图谱准备失败，未能建立可查询图谱，请核查后重新检查项目环境。');
        } else {
          setBanner('warn', '图谱未通过同根查询校验，当前不可查询。');
        }
      } else if (!result.ok) {
        setActionErrorBanner(result);
      }
      renderApp();
    },
    selectTemplate(/** @type {string} */ tplId) {
      state.selectedTemplateId = tplId;
      state.teamPreviewToken += 1;
      state.teamPreview = null;
      state.teamConfirmedTokens.clear();
      renderApp();
    },
    async previewTeam(/** @type {'package' | 'local'} */ sourceKind, /** @type {string} */ templateId) {
      if (state.mode === 'demo') {
        const tpl = state.demoSnapshot.templates[0];
        state.teamPreviewToken += 1;
        state.teamPreview = {
          source: sourceKind,
          previewFingerprint: 'd'.repeat(64),
          team: tpl,
          changes: [
            { owner: 'baton', item: tpl.id, state: 'new' },
            { owner: 'host', item: 'lead', state: 'verified' },
            { owner: 'magpie', item: 'model:demo-model-lead', state: 'verified' },
          ],
          actualModel: 'unconfirmed',
          blocked: false,
        };
        state.teamConfirmedTokens.clear();
        setBanner('info', '隔离演练：已生成本地合成团队预览。');
        renderApp();
        return;
      }
      if (!guardAuthorizedRealAction()) return;
      const proj = currentProjectRef();
      const token = state.viewToken;
      state.teamPreviewToken += 1;
      const previewToken = state.teamPreviewToken;
      state.teamPreview = null;
      state.teamConfirmedTokens.clear();
      const ref = templateId
        ? { projectId: proj.projectId, rootBindingId: proj.rootBindingId, sourceKind, templateId }
        : { projectId: proj.projectId, rootBindingId: proj.rootBindingId, sourceKind };
      const lockKey = scopedLockKey('team.preview', `${sourceKind}:${templateId || ''}`);
      const promise = dispatchAction('team.preview', ref, { bridge, expectedProject: proj, inflight: state.inflight, lockKey });
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj)) return;
      if (state.teamPreviewToken !== previewToken) {
        renderApp();
        return;
      }
      state.teamConfirmedTokens.clear();
      if (result.ok && result.data) {
        state.teamPreview = result.data;
        setBanner(result.data.blocked ? 'warn' : 'info', result.data.blocked ? '预览存在阻塞项，已禁止保存。' : '已生成团队预览，请逐项勾选确认后保存。');
      } else if (!result.ok) {
        state.teamPreview = null;
        setActionErrorBanner(result);
      }
      renderApp();
    },
    toggleTeamConfirmItem(/** @type {string} */ token) {
      if (state.teamConfirmedTokens.has(token)) state.teamConfirmedTokens.delete(token);
      else state.teamConfirmedTokens.add(token);
      renderApp();
    },
    async applyTeam() {
      const preview = state.teamPreview;
      if (!preview || preview.blocked) return;
      const allConfirmed = preview.changes.length > 0
        && preview.changes.every((/** @type {any} */ _, /** @type {number} */ i) => state.isTeamItemConfirmed(preview, i));
      if (!allConfirmed) {
        setBanner('warn', messageForCode('permission-denied'));
        renderApp();
        return;
      }
      if (state.mode === 'demo') {
        state.demoSnapshot = {
          ...state.demoSnapshot,
          activeTeam: { ...preview.team, actualModel: 'unconfirmed' },
        };
        state.teamPreview = null;
        state.teamConfirmedTokens.clear();
        setBanner('info', '隔离演练：已在合成样例中保存团队偏好，不影响真实项目。');
        renderApp();
        return;
      }
      if (!guardAuthorizedRealAction()) return;
      const proj = currentProjectRef();
      const token = state.viewToken;
      const previewToken = state.teamPreviewToken;
      state.teamConfirmedTokens.clear();
      const promise = dispatchAction(
        'team.apply',
        {
          projectId: proj.projectId,
          rootBindingId: proj.rootBindingId,
          sourceKind: preview.source,
          templateId: preview.team.id,
          previewFingerprint: preview.previewFingerprint,
        },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: scopedLockKey('team.apply') },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj)) return;
      if (result.ok && result.data) {
        state.realSnapshot = {
          ...state.realSnapshot,
          activeTeam: result.data.team,
          configured: Boolean(state.realSnapshot.readiness?.state === 'checked' && (state.realSnapshot.readiness.blockers?.length ?? 0) === 0),
        };
        if (state.teamPreviewToken === previewToken) {
          state.teamPreview = null;
        }
        state.teamConfirmedTokens.clear();
        setBanner('ok', `已保存当前项目团队模板 ${result.data.team.id}（v${result.data.team.version}）。`);
      } else if (!result.ok) {
        setActionErrorBanner(result);
      }
      renderApp();
    },
    toggleResourceConfirm(/** @type {string} */ token) {
      if (state.resourceConfirmedTokens.has(token)) state.resourceConfirmedTokens.delete(token);
      else state.resourceConfirmedTokens.add(token);
      renderApp();
    },
    async applyResource(/** @type {any} */ ref, /** @type {'distribute' | 'restore'} */ operation, /** @type {number} */ revision, /** @type {string} */ expectedToken) {
      if (state.mode === 'demo') return;
      if (!guardAuthorizedRealAction()) return;
      const inv = state.realSnapshot.inventory;
      const key = `${ref.kind}:${ref.id}:${ref.agent}`;
      const liveEntry = inv?.state === 'connected'
        ? (inv.resources ?? []).find((/** @type {any} */ e) => e.ref.kind === ref.kind && e.ref.id === ref.id && e.ref.agent === ref.agent)
        : undefined;
      const liveOp = liveEntry?.state === 'registered'
        ? 'distribute'
        : (liveEntry?.state === 'applied' || liveEntry?.state === 'verified' ? 'restore' : null);
      const liveToken = liveEntry && liveOp
        ? state.resourceConfirmToken(inv.revision, liveEntry, liveOp)
        : null;
      if (!liveToken || inv.revision !== revision || liveOp !== operation || liveToken !== expectedToken || !state.resourceConfirmedTokens.has(liveToken)) {
        state.resourceConfirmedTokens.clear();
        setBanner('warn', messageForCode('stale-preview'));
        renderApp();
        return;
      }
      const proj = currentProjectRef();
      const token = state.viewToken;
      state.resourceConfirmedTokens.delete(liveToken);
      const promise = dispatchAction(
        'resource.apply',
        {
          projectId: proj.projectId,
          rootBindingId: proj.rootBindingId,
          resourceKind: ref.kind,
          resourceId: ref.id,
          agent: ref.agent,
          operation,
          revision,
        },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: scopedLockKey('resource.apply', key) },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj)) return;
      state.resourceConfirmedTokens.clear();
      if (result.ok && result.data) {
        state.realSnapshot = { ...state.realSnapshot, inventory: result.data.inventory };
        setBanner('ok', `已完成资源 ${ref.id} 的受控操作并复核最新状态。`);
      } else if (!result.ok) {
        setActionErrorBanner(result);
      }
      renderApp();
    },
    selectReviewBackend(/** @type {'local' | 'orca'} */ backend) {
      state.reviewBackend = backend;
      renderApp();
    },
    async startReview(/** @type {string} */ templateId, /** @type {'local' | 'orca'} */ backend) {
      if (state.mode === 'demo') {
        setBanner('info', '隔离演练模式：已展示演练评审状态，未向真实任务服务发起调用。');
        renderApp();
        return;
      }
      if (!guardAuthorizedRealAction()) return;
      const proj = currentProjectRef();
      const token = state.viewToken;
      const promise = dispatchAction(
        'review.start',
        { projectId: proj.projectId, rootBindingId: proj.rootBindingId, templateId, backend },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: scopedLockKey('review.start') },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj)) return;
      if (result.ok && result.data) {
        state.realSnapshot = {
          ...state.realSnapshot,
          run: result.data.run,
          board: result.data.board,
        };
        setBanner('ok', `已发起隔离受控评审 ${result.data.run.runId}（独立隔离运行，不代表流程已接入）。`);
      } else if (!result.ok) {
        setActionErrorBanner(result);
      }
      renderApp();
    },
    async focusOrigin(/** @type {any} */ row) {
      if (state.mode === 'demo') {
        state.focusOutcome = {
          kind: 'focused',
          ref: row.ref,
          ownerEpoch: row.ownerEpoch,
          jumpRef: row.jumpRef,
        };
        setBanner('info', '隔离演练：已演示原会话定位回执（未切换真实终端）。');
        renderApp();
        return;
      }
      if (!guardAuthorizedRealAction()) return;
      const proj = currentProjectRef();
      if (row.ref.projectId !== proj.projectId) {
        setBanner('warn', messageForCode('project-mismatch'));
        renderApp();
        return;
      }
      const token = state.viewToken;
      const promise = dispatchAction(
        'board.focus',
        {
          projectId: row.ref.projectId,
          rootBindingId: proj.rootBindingId,
          runId: row.ref.runId,
          taskId: row.ref.taskId,
          attemptId: row.ref.attemptId,
          ownerEpoch: row.ownerEpoch,
          jumpRef: row.jumpRef,
        },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: scopedLockKey('board.focus', row.ref.attemptId) },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj)) return;
      if (result.ok && result.data) {
        if (result.data.focusState === 'focused-isolated') {
          state.focusOutcome = {
            kind: 'focused',
            ref: result.data.ref,
            ownerEpoch: result.data.ownerEpoch,
            jumpRef: result.data.jumpRef,
          };
          setBanner('ok', '已精确核验并定位到隔离受控原会话。');
        } else if (result.data.focusState === 'manual-entry-required') {
          state.focusOutcome = {
            kind: 'manual',
            ref: result.data.ref,
            projectId: result.data.project.projectId,
            rootBindingId: result.data.project.rootBindingId,
            ownerEpoch: result.data.ownerEpoch,
            jumpRef: result.data.jumpRef,
            message: '未自动跳转：该来源需人工返回原协调会话。',
          };
          setBanner('warn', '未自动跳转：请按核验后的会话引用人工返回原协调会话（不猜测最近窗口）。');
        } else {
          state.focusOutcome = {
            kind: 'blocked',
            code: 'invalid-response',
            message: messageForCode('invalid-response'),
            projectId: row.ref.projectId,
            rootBindingId: proj.rootBindingId,
            runId: row.ref.runId,
            attemptId: row.ref.attemptId,
          };
          setBanner('warn', messageForCode('invalid-response'));
        }
      } else if (!result.ok) {
        state.focusOutcome = {
          kind: 'blocked',
          code: result.code,
          message: result.message,
          projectId: row.ref.projectId,
          rootBindingId: proj.rootBindingId,
          runId: row.ref.runId,
          attemptId: row.ref.attemptId,
        };
        setActionErrorBanner(result);
      }
      renderApp();
    },
    async previewSerena(/** @type {string} */ operation) {
      if (state.mode === 'demo') {
        state.serenaPreviewToken += 1;
        state.serenaConfirmedTokens.clear();
        state.serenaOutcome = null;
        const demoPreview = evaluateDemoSerenaPreview(state.demoSnapshot, operation, state.serenaPreviewToken);
        state.serenaPreview = demoPreview;
        setBanner(
          demoPreview.confirmable ? 'info' : 'warn',
          demoPreview.confirmable
            ? '隔离演练模式：已生成本地合成 Serena 预览，请逐项勾选确认或取消（未触碰真实服务）。'
            : `隔离演练模式：动作 ${operation} 已按策略安全阻断（${demoPreview.reasonCode}），未触碰真实服务。`,
        );
        renderApp();
        return;
      }
      if (!guardAuthorizedRealAction()) return;
      const proj = currentProjectRef();
      const token = state.viewToken;
      state.serenaPreviewToken += 1;
      const previewToken = state.serenaPreviewToken;
      state.serenaPreview = null;
      state.serenaOutcome = null;
      state.serenaConfirmedTokens.clear();
      const lockKey = scopedLockKey('serena.preview', operation);
      const promise = dispatchAction(
        'serena.preview',
        { projectId: proj.projectId, rootBindingId: proj.rootBindingId, operation },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj)) return;
      if (state.serenaPreviewToken !== previewToken) {
        renderApp();
        return;
      }
      state.serenaConfirmedTokens.clear();
      if (result.ok && result.data) {
        state.serenaPreview = result.data;
        setBanner(
          result.data.confirmable ? 'info' : 'warn',
          result.data.confirmable
            ? '已生成 Serena 隔离演练预览，请逐项勾选确认或取消。'
            : `Serena 预览已安全阻断（${result.data.reasonCode}）。`,
        );
      } else if (!result.ok) {
        state.serenaPreview = null;
        setActionErrorBanner(result);
      }
      renderApp();
    },
    toggleSerenaConfirm(/** @type {string} */ token) {
      if (state.serenaConfirmedTokens.has(token)) state.serenaConfirmedTokens.delete(token);
      else state.serenaConfirmedTokens.add(token);
      renderApp();
    },
    async confirmSerena(/** @type {'approve' | 'cancel'} */ decision) {
      const preview = state.serenaPreview;
      if (!preview) {
        setBanner('warn', messageForCode('stale-preview'));
        renderApp();
        return;
      }
      const checks = Array.isArray(preview.requiredChecks) ? preview.requiredChecks : [];
      if (decision === 'approve') {
        const allConfirmed = Boolean(preview.confirmable)
          && checks.length > 0
          && checks.every((/** @type {any} */ item) => state.isSerenaCheckConfirmed(preview, item.id));
        if (!allConfirmed) {
          setBanner('warn', messageForCode('permission-denied'));
          renderApp();
          return;
        }
      }
      const acknowledgedChecks = decision === 'approve'
        ? checks.map((/** @type {any} */ item) => item.id)
        : [];
      if (state.mode === 'demo') {
        state.serenaOutcome = validateDemoSerenaConfirm(preview, decision, acknowledgedChecks);
        state.serenaPreview = null;
        state.serenaConfirmedTokens.clear();
        setBanner(state.serenaOutcome.outcome === 'rejected' ? 'warn' : 'info', state.serenaOutcome.notice);
        renderApp();
        return;
      }
      if (!guardAuthorizedRealAction()) return;
      const proj = currentProjectRef();
      const token = state.viewToken;
      const previewToken = state.serenaPreviewToken;
      state.serenaConfirmedTokens.clear();
      const promise = dispatchAction(
        'serena.confirm',
        {
          projectId: proj.projectId,
          rootBindingId: proj.rootBindingId,
          previewId: preview.previewId,
          operation: preview.operation,
          previewFingerprint: preview.previewFingerprint,
          decision,
          acknowledgedChecks,
        },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: scopedLockKey('serena.confirm') },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj)) return;
      if (state.serenaPreviewToken === previewToken) {
        state.serenaPreview = null;
      }
      state.serenaConfirmedTokens.clear();
      if (result.ok && result.data) {
        state.serenaOutcome = result.data;
        setBanner(result.data.outcome === 'drill-validated' ? 'ok' : 'info', result.data.notice);
      } else if (!result.ok) {
        state.serenaOutcome = {
          project: proj,
          operation: preview.operation,
          previewFingerprint: preview.previewFingerprint,
          outcome: 'rejected',
          isolatedDrill: true,
          realExecutionEnabled: false,
          realEffectApplied: false,
          mutations: 0,
          desiredStatePreserved: true,
          reasonCode: result.code,
          notice: result.message,
        };
        setActionErrorBanner(result);
      }
      renderApp();
    },
    async previewTakeover(/** @type {string} */ operation) {
      if (state.mode === 'demo') {
        state.takeoverPreviewToken += 1;
        state.takeoverConfirmedTokens.clear();
        state.takeoverOutcome = null;
        const demoPreview = evaluateDemoTakeoverPreview(state.demoSnapshot, operation, state.takeoverPreviewToken);
        state.takeoverPreview = demoPreview;
        setBanner(
          demoPreview.confirmable ? 'info' : 'warn',
          demoPreview.confirmable
            ? '隔离演练模式：已生成本地交接演练预览，请逐项勾选确认或取消（零真实切换）。'
            : `隔离演练模式：交接动作 ${operation} 已按门禁阻断或仅限预览（${demoPreview.reasonCode}）。`,
        );
        renderApp();
        return;
      }
      if (!guardAuthorizedRealAction()) return;
      const proj = currentProjectRef();
      const token = state.viewToken;
      state.takeoverPreviewToken += 1;
      const previewToken = state.takeoverPreviewToken;
      state.takeoverPreview = null;
      state.takeoverOutcome = null;
      state.takeoverConfirmedTokens.clear();
      const lockKey = scopedLockKey('serena.takeover.preview', operation);
      const promise = dispatchAction(
        'serena.takeover.preview',
        { projectId: proj.projectId, rootBindingId: proj.rootBindingId, operation },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj)) return;
      if (state.takeoverPreviewToken !== previewToken) {
        renderApp();
        return;
      }
      state.takeoverConfirmedTokens.clear();
      if (result.ok && result.data) {
        state.takeoverPreview = result.data;
        setBanner(
          result.data.confirmable ? 'info' : 'warn',
          result.data.confirmable
            ? '已生成 Serena 交接隔离演练预览，请逐项勾选确认或取消。'
            : `Serena 交接预览已安全阻断或仅限只读预览（${result.data.reasonCode}）。`,
        );
      } else if (!result.ok) {
        state.takeoverPreview = null;
        setActionErrorBanner(result);
      }
      renderApp();
    },
    toggleTakeoverConfirm(/** @type {string} */ token) {
      if (state.takeoverConfirmedTokens.has(token)) state.takeoverConfirmedTokens.delete(token);
      else state.takeoverConfirmedTokens.add(token);
      renderApp();
    },
    async confirmTakeover(/** @type {'approve' | 'cancel'} */ decision) {
      const preview = state.takeoverPreview;
      if (!preview) {
        setBanner('warn', messageForCode('stale-preview'));
        renderApp();
        return;
      }
      if (decision !== 'approve' && decision !== 'cancel') {
        setBanner('warn', messageForCode('permission-denied'));
        renderApp();
        return;
      }
      const checks = Array.isArray(preview.requiredChecks) ? preview.requiredChecks : [];
      if (decision === 'approve') {
        const allConfirmed = Boolean(preview.confirmable)
          && checks.length > 0
          && checks.every((/** @type {any} */ item) => state.isTakeoverCheckConfirmed(preview, item.id));
        if (!allConfirmed) {
          setBanner('warn', messageForCode('permission-denied'));
          renderApp();
          return;
        }
      }
      const acknowledgedChecks = decision === 'approve'
        ? checks.map((/** @type {any} */ item) => item.id)
        : [];
      if (state.mode === 'demo') {
        const demoOutcome = validateDemoTakeoverConfirm(preview, decision, acknowledgedChecks);
        state.takeoverOutcome = demoOutcome;
        state.takeoverPreview = null;
        state.takeoverConfirmedTokens.clear();
        setBanner(
          demoOutcome.outcome === 'drill-validated' ? 'ok' : (demoOutcome.outcome === 'cancelled' ? 'info' : 'warn'),
          demoOutcome.notice,
        );
        renderApp();
        return;
      }
      if (!guardAuthorizedRealAction()) return;
      const proj = currentProjectRef();
      const token = state.viewToken;
      const previewToken = state.takeoverPreviewToken;
      const lockKey = scopedLockKey('serena.takeover.confirm', preview.operation);
      const promise = dispatchAction(
        'serena.takeover.confirm',
        {
          projectId: proj.projectId,
          rootBindingId: proj.rootBindingId,
          previewId: preview.previewId,
          operation: preview.operation,
          previewFingerprint: preview.previewFingerprint,
          decision,
          acknowledgedChecks,
        },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj)) return;
      if (state.takeoverPreviewToken === previewToken) {
        state.takeoverPreview = null;
      }
      state.takeoverConfirmedTokens.clear();
      if (result.ok && result.data) {
        state.takeoverOutcome = result.data;
        setBanner(result.data.outcome === 'drill-validated' ? 'ok' : 'info', result.data.notice);
      } else if (!result.ok) {
        state.takeoverOutcome = {
          project: proj,
          operation: preview.operation,
          previewFingerprint: preview.previewFingerprint,
          outcome: 'rejected',
          isolatedDrill: true,
          realExecutionEnabled: false,
          realEffectApplied: false,
          mutations: 0,
          desiredStatePreserved: true,
          singleOwnerInvariantHeld: true,
          dualResumeDetected: false,
          reasonCode: result.code,
          notice: result.message,
        };
        setActionErrorBanner(result);
      }
      renderApp();
    },
    async previewKnowledge(/** @type {string} */ sourceKey, /** @type {string} */ operation) {
      if (!guardAuthorizedRealAction()) return;
      const proj = currentProjectRef();
      const token = state.viewToken;
      const result = await dispatchAction(
        'knowledge.preview',
        { projectId: proj.projectId, rootBindingId: proj.rootBindingId, sourceKey, operation },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: scopedLockKey('knowledge.preview', sourceKey) },
      );
      if (!stillCurrent(token, 'real', proj)) return;
      if (result.ok && result.data) {
        state.knowledgePreview = result.data;
        setBanner('info', result.data.warningNotice);
      } else if (!result.ok) {
        setActionErrorBanner(result);
      }
      renderApp();
    },
    async confirmKnowledge(/** @type {any} */ preview, /** @type {'approve' | 'cancel'} */ decision) {
      if (!guardAuthorizedRealAction() || !preview) return;
      const proj = currentProjectRef();
      const token = state.viewToken;
      const result = await dispatchAction(
        'knowledge.confirm',
        {
          projectId: proj.projectId,
          rootBindingId: proj.rootBindingId,
          sourceKey: preview.sourceKey,
          operation: preview.operation,
          previewFingerprint: preview.previewFingerprint,
          decision,
        },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: scopedLockKey('knowledge.confirm', preview.sourceKey) },
      );
      if (!stillCurrent(token, 'real', proj)) return;
      state.knowledgePreview = null;
      if (result.ok && result.data) {
        setBanner(result.data.outcome === 'applied' ? 'ok' : 'info', result.data.notice);
        await refreshSyncState();
      } else if (!result.ok) {
        setActionErrorBanner(result);
        renderApp();
      }
    },
    /**
     * @param {string} operation
     * @param {{ repoKey?: string, keyHandleId?: string }} [extra]
     */
    async connectSync(operation, extra) {
      if (!guardAuthorizedRealAction()) return;
      const opt = extra ?? {};
      const proj = currentProjectRef();
      const token = state.viewToken;
      const payload = Object.assign(
        { projectId: proj.projectId, rootBindingId: proj.rootBindingId, operation },
        opt.repoKey ? { repoKey: opt.repoKey } : {},
        opt.keyHandleId ? { keyHandleId: opt.keyHandleId } : {},
      );
      const result = await dispatchAction(
        'sync.connect',
        payload,
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: scopedLockKey('sync.connect', operation) },
      );
      if (!stillCurrent(token, 'real', proj)) return;
      if (result.ok && result.data) {
        setBanner('ok', result.data.notice);
        await refreshSyncState();
      } else if (!result.ok) {
        setActionErrorBanner(result);
        renderApp();
      }
    },
    /**
     * @param {string} operation
     * @param {{ sourceKey?: string, conflictKey?: string, resolution?: string }} [extra]
     */
    async runSyncAction(operation, extra) {
      if (!guardAuthorizedRealAction()) return;
      const opt = extra ?? {};
      const proj = currentProjectRef();
      const token = state.viewToken;
      const payload = Object.assign(
        { projectId: proj.projectId, rootBindingId: proj.rootBindingId, operation },
        opt.sourceKey ? { sourceKey: opt.sourceKey } : {},
        opt.conflictKey ? { conflictKey: opt.conflictKey } : {},
        opt.resolution ? { resolution: opt.resolution } : {},
      );
      const result = await dispatchAction(
        'sync.action',
        payload,
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: scopedLockKey('sync.action', `${operation}:${opt.sourceKey || ''}`) },
      );
      if (!stillCurrent(token, 'real', proj)) return;
      if (result.ok && result.data) {
        setBanner(result.data.outcome === 'conflict' ? 'warn' : 'ok', result.data.notice);
        await refreshSyncState();
      } else if (!result.ok) {
        setActionErrorBanner(result);
        renderApp();
      }
    },
    /**
     * @param {string} operation
     * @param {{ targetDeviceId?: string, previewFingerprint?: string, decision?: string }} [extra]
     */
    async runDeviceAction(operation, extra) {
      if (!guardAuthorizedRealAction()) return;
      const opt = extra ?? {};
      const proj = currentProjectRef();
      const token = state.viewToken;
      const payload = Object.assign(
        { projectId: proj.projectId, rootBindingId: proj.rootBindingId, operation },
        opt.targetDeviceId ? { targetDeviceId: opt.targetDeviceId } : {},
        opt.previewFingerprint ? { previewFingerprint: opt.previewFingerprint } : {},
        opt.decision ? { decision: opt.decision } : {},
      );
      const result = await dispatchAction(
        'devices.action',
        payload,
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: scopedLockKey('devices.action', operation) },
      );
      if (!stillCurrent(token, 'real', proj)) return;
      if (result.ok && result.data) {
        if (operation === 'preview-transfer') {
          state.devicePreview = result.data;
        } else {
          state.devicePreview = null;
        }
        setBanner('info', result.data.notice);
        await refreshSyncState();
      } else if (!result.ok) {
        setActionErrorBanner(result);
        renderApp();
      }
    },
    async recheckEnvAfterRestore() {
      await handlers.checkProject();
      await refreshSyncState();
    },
  };

  function handleNavKeydown(/** @type {any} */ event, /** @type {number} */ index) {
    const key = event.key;
    let next = -1;
    if (key === 'ArrowRight' || key === 'ArrowDown') next = (index + 1) % VIEWS.length;
    else if (key === 'ArrowLeft' || key === 'ArrowUp') next = (index - 1 + VIEWS.length) % VIEWS.length;
    else if (key === 'Home') next = 0;
    else if (key === 'End') next = VIEWS.length - 1;
    else if (key === 'Escape') {
      if (state.orcaModalOpen && !state.isBusy('workspace.orca.import')) {
        handlers.dismissOrcaPreview();
      } else if (state.banner) {
        dismissToast();
        renderApp();
      }
      return;
    }
    if (next >= 0) {
      event.preventDefault();
      void handlers.setView(VIEWS[next].id, true);
    }
  }

  /**
   * 渲染 Orca 工作区同步标准模态框（.modal > .dialog）。
   * @param {any} doc
   * @returns {any}
   */
  function renderOrcaDialog(doc) {
    if (state.mode === 'demo') return null;
    if (!state.orcaModalOpen && !state.orcaSyncPreview) return null;

    const preview = state.orcaSyncPreview;
    const busyPreview = state.isBusy('workspace.orca.preview');
    const busyImport = state.isBusy('workspace.orca.import');

    /** @type {any[]} */
    const bodyNodes = [];
    if (busyPreview && !preview) {
      bodyNodes.push(
        el(doc, 'div', { className: 'empty-state' }, [
          el(doc, 'b', { text: '正在读取本机 Orca 工作区…' }),
          el(doc, 'span', { text: '仅只读查询本地工作区列表，不会修改 Orca 状态。' }),
        ]),
      );
    } else if (preview) {
      if (preview.orcaState === 'ready') {
        const candidates = Array.isArray(preview.candidates) ? preview.candidates : [];
        bodyNodes.push(el(doc, 'p', { className: 'muted', text: preview.notice }));
        if (preview.truncated) {
          bodyNodes.push(el(doc, 'div', { className: 'warnbox', role: 'note' }, [
            'Orca 返回的本地工作区列表已截断，仅展示前段条目。',
          ]));
        }
        if (candidates.length === 0) {
          bodyNodes.push(
            el(doc, 'div', { className: 'empty-state' }, [
              el(doc, 'b', { text: '未发现可同步的本地工作区' }),
              el(doc, 'span', { text: 'Orca 中暂无可导入的本机非归档 Git 工作区。' }),
            ]),
          );
        } else {
          const list = el(doc, 'div', { className: 'list', 'data-orca-candidates': 'true' }, candidates.map((/** @type {any} */ item) => {
            if (item.status === 'new') {
              const checked = state.orcaSelectedAddIds.has(item.candidateId);
              return el(doc, 'label', { className: 'row orca-row', 'data-orca-status': 'new' }, [
                el(doc, 'div', { className: 'orca-row-left' }, [
                  el(doc, 'input', {
                    type: 'checkbox',
                    'data-orca-add': item.candidateId,
                    checked,
                    disabled: busyImport,
                    onChange: () => handlers.toggleOrcaAddCandidate(item.candidateId),
                  }),
                  el(doc, 'div', { className: 'row-main' }, [
                    el(doc, 'span', { className: 'row-title', text: item.label }),
                    el(doc, 'span', { className: 'row-sub mono', text: item.location }),
                  ]),
                ]),
                el(doc, 'span', { className: 'lib-tag lib-new', text: '新增' }),
              ]);
            }
            if (item.status === 'missing') {
              const checked = state.orcaSelectedRemoveIds.has(item.candidateId);
              return el(doc, 'label', { className: 'row orca-row', 'data-orca-status': 'missing' }, [
                el(doc, 'div', { className: 'orca-row-left' }, [
                  el(doc, 'input', {
                    type: 'checkbox',
                    'data-orca-remove': item.candidateId,
                    checked,
                    disabled: busyImport,
                    onChange: () => handlers.toggleOrcaRemoveCandidate(item.candidateId),
                  }),
                  el(doc, 'div', { className: 'row-main' }, [
                    el(doc, 'span', { className: 'row-title', text: item.label }),
                    el(doc, 'span', { className: 'row-sub mono', text: `${item.location} · 勾选后将从 Baton 列表移除` }),
                  ]),
                ]),
                el(doc, 'span', { className: 'lib-tag warn', text: '已失效' }),
              ]);
            }
            return el(doc, 'div', { className: 'row orca-row orca-row-existing', 'data-orca-status': 'existing' }, [
              el(doc, 'div', { className: 'orca-row-left' }, [
                el(doc, 'input', {
                  type: 'checkbox',
                  checked: true,
                  disabled: true,
                  'aria-label': `${item.label} 已存在`,
                }),
                el(doc, 'div', { className: 'row-main' }, [
                  el(doc, 'span', { className: 'row-title', text: item.label }),
                  el(doc, 'span', { className: 'row-sub mono', text: item.location }),
                ]),
              ]),
              el(doc, 'span', { className: 'lib-tag lib-signed', text: '已存在' }),
            ]);
          }));
          bodyNodes.push(list);
        }
      } else {
        const stateTitle = preview.orcaState === 'not-installed'
          ? '未检测到本机安装的 Orca'
          : (preview.orcaState === 'not-running'
              ? 'Orca 当前未运行'
              : '无法读取 Orca 工作区列表');
        const stateHint = preview.orcaState === 'not-installed'
          ? '请先在本机安装 Orca 应用，或改用「添加工作区」手动选择 Git 目录。'
          : (preview.orcaState === 'not-running'
              ? '请先手动打开 Orca 应用，然后重新点击「从 Orca 同步」（Baton 不会自动启动 Orca）。'
              : '请检查本机 Orca 状态后重试。');
        bodyNodes.push(
          el(doc, 'div', { className: 'warnbox', 'data-orca-state': preview.orcaState }, [
            el(doc, 'strong', { text: stateTitle }),
            el(doc, 'p', { className: 'muted small', text: preview.notice || stateHint }),
          ]),
          el(doc, 'p', { className: 'muted small', text: stateHint }),
        );
      }
    }

    const canImport = Boolean(
      preview
      && preview.orcaState === 'ready'
      && !busyImport
      && (state.orcaSelectedAddIds.size > 0 || state.orcaSelectedRemoveIds.size > 0),
    );

    const dialog = el(doc, 'div', {
      className: 'dialog',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'orca-dialog-title',
      'data-orca-preview': 'true',
      onClick: (/** @type {any} */ e) => {
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
      },
      onKeydown: (/** @type {any} */ e) => {
        if (e.key === 'Escape' && !busyImport) handlers.dismissOrcaPreview();
      },
    }, [
      el(doc, 'div', { className: 'ehead' }, [
        el(doc, 'h2', { id: 'orca-dialog-title', text: '从 Orca 同步工作区' }),
        el(doc, 'button', {
          type: 'button',
          className: 'icon',
          'aria-label': '关闭对话框',
          disabled: busyImport,
          onClick: () => handlers.dismissOrcaPreview(),
        }, [uiIconSvg(doc, 'close')]),
      ]),
      el(doc, 'div', { className: 'ebody' }, bodyNodes),
      el(doc, 'div', { className: 'bar' }, [
        el(doc, 'button', {
          type: 'button',
          className: 'text',
          'data-action': 'workspace.orca.dismiss',
          disabled: busyImport,
          onClick: () => handlers.dismissOrcaPreview(),
        }, ['取消']),
        preview && preview.orcaState === 'ready'
          ? el(doc, 'button', {
              type: 'button',
              className: 'text primary',
              'data-action': 'workspace.orca.import',
              disabled: !canImport,
              'aria-busy': busyImport ? 'true' : undefined,
              onClick: () => handlers.importOrcaWorkspaces(),
            }, [busyImport ? '正在导入…' : '导入所选'])
          : null,
      ]),
    ]);

    return el(doc, 'div', {
      className: 'modal',
      'data-orca-modal': 'true',
      onClick: () => {
        if (!busyImport) handlers.dismissOrcaPreview();
      },
    }, [dialog]);
  }

  /** @type {string | null} */
  let lastRenderedView = null;

  /**
   * @param {...any} renderRest
   */
  function renderApp(...renderRest) {
    const preferredFocusSelector = typeof renderRest[0] === 'string' ? renderRest[0] : null;
    const doc = root.ownerDocument;
    const prevActive = doc.activeElement ?? null;
    const hadFocusInRoot = Boolean(prevActive && prevActive !== root && isWithinRoot(root, prevActive));
    const focusSelector = preferredFocusSelector ?? captureFocusSelector(root, prevActive);
    const sameView = lastRenderedView === state.view;
    const prevViewEl = typeof root.querySelector === 'function' ? root.querySelector('.view') : null;
    const prevViewScrollTop = sameView && prevViewEl && typeof prevViewEl.scrollTop === 'number' ? prevViewEl.scrollTop : 0;
    const prevSideScrollEl = typeof root.querySelector === 'function' ? root.querySelector('.side-scroll') : null;
    const prevSideScrollTop = prevSideScrollEl && typeof prevSideScrollEl.scrollTop === 'number' ? prevSideScrollEl.scrollTop : 0;
    const prevRailScrollEl = typeof root.querySelector === 'function' ? root.querySelector('.rail-scroll') : null;
    const prevRailScrollTop = prevRailScrollEl && typeof prevRailScrollEl.scrollTop === 'number' ? prevRailScrollEl.scrollTop : 0;

    const snap = state.snapshot;
    const projects = Array.isArray(snap.projects) ? snap.projects : [];
    const currentProjectMeta = projects.find((/** @type {any} */ p) => (
      p.projectId === snap.project.projectId && p.rootBindingId === snap.project.rootBindingId
    )) ?? null;
    const currentViewMeta = VIEWS.find(v => v.id === state.view) ?? VIEWS[0];
    const isDemo = state.mode === 'demo';
    const isOffline = !isDemo && state.connection !== 'connected';
    const busyWsAdd = state.isBusy('workspace.add');
    const busyOrcaPreview = state.isBusy('workspace.orca.preview');
    const busyOrcaImport = state.isBusy('workspace.orca.import');
    const wsToolbarDisabled = isOffline || isDemo || busyWsAdd || busyOrcaPreview || busyOrcaImport;

    root.dataset.state = state.connection;
    root.dataset.mode = state.mode;
    root.dataset.view = state.view;
    root.dataset.configured = String(Boolean(snap.configured));
    root.dataset.projectId = snap.project.projectId;
    root.dataset.rootBindingId = snap.project.rootBindingId;
    root.dataset.syncState = isDemo ? 'demo' : state.projectSyncState;

    const skipLink = el(doc, 'a', { className: 'skip-link', href: '#workbench-main', text: '跳到主工作区' });

    const activeIcon = isDemo ? state.demoAppIcon : state.appIcon;
    const activeIconDesc = describeAppIcon(activeIcon);
    const brandIconSrc = activeIcon.previewPath || '/icons/pixel-01.png';

    // 侧栏第一组：工作区
    const renderRow = (/** @type {any} */ proj) => {
      const active = proj.projectId === snap.project.projectId
        && proj.rootBindingId === snap.project.rootBindingId;
      const busyRemove = state.isBusy('workspace.remove', projectScopeKey(proj.projectId, proj.rootBindingId));
      const removable = !isDemo && proj.source !== 'orca';
      const rowClass = `${active ? 'side-ws-row active' : 'side-ws-row'}${removable ? '' : ' no-remove'}`;
      const branchRow = el(doc, 'div', { className: rowClass, 'data-workspace-item': proj.projectId }, [
        el(doc, 'button', {
          type: 'button',
          className: 'side-ws-btn',
          'data-select-project': proj.projectId,
          'data-root-binding': proj.rootBindingId,
          'aria-pressed': active ? 'true' : 'false',
          title: proj.location || proj.label,
          onClick: () => handlers.selectProject(proj),
        }, [
          uiIconSvg(doc, 'branch', 'side-ws-ic'),
          el(doc, 'span', { className: 'side-ws-label', text: proj.branch || proj.label }),
          proj.repoKey === proj.rootBindingId ? uiIconSvg(doc, 'home', 'side-ws-ic') : null,
        ]),
        removable
          ? el(doc, 'button', {
              type: 'button',
              className: 'side-ws-remove',
              'data-action': 'workspace.remove',
              'data-remove-project': proj.projectId,
              'data-remove-binding': proj.rootBindingId,
              'aria-label': `移除工作区 ${proj.label}`,
              title: '从 Baton 移除（不删除磁盘文件）',
              disabled: isOffline || busyRemove || busyWsAdd || busyOrcaImport,
              onClick: () => handlers.removeWorkspace(proj),
            }, [uiIconSvg(doc, 'close')])
          : null,
      ]);
      if (active && !isDemo) {
        for (const task of snap.board ?? []) {
          if (task.ref.projectId !== proj.projectId) continue;
          branchRow.appendChild(el(doc, 'button', {
            type: 'button', className: 'ws-task', text: `${task.ref.taskId} · ${task.phase}`,
            title: '定位任务来源', onClick: () => handlers.focusOrigin(task),
            disabled: !task.jumpRef || ['unknown', 'present'].includes(task.state)
              || state.isActionUnavailable('board.focus') || state.isBusy('board.focus', task.ref.attemptId),
          }));
        }
      }
      return branchRow;
    };
    const workspaceListNode = isDemo
      ? el(doc, 'div', { className: 'side-ws-list', 'data-sidebar-workspaces': 'true' }, projects.map(renderRow))
      : organizer.list(doc, projects, renderRow, uiIconSvg);

    const workspaceGroup = el(doc, 'div', { className: 'nav-group', 'data-nav-group': 'workspaces' }, [
      el(doc, 'div', { className: 'nav-group-head', ...(!isDemo ? organizer.rootDrop : {}) }, [
        el(doc, 'span', { className: 'nav-gl', text: '项目' }),
        !isDemo ? organizer.actions(doc, uiIconSvg, handlers, wsToolbarDisabled) : null,
      ]),
      workspaceListNode,
    ]);

    // 右侧独立竖向功能导航栏（复用同一套 PRIMARY_VIEWS 与键盘/点击事件，不重复渲染）
    const featureNav = el(doc, 'nav', { className: 'nav-group rail-nav', 'data-nav-group': 'features', 'aria-label': '工作台主导航' }, [
      el(doc, 'div', { className: 'nav-gl rail-gl', text: '功能' }),
      el(doc, 'div', { className: 'nav-list' }, PRIMARY_VIEWS.map((item, idx) => {
        const selected = state.view === item.id;
        return el(doc, 'button', {
          type: 'button',
          className: selected ? 'nav-item active' : 'nav-item',
          'data-view': item.id,
          'aria-current': selected ? 'page' : undefined,
          'aria-label': item.label,
          title: item.label,
          onClick: () => void handlers.setView(item.id, false),
          onKeydown: (/** @type {any} */ e) => handleNavKeydown(e, idx),
        }, [
          navIconSvg(doc, item.id),
          el(doc, 'span', { className: 'nav-label', text: item.label }),
        ]);
      })),
    ]);

    const featureRail = el(doc, 'aside', {
      className: 'feature-rail',
      'data-layout-region': 'feature-rail',
      'aria-label': '功能导航侧栏',
    }, [
      el(doc, 'div', { className: 'rail-top', 'aria-hidden': 'true' }),
      el(doc, 'div', { className: 'rail-scroll' }, [featureNav]),
    ]);

    // 左侧底栏：应用图标入口 + 服务状态
    const appearanceIndex = PRIMARY_VIEWS.length;
    const appearanceSelected = state.view === 'appearance';
    const sideStatusMeta = isDemo
      ? { dot: 'dot-warn', text: '演练模式', status: 'demo' }
      : (state.connection === 'connected'
          ? { dot: 'dot-ok', text: '已连接', status: 'connected' }
          : (state.connection === 'connecting'
              ? { dot: 'dot-muted', text: '连接中…', status: 'connecting' }
              : { dot: 'dot-danger', text: '离线', status: 'unavailable' }));

    const sidebar = el(doc, 'aside', {
      className: 'sidebar',
      'data-layout-region': 'workspace-sidebar',
      'aria-label': '工作区侧栏',
    }, [
      el(doc, 'div', { className: 'side-top' }, [
        el(doc, 'span', { className: 'side-brand', text: 'Baton' }),
      ]),
      el(doc, 'div', { className: 'side-scroll' }, [
        workspaceGroup,
      ]),
      el(doc, 'div', { className: 'side-foot' }, [
        el(doc, 'button', {
          type: 'button',
          className: appearanceSelected ? 'nav-item active' : 'nav-item',
          'data-view': 'appearance',
          'data-open-appearance': 'true',
          'aria-current': appearanceSelected ? 'page' : undefined,
          'aria-label': `应用图标（当前：${activeIconDesc.title}）`,
          title: `应用图标：${activeIconDesc.title}`,
          onClick: () => void handlers.setView('appearance', false),
          onKeydown: (/** @type {any} */ e) => handleNavKeydown(e, appearanceIndex),
        }, [
          el(doc, 'img', {
            className: 'brand-icon-img',
            loading: 'eager',
            decoding: 'sync',
            src: brandIconSrc,
            alt: '',
            width: '18',
            height: '18',
          }),
          el(doc, 'span', { className: 'nav-label', text: '应用图标' }),
        ]),
        el(doc, 'div', {
          className: 'side-status',
          'data-connection-status': sideStatusMeta.status,
          role: 'status',
          'aria-live': 'polite',
        }, [
          el(doc, 'span', { className: `status-dot ${sideStatusMeta.dot}`, 'aria-hidden': 'true' }),
          el(doc, 'span', { text: sideStatusMeta.text }),
        ]),
      ]),
    ]);

    // 顶栏面包屑与页面操作
    const parentCrumbText = currentProjectMeta ? currentProjectMeta.label : 'Baton';
    const crumbParent = state.view === 'setup'
      ? el(doc, 'span', { className: 'crumb-parent', text: parentCrumbText })
      : el(doc, 'button', {
          type: 'button',
          className: 'crumb-parent crumb-link',
          onClick: () => void handlers.setView('setup', false),
        }, [parentCrumbText]);

    const topBar = el(doc, 'header', { className: 'top' }, [
      el(doc, 'div', { className: 'crumb', 'aria-label': '当前位置' }, [
        crumbParent,
        el(doc, 'span', { className: 'crumb-sep', 'aria-hidden': 'true', text: '›' }),
        el(doc, 'b', { className: 'crumb-current', text: currentViewMeta.label }),
      ]),
      el(doc, 'div', { className: 'actions' }, [
        el(doc, 'button', {
          type: 'button',
          className: isDemo ? 'text demo-on' : 'text action',
          'data-action': 'toggle-demo',
          'aria-pressed': isDemo ? 'true' : 'false',
          onClick: () => handlers.toggleDemoMode(),
        }, [isDemo ? '退出演练模式' : '演练模式']),
      ]),
    ]);

    // 演练模式柔底横幅
    const demoBar = isDemo
      ? el(doc, 'div', { className: 'demo-banner', role: 'status', 'aria-live': 'polite' }, [
          el(doc, 'span', { className: 'demo-banner-badge', text: '仅合成样例' }),
          el(doc, 'strong', { text: '隔离演练模式' }),
          el(doc, 'span', { text: '当前展示均为独立合成样例，与真实项目、运行状态及任务服务严格分离。' }),
        ])
      : null;

    const mainRegion = el(doc, 'section', {
      id: 'workbench-main',
      className: 'workspace-main',
      tabindex: '-1',
    });

    const viewUnintegrated = state.isViewUnintegrated(state.view);

    switch (state.view) {
      case 'team':
        renderTeam(mainRegion, state, handlers);
        break;
      case 'flow':
        renderFlow(mainRegion, state, handlers);
        break;
      case 'resources':
        renderResources(mainRegion, state, handlers);
        break;
      case 'board':
        renderBoard(mainRegion, state, handlers);
        break;
      case 'serena':
        renderSerena(mainRegion, state, handlers);
        break;
      case 'knowledge':
        renderKnowledge({
          doc,
          connected: state.privateSyncState.connected,
          sources: state.privateSyncState.knowledge?.sources ?? [],
          preview: state.knowledgePreview,
          busy: state.isBusy('sync.state') || state.isBusy('knowledge.preview') || state.isBusy('knowledge.confirm'),
          disabled: (!state.hasAuthorizedProject && !isDemo) || viewUnintegrated,
          handlers: {
            onPreview: (/** @type {string} */ sk, /** @type {string} */ op) => void handlers.previewKnowledge(sk, op),
            onConfirm: (/** @type {any} */ p, /** @type {'approve' | 'cancel'} */ d) => void handlers.confirmKnowledge(p, d),
          },
        }, mainRegion);
        break;
      case 'sync':
        renderSync({
          doc,
          connected: state.privateSyncState.connected,
          repo: state.privateSyncState.repo,
          keyHandle: state.privateSyncState.keyHandle,
          sync: state.privateSyncState.sync,
          busy: state.isBusy('sync.state') || state.isBusy('sync.connect') || state.isBusy('sync.action') || state.isBusy('project.check'),
          disabled: (!state.hasAuthorizedProject && !isDemo) || viewUnintegrated,
          handlers: {
            onConnect: (/** @type {string} */ op, /** @type {any} */ extra) => void handlers.connectSync(op, extra),
            onSyncAction: (/** @type {string} */ op, /** @type {any} */ extra) => void handlers.runSyncAction(op, extra),
            onRecheckEnv: () => void handlers.recheckEnvAfterRestore(),
          },
        }, mainRegion);
        break;
      case 'devices':
        renderDevices({
          doc,
          project: snap.project,
          devices: state.privateSyncState.devices,
          preview: state.devicePreview,
          busy: state.isBusy('sync.state') || state.isBusy('devices.action'),
          disabled: (!state.hasAuthorizedProject && !isDemo) || viewUnintegrated,
          handlers: {
            onDeviceAction: (/** @type {string} */ op, /** @type {any} */ extra) => void handlers.runDeviceAction(op, extra),
          },
        }, mainRegion);
        break;
      case 'appearance':
        renderAppearance(mainRegion, state, handlers);
        break;
      default:
        renderSetup(mainRegion, state, handlers);
        break;
    }

    // 页面核心动作不在 capabilities 中时，在顶部插入统一的 .pm-idle 说明卡
    if (viewUnintegrated && state.view !== 'flow') {
      const unintegratedCard = el(doc, 'div', {
        className: 'pm-idle',
        role: 'note',
        'data-unintegrated-notice': 'true',
      }, [
        el(doc, 'span', { className: 'pm-idle-dot', 'aria-hidden': 'true' }),
        el(doc, 'div', { className: 'pm-idle-body' }, [
          el(doc, 'span', { className: 'pm-idle-title', text: '此功能尚未接入本机服务' }),
          el(doc, 'p', {
            className: 'pm-idle-desc',
            text: '当前版本的本机服务暂未开放该页的后端处理能力，相关按钮已禁用；你可以先管理工作区、更换应用图标或切换演练模式预览。',
          }),
        ]),
      ]);
      if (mainRegion.firstChild && typeof mainRegion.insertBefore === 'function') {
        mainRegion.insertBefore(unintegratedCard, mainRegion.firstChild);
      } else {
        const existing = [...(mainRegion.children ?? [])];
        mainRegion.replaceChildren(unintegratedCard, ...existing);
      }
    }

    const viewArea = el(doc, 'div', { className: 'view' }, [
      demoBar,
      mainRegion,
    ]);

    const mainCol = el(doc, 'div', { className: 'main-col', 'data-layout-region': 'main-content' }, [
      topBar,
      viewArea,
    ]);

    const appShell = el(doc, 'div', { className: 'app-shell', onClick: organizer.outsideClick }, [
      sidebar,
      mainCol,
      featureRail,
    ]);

    const orcaDialog = renderOrcaDialog(doc);

    const liveToast = state.banner
      ? el(doc, 'div', {
          className: `toast status toast-${state.banner.tone}`,
          role: 'status',
          'aria-live': 'polite',
          'data-toast': 'true',
          'data-toast-tone': state.banner.tone,
          onMouseenter: () => pauseToastTimer(),
          onMouseleave: () => resumeToastTimer(),
        }, [state.banner.text])
      : null;

    root.replaceChildren(
      ...[skipLink, appShell, orcaDialog, liveToast].filter(Boolean),
    );
    lastRenderedView = state.view;

    const nextSideScrollEl = typeof root.querySelector === 'function' ? root.querySelector('.side-scroll') : null;
    const nextRailScrollEl = typeof root.querySelector === 'function' ? root.querySelector('.rail-scroll') : null;
    if (nextSideScrollEl && prevSideScrollTop > 0) {
      nextSideScrollEl.scrollTop = prevSideScrollTop;
    }
    if (nextRailScrollEl && prevRailScrollTop > 0) {
      nextRailScrollEl.scrollTop = prevRailScrollTop;
    }
    if (sameView && prevViewScrollTop > 0) {
      viewArea.scrollTop = prevViewScrollTop;
    }

    if (focusSelector || hadFocusInRoot) {
      let target = focusSelector ? root.querySelector(focusSelector) : null;
      if (!target || target.disabled) {
        target = root.querySelector(`button[data-view="${state.view}"]`);
      }
      if (target && typeof target.focus === 'function') {
        if (!preferredFocusSelector) {
          target.focus({ preventScroll: true });
        } else {
          target.focus();
        }
      }
    }

    if (nextSideScrollEl && prevSideScrollTop > 0) {
      nextSideScrollEl.scrollTop = prevSideScrollTop;
    }
    if (!preferredFocusSelector && nextRailScrollEl && prevRailScrollTop > 0) {
      nextRailScrollEl.scrollTop = prevRailScrollTop;
    }
    if (sameView && prevViewScrollTop > 0) {
      viewArea.scrollTop = prevViewScrollTop;
    }
  }

  renderApp();
  const health = await dispatchAction('health', {}, { bridge });
  state.connection = health.ok ? 'connected' : 'unavailable';
  if (!health.ok) {
    setBanner('warn', messageForCode('service-unavailable'));
  }
  renderApp();
  if (health.ok && opts.autoLoadWorkspaces === true && state.mode === 'real') {
    await loadInitialWorkspaces();
    if (opts.autoSyncOrca) {
      await syncSidebar();
      const win = root.ownerDocument.defaultView;
      if (win) {
        const timer = win.setInterval(syncSidebar, syncIntervalMs);
        win.addEventListener('focus', syncSidebar);
        win.addEventListener('pagehide', () => {
          win.clearInterval(timer);
          win.removeEventListener('focus', syncSidebar);
        }, { once: true });
      }
    }
  }
}

if (globalThis.document) {
  const root = document.getElementById('app');
  if (root) void mount(root, callWailsBridge, { autoLoadWorkspaces: true, autoSyncOrca: true });
}
