// 首页新手引导：围绕“开始下一步”组织，支持步骤前进/返回、离线预览、环境检查与受控图谱准备确认。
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
  const readiness = snapshot.readiness;
  const isOffline = state.mode === 'real' && state.connection !== 'connected';
  const isDemo = state.mode === 'demo';
  const hasAuth = Boolean(state.hasAuthorizedProject);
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
    : '离线预览模式：本机任务服务未连接，可浏览引导与说明，写入与检查已阻止';

  const hero = el(doc, 'section', { className: 'card hero-card', 'aria-labelledby': 'setup-hero-title' }, [
    el(doc, 'div', { className: 'hero-head' }, [
      el(doc, 'div', {}, [
        el(doc, 'p', { className: 'eyebrow', text: isDemo ? '隔离演练引导（仅合成样例）' : '开始一次受控工作' }),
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

  const stepper = el(doc, 'ol', { className: 'stepper', 'aria-label': '首次使用引导步骤' }, STEPS.map(step =>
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
    const busyWorkspaceAdd = state.isBusy('workspace.add');
    const busyOrcaPreview = state.isBusy('workspace.orca.preview');
    const busyOrcaImport = state.isBusy('workspace.orca.import');
    const workspaceActionsDisabled = isOffline || isDemo || busyWorkspaceAdd || busyOrcaPreview || busyOrcaImport;
    const capabilities = Array.isArray(snapshot.capabilities) ? snapshot.capabilities : null;
    const checkCapabilityUnavailable = Boolean(!isDemo && capabilities && capabilities.length > 0 && !capabilities.includes('project.check'));

    const workspaceEntryBar = el(doc, 'div', { className: 'action-row', role: 'group', 'aria-label': '工作区入口操作' }, [
      el(doc, 'button', {
        type: 'button',
        className: 'btn btn-primary',
        'data-action': 'workspace.add',
        disabled: workspaceActionsDisabled,
        'aria-busy': busyWorkspaceAdd ? 'true' : undefined,
        onClick: () => handlers.addWorkspace(),
      }, [busyWorkspaceAdd ? '正在选择目录…' : '添加工作区']),
      el(doc, 'button', {
        type: 'button',
        className: 'btn btn-secondary',
        'data-action': 'workspace.orca.preview',
        disabled: workspaceActionsDisabled,
        'aria-busy': busyOrcaPreview ? 'true' : undefined,
        onClick: () => handlers.previewOrcaWorkspaces(),
      }, [busyOrcaPreview ? '正在读取 Orca…' : '从 Orca 同步']),
      snapshot.projects.length === 0
        ? el(doc, 'p', {
            className: 'action-hint',
            text: isDemo
              ? '隔离演练模式不读写真实工作区，请退出演练后添加或从 Orca 同步工作区。'
              : '还没有工作区：点击「添加工作区」选择本机 Git 仓库，或点击「从 Orca 同步」导入。',
          })
        : null,
    ]);

    const projectSelector = snapshot.projects.length > 0
      ? el(doc, 'div', { className: 'inline-group', role: 'group', 'aria-label': '选择已授权工作区' }, [
          el(doc, 'span', { className: 'field-label', text: '当前工作区：' }),
          ...snapshot.projects.map((/** @type {any} */ proj) => {
            const active = proj.projectId === snapshot.project.projectId
              && proj.rootBindingId === snapshot.project.rootBindingId;
            const sourceText = proj.source === 'orca' ? 'Orca' : (proj.source === 'manual' ? '手动' : '');
            const metaText = [sourceText, proj.location].filter(Boolean).join(' · ');
            return el(doc, 'div', { className: 'inline-group', 'data-workspace-item': proj.projectId }, [
              el(doc, 'button', {
                type: 'button',
                className: active ? 'chip chip-active' : 'chip',
                'data-select-project': proj.projectId,
                'data-root-binding': proj.rootBindingId,
                'aria-pressed': active ? 'true' : 'false',
                onClick: () => handlers.selectProject(proj),
              }, [proj.label]),
              metaText ? el(doc, 'span', { className: 'muted small mono', text: metaText }) : null,
              !isDemo
                ? el(doc, 'button', {
                    type: 'button',
                    className: 'btn btn-ghost',
                    'data-action': 'workspace.remove',
                    'data-remove-project': proj.projectId,
                    'data-remove-binding': proj.rootBindingId,
                    disabled: isOffline || busyWorkspaceAdd || busyOrcaImport,
                    onClick: () => handlers.removeWorkspace(proj),
                  }, ['移除'])
                : null,
            ]);
          }),
        ])
      : null;

    const orcaPreview = !isDemo ? state.orcaSyncPreview : null;
    const orcaPreviewBox = orcaPreview
      ? el(doc, 'div', { className: 'confirm-box', 'data-orca-preview': 'true' }, [
          el(doc, 'h3', { text: 'Orca 工作区同步预览' }),
          el(doc, 'p', { className: 'muted', text: orcaPreview.notice }),
          orcaPreview.orcaState === 'ready' && orcaPreview.candidates.length > 0
            ? el(doc, 'div', { className: 'guide-list', 'data-orca-candidates': 'true' }, orcaPreview.candidates.map((/** @type {any} */ item) => {
                if (item.status === 'new') {
                  const checked = state.orcaSelectedAddIds.has(item.candidateId);
                  return el(doc, 'label', { className: 'checkbox-row', 'data-orca-status': 'new' }, [
                    el(doc, 'input', {
                      type: 'checkbox',
                      'data-orca-add': item.candidateId,
                      checked,
                      disabled: busyOrcaImport,
                      onChange: () => handlers.toggleOrcaAddCandidate(item.candidateId),
                    }),
                    el(doc, 'span', { text: `[新增] ${item.label}（${item.location}）` }),
                  ]);
                }
                if (item.status === 'missing') {
                  const checked = state.orcaSelectedRemoveIds.has(item.candidateId);
                  return el(doc, 'label', { className: 'checkbox-row', 'data-orca-status': 'missing' }, [
                    el(doc, 'input', {
                      type: 'checkbox',
                      'data-orca-remove': item.candidateId,
                      checked,
                      disabled: busyOrcaImport,
                      onChange: () => handlers.toggleOrcaRemoveCandidate(item.candidateId),
                    }),
                    el(doc, 'span', { text: `[已失效，勾选后从 Baton 移除] ${item.label}（${item.location}）` }),
                  ]);
                }
                return el(doc, 'p', {
                  className: 'muted small',
                  'data-orca-status': 'existing',
                  text: `[已存在] ${item.label}（${item.location}）`,
                });
              }))
            : null,
          el(doc, 'div', { className: 'action-row' }, [
            orcaPreview.orcaState === 'ready'
              ? el(doc, 'button', {
                  type: 'button',
                  className: 'btn btn-primary',
                  'data-action': 'workspace.orca.import',
                  disabled: busyOrcaImport || (state.orcaSelectedAddIds.size === 0 && state.orcaSelectedRemoveIds.size === 0),
                  onClick: () => handlers.importOrcaWorkspaces(),
                }, [busyOrcaImport ? '正在同步…' : '确认同步'])
              : null,
            el(doc, 'button', {
              type: 'button',
              className: 'btn btn-ghost',
              'data-action': 'workspace.orca.dismiss',
              disabled: busyOrcaImport,
              onClick: () => handlers.dismissOrcaPreview(),
            }, ['关闭预览']),
          ]),
        ])
      : null;

    const checkReason = isOffline
      ? '本机任务服务未连接，已阻止环境检查；其他离线预览不受影响。'
      : (!isDemo && !hasAuth
          ? '请先在上方添加或从 Orca 同步工作区后再执行环境检查。'
          : (checkCapabilityUnavailable
              ? '环境检查在当前版本尚未接入。'
              : (isDemo ? '演练模式仅刷新合成样例状态，绝不触碰真实项目或本机命令。' : '点击后按当前受控项目绑定只读核对工具与图谱状态，不自动安装。')));

    const checkRow = el(doc, 'div', { className: 'action-row' }, [
      el(doc, 'button', {
        type: 'button',
        className: 'btn btn-primary',
        'data-action': 'project.check',
        disabled: blockedReal || busyCheck,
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

    const toolList = el(doc, 'ul', { className: 'tool-grid' }, readiness.tools.map((/** @type {any} */ tool) => {
      const label = hasOwnKey(TOOL_LABELS, tool.id)
        ? TOOL_LABELS[/** @type {keyof typeof TOOL_LABELS} */ (tool.id)]
        : tool.id;
      const scopeNote = tool.id === 'serena'
        ? '独立管理 · 不归 Magpie · 待任务 19 核验'
        : (tool.required ? '当前必填项' : '可选项 · 缺失不锁死其余安全操作');
      return el(doc, 'li', { className: 'tool-item', 'data-tool': tool.id }, [
        el(doc, 'div', { className: 'tool-head' }, [
          el(doc, 'strong', { text: label }),
          statusBadge(doc, tool.state),
        ]),
        el(doc, 'p', { className: 'muted small', text: scopeNote }),
      ]);
    }));

    stepBody.appendChild(workspaceEntryBar);
    if (projectSelector) stepBody.appendChild(projectSelector);
    if (orcaPreviewBox) stepBody.appendChild(orcaPreviewBox);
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
            disabled: blockedReal || busyGraph,
            onChange: () => handlers.toggleGraphConfirm(graphToken),
          }),
          el(doc, 'span', { text: '我已核对目标项目与预览范围，确认执行受控代码建图' }),
        ]),
        el(doc, 'button', {
          type: 'button',
          className: 'btn btn-secondary',
          'data-action': 'project.prepare-graph',
          disabled: blockedReal || busyGraph || !graphConfirmed,
          onClick: () => handlers.prepareGraph(),
        }, [busyGraph ? '正在准备图谱…' : '确认执行图谱准备']),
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
        className: 'btn btn-primary',
        'data-goto-view': 'team',
        onClick: () => handlers.setView('team'),
      }, ['前往团队与双入口预览']),
      el(doc, 'button', {
        type: 'button',
        className: 'btn btn-secondary',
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
        className: 'btn btn-primary',
        'data-goto-view': 'board',
        onClick: () => handlers.setView('board'),
      }, ['前往待办看板与隔离评审']),
      el(doc, 'button', {
        type: 'button',
        className: 'btn btn-secondary',
        'data-goto-view': 'flow',
        onClick: () => handlers.setView('flow'),
      }, ['查看流程未接入说明']),
    ]));
  }

  const navFooter = el(doc, 'div', { className: 'step-footer' }, [
    el(doc, 'button', {
      type: 'button',
      className: 'btn btn-ghost',
      'data-nav': 'setup-prev',
      disabled: stepIndex <= 1,
      onClick: () => handlers.setSetupStep(Math.max(1, stepIndex - 1)),
    }, ['上一步']),
    el(doc, 'span', { className: 'muted mono', text: `步骤 ${stepIndex} / ${STEPS.length}` }),
    el(doc, 'button', {
      type: 'button',
      className: 'btn btn-primary',
      'data-nav': 'setup-next',
      disabled: stepIndex >= STEPS.length,
      onClick: () => handlers.setSetupStep(Math.min(STEPS.length, stepIndex + 1)),
    }, ['下一步']),
  ]);

  container.replaceChildren(hero, stepper, stepBody, navFooter);
}
