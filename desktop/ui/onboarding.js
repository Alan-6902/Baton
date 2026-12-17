// 首页（概览）：无工作区时展示 Magpie 虚线空态卡与双入口；有工作区时展示环境概览与三步引导（工作区切换与 Orca 同步位于侧栏和对话框）。
import { el, hasOwnKey, statusBadge } from './commands.js';

const STEPS = Object.freeze([
  { id: 1, title: '第一步：核对项目与环境', summary: '只读检查项目根与工具状态，必填阻塞与可选项分开提示。' },
  { id: 2, title: '第二步：预览并确认团队', summary: '通过配置包导入或本机整理预览归属差异，逐项确认后生效。' },
  { id: 3, title: '第三步：隔离评审与待办跟踪', summary: '在不接入暂缓流程的前提下，发起隔离评审或定位等待确认的原会话。' },
]);

const TOOL_LABELS = Object.freeze({
  graphifyy: 'Graphify 代码图谱',
  serena: 'Serena 语义服务',
  magpie: '原版 Magpie',
  tmux: '本机 tmux',
  claude: 'Claude Code',
  codex: 'Codex CLI',
  pi: 'Pi CLI',
  agy: 'Antigravity CLI',
});

/**
 * @param {any} container
 * @param {any} state
 * @param {any} handlers
 */
export function renderSetup(container, state, handlers) {
  const doc = container.ownerDocument;
  const snapshot = state.snapshot;
  const isOffline = state.mode === 'real' && state.connection !== 'connected';
  const isDemo = state.mode === 'demo';
  const projects = Array.isArray(snapshot.projects) ? snapshot.projects : [];

  // 真实模式下尚未添加任何工作区：直接渲染 Magpie 虚线空态卡（.lib-empty）
  if (!isDemo && projects.length === 0) {
    const busyAdd = state.isBusy('workspace.add');
    const busyPreview = state.isBusy('workspace.orca.preview');
    const busyImport = state.isBusy('workspace.orca.import');
    const actionsDisabled = isOffline || busyAdd || busyPreview || busyImport;

    const emptyCard = el(doc, 'section', {
      className: 'lib-empty',
      'data-empty-workspaces': 'true',
      'aria-labelledby': 'empty-workspaces-title',
    }, [
      el(doc, 'b', { id: 'empty-workspaces-title', text: '还没有工作区' }),
      el(doc, 'p', { text: '添加一个本机 Git 项目，或从 Orca 导入已有工作区。' }),
      el(doc, 'div', { className: 'lib-empty-actions', role: 'group', 'aria-label': '工作区入口操作' }, [
        el(doc, 'button', {
          type: 'button',
          className: 'text primary',
          'data-action': 'workspace.add',
          'data-workspace-entry': 'empty',
          disabled: actionsDisabled,
          'aria-busy': busyAdd ? 'true' : undefined,
          onClick: () => handlers.addWorkspace(),
        }, [busyAdd ? '正在选择目录…' : '添加工作区']),
        el(doc, 'button', {
          type: 'button',
          className: 'text action',
          'data-action': 'workspace.orca.preview',
          'data-workspace-entry': 'empty',
          disabled: actionsDisabled,
          'aria-busy': busyPreview ? 'true' : undefined,
          onClick: () => handlers.previewOrcaWorkspaces(),
        }, [busyPreview ? '正在读取 Orca…' : '从 Orca 同步']),
      ]),
      isOffline
        ? el(doc, 'span', { className: 'muted small', text: '本机任务服务未连接，连接后即可添加或同步工作区。' })
        : null,
    ]);

    container.replaceChildren(emptyCard);
    return;
  }

  const readiness = snapshot.readiness;
  const hasAuth = Boolean(state.hasAuthorizedProject);
  const checkUnavailable = typeof state.isActionUnavailable === 'function' && state.isActionUnavailable('project.check');
  const graphUnavailable = typeof state.isActionUnavailable === 'function' && state.isActionUnavailable('project.prepare-graph');
  const blockedReal = isOffline || (!isDemo && !hasAuth);
  const busyCheck = state.isBusy('project.check');
  const busyGraph = state.isBusy('project.prepare-graph');
  const stepIndex = state.setupStep;

  const heroStatus = state.connection === 'connected'
    ? (snapshot.configured
        ? '服务已连接 · 当前项目通用准备已就绪（Super-X 流程仍未接入）'
        : (!isDemo && !hasAuth
            ? '服务已连接，但尚未绑定已授权工作区（已阻止使用占位符发起项目请求）'
            : '服务已连接，但当前项目与团队尚未就绪（连接不等于可执行）'))
    : '离线预览模式：本机任务服务未连接，可浏览概览与说明，写入与检查已阻止';

  const hero = el(doc, 'section', { className: 'card hero-card', 'aria-labelledby': 'setup-hero-title' }, [
    el(doc, 'div', { className: 'hero-head' }, [
      el(doc, 'div', {}, [
        el(doc, 'p', { className: 'eyebrow', text: isDemo ? '隔离演练概览（仅合成样例）' : '工作区概览' }),
        el(doc, 'h2', { id: 'setup-hero-title', text: STEPS[stepIndex - 1].title }),
        el(doc, 'p', { className: 'lead', text: STEPS[stepIndex - 1].summary }),
      ]),
      el(doc, 'div', { className: 'hero-badges' }, [
        statusBadge(doc, state.connection),
        statusBadge(doc, snapshot.configured ? 'available' : 'unverified', snapshot.configured ? '通用准备已就绪（流程未接入）' : '项目尚未就绪'),
      ]),
    ]),
    el(doc, 'p', { className: 'status-banner-note', text: heroStatus }),
  ]);

  const stepper = el(doc, 'ol', { className: 'stepper', 'aria-label': '使用引导步骤' }, STEPS.map(step =>
    el(doc, 'li', { className: step.id === stepIndex ? 'step-item active' : 'step-item' }, [
      el(doc, 'button', {
        type: 'button',
        className: 'step-pill',
        'data-goto-step': String(step.id),
        'aria-current': step.id === stepIndex ? 'step' : undefined,
        onClick: () => handlers.setSetupStep(step.id),
      }, [
        el(doc, 'span', { className: 'step-num', text: String(step.id) }),
        el(doc, 'span', { text: step.title }),
      ]),
    ])));

  const stepBody = el(doc, 'section', {
    className: 'card step-panel',
    'data-step': String(stepIndex),
    'aria-live': 'polite',
  });

  if (stepIndex === 1) {
    const checkReason = isOffline
      ? '本机任务服务未连接，已阻止环境检查；其他离线预览不受影响。'
      : (!isDemo && !hasAuth
          ? '请先在左侧栏选择或添加工作区后再执行环境检查。'
          : (checkUnavailable
              ? '此功能尚未接入本机服务，环境检查按钮已禁用。'
              : (isDemo ? '演练模式仅刷新合成样例状态，绝不触碰真实项目或本机命令。' : '点击后按当前受控项目绑定只读核对工具与图谱状态，不自动安装。')));

    const checkRow = el(doc, 'div', { className: 'action-row' }, [
      el(doc, 'button', {
        type: 'button',
        className: 'text primary',
        'data-action': 'project.check',
        disabled: blockedReal || busyCheck || checkUnavailable,
        'aria-busy': busyCheck ? 'true' : undefined,
        onClick: () => handlers.checkProject(),
      }, [busyCheck ? '正在检查环境…' : '检查项目环境']),
      el(doc, 'p', { className: 'action-hint', text: checkReason }),
    ]);

    const summaryMeta = el(doc, 'div', { className: 'meta-strip' }, [
      el(doc, 'span', { className: 'meta-kv', text: `检查状态：${readiness.state === 'checked' ? '已核对' : '待核验'}` }),
      readiness.files !== undefined
        ? el(doc, 'span', { className: 'meta-kv', text: `文件数：${readiness.files} / 30000` })
        : null,
      el(doc, 'span', { className: 'meta-kv' }, [
        el(doc, 'span', { text: '图谱状态：' }),
        statusBadge(doc, readiness.graph),
      ]),
      el(doc, 'span', { className: 'meta-kv' }, [
        el(doc, 'span', { text: 'Super-X 流程：' }),
        statusBadge(doc, 'not-integrated'),
      ]),
    ]);

    const toolList = el(doc, 'ul', { className: 'list' }, readiness.tools.map((/** @type {any} */ tool) => {
      const label = hasOwnKey(TOOL_LABELS, tool.id)
        ? TOOL_LABELS[/** @type {keyof typeof TOOL_LABELS} */ (tool.id)]
        : tool.id;
      const scopeNote = tool.id === 'serena'
        ? '独立管理 · 不归 Magpie · 待任务 19 核验'
        : (tool.required ? '当前必填项' : '可选项 · 缺失不锁死其余安全操作');
      return el(doc, 'li', { className: 'row', 'data-tool': tool.id }, [
        el(doc, 'div', { className: 'row-main' }, [
          el(doc, 'span', { className: 'row-title', text: label }),
          el(doc, 'span', { className: 'row-sub', text: scopeNote }),
        ]),
        statusBadge(doc, tool.state),
      ]);
    }));

    stepBody.appendChild(checkRow);
    stepBody.appendChild(summaryMeta);
    stepBody.appendChild(toolList);

    const graphToken = state.graphConfirmToken();
    const graphConfirmed = state.isGraphConfirmed();
    if (graphToken) {
      const actionLabel = readiness.graph === 'missing' ? '本地代码建图（extract . --code-only）' : '增量更新图谱（update .）';
      const graphBox = el(doc, 'div', { className: 'confirm-box', 'data-graph-preview': 'true' }, [
        el(doc, 'h3', { text: '图谱准备预览（需本人确认）' }),
        el(doc, 'p', { className: 'muted', text: `即将对当前绑定项目执行受控操作：${actionLabel}，不调用 LLM，不写入外部配置。` }),
        el(doc, 'label', { className: 'checkbox-row' }, [
          el(doc, 'input', {
            type: 'checkbox',
            'data-confirm': 'prepare-graph',
            checked: graphConfirmed,
            disabled: blockedReal || busyGraph || graphUnavailable,
            onChange: () => handlers.toggleGraphConfirm(graphToken),
          }),
          el(doc, 'span', { text: '我已核对目标项目与预览范围，确认执行受控代码建图' }),
        ]),
        el(doc, 'div', { className: 'action-row' }, [
          el(doc, 'button', {
            type: 'button',
            className: 'text action',
            'data-action': 'project.prepare-graph',
            disabled: blockedReal || busyGraph || graphUnavailable || !graphConfirmed,
            onClick: () => handlers.prepareGraph(),
          }, [busyGraph ? '正在准备图谱…' : '确认执行图谱准备']),
        ]),
      ]);
      stepBody.appendChild(graphBox);
    }

    if (readiness.installGuides && readiness.installGuides.length > 0) {
      stepBody.appendChild(el(doc, 'div', { className: 'guides-block' }, [
        el(doc, 'h3', { text: '工具准备预览说明（仅只读指引，不自动安装）' }),
        el(doc, 'ul', { className: 'guide-list' }, readiness.installGuides.map((/** @type {any} */ g) =>
          el(doc, 'li', {}, [
            el(doc, 'strong', { text: `${g.id}：` }),
            el(doc, 'span', { text: g.guidance }),
          ]))),
      ]));
    }
  } else if (stepIndex === 2) {
    const active = snapshot.activeTeam;
    stepBody.appendChild(el(doc, 'p', {
      text: active
        ? `当前项目已确认团队 ${active.id}（版本 ${active.version}，实际模型：未确认）。`
        : '当前项目尚未保存团队偏好。请通过「配置包导入」或「从本机整理」预览归属差异并逐项确认。',
    }));
    stepBody.appendChild(el(doc, 'div', { className: 'action-row' }, [
      el(doc, 'button', {
        type: 'button',
        className: 'text primary',
        'data-goto-view': 'team',
        onClick: () => handlers.setView('team'),
      }, ['前往团队与双入口预览']),
      el(doc, 'button', {
        type: 'button',
        className: 'text action',
        'data-goto-view': 'resources',
        onClick: () => handlers.setView('resources'),
      }, ['查看资源中心归属']),
    ]));
  } else {
    stepBody.appendChild(el(doc, 'p', {
      text: 'Super-X 完整流程入口因任务 4 与任务 17 暂缓尚未接入；当前可安全进入待办看板定位原会话，或在隔离受控环境下发起独立评审。',
    }));
    stepBody.appendChild(el(doc, 'div', { className: 'action-row' }, [
      el(doc, 'button', {
        type: 'button',
        className: 'text primary',
        'data-goto-view': 'board',
        onClick: () => handlers.setView('board'),
      }, ['前往待办看板与隔离评审']),
      el(doc, 'button', {
        type: 'button',
        className: 'text action',
        'data-goto-view': 'flow',
        onClick: () => handlers.setView('flow'),
      }, ['查看流程未接入说明']),
    ]));
  }

  const navFooter = el(doc, 'div', { className: 'step-footer' }, [
    el(doc, 'button', {
      type: 'button',
      className: 'text',
      'data-nav': 'setup-prev',
      disabled: stepIndex <= 1,
      onClick: () => handlers.setSetupStep(Math.max(1, stepIndex - 1)),
    }, ['上一步']),
    el(doc, 'span', { className: 'muted mono', text: `步骤 ${stepIndex} / ${STEPS.length}` }),
    el(doc, 'button', {
      type: 'button',
      className: 'text primary',
      'data-nav': 'setup-next',
      disabled: stepIndex >= STEPS.length,
      onClick: () => handlers.setSetupStep(Math.min(STEPS.length, stepIndex + 1)),
    }, ['下一步']),
  ]);

  container.replaceChildren(hero, stepper, stepBody, navFooter);
}
