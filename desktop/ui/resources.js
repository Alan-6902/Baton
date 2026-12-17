// 资源中心：遵循 Task 13 归属契约，Magpie 唯一管理公共 MCP/Skill，Serena 独立排除，断连不视为空库。
import { el, hasOwnKey, statusBadge } from './commands.js';

const ROUTE_LABELS = Object.freeze({
  direct: '直连 direct',
  shared: '共享投影 shared',
  hub: '汇聚 hub',
  routed: '路由 routed',
});

/**
 * @param {any} container
 * @param {any} state
 * @param {any} handlers
 */
export function renderResources(container, state, handlers) {
  const doc = container.ownerDocument;
  const snapshot = state.snapshot;
  const inventory = snapshot.inventory;
  const isOffline = state.mode === 'real' && state.connection !== 'connected';
  const hasAuth = Boolean(state.hasAuthorizedProject);
  const blockedReal = isOffline || (state.mode === 'real' && !hasAuth);
  const unavailApply = typeof state.isActionUnavailable === 'function' && state.isActionUnavailable('resource.apply');
  const busyRefresh = state.isBusy('workbench.state');

  const header = el(doc, 'section', { className: 'card' }, [
    el(doc, 'div', { className: 'section-head' }, [
      el(doc, 'div', {}, [
        el(doc, 'h2', { text: '资源中心（Magpie 唯一归属）' }),
        el(doc, 'p', { className: 'muted', text: '公共 MCP 与 Skill 由原版 Magpie 统一登记与分发；Baton 只呈现已核实状态并通过受控入口复核，绝不直接改写宿主配置。' }),
      ]),
      el(doc, 'button', {
        type: 'button',
        className: 'text action',
        'data-action': 'workbench.state',
        disabled: blockedReal || busyRefresh || unavailApply,
        onClick: () => handlers.refreshState(),
      }, [busyRefresh ? '正在核对…' : '重新核对资源']),
    ]),
  ]);

  const serenaNotice = el(doc, 'section', { className: 'card serena-card', 'data-serena-boundary': 'independent' }, [
    el(doc, 'div', { className: 'section-head' }, [
      el(doc, 'div', {}, [
        el(doc, 'h3', { text: 'Serena 不进入公共资源库' }),
        el(doc, 'p', { className: 'muted small', text: 'Serena 按规范项目根独立准入与管理，与公共 MCP/Skill 分离。当前状态仅作只读提示，待任务 19 进一步核验。' }),
      ]),
      statusBadge(doc, snapshot.serena?.state ?? 'unverified', '独立管理 · 未核验'),
    ]),
  ]);

  let inventorySection;
  if (state.mode === 'real' && state.projectSyncState === 'failed' && inventory.state !== 'connected') {
    inventorySection = el(doc, 'section', { className: 'card warn-card', 'data-inventory-state': 'unverified' }, [
      el(doc, 'div', { className: 'section-head' }, [
        el(doc, 'h3', { text: '当前项目资源状态未核实' }),
        statusBadge(doc, 'unverified', '核对失败（未核实）'),
      ]),
      el(doc, 'p', { className: 'muted', text: '未能从本机任务服务核实当前项目的公共资源清单，已阻止借用其他项目或过期快照，请稍后重新核对。' }),
    ]);
  } else if (inventory.state === 'disconnected') {
    inventorySection = el(doc, 'section', { className: 'card warn-card', 'data-inventory-state': 'disconnected' }, [
      el(doc, 'div', { className: 'section-head' }, [
        el(doc, 'h3', { text: '原版 Magpie 未连接' }),
        statusBadge(doc, 'disconnected', '未连接（非空库）'),
      ]),
      el(doc, 'p', { className: 'muted', text: '未检测到可用的原版 Magpie 受控入口。请先安装或打开原版 Magpie 后重新核对；已保存的团队模板和本地记录均保持不变，不会清空。' }),
    ]);
  } else if (inventory.state === 'unsupported') {
    inventorySection = el(doc, 'section', { className: 'card warn-card', 'data-inventory-state': 'unsupported' }, [
      el(doc, 'div', { className: 'section-head' }, [
        el(doc, 'h3', { text: '当前入口不支持直接操作' }),
        statusBadge(doc, 'unsupported'),
      ]),
      el(doc, 'p', { className: 'muted', text: '请在原版 Magpie 中直接核对并操作公共资源，完成后返回此处重新检查。' }),
    ]);
  } else {
    const items = inventory.resources ?? [];
    inventorySection = el(doc, 'section', { className: 'card', 'data-inventory-state': 'connected' }, [
      el(doc, 'div', { className: 'section-head' }, [
        el(doc, 'h3', { text: `已连接公共资源清单（修订号 r${inventory.revision}）` }),
        statusBadge(doc, 'connected', '已连接 Magpie'),
      ]),
      items.length > 0
        ? el(doc, 'ul', { className: 'list' }, items.map((/** @type {any} */ entry) => {
            const ref = entry.ref;
            const key = `${ref.kind}:${ref.id}:${ref.agent}`;
            const routeText = hasOwnKey(ROUTE_LABELS, ref.route)
              ? ROUTE_LABELS[/** @type {keyof typeof ROUTE_LABELS} */ (ref.route)]
              : ref.route;
            const operation = entry.state === 'registered' ? 'distribute'
              : (entry.state === 'applied' || entry.state === 'verified' ? 'restore' : null);
            const busyItem = state.isBusy('resource.apply', key);
            const confirmToken = operation ? state.resourceConfirmToken(inventory.revision, entry, operation) : null;
            const checked = operation ? state.isResourceConfirmed(inventory.revision, entry, operation) : false;

            return el(doc, 'li', { className: 'row', 'data-resource-key': key }, [
              el(doc, 'div', { className: 'resource-info' }, [
                el(doc, 'div', { className: 'resource-title' }, [
                  el(doc, 'strong', { className: 'mono', text: `${ref.kind.toUpperCase()} · ${ref.id}` }),
                  el(doc, 'span', { className: 'chip-static mono', text: ref.agent }),
                  el(doc, 'span', { className: 'chip-static', text: routeText }),
                  ref.localOnly ? el(doc, 'span', { className: 'chip-static', text: '仅本机' }) : null,
                  ref.perCallApproval ? el(doc, 'span', { className: 'chip-static', text: '逐次审批' }) : null,
                ]),
                statusBadge(doc, entry.state),
              ]),
              operation && confirmToken
                ? el(doc, 'div', { className: 'resource-actions' }, [
                    el(doc, 'label', { className: 'checkbox-row small' }, [
                      el(doc, 'input', {
                        type: 'checkbox',
                        'data-confirm-resource': key,
                        checked,
                        disabled: blockedReal || busyItem || unavailApply,
                        onChange: () => handlers.toggleResourceConfirm(confirmToken),
                      }),
                      el(doc, 'span', { text: operation === 'distribute' ? '确认经 Magpie 分发并复核' : '确认经 Magpie 恢复未挂载' }),
                    ]),
                    el(doc, 'button', {
                      type: 'button',
                      className: 'text action',
                      'data-apply-resource': key,
                      disabled: blockedReal || busyItem || unavailApply || !checked,
                      'aria-busy': busyItem ? 'true' : undefined,
                      onClick: () => handlers.applyResource(ref, operation, inventory.revision, confirmToken),
                    }, [busyItem ? '正在复核…' : (operation === 'distribute' ? '分发并复核' : '恢复并复核')]),
                  ])
                : el(doc, 'p', { className: 'muted small', text: '当前资源在目标宿主不受支持，请在原版 Magpie 中查看。' }),
            ]);
          }))
        : el(doc, 'p', { className: 'muted', text: '已连接原版 Magpie，当前修订下暂无登记的公共资源项。' }),
    ]);
  }

  container.replaceChildren(header, serenaNotice, inventorySection);
}
