// 发布权与设备切换界面：零 innerHTML，只认远端独占证明，不以客户端开关为准，不迁移 Serena 或本机授权。
import { el, statusBadge } from './commands.js';

const OWNER_STATE_LABELS = Object.freeze({
  uninitialized: '私库尚未初始化发布者',
  active: '存在唯一活跃发布者',
  transferring: '发布权转移中（须先核实旧设备写权已撤销）',
  suspended: '已停发（无活跃发布者，接收端保持只读可用）',
  unknown: '发布权状态未知（按只读处理，禁止抢占上传）',
});

const ROLE_LABELS = Object.freeze({
  'receiver-only': '仅接收端（零远端写入）',
  'verified-publisher': '已获远端独占证明的发布端（仅隔离替身）',
  'revoked-stale': '已撤销的旧发布端（禁止写入）',
});

/**
 * @param {Record<string, string>} map
 * @param {string} key
 * @returns {string}
 */
function labelFor(map, key) {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : key;
}

/**
 * 渲染设备切换与发布权管理页。
 * @param {any} view
 * @param {any} [container]
 * @returns {any}
 */
export function renderDevices(view, container) {
  const doc = view?.doc ?? container?.ownerDocument;
  const devices = view?.devices ?? {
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
  };
  const preview = view?.preview ?? null;
  const busy = Boolean(view?.busy);
  const disabled = Boolean(view?.disabled);
  const onDeviceAction = typeof view?.handlers?.onDeviceAction === 'function' ? view.handlers.onDeviceAction : () => {};

  const panel = el(doc, 'section', {
    className: 'panel',
    'data-panel': 'devices',
    'data-owner-state': devices.ownerState,
    'aria-label': '设备切换与发布权',
  });

  panel.append(
    el(doc, 'header', { className: 'panel-head' }, [
      el(doc, 'h2', { text: '设备切换与唯一发布权' }),
      el(doc, 'p', {
        className: 'muted',
        text: '任何时候最多只有一个发布端；发布权状态只认远端独占证明，不用客户端开关替代。真实发布未验证，保持默认禁用。',
      }),
    ]),
  );

  // 明确告警：转移中 / 旧设备丢失
  if (devices.transferInProgress || devices.ownerState === 'transferring') {
    panel.append(
      el(doc, 'div', { className: 'card', role: 'status', 'data-alert': 'transfer-in-progress' }, [
        el(doc, 'strong', { text: '发布权转移中' }),
        el(doc, 'p', { text: '当前正在执行先撤旧再授新交接流程；在远端复核旧发布者归零前，绝不启用新机发布。' }),
      ]),
    );
  }
  if (devices.lostOldDeviceDetected) {
    panel.append(
      el(doc, 'div', { className: 'card', role: 'status', 'data-alert': 'lost-old-device' }, [
        el(doc, 'strong', { text: '检测到旧设备丢失场景' }),
        el(doc, 'p', { text: '旧设备丢失时，须先在远端撤销旧设备写凭据并推进代次，再由新机预览并接管；旧机恢复联网后旧凭据将被服务端拒绝。' }),
      ]),
    );
  }

  // 当前发布权与隔离边界卡片
  const statusCard = el(doc, 'div', { className: 'card', 'data-card': 'device-ownership' }, [
    el(doc, 'div', { className: 'row-between' }, [
      el(doc, 'h3', { text: '远端独占证明状态' }),
      statusBadge(doc, devices.remoteProofVerified ? 'ready' : devices.transferInProgress ? 'waiting-user' : 'unverified'),
    ]),
    el(doc, 'p', { text: `远端状态：${labelFor(OWNER_STATE_LABELS, devices.ownerState)}` }),
    el(doc, 'p', {
      text: `当前远端发布者：${devices.currentOwnerDeviceId || '无'} · 代次：${devices.currentOwnerEpoch} · 活跃写者数：${devices.activeWriterCount}`,
    }),
    el(doc, 'p', {
      text: `本机设备：${devices.thisDeviceId} · 角色：${labelFor(ROLE_LABELS, devices.thisDeviceRole)} · 远端独占证明：${devices.remoteProofVerified ? '已核验（仅隔离替身）' : '未核验（只读）'}`,
    }),
    el(doc, 'p', {
      className: 'note',
      text: '安全边界：切换设备绝不迁移 Serena 登记或本机授权，不复制设备写凭据，真实发布未验证保持禁用。',
    }),
  ]);

  const actionsRow = el(doc, 'div', { className: 'actions-row' }, [
    el(doc, 'button', {
      type: 'button',
      className: 'btn btn-primary',
      disabled: disabled || busy,
      'data-device-op': 'preview-transfer',
      onClick: () => onDeviceAction('preview-transfer', { targetDeviceId: devices.thisDeviceId }),
    }, ['预览切换为发布端']),
    el(doc, 'button', {
      type: 'button',
      className: 'btn',
      disabled: disabled || busy,
      'data-device-op': 'revoke-lost-device',
      onClick: () => onDeviceAction('revoke-lost-device', { targetDeviceId: devices.thisDeviceId }),
    }, ['旧设备丢失：远端撤销']),
    el(doc, 'button', {
      type: 'button',
      className: 'btn btn-ghost',
      disabled: disabled || busy,
      'data-device-op': 'suspend-publishing',
      onClick: () => onDeviceAction('suspend-publishing', {}),
    }, ['停止发布至无发布者']),
  ]);
  statusCard.append(actionsRow);
  panel.append(statusCard);

  if (preview) {
    const previewCard = el(doc, 'div', {
      className: 'card',
      'data-device-preview': preview.operation,
    }, [
      el(doc, 'h3', { text: '交接预览（确认前零远端写入）' }),
      el(doc, 'p', { text: preview.notice || '确认交接前请核对本地私有差异。' }),
      el(doc, 'p', {
        className: 'muted',
        text: `本地未发布私有差异项：${preview.localDiffCount}（默认全部不自动上传） · 迁移 Serena 登记：否 · 迁移本机授权：否`,
      }),
      el(doc, 'div', { className: 'actions-row' }, [
        el(doc, 'button', {
          type: 'button',
          className: 'btn btn-primary',
          disabled: disabled || busy || !preview.previewFingerprint,
          'data-device-op': 'confirm-transfer',
          onClick: () => onDeviceAction('confirm-transfer', {
            targetDeviceId: devices.thisDeviceId,
            previewFingerprint: preview.previewFingerprint,
            decision: 'approve',
          }),
        }, ['确认交接（仅隔离替身）']),
        el(doc, 'button', {
          type: 'button',
          className: 'btn btn-ghost',
          disabled: disabled || busy,
          'data-device-op': 'cancel-transfer',
          onClick: () => onDeviceAction('confirm-transfer', {
            targetDeviceId: devices.thisDeviceId,
            previewFingerprint: preview.previewFingerprint,
            decision: 'cancel',
          }),
        }, ['取消交接']),
      ]),
    ]);
    panel.append(previewCard);
  }

  if (container && typeof container.replaceChildren === 'function') {
    container.replaceChildren(panel);
  }
  return panel;
}
