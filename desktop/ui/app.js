// 窗口主入口：首次加载严格只经 Bridge.Call 发送一次固定健康请求；兼容极简壳挂载与完整桌面工作台交互。
import {
  BUILTIN_APP_ICONS,
  createDefaultAppIconState,
  DEFAULT_APP_ICON_ID,
  describeAppIcon,
  renderAppearance,
} from './appearance.js';
import { renderBoard } from './board.js';
import {
  callWailsBridge,
  createDemoSnapshot,
  dispatchAction,
  el,
  IPC_VERSION,
  messageForCode,
  requestId,
  statusBadge,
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

const VIEWS = Object.freeze([
  { id: 'setup', label: '开始引导' },
  { id: 'team', label: '团队模板' },
  { id: 'flow', label: '工作流说明' },
  { id: 'resources', label: '资源中心' },
  { id: 'board', label: '待办与评审' },
  { id: 'serena', label: 'Serena 管理' },
  { id: 'knowledge', label: '知识来源' },
  { id: 'sync', label: '私人同步' },
  { id: 'devices', label: '设备切换' },
  { id: 'appearance', label: '应用图标' },
]);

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
  const role = attr('role');
  const view = attr('data-view');
  if (role === 'tab' && view) return `[role="tab"][data-view="${view}"]`;
  const selectProj = attr('data-select-project');
  const rootBinding = attr('data-root-binding');
  if (selectProj && rootBinding) return `button[data-select-project="${selectProj}"][data-root-binding="${rootBinding}"]`;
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

  function setBanner(/** @type {'info' | 'ok' | 'warn' | 'danger'} */ tone, /** @type {string} */ text) {
    state.banner = { tone, text };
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
      renderApp(moveFocus ? `[role="tab"][data-view="${nextView}"]` : undefined);
      if (nextView === 'team' || nextView === 'resources' || nextView === 'board' || nextView === 'serena') {
        await ensureSyncedForCurrentProject();
      } else if (nextView === 'knowledge' || nextView === 'sync' || nextView === 'devices') {
        await refreshSyncState();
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
      const promise = dispatchAction(
        'workspace.orca.preview',
        {},
        { bridge, inflight: state.inflight, lockKey: scopedLockKey('workspace.orca.preview') },
      );
      renderApp();
      const result = await promise;
      if (state.mode !== 'real' || state.viewToken !== token) return;
      if (result.ok && result.data) {
        state.orcaSyncPreview = result.data;
        state.orcaSelectedAddIds.clear();
        state.orcaSelectedRemoveIds.clear();
        if (result.data.orcaState === 'ready') {
          for (const item of result.data.candidates) {
            if (item.status === 'new') {
              state.orcaSelectedAddIds.add(item.candidateId);
            }
          }
          setBanner('info', result.data.notice);
        } else {
          setBanner('warn', result.data.notice);
        }
      } else if (!result.ok) {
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
        state.orcaSyncPreview = null;
        state.orcaSelectedAddIds.clear();
        state.orcaSelectedRemoveIds.clear();
        applyWorkspaceUpdate(result.data.project, result.data.projects);
        setBanner(result.data.outcome === 'imported' ? 'ok' : 'info', result.data.notice);
      } else if (!result.ok) {
        if (result.code === 'stale-preview') {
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

  function handleTabKeydown(/** @type {any} */ event, /** @type {number} */ index) {
    const key = event.key;
    let next = -1;
    if (key === 'ArrowRight' || key === 'ArrowDown') next = (index + 1) % VIEWS.length;
    else if (key === 'ArrowLeft' || key === 'ArrowUp') next = (index - 1 + VIEWS.length) % VIEWS.length;
    else if (key === 'Home') next = 0;
    else if (key === 'End') next = VIEWS.length - 1;
    else if (key === 'Escape') {
      state.banner = null;
      renderApp();
      return;
    }
    if (next >= 0) {
      event.preventDefault();
      void handlers.setView(VIEWS[next].id, true);
    }
  }

  /**
   * @param {...any} renderRest
   */
  function renderApp(...renderRest) {
    const preferredFocusSelector = typeof renderRest[0] === 'string' ? renderRest[0] : null;
    const doc = root.ownerDocument;
    const prevActive = doc.activeElement ?? null;
    const hadFocusInRoot = Boolean(prevActive && prevActive !== root && isWithinRoot(root, prevActive));
    const focusSelector = preferredFocusSelector ?? captureFocusSelector(root, prevActive);

    const snap = state.snapshot;
    root.dataset.state = state.connection;
    root.dataset.mode = state.mode;
    root.dataset.view = state.view;
    root.dataset.configured = String(Boolean(snap.configured));
    root.dataset.projectId = snap.project.projectId;
    root.dataset.rootBindingId = snap.project.rootBindingId;
    root.dataset.syncState = state.mode === 'demo' ? 'demo' : state.projectSyncState;

    const skipLink = el(doc, 'a', { className: 'skip-link', href: '#workbench-main', text: '跳到主工作区' });

    const demoBar = state.mode === 'demo'
      ? el(doc, 'div', { className: 'demo-banner', role: 'status', 'aria-live': 'polite' }, [
          el(doc, 'strong', { text: '隔离演练模式' }),
          el(doc, 'span', { text: '当前展示均为独立合成样例，与真实项目、运行状态及任务服务严格分离。' }),
        ])
      : null;

    const activeIcon = state.mode === 'demo' ? state.demoAppIcon : state.appIcon;
    const activeIconDesc = describeAppIcon(activeIcon);
    const brandIconSrc = activeIcon.previewPath || '/icons/pixel-01.png';

    const topbar = el(doc, 'header', { className: 'topbar' }, [
      el(doc, 'div', { className: 'brand-block' }, [
        el(doc, 'button', {
          type: 'button',
          className: state.view === 'appearance' ? 'brand-icon-btn brand-icon-btn-active' : 'brand-icon-btn',
          'data-open-appearance': 'true',
          'aria-label': `更换应用图标（当前：${activeIconDesc.title}）`,
          title: `当前图标：${activeIconDesc.title}，点击前往更换`,
          onClick: () => void handlers.setView('appearance', false),
        }, [
          el(doc, 'img', {
            className: 'brand-icon-img',
            src: brandIconSrc,
            alt: '',
            width: '36',
            height: '36',
          }),
        ]),
        el(doc, 'div', { className: 'brand-text-group' }, [
          el(doc, 'h1', { className: 'brand-title', text: 'Baton 工作台' }),
          el(doc, 'span', { className: 'brand-sub mono', text: `${snap.project.projectId}` }),
        ]),
      ]),
      el(doc, 'div', { className: 'topbar-controls' }, [
        statusBadge(doc, state.connection),
        el(doc, 'button', {
          type: 'button',
          className: state.mode === 'demo' ? 'btn btn-demo-active' : 'btn btn-ghost',
          'data-action': 'toggle-demo',
          'aria-pressed': state.mode === 'demo' ? 'true' : 'false',
          onClick: () => handlers.toggleDemoMode(),
        }, [state.mode === 'demo' ? '退出隔离演练' : '隔离演练预览']),
      ]),
    ]);

    const nav = el(doc, 'nav', { className: 'main-nav', role: 'tablist', 'aria-label': '工作台主导航' }, VIEWS.map((item, idx) => {
      const selected = state.view === item.id;
      return el(doc, 'button', {
        type: 'button',
        role: 'tab',
        className: selected ? 'nav-tab nav-tab-active' : 'nav-tab',
        'data-view': item.id,
        'aria-selected': selected ? 'true' : 'false',
        tabindex: selected ? '0' : '-1',
        onClick: () => void handlers.setView(item.id, false),
        onKeydown: (/** @type {any} */ e) => handleTabKeydown(e, idx),
      }, [item.label]);
    }));

    const liveFeedback = state.banner
      ? el(doc, 'div', {
          className: `feedback-bar feedback-${state.banner.tone}`,
          role: 'status',
          'aria-live': 'polite',
        }, [state.banner.text])
      : null;

    const mainRegion = el(doc, 'section', {
      id: 'workbench-main',
      className: 'workspace-main',
      role: 'tabpanel',
      tabindex: '-1',
    });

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
          disabled: !state.hasAuthorizedProject && state.mode === 'real',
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
          disabled: !state.hasAuthorizedProject && state.mode === 'real',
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
          disabled: !state.hasAuthorizedProject && state.mode === 'real',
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

    const footer = el(doc, 'footer', { className: 'app-footer' }, [
      el(doc, 'p', { className: 'note', text: '本地测试包，未签名，不是正式发行版。所有操作均经受控白名单与项目绑定二次核验。' }),
    ]);

    root.replaceChildren(
      ...[skipLink, demoBar, topbar, nav, liveFeedback, mainRegion, footer].filter(Boolean),
    );

    if (focusSelector || hadFocusInRoot) {
      let target = focusSelector ? root.querySelector(focusSelector) : null;
      if (!target || target.disabled) {
        target = root.querySelector(`[role="tab"][data-view="${state.view}"]`);
      }
      if (target && typeof target.focus === 'function') {
        target.focus();
      }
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
  }
}

if (globalThis.document) {
  const root = document.getElementById('app');
  if (root) void mount(root, callWailsBridge, { autoLoadWorkspaces: true });
}
