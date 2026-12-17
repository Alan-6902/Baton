// 全局待办看板与受控隔离独立评审：消费 BoardRow[] 与同 Ref 的受限 RunView，零正文、零日志、精确返回原会话。
import { el, hasOwnKey, statusBadge } from './commands.js';

const SOURCE_LABELS = Object.freeze({
  local: '本机受控',
  orca: 'Orca 隔离',
  'verified-external': '已核实外部',
});

/**
 * @param {any} container
 * @param {any} state
 * @param {any} handlers
 */
export function renderBoard(container, state, handlers) {
  const doc = container.ownerDocument;
  const snapshot = state.snapshot;
  const isOffline = state.mode === 'real' && state.connection !== 'connected';
  const hasAuth = Boolean(state.hasAuthorizedProject);
  const blockedReal = isOffline || (state.mode === 'real' && !hasAuth);
  const unavailReview = typeof state.isActionUnavailable === 'function' && state.isActionUnavailable('review.start');
  const unavailFocus = typeof state.isActionUnavailable === 'function' && state.isActionUnavailable('board.focus');
  const busyReview = state.isBusy('review.start');
  const activeTeam = snapshot.activeTeam;
  const rows = snapshot.board ?? [];
  const run = snapshot.run;

  const reviewCard = el(doc, 'section', { className: 'card review-card' }, [
    el(doc, 'div', { className: 'section-head' }, [
      el(doc, 'div', {}, [
        el(doc, 'h2', { text: '隔离受控评审与待办看板' }),
        el(doc, 'p', { className: 'muted', text: '仅展示已鉴别的结构化状态与最小引用标识，绝不采集或展示会话正文、提示词、日志或凭据。' }),
      ]),
      el(doc, 'span', { className: 'tag-note', text: '隔离受控评审（非真实 CLI 派发，不代表流程已接入）' }),
    ]),
    el(doc, 'div', { className: 'review-controls' }, [
      el(doc, 'div', { className: 'inline-group', role: 'group', 'aria-label': '选择隔离执行方式' }, [
        el(doc, 'span', { className: 'field-label', text: '执行方式：' }),
        ...(['local', 'orca']).map(backend => el(doc, 'button', {
          type: 'button',
          className: state.reviewBackend === backend ? 'chip chip-active' : 'chip',
          'data-select-backend': backend,
          'aria-pressed': state.reviewBackend === backend ? 'true' : 'false',
          onClick: () => handlers.selectReviewBackend(backend),
        }, [backend === 'local' ? '本机隔离替身（local）' : 'Orca 隔离替身（orca）'])),
      ]),
      el(doc, 'button', {
        type: 'button',
        className: 'text primary',
        'data-action': 'review.start',
        disabled: blockedReal || busyReview || unavailReview || !activeTeam,
        'aria-busy': busyReview ? 'true' : undefined,
        onClick: () => activeTeam && handlers.startReview(activeTeam.id, state.reviewBackend),
      }, [busyReview ? '正在发起隔离评审…' : '发起隔离评审']),
    ]),
    !activeTeam
      ? el(doc, 'p', { className: 'muted small', text: '尚未确认本项目团队模板，请先在「团队模板」页预览并逐项确认后再发起隔离评审。' })
      : el(doc, 'p', { className: 'muted small', text: `将使用已确认团队 ${activeTeam.id} v${activeTeam.version} 在当前绑定项目发起隔离评审（独立运行，不触发 Super-X 流程）。` }),
  ]);

  const nodes = [reviewCard];

  if (run) {
    nodes.push(el(doc, 'section', { className: 'card', 'data-run-id': run.runId }, [
      el(doc, 'div', { className: 'section-head' }, [
        el(doc, 'h3', { text: `当前隔离运行：${run.runId}` }),
        el(doc, 'span', { className: 'muted mono', text: `${run.teamId}@${run.teamVersion} · ${run.backend}` }),
      ]),
      el(doc, 'ul', { className: 'list' }, run.tasks.map((/** @type {any} */ task) =>
        el(doc, 'li', { className: 'row' }, [
          el(doc, 'span', { className: 'mono', text: `${task.taskId}（${task.roleId} / ${task.phase} / ${task.attemptId}）` }),
          statusBadge(doc, task.state),
        ]))),
    ]));
  }

  if (state.focusOutcome) {
    const out = state.focusOutcome;
    const isFocused = out.kind === 'focused';
    const isManual = out.kind === 'manual';
    const outcomeAttr = isFocused ? 'focused' : (isManual ? 'manual' : 'blocked');
    const titleText = isFocused
      ? '已定位至原会话（隔离受控）'
      : (isManual ? '未自动跳转：需人工返回原协调会话' : out.message);
    const detailText = isFocused
      ? `Ref: ${out.ref.projectId} / ${out.ref.runId} / ${out.ref.taskId} / ${out.ref.attemptId} · 代次 ${out.ownerEpoch} · 定位引用 ${out.jumpRef}`
      : (isManual
          ? `未自动切换焦点 · Ref: ${out.ref.projectId} / ${out.ref.runId} / ${out.ref.taskId} / ${out.ref.attemptId} · 绑定 ${out.rootBindingId} · 代次 ${out.ownerEpoch} · 引用 ${out.jumpRef}（请手动返回原会话，不猜测最近窗口）`
          : `所属项目：${out.projectId}（绑定 ${out.rootBindingId}） · 原运行 ${out.runId} / 尝试 ${out.attemptId} · 不猜测最近窗口`);
    nodes.push(el(doc, 'section', {
      className: isFocused ? 'card ok-card' : 'card warn-card',
      'data-focus-outcome': outcomeAttr,
      role: 'status',
      'aria-live': 'polite',
    }, [
      el(doc, 'strong', { text: titleText }),
      el(doc, 'p', {
        className: 'muted mono small',
        text: detailText,
      }),
    ]));
  }

  const waitingUserCount = rows.filter((/** @type {any} */ r) => r.state === 'waiting-user').length;
  const waitingUpCount = rows.filter((/** @type {any} */ r) => r.state === 'waiting-upstream').length;
  const runningCount = rows.filter((/** @type {any} */ r) => r.state === 'running').length;

  const boardCard = el(doc, 'section', { className: 'card' }, [
    el(doc, 'div', { className: 'section-head' }, [
      el(doc, 'h3', { text: '全局待办与状态投影' }),
      el(doc, 'div', { className: 'summary-pills' }, [
        el(doc, 'span', { className: 'chip-static mono', text: `等我确认 ${waitingUserCount}` }),
        el(doc, 'span', { className: 'chip-static mono', text: `等待上游 ${waitingUpCount}` }),
        el(doc, 'span', { className: 'chip-static mono', text: `运行中 ${runningCount}` }),
      ]),
    ]),
    rows.length > 0
      ? el(doc, 'ul', { className: 'list' }, rows.map((/** @type {any} */ row) => {
          const canJump = Boolean(row.jumpRef) && row.state !== 'unknown' && row.state !== 'present';
          const sourceText = hasOwnKey(SOURCE_LABELS, row.source)
            ? SOURCE_LABELS[/** @type {keyof typeof SOURCE_LABELS} */ (row.source)]
            : row.source;
          const focusBusy = state.isBusy('board.focus', row.ref.attemptId);
          return el(doc, 'li', {
            className: 'row',
            'data-attempt-id': row.ref.attemptId,
            'data-row-state': row.state,
          }, [
            el(doc, 'div', { className: 'board-main' }, [
              statusBadge(doc, row.state),
              el(doc, 'div', { className: 'board-meta' }, [
                el(doc, 'strong', { className: 'mono', text: `${row.ref.taskId} · 角色 ${row.roleId} · 阶段 ${row.phase}` }),
                el(doc, 'p', {
                  className: 'muted mono small',
                  text: `项目 ${row.ref.projectId} · 运行 ${row.ref.runId} · 尝试 ${row.ref.attemptId} · 来源 ${sourceText} · 代次 ${row.ownerEpoch}`,
                }),
              ]),
            ]),
            el(doc, 'div', { className: 'board-action' }, [
              canJump
                ? el(doc, 'button', {
                    type: 'button',
                    className: 'text action',
                    'data-focus-attempt': row.ref.attemptId,
                    disabled: blockedReal || focusBusy || unavailFocus,
                    'aria-busy': focusBusy ? 'true' : undefined,
                    onClick: () => handlers.focusOrigin(row),
                  }, [focusBusy ? '正在定位…' : '返回原会话'])
                : el(doc, 'span', {
                    className: 'muted small',
                    text: row.state === 'present' ? '仅检测到进程存在，无可信跳转标识' : '无可用跳转标识（不猜最近窗口）',
                  }),
            ]),
          ]);
        }))
      : el(doc, 'p', {
          className: 'muted',
          text: state.mode === 'real' && state.projectSyncState === 'failed'
            ? '当前项目状态核对失败（未核实），已阻止展示其他工作区待办，请稍后重试。'
            : '当前项目暂无待办或活动状态行。',
        }),
  ]);
  nodes.push(boardCard);

  container.replaceChildren(...nodes);
}
