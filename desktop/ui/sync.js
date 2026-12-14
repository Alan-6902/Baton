// 私人同步与按来源恢复界面：零 innerHTML，零口令持久化，首次仅接收，未解密不应用，恢复后重做环境检查。
import { el, statusBadge } from './commands.js';

const SYNC_STATUS_LABELS = Object.freeze({
  idle: '就绪',
  disconnected: '未连接私库（不影响本地工作台）',
  'staged-locked': '已拉取密文但尚未解密，未应用任何本地变更',
  'staged-awaiting-binding': '已校验暂存，等待按来源确认目标绑定',
  restored: '已按来源完成恢复并保留本地差异',
  conflict: '已保留本地文件并生成冲突副本/删除标记，请逐项处理',
  interrupted: '部分来源下载或写入中断，可按来源重试，未成功不推进基线',
  'decryption-failed': '整份密文认证失败，已保留上一份有效快照且零应用',
});

const SOURCE_STATUS_LABELS = Object.freeze({
  applied: '已恢复',
  'applied-with-conflicts': '已恢复（含待处理冲突）',
  'staged-awaiting-binding': '仅暂存（待确认目标绑定）',
  'blocked-identity-changed': '已阻断（目标目录身份变化）',
  interrupted: '已中断（可按来源重试）',
  failed: '失败（未推进基线，可按来源重试）',
});

const CONFLICT_REASON_LABELS = Object.freeze({
  'both-modified': '双方同时修改（已保留本地原文件并保存远端冲突副本）',
  'remote-deleted': '远端已删除（已保留本地文件并生成远端删除标记）',
  'local-deleted-remote-modified': '本地已删但远端已改（已保存远端冲突副本）',
  'path-collision': '跨平台大小写/Unicode 路径碰撞（已保留本地文件并隔离远端副本）',
});

/**
 * @param {Record<string, string>} map
 * @param {string} key
 * @returns {string}
 */
function lookupLabel(map, key) {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : key;
}

/**
 * 渲染私人同步、按来源恢复与冲突处理页。
 * @param {any} view
 * @param {any} [container]
 * @returns {any}
 */
export function renderSync(view, container) {
  const doc = view?.doc ?? container?.ownerDocument;
  const connected = Boolean(view?.connected);
  const repo = view?.repo ?? {
    repoKey: 'unconfigured',
    visibility: 'unconfigured',
    mode: 'receive-only',
    initialized: false,
    remoteHeadOid: null,
    lastValidSnapshotId: null,
  };
  const keyHandle = view?.keyHandle ?? {
    present: false,
    handleId: null,
    unlocked: false,
    storage: 'local-handle-only',
  };
  const sync = view?.sync ?? {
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
  };
  const busy = Boolean(view?.busy);
  const disabled = Boolean(view?.disabled);
  const onConnect = typeof view?.handlers?.onConnect === 'function' ? view.handlers.onConnect : () => {};
  const onSyncAction = typeof view?.handlers?.onSyncAction === 'function' ? view.handlers.onSyncAction : () => {};
  const onRecheckEnv = typeof view?.handlers?.onRecheckEnv === 'function' ? view.handlers.onRecheckEnv : () => {};

  const panel = el(doc, 'section', {
    className: 'panel',
    'data-panel': 'sync',
    'data-sync-overall': sync.status,
    'aria-label': '私人同步与恢复',
  });

  panel.append(
    el(doc, 'header', { className: 'panel-head' }, [
      el(doc, 'h2', { text: '私人同步与恢复' }),
      el(doc, 'p', {
        className: 'muted',
        text: connected
          ? '首次连接固定为仅接收模式（零远端写入），未解密绝不应用到本地目录；密钥只使用本机不透明句柄，前端不保存任何口令。'
          : '无需配置私人同步即可使用本地工作台与团队协作；内置流程入口尚未接入。连接私库后默认只做仅接收恢复。',
      }),
    ]),
  );

  // 连接与密钥句柄卡片（绝不提供明文密码持久化表单）
  const connCard = el(doc, 'div', { className: 'card', 'data-card': 'sync-connection' }, [
    el(doc, 'div', { className: 'row-between' }, [
      el(doc, 'h3', { text: '私有仓库与本机密钥句柄' }),
      statusBadge(doc, connected ? (sync.decrypted ? 'ready' : 'waiting-user') : 'disconnected'),
    ]),
    el(doc, 'p', {
      text: `仓库：${repo.repoKey} · 模式：仅接收（${repo.mode}） · 最近有效版本：${sync.lastValidSnapshotId || repo.lastValidSnapshotId || '尚无'}`,
    }),
    el(doc, 'p', {
      className: 'muted',
      text: keyHandle.unlocked
        ? `解密状态：已通过本机句柄 ${keyHandle.handleId || 'local-handle'} 解锁（前端零口令持久化）`
        : '解密状态：未解密（未解密前绝不应用任何快照，前端不存储口令或写凭据）',
    }),
    el(doc, 'p', { className: 'note', text: `当前状态：${lookupLabel(SYNC_STATUS_LABELS, sync.status)}` }),
  ]);

  const connActions = el(doc, 'div', { className: 'actions-row' }, [
    el(doc, 'button', {
      type: 'button',
      className: 'btn btn-primary',
      disabled: disabled || busy || connected,
      'data-sync-connect': 'connect-receive-only',
      onClick: () => onConnect('connect-receive-only'),
    }, ['仅接收连接隔离私库']),
    el(doc, 'button', {
      type: 'button',
      className: 'btn',
      disabled: disabled || busy || !connected || keyHandle.unlocked,
      'data-sync-connect': 'unlock-with-handle',
      onClick: () => onConnect('unlock-with-handle'),
    }, ['使用本机句柄解锁']),
    el(doc, 'button', {
      type: 'button',
      className: 'btn btn-primary',
      disabled: disabled || busy || !connected || !sync.decrypted,
      'data-sync-op': 'restore',
      onClick: () => onSyncAction('restore'),
    }, ['执行按来源恢复']),
    el(doc, 'button', {
      type: 'button',
      className: 'btn btn-ghost',
      disabled: disabled || busy || !connected,
      'data-sync-op': sync.paused ? 'resume' : 'pause',
      onClick: () => onSyncAction(sync.paused ? 'resume' : 'pause'),
    }, [sync.paused ? '恢复定时接收' : '暂停定时接收']),
    ...(connected
      ? [el(doc, 'button', {
          type: 'button',
          className: 'btn btn-ghost',
          disabled: disabled || busy,
          'data-sync-connect': 'disconnect',
          onClick: () => onConnect('disconnect'),
        }, ['断开连接'])]
      : []),
  ]);
  connCard.append(connActions);
  panel.append(connCard);

  // 同步成功绝不代替 Agent 已配置或 Serena 已准入：恢复后强制提示重做环境检查
  const recheckCard = el(doc, 'div', {
    className: 'card',
    'data-card': 'post-restore-recheck',
    'data-recheck-required': String(Boolean(sync.postRestoreRecheckRequired)),
  }, [
    el(doc, 'h3', { text: '恢复后环境核验边界' }),
    el(doc, 'p', {
      text: sync.postRestoreRecheckRequired
        ? '同步成功不代表 Agent 已配置，也不迁移 Serena 登记或本机授权；请立即重做环境检查。'
        : '同步成功不代表 Agent 已配置，也不自动写入新机准入配置；每次恢复后须单独核验环境。',
    }),
    el(doc, 'div', { className: 'actions-row' }, [
      el(doc, 'button', {
        type: 'button',
        className: sync.postRestoreRecheckRequired ? 'btn btn-primary' : 'btn btn-ghost',
        disabled: disabled || busy,
        'data-action': 'sync-recheck-env',
        onClick: () => onRecheckEnv(),
      }, ['重做环境检查']),
    ]),
  ]);
  panel.append(recheckCard);

  // 按来源分别呈现恢复、冲突与中断状态
  const sources = Array.isArray(sync.sources) ? sync.sources : [];
  if (sources.length > 0) {
    const srcSection = el(doc, 'div', { className: 'card', 'data-card': 'sync-sources' }, [
      el(doc, 'h3', { text: '按来源恢复、冲突与中断明细' }),
    ]);
    const list = el(doc, 'ul', { className: 'item-list' });
    for (const src of sources) {
      const li = el(doc, 'li', {
        className: 'card',
        'data-sync-source': src.sourceKey,
        'data-sync-source-status': src.status,
      });
      li.append(
        el(doc, 'div', { className: 'row-between' }, [
          el(doc, 'strong', { className: 'mono', text: src.sourceKey }),
          statusBadge(
            doc,
            src.status === 'applied'
              ? 'ready'
              : src.status === 'interrupted' || src.status === 'failed'
                ? 'failed'
                : 'waiting-user',
          ),
        ]),
        el(doc, 'p', {
          text: `状态：${lookupLabel(SOURCE_STATUS_LABELS, src.status)} · 已接收 ${src.appliedCount} · 保留本地 ${src.keptLocalCount} · 冲突 ${src.conflictCount} · 基线推进：${src.baselineAdvanced ? '是' : '否'}`,
        }),
      );
      if (src.errorCode) {
        li.append(el(doc, 'p', { className: 'note', text: `中断/失败代码：${src.errorCode}` }));
      }
      if (src.retryable) {
        li.append(
          el(doc, 'div', { className: 'actions-row' }, [
            el(doc, 'button', {
              type: 'button',
              className: 'btn',
              disabled: disabled || busy || !sync.decrypted,
              'data-sync-op': 'retry-source',
              'data-source-key': src.sourceKey,
              onClick: () => onSyncAction('retry-source', { sourceKey: src.sourceKey }),
            }, ['按来源重试']),
          ]),
        );
      }
      const conflicts = Array.isArray(src.conflicts) ? src.conflicts : [];
      if (conflicts.length > 0) {
        const cList = el(doc, 'ul', { className: 'item-list' });
        for (const c of conflicts) {
          cList.append(
            el(doc, 'li', {
              className: 'card',
              'data-conflict-key': c.entryKey,
              'data-conflict-resolved': String(Boolean(c.resolved)),
            }, [
              el(doc, 'p', {
                text: `冲突文件：${c.relativePath} · ${lookupLabel(CONFLICT_REASON_LABELS, c.reason)}（保留副本：${c.artifactLabel}）`,
              }),
              ...(c.resolved
                ? [el(doc, 'p', { className: 'muted', text: '状态：已处理' })]
                : [el(doc, 'div', { className: 'actions-row' }, [
                    el(doc, 'button', {
                      type: 'button',
                      className: 'btn btn-ghost',
                      disabled: disabled || busy,
                      'data-sync-op': 'resolve-conflict',
                      'data-conflict-key': c.entryKey,
                      onClick: () => onSyncAction('resolve-conflict', {
                        sourceKey: src.sourceKey,
                        conflictKey: c.entryKey,
                        resolution: 'keep-local',
                      }),
                    }, ['保留本地版本']),
                  ])]),
            ]),
          );
        }
        li.append(cList);
      }
      list.append(li);
    }
    srcSection.append(list);
    panel.append(srcSection);
  }

  if (container && typeof container.replaceChildren === 'function') {
    container.replaceChildren(panel);
  }
  return panel;
}
