// 团队模板与双入口配置预览：配置包导入 / 本机整理，区分 baton/magpie/host 归属并要求逐项确认。
import { el, hasOwnKey, statusBadge } from './commands.js';

const OWNER_LABELS = Object.freeze({
  baton: 'Baton 团队偏好（baton）',
  magpie: '原版 Magpie 托管（magpie）',
  host: '宿主 CLI 能力（host）',
});

/**
 * @param {any} container
 * @param {any} state
 * @param {any} handlers
 */
export function renderTeam(container, state, handlers) {
  const doc = container.ownerDocument;
  const snapshot = state.snapshot;
  const isOffline = state.mode === 'real' && state.connection !== 'connected';
  const hasAuth = Boolean(state.hasAuthorizedProject);
  const blockedReal = isOffline || (state.mode === 'real' && !hasAuth);
  const unavailPreview = typeof state.isActionUnavailable === 'function' && state.isActionUnavailable('team.preview');
  const unavailApply = typeof state.isActionUnavailable === 'function' && state.isActionUnavailable('team.apply');
  const templates = snapshot.templates ?? [];
  const selectedId = state.selectedTemplateId ?? templates[0]?.id;
  const busyPreviewPkg = state.isTeamPreviewBusy('package', selectedId ?? '');
  const busyPreviewLocal = state.isTeamPreviewBusy('local', selectedId ?? '');
  const busyApply = state.isBusy('team.apply');

  const header = el(doc, 'section', { className: 'card' }, [
    el(doc, 'div', { className: 'section-head' }, [
      el(doc, 'div', {}, [
        el(doc, 'h2', { text: '团队模板与双入口配置' }),
        el(doc, 'p', { className: 'muted', text: '导入声明式配置包与从本机整理为两个独立入口，先预览归属与差异，逐项确认后仅写入当前项目的 Baton 偏好。' }),
      ]),
      el(doc, 'span', { className: 'tag-note', text: '实际模型：未确认（以运行期核实为准）' }),
    ]),
  ]);

  const templateCards = el(doc, 'section', { className: 'card' }, [
    el(doc, 'h3', { text: '可选团队模板' }),
    templates.length > 0
      ? el(doc, 'div', { className: 'template-grid' }, templates.map((/** @type {any} */ tpl) => {
          const active = tpl.id === selectedId;
          return el(doc, 'button', {
            type: 'button',
            className: active ? 'template-card template-active' : 'template-card',
            'data-select-template': tpl.id,
            'aria-pressed': active ? 'true' : 'false',
            onClick: () => handlers.selectTemplate(tpl.id),
          }, [
            el(doc, 'div', { className: 'template-head' }, [
              el(doc, 'strong', { className: 'mono', text: tpl.id }),
              el(doc, 'span', { className: 'muted mono', text: `v${tpl.version}` }),
            ]),
            el(doc, 'ul', { className: 'role-mini-list' }, tpl.roles.map((/** @type {any} */ r) =>
              el(doc, 'li', { text: `${r.roleId} · ${r.cli} ×${r.count} · 配置模型组 ${r.modelGroup}${r.rootSafe ? '（根角色限制）' : ''}` }))),
          ]);
        }))
      : el(doc, 'p', {
          className: 'muted',
          text: state.mode === 'real' && state.projectSyncState === 'failed'
            ? '当前项目状态核对失败（未核实），未借用其他项目的团队模板，请重新核对后继续。'
            : '当前尚未加载模板列表，请连接本机任务服务并绑定受控项目，或切至隔离演练模式浏览样例。',
        }),
    el(doc, 'div', { className: 'action-row' }, [
      el(doc, 'button', {
        type: 'button',
        className: 'text primary',
        'data-action': 'team.preview-package',
        disabled: blockedReal || busyPreviewPkg || unavailPreview || !selectedId,
        onClick: () => handlers.previewTeam('package', selectedId),
      }, [busyPreviewPkg ? '正在预览…' : '导入配置包预览']),
      el(doc, 'button', {
        type: 'button',
        className: 'text action',
        'data-action': 'team.preview-local',
        disabled: blockedReal || busyPreviewLocal || unavailPreview || !selectedId,
        onClick: () => handlers.previewTeam('local', selectedId),
      }, [busyPreviewLocal ? '正在预览…' : '从本机整理预览']),
    ]),
  ]);

  const nodes = [header, templateCards];

  if (state.teamPreview) {
    const preview = state.teamPreview;
    const allChecked = preview.changes.length > 0
      && preview.changes.every((/** @type {any} */ _, /** @type {number} */ idx) => state.isTeamItemConfirmed(preview, idx));
    const canApply = !blockedReal && !busyApply && !unavailApply && !preview.blocked && allChecked;

    const previewSection = el(doc, 'section', { className: 'card confirm-box', 'data-team-preview': preview.source }, [
      el(doc, 'div', { className: 'section-head' }, [
        el(doc, 'h3', { text: `预览结果：${preview.source === 'package' ? '配置包导入' : '本机整理'}（${preview.team.id} v${preview.team.version}）` }),
        statusBadge(doc, preview.blocked ? 'failed' : 'verified', preview.blocked ? '存在阻塞，禁止保存' : '可逐项确认保存'),
      ]),
      el(doc, 'p', { className: 'muted', text: '实际模型：未确认。外部归属（magpie / host）仅展示核验状态，Baton 不直接改写外部配置。' }),
      el(doc, 'ul', { className: 'list' }, preview.changes.map((/** @type {any} */ change, /** @type {number} */ idx) => {
        const ownerLabel = hasOwnKey(OWNER_LABELS, change.owner)
          ? OWNER_LABELS[/** @type {keyof typeof OWNER_LABELS} */ (change.owner)]
          : change.owner;
        const itemToken = state.teamConfirmToken(preview, idx);
        const itemChecked = state.isTeamItemConfirmed(preview, idx);
        return el(doc, 'li', { className: 'row' }, [
          el(doc, 'label', { className: 'checkbox-row' }, [
            el(doc, 'input', {
              type: 'checkbox',
              'data-confirm-item': String(idx),
              checked: itemChecked,
              disabled: preview.blocked || busyApply || unavailApply,
              onChange: () => handlers.toggleTeamConfirmItem(itemToken),
            }),
            el(doc, 'span', { className: 'owner-tag', text: ownerLabel }),
            el(doc, 'span', { className: 'mono', text: change.item }),
          ]),
          statusBadge(doc, change.state),
        ]);
      })),
      preview.blocked
        ? el(doc, 'p', { className: 'error-text', text: '存在缺失模型、未核验宿主或版本内容冲突，已阻止应用。请先补齐资源或切换合法模板。' })
        : null,
      el(doc, 'div', { className: 'action-row' }, [
        el(doc, 'button', {
          type: 'button',
          className: 'text primary',
          'data-action': 'team.apply',
          disabled: !canApply,
          'aria-busy': busyApply ? 'true' : undefined,
          onClick: () => handlers.applyTeam(),
        }, [busyApply ? '正在保存偏好…' : '确认并保存本项目团队偏好']),
      ]),
    ]);
    nodes.push(previewSection);
  }

  const savedCard = el(doc, 'section', { className: 'card' }, [
    el(doc, 'h3', { text: '当前项目已确认团队' }),
    snapshot.activeTeam
      ? el(doc, 'div', {}, [
          el(doc, 'p', { text: `模板 ${snapshot.activeTeam.id} · 版本 ${snapshot.activeTeam.version} · 实际模型：未确认` }),
          el(doc, 'p', { className: 'muted small', text: '说明：新保存的模板只用于后续新发起的运行；已有在途运行仍保持启动时固定的版本快照。' }),
        ])
      : el(doc, 'p', { className: 'muted', text: '尚未为当前项目保存已确认的团队模板。' }),
  ]);
  nodes.push(savedCard);

  container.replaceChildren(...nodes);
}
