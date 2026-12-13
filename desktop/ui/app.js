// 窗口主入口：首次加载严格只经 Bridge.Call 发送一次固定健康请求；兼容极简壳挂载与完整桌面工作台交互。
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
import { renderFlow } from './flow.js';
import { renderSetup } from './onboarding.js';
import { renderResources } from './resources.js';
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
]);

/**
 * @param {any} root
 * @returns {boolean}
 */
function isDomContainer(root) {
  return Boolean(root && root.ownerDocument && typeof root.ownerDocument.createElement === 'function' && typeof root.replaceChildren === 'function');
}

/**
 * @param {Array<{ projectId: string, rootBindingId: string, label: string }>} projects
 * @returns {any}
 */
function createOfflineRealSnapshot(projects) {
  const primary = projects[0] ?? { projectId: 'proj-unselected', rootBindingId: 'root-unselected', label: '未选择项目（离线预览）' };
  return {
    mode: 'real',
    project: { projectId: primary.projectId, rootBindingId: primary.rootBindingId },
    projects: projects.length > 0 ? projects.map(p => ({ ...p })) : [primary],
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
  /** @type {any} */
  const state = Object.assign({
    connection: 'connecting',
    mode: 'real',
    view: 'setup',
    setupStep: 1,
    viewToken: 0,
    inflight: new Set(),
    syncedProjects: new Set(),
    realSnapshot: createOfflineRealSnapshot(initialProjects),
    demoSnapshot: createDemoSnapshot(),
    selectedTemplateId: /** @type {any} */ (undefined),
    teamPreview: /** @type {any} */ (null),
    teamConfirmedItems: new Set(),
    graphConfirmed: false,
    resourceConfirmed: new Set(),
    reviewBackend: 'local',
    focusOutcome: /** @type {any} */ (null),
    banner: /** @type {any} */ (null),
    get snapshot() {
      return state.mode === 'demo' ? state.demoSnapshot : state.realSnapshot;
    },
  });

  function currentProjectRef() {
    const p = state.snapshot.project;
    return { projectId: p.projectId, rootBindingId: p.rootBindingId };
  }

  function resetTransientSelection() {
    state.teamPreview = null;
    state.teamConfirmedItems.clear();
    state.graphConfirmed = false;
    state.resourceConfirmed.clear();
    state.focusOutcome = null;
  }

  function setBanner(/** @type {'info' | 'ok' | 'warn' | 'danger'} */ tone, /** @type {string} */ text) {
    state.banner = { tone, text };
  }

  /**
   * 仅在视图代数与目标项目仍匹配时才允许应用异步结果，防止慢响应跨项目或跨模式污染。
   * @param {number} token
   * @param {string} mode
   * @param {string} projectId
   */
  function stillCurrent(token, mode, projectId) {
    return state.viewToken === token && state.mode === mode && state.snapshot.project.projectId === projectId;
  }

  async function refreshState() {
    if (state.mode === 'demo') {
      setBanner('info', '隔离演练模式：已刷新本地合成样例状态，未触碰真实服务。');
      renderApp();
      return;
    }
    if (state.connection !== 'connected') {
      setBanner('warn', messageForCode('service-unavailable'));
      renderApp();
      return;
    }
    const proj = currentProjectRef();
    const token = state.viewToken;
    const result = await dispatchAction(
      'workbench.state',
      { projectId: proj.projectId, rootBindingId: proj.rootBindingId, mode: 'real' },
      { bridge, expectedProject: proj, inflight: state.inflight, lockKey: 'workbench.state' },
    );
    if (!stillCurrent(token, 'real', proj.projectId)) return;
    if (result.ok && result.data) {
      state.realSnapshot = result.data;
      state.syncedProjects.add(proj.projectId);
      if (!state.selectedTemplateId && result.data.templates?.[0]) {
        state.selectedTemplateId = result.data.templates[0].id;
      }
      setBanner('ok', '已同步当前受控项目的最新状态投影。');
    } else if (!result.ok) {
      setBanner('warn', result.message);
    }
    renderApp();
  }

  async function ensureSyncedForCurrentProject() {
    if (state.mode !== 'real' || state.connection !== 'connected') return;
    const proj = currentProjectRef();
    if (proj.projectId === 'proj-unselected') return;
    if (state.syncedProjects.has(proj.projectId)) return;
    await refreshState();
  }

  const handlers = {
    setSetupStep(/** @type {number} */ nextStep) {
      state.setupStep = nextStep;
      renderApp();
    },
    async setView(/** @type {string} */ nextView, /** @type {boolean} */ moveFocus = false) {
      state.view = nextView;
      renderApp();
      if (moveFocus) {
        const tab = root.querySelector(`[role="tab"][data-view="${nextView}"]`);
        tab?.focus();
      }
      if (nextView === 'team' || nextView === 'resources' || nextView === 'board') {
        await ensureSyncedForCurrentProject();
      }
    },
    async selectProject(/** @type {{ projectId: string, rootBindingId: string, label: string }} */ proj) {
      if (state.mode === 'demo') return;
      if (proj.projectId === state.realSnapshot.project.projectId) return;
      state.viewToken += 1;
      resetTransientSelection();
      state.realSnapshot = {
        ...state.realSnapshot,
        project: { projectId: proj.projectId, rootBindingId: proj.rootBindingId },
        configured: false,
      };
      state.selectedTemplateId = undefined;
      setBanner('info', `已切换受控工作区：${proj.label}`);
      renderApp();
      if (state.connection === 'connected') {
        await refreshState();
      }
    },
    toggleDemoMode() {
      state.viewToken += 1;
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
        setBanner('info', '隔离演练：已刷新合成项目环境状态（未访问真实磁盘或命令）。');
        renderApp();
        return;
      }
      if (state.connection !== 'connected') {
        setBanner('warn', messageForCode('service-unavailable'));
        renderApp();
        return;
      }
      const proj = currentProjectRef();
      const token = state.viewToken;
      state.graphConfirmed = false;
      const promise = dispatchAction(
        'project.check',
        { projectId: proj.projectId, rootBindingId: proj.rootBindingId },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: 'project.check' },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj.projectId)) return;
      if (result.ok && result.data) {
        state.realSnapshot = {
          ...state.realSnapshot,
          readiness: result.data.readiness,
          configured: Boolean(state.realSnapshot.activeTeam && result.data.readiness.state === 'checked' && result.data.readiness.blockers.length === 0),
        };
        setBanner('ok', '已完成当前项目只读环境检查。');
      } else if (!result.ok) {
        setBanner('warn', result.message);
      }
      renderApp();
    },
    toggleGraphConfirm() {
      state.graphConfirmed = !state.graphConfirmed;
      renderApp();
    },
    async prepareGraph() {
      const fp = state.snapshot.readiness?.graphPreviewFingerprint;
      if (!state.graphConfirmed || !fp) {
        setBanner('warn', messageForCode('permission-denied'));
        renderApp();
        return;
      }
      if (state.mode === 'demo') {
        state.demoSnapshot = {
          ...state.demoSnapshot,
          readiness: { ...state.demoSnapshot.readiness, graph: 'queryable', blockers: [] },
        };
        state.graphConfirmed = false;
        setBanner('info', '隔离演练：合成图谱状态已切换为可查询。');
        renderApp();
        return;
      }
      const proj = currentProjectRef();
      const token = state.viewToken;
      const promise = dispatchAction(
        'project.prepare-graph',
        { projectId: proj.projectId, rootBindingId: proj.rootBindingId, previewFingerprint: fp },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: 'project.prepare-graph' },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj.projectId)) return;
      state.graphConfirmed = false;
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
        setBanner('ok', '已完成受控图谱准备，图谱现已可查询。');
      } else if (!result.ok) {
        setBanner('warn', result.message);
      }
      renderApp();
    },
    selectTemplate(/** @type {string} */ tplId) {
      state.selectedTemplateId = tplId;
      state.teamPreview = null;
      state.teamConfirmedItems.clear();
      renderApp();
    },
    async previewTeam(/** @type {'package' | 'local'} */ sourceKind, /** @type {string} */ templateId) {
      if (state.mode === 'demo') {
        const tpl = state.demoSnapshot.templates[0];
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
        state.teamConfirmedItems.clear();
        setBanner('info', '隔离演练：已生成本地合成团队预览。');
        renderApp();
        return;
      }
      const proj = currentProjectRef();
      const token = state.viewToken;
      state.teamConfirmedItems.clear();
      const ref = templateId
        ? { projectId: proj.projectId, rootBindingId: proj.rootBindingId, sourceKind, templateId }
        : { projectId: proj.projectId, rootBindingId: proj.rootBindingId, sourceKind };
      const promise = dispatchAction('team.preview', ref, { bridge, expectedProject: proj, inflight: state.inflight, lockKey: 'team.preview' });
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj.projectId)) return;
      if (result.ok && result.data) {
        state.teamPreview = result.data;
        setBanner(result.data.blocked ? 'warn' : 'info', result.data.blocked ? '预览存在阻塞项，已禁止保存。' : '已生成团队预览，请逐项勾选确认后保存。');
      } else if (!result.ok) {
        state.teamPreview = null;
        setBanner('warn', result.message);
      }
      renderApp();
    },
    toggleTeamConfirmItem(/** @type {number} */ idx) {
      if (state.teamConfirmedItems.has(idx)) state.teamConfirmedItems.delete(idx);
      else state.teamConfirmedItems.add(idx);
      renderApp();
    },
    async applyTeam() {
      const preview = state.teamPreview;
      if (!preview || preview.blocked) return;
      const allConfirmed = preview.changes.length > 0 && preview.changes.every((/** @type {any} */ _, /** @type {number} */ i) => state.teamConfirmedItems.has(i));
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
        state.teamConfirmedItems.clear();
        setBanner('info', '隔离演练：已在合成样例中保存团队偏好，不影响真实项目。');
        renderApp();
        return;
      }
      const proj = currentProjectRef();
      const token = state.viewToken;
      const promise = dispatchAction(
        'team.apply',
        {
          projectId: proj.projectId,
          rootBindingId: proj.rootBindingId,
          sourceKind: preview.source,
          templateId: preview.team.id,
          previewFingerprint: preview.previewFingerprint,
        },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: 'team.apply' },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj.projectId)) return;
      if (result.ok && result.data) {
        state.realSnapshot = {
          ...state.realSnapshot,
          activeTeam: result.data.team,
          configured: Boolean(state.realSnapshot.readiness?.state === 'checked' && (state.realSnapshot.readiness.blockers?.length ?? 0) === 0),
        };
        state.teamPreview = null;
        state.teamConfirmedItems.clear();
        setBanner('ok', `已保存当前项目团队模板 ${result.data.team.id}（v${result.data.team.version}）。`);
      } else if (!result.ok) {
        setBanner('warn', result.message);
      }
      renderApp();
    },
    toggleResourceConfirm(/** @type {string} */ key) {
      if (state.resourceConfirmed.has(key)) state.resourceConfirmed.delete(key);
      else state.resourceConfirmed.add(key);
      renderApp();
    },
    async applyResource(/** @type {any} */ ref, /** @type {'distribute' | 'restore'} */ operation, /** @type {number} */ revision) {
      const key = `${ref.kind}:${ref.id}:${ref.agent}`;
      if (!state.resourceConfirmed.has(key) || state.mode === 'demo') return;
      const proj = currentProjectRef();
      const token = state.viewToken;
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
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: `resource.apply:${key}` },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj.projectId)) return;
      state.resourceConfirmed.delete(key);
      if (result.ok && result.data) {
        state.realSnapshot = { ...state.realSnapshot, inventory: result.data.inventory };
        setBanner('ok', `已完成资源 ${ref.id} 的受控操作并复核最新状态。`);
      } else if (!result.ok) {
        setBanner('warn', result.message);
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
      const proj = currentProjectRef();
      const token = state.viewToken;
      const promise = dispatchAction(
        'review.start',
        { projectId: proj.projectId, rootBindingId: proj.rootBindingId, templateId, backend },
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: 'review.start' },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj.projectId)) return;
      if (result.ok && result.data) {
        state.realSnapshot = {
          ...state.realSnapshot,
          run: result.data.run,
          board: result.data.board,
        };
        setBanner('ok', `已发起隔离受控评审 ${result.data.run.runId}。`);
      } else if (!result.ok) {
        setBanner('warn', result.message);
      }
      renderApp();
    },
    async focusOrigin(/** @type {any} */ row) {
      if (state.mode === 'demo') {
        state.focusOutcome = {
          ok: true,
          ref: row.ref,
          ownerEpoch: row.ownerEpoch,
          jumpRef: row.jumpRef,
        };
        setBanner('info', '隔离演练：已演示原会话定位回执（未切换真实终端）。');
        renderApp();
        return;
      }
      const proj = currentProjectRef();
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
        { bridge, expectedProject: proj, inflight: state.inflight, lockKey: `board.focus:${row.ref.attemptId}` },
      );
      renderApp();
      const result = await promise;
      if (!stillCurrent(token, 'real', proj.projectId)) return;
      if (result.ok && result.data) {
        state.focusOutcome = {
          ok: true,
          ref: result.data.ref,
          ownerEpoch: result.data.ownerEpoch,
          jumpRef: result.data.jumpRef,
        };
        setBanner('ok', '已精确核验并定位到隔离受控原会话。');
      } else if (!result.ok) {
        state.focusOutcome = {
          ok: false,
          code: result.code,
          message: result.message,
          projectId: row.ref.projectId,
          rootBindingId: proj.rootBindingId,
          runId: row.ref.runId,
          attemptId: row.ref.attemptId,
        };
        setBanner('warn', result.message);
      }
      renderApp();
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

  function renderApp() {
    const doc = root.ownerDocument;
    const snap = state.snapshot;
    root.dataset.state = state.connection;
    root.dataset.mode = state.mode;
    root.dataset.view = state.view;
    root.dataset.configured = String(Boolean(snap.configured));
    root.dataset.projectId = snap.project.projectId;

    const skipLink = el(doc, 'a', { className: 'skip-link', href: '#workbench-main', text: '跳到主工作区' });

    const demoBar = state.mode === 'demo'
      ? el(doc, 'div', { className: 'demo-banner', role: 'status', 'aria-live': 'polite' }, [
          el(doc, 'strong', { text: '隔离演练模式' }),
          el(doc, 'span', { text: '当前展示均为独立合成样例，与真实项目、运行状态及任务服务严格分离。' }),
        ])
      : null;

    const topbar = el(doc, 'header', { className: 'topbar' }, [
      el(doc, 'div', { className: 'brand-block' }, [
        el(doc, 'h1', { className: 'brand-title', text: 'Baton 工作台' }),
        el(doc, 'span', { className: 'brand-sub mono', text: `${snap.project.projectId}` }),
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
  }

  renderApp();
  const health = await dispatchAction('health', {}, { bridge });
  state.connection = health.ok ? 'connected' : 'unavailable';
  if (!health.ok) {
    setBanner('warn', messageForCode('service-unavailable'));
  }
  renderApp();
}

if (globalThis.document) {
  const root = document.getElementById('app');
  if (root) void mount(root);
}
