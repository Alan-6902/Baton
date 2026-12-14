// 知识来源与目标绑定界面：零 innerHTML，零前端持久化，先预览再确认，不猜同名或同仓多检出。
import { el, statusBadge } from './commands.js';

const SOURCE_KIND_LABELS = Object.freeze({
  'personal-memory': '个人记忆（Markdown）',
  'project-memory': '项目记忆（Markdown）',
  obsidian: 'Obsidian 笔记库',
  'magpie-memory': 'Magpie 原生记忆',
  'portable-config': '便携团队与偏好配置',
});

const BINDING_STATUS_LABELS = Object.freeze({
  bound: '已显式绑定本机目录',
  unbound: '未绑定（仅暂存，等待用户确认目标）',
  ambiguous: '检测到多个同名或同仓检出目录，绝不自动猜测，请先预览并显式选择',
  'identity-changed': '已绑定目标目录身份已变化（改名/改根/替换），已阻断自动恢复',
  'sync-overlap': '目标目录与现有同步服务重叠，已阻断写入',
  'unsafe-destination': '目标目录含越界软链或新机准入路径，已安全拦截',
});

/**
 * @param {string} kind
 * @returns {string}
 */
function sourceKindLabel(kind) {
  return Object.prototype.hasOwnProperty.call(SOURCE_KIND_LABELS, kind)
    ? SOURCE_KIND_LABELS[/** @type {keyof typeof SOURCE_KIND_LABELS} */ (kind)]
    : kind;
}

/**
 * @param {string} status
 * @returns {string}
 */
function bindingStatusLabel(status) {
  return Object.prototype.hasOwnProperty.call(BINDING_STATUS_LABELS, status)
    ? BINDING_STATUS_LABELS[/** @type {keyof typeof BINDING_STATUS_LABELS} */ (status)]
    : status;
}

/**
 * 渲染知识来源与绑定页。支持直接传入 SourceView（返回新建 section 节点），也支持传入容器挂载。
 * @param {any} view
 * @param {any} [container]
 * @returns {any}
 */
export function renderKnowledge(view, container) {
  const doc = view?.doc ?? container?.ownerDocument;
  const sources = Array.isArray(view?.sources) ? view.sources : [];
  const preview = view?.preview ?? null;
  const connected = Boolean(view?.connected);
  const busy = Boolean(view?.busy);
  const disabled = Boolean(view?.disabled);
  const onPreview = typeof view?.handlers?.onPreview === 'function' ? view.handlers.onPreview : () => {};
  const onConfirm = typeof view?.handlers?.onConfirm === 'function' ? view.handlers.onConfirm : () => {};

  const panel = el(doc, 'section', {
    className: 'panel',
    'data-panel': 'knowledge',
    'aria-label': '知识来源与绑定',
  });

  panel.append(
    el(doc, 'header', { className: 'panel-head' }, [
      el(doc, 'h2', { text: '知识来源与绑定' }),
      el(doc, 'p', {
        className: 'muted',
        text: connected
          ? '已连接隔离私库。来源范围与本机目标目录均须先预览再确认，不凭同名目录或同仓多检出自动猜测。'
          : '当前未连接个人私库：不影响本地工作台使用与内置流程说明浏览，可随时预览各来源边界。',
      }),
    ]),
  );

  const boundaryNote = el(doc, 'div', { className: 'card', 'data-boundary': 'knowledge-isolation' }, [
    el(doc, 'h3', { text: '隐私与绑定边界' }),
    el(doc, 'p', {
      className: 'muted',
      text: '只同步用户明确选定的知识来源与可携带偏好；绝不扫描 CLI 私有历史、不迁移 Serena 登记或本机授权，也不写入新机准入配置。',
    }),
  ]);
  panel.append(boundaryNote);

  if (sources.length === 0) {
    panel.append(
      el(doc, 'div', { className: 'card' }, [
        el(doc, 'p', { className: 'muted', text: '暂无已配置或暂存的知识来源。配置私有同步或在本地整理来源后将按来源分别展示。' }),
      ]),
    );
  } else {
    const list = el(doc, 'ul', { className: 'item-list' });
    for (const src of sources) {
      const blocked = src.status === 'blocked' || Boolean(src.blockedReason);
      const card = el(doc, 'li', {
        className: 'card',
        'data-source-key': src.sourceKey,
        'data-binding-status': src.bindingStatus,
      });
      card.append(
        el(doc, 'div', { className: 'row-between' }, [
          el(doc, 'strong', { className: 'mono', text: src.sourceKey }),
          statusBadge(doc, blocked ? 'blocked' : src.bindingStatus === 'bound' ? 'ready' : 'unverified'),
        ]),
        el(doc, 'p', { className: 'muted', text: `类型：${sourceKindLabel(src.source)} · 条目数：${src.entryCount}` }),
        el(doc, 'p', { text: `绑定状态：${bindingStatusLabel(src.bindingStatus)}${src.bindingLabel ? `（目标：${src.bindingLabel}）` : ''}` }),
      );
      if (blocked) {
        card.append(
          el(doc, 'p', {
            className: 'note',
            role: 'status',
            text: `已阻断该来源（原因：${src.blockedReason || 'source-blocked'}），不可启用同步。`,
          }),
        );
      }

      const actionsRow = el(doc, 'div', { className: 'actions-row' }, [
        el(doc, 'button', {
          type: 'button',
          className: 'btn btn-ghost',
          disabled: disabled || busy,
          'data-knowledge-op': 'scope-preview',
          'data-source-key': src.sourceKey,
          onClick: () => onPreview(src.sourceKey, 'scope-preview'),
        }, ['预览范围']),
        el(doc, 'button', {
          type: 'button',
          className: 'btn',
          disabled: disabled || busy || blocked,
          'data-knowledge-op': 'bind-preview',
          'data-source-key': src.sourceKey,
          onClick: () => onPreview(src.sourceKey, 'bind-preview'),
        }, ['预览绑定目标']),
      ]);
      card.append(actionsRow);
      list.append(card);
    }
    panel.append(list);
  }

  if (preview) {
    const previewBox = el(doc, 'div', {
      className: 'card',
      'data-knowledge-preview': preview.sourceKey,
    }, [
      el(doc, 'h3', { text: `待确认预览：${preview.sourceKey}` }),
      el(doc, 'p', { className: 'muted', text: `操作：${preview.operation === 'bind-preview' ? '目标绑定确认' : '同步范围确认'} · 条目数：${preview.entryCount}` }),
      el(doc, 'p', { text: preview.warningNotice || '确认后仅应用于所选隔离目标。' }),
      ...(Array.isArray(preview.candidateLabels) && preview.candidateLabels.length > 0
        ? [el(doc, 'p', { className: 'muted', text: `候选目标（需手动确认）：${preview.candidateLabels.join(' / ')}` })]
        : []),
      ...(preview.blockedReason
        ? [el(doc, 'p', { className: 'note', text: `来源被阻断（${preview.blockedReason}），禁止确认启用。` })]
        : []),
      el(doc, 'div', { className: 'actions-row' }, [
        el(doc, 'button', {
          type: 'button',
          className: 'btn btn-primary',
          disabled: disabled || busy || !preview.confirmable || Boolean(preview.blockedReason),
          'data-knowledge-confirm': 'approve',
          'data-source-key': preview.sourceKey,
          onClick: () => onConfirm(preview, 'approve'),
        }, ['确认应用此预览']),
        el(doc, 'button', {
          type: 'button',
          className: 'btn btn-ghost',
          disabled: disabled || busy,
          'data-knowledge-confirm': 'cancel',
          'data-source-key': preview.sourceKey,
          onClick: () => onConfirm(preview, 'cancel'),
        }, ['取消预览']),
      ]),
    ]);
    panel.append(previewBox);
  }

  if (container && typeof container.replaceChildren === 'function') {
    container.replaceChildren(panel);
  }
  return panel;
}
