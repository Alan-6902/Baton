// Serena 隔离管理预览与原生逐项确认界面：零 innerHTML，展示隔离标记、缺来源原因、本机回环信任、
// 语言及 Java 内存成本、五类项目内配置与 Antigravity 外部 Hook 边界、白名单受权 UI 边界，绝不宣称真实管理已启用。
import { el, statusBadge } from './commands.js';

const SERENA_OPS = Object.freeze([
  { id: 'register', label: '登记预览' },
  { id: 'start', label: '启动预览' },
  { id: 'stop', label: '停用预览' },
  { id: 'restart', label: '重启预览' },
  { id: 'unregister', label: '受控注销预览' },
  { id: 'reconcile-hosts', label: '宿主绑定预览' },
  { id: 'exempt-add', label: '白名单新增边界（仅受权 UI）' },
  { id: 'exempt-remove', label: '白名单移除边界（仅受权 UI）' },
]);

const MISSING_SOURCE_LABELS = Object.freeze({
  managementSource: '独立管理核心发布物未获准',
  python313: '可合法分发 Python 3.13 未获准',
  serena: '固定版本 Serena 运行时未获准',
  certificates: '证书与签名校验来源未获准',
  arm64Dependencies: 'arm64 独立依赖未获准',
  hostCompatibility: '无 Proxy RS 宿主适配与旧方停写证明未完备',
});

/**
 * @param {string} key
 * @returns {string}
 */
function missingSourceLabel(key) {
  return Object.prototype.hasOwnProperty.call(MISSING_SOURCE_LABELS, key)
    ? MISSING_SOURCE_LABELS[/** @type {keyof typeof MISSING_SOURCE_LABELS} */ (key)]
    : key;
}

/**
 * @param {any} container
 * @param {any} state
 * @param {any} handlers
 */
export function renderSerena(container, state, handlers) {
  const doc = container.ownerDocument;
  const snap = state.snapshot;
  const isDemo = state.mode === 'demo';
  const isOffline = !isDemo && state.connection !== 'connected';
  const hasAuth = Boolean(state.hasAuthorizedProject);
  const blockedReal = isOffline || (!isDemo && !hasAuth);
  const preview = state.serenaPreview;
  const outcome = state.serenaOutcome;
  const busyConfirm = state.isBusy('serena.confirm');

  const boundaryCard = el(doc, 'section', {
    className: 'card warn-card',
    'data-serena-panel': 'isolated-drill',
    'data-serena-isolation': 'true',
  }, [
    el(doc, 'div', { className: 'section-head' }, [
      el(doc, 'div', {}, [
        el(doc, 'h2', { text: 'Serena 项目管理（仅隔离演练 · 真实管理未启用）' }),
        el(doc, 'p', {
          className: 'small',
          text: isDemo
            ? '当前处于本地合成演练模式：以下仅为测试样例，绝不冒充实际状态，不访问真实注册或宿主配置。'
            : '内置资源锁保持 guidance-only（installable=false，artifacts=[]）；缺获准独立管理核心与旧方停写证明前，仅演练预览、逐项确认与拒绝边界，零真实写入。',
        }),
      ]),
      statusBadge(doc, 'not-integrated', '仅隔离演练 · 零写入'),
    ]),
    el(doc, 'div', { className: 'summary-pills' }, [
      el(doc, 'span', { className: 'chip-static mono', text: `当前对象：${snap.project.projectId}` }),
      el(doc, 'span', { className: 'chip-static mono', text: `绑定：${snap.project.rootBindingId}` }),
      el(doc, 'span', { className: 'chip-static', text: '资源锁：guidance-only' }),
      el(doc, 'span', { className: 'chip-static', text: isDemo ? '数据来源：隔离演练合成样例' : '数据来源：受控服务只读投影' }),
    ]),
  ]);

  const opsCard = el(doc, 'section', { className: 'card' }, [
    el(doc, 'div', { className: 'section-head' }, [
      el(doc, 'div', {}, [
        el(doc, 'h3', { text: '选择要预览的管理动作' }),
        el(doc, 'p', { className: 'muted small', text: 'CLI 与桌面界面共用同一受控策略；白名单仅由受权 UI 逐项确认展示边界，CLI 命令不可越权。' }),
      ]),
      statusBadge(doc, snap.serena?.state ?? 'unverified', `当前状态：${snap.serena?.state ?? 'unverified'}`),
    ]),
    el(doc, 'div', { className: 'action-row', role: 'group', 'aria-label': 'Serena 预览动作' }, SERENA_OPS.map(op => {
      const active = preview?.operation === op.id;
      const busyOp = state.isBusy('serena.preview', op.id);
      return el(doc, 'button', {
        type: 'button',
        className: active ? 'btn btn-primary' : 'btn btn-secondary',
        'data-serena-op': op.id,
        'aria-pressed': active ? 'true' : 'false',
        disabled: blockedReal || busyOp || busyConfirm,
        'aria-busy': busyOp ? 'true' : undefined,
        onClick: () => handlers.previewSerena(op.id),
      }, [busyOp ? '正在生成预览…' : op.label]);
    })),
    blockedReal
      ? el(doc, 'p', { className: 'muted small', text: isOffline ? '本机任务服务未连接，已禁用真实工作区操作。' : '尚未绑定已授权工作区，已阻止预览请求。' })
      : null,
  ]);

  let previewCard = null;
  if (preview) {
    const checks = Array.isArray(preview.requiredChecks) ? preview.requiredChecks : [];
    const allChecked = checks.length > 0 && checks.every((/** @type {any} */ item) => state.isSerenaCheckConfirmed(preview, item.id));
    const hosts = Array.isArray(preview.hostBindings) ? preview.hostBindings : [];
    const missingSources = Array.isArray(preview.missingSources) ? preview.missingSources : [];

    previewCard = el(doc, 'section', {
      className: 'card',
      'data-serena-preview-op': preview.operation,
      'data-serena-confirmable': String(Boolean(preview.confirmable)),
    }, [
      el(doc, 'div', { className: 'section-head' }, [
        el(doc, 'div', {}, [
          el(doc, 'h3', { text: `受控预览：${preview.operation}` }),
          el(doc, 'p', { className: 'muted small mono', text: `预览指纹：${preview.previewFingerprint.slice(0, 16)}… · 文件数：${preview.fileCount ?? '未知'} / ${preview.maxFiles}` }),
        ]),
        statusBadge(
          doc,
          preview.confirmable ? 'pending-confirmation' : 'conflict',
          preview.confirmable ? '待逐项确认（仅演练）' : `已阻断（${preview.reasonCode}）`,
        ),
      ]),
      el(doc, 'div', { className: 'summary-pills' }, [
        el(doc, 'span', { className: 'chip-static', text: `登记态：${preview.admissionState}` }),
        el(doc, 'span', { className: 'chip-static', text: `期望态：${preview.desiredState}` }),
        el(doc, 'span', { className: 'chip-static', text: `进程态：${preview.processState}` }),
        el(doc, 'span', { className: 'chip-static', text: `语言：${(preview.languages ?? []).join(', ') || '未识别'}` }),
      ]),
      el(doc, 'div', { className: 'status-banner-note', 'data-serena-trust': 'loopback' }, [
        el(doc, 'strong', { text: '本机回环信任边界：' }),
        el(doc, 'span', { text: preview.loopbackTrustNotice }),
      ]),
      preview.hasJava && preview.javaCostNotice
        ? el(doc, 'div', { className: 'status-banner-note', 'data-serena-java-cost': 'true' }, [
            el(doc, 'strong', { text: 'Java 语言内存成本提示：' }),
            el(doc, 'span', { text: preview.javaCostNotice }),
          ])
        : null,
      el(doc, 'div', { className: 'status-banner-note', 'data-serena-whitelist-boundary': 'ui-only' }, [
        el(doc, 'strong', { text: '白名单受权 UI 边界：' }),
        el(doc, 'span', { text: '白名单仅由受权 UI 逐项确认展示边界，CLI 命令不可越权修改，隔离演练绝不真实写入白名单文件。' }),
      ]),
      el(doc, 'div', {}, [
        el(doc, 'h3', { text: '宿主绑定边界（项目内五类配置 vs Antigravity 外部 Hook）' }),
        el(doc, 'ul', { className: 'change-list', 'data-serena-hosts': 'list' }, hosts.map((/** @type {any} */ item) => (
          el(doc, 'li', { className: 'change-row', 'data-serena-host': item.host }, [
            el(doc, 'div', { className: 'inline-group' }, [
              el(doc, 'strong', { className: 'mono', text: item.host }),
              el(doc, 'span', {
                className: 'owner-tag',
                text: item.management === 'external-hook' ? '外部 Hook 维护（不直接手写）' : '项目内配置（保留无关 MCP）',
              }),
              el(doc, 'span', { className: 'muted small', text: `保留无关 MCP：${item.preservedMcpCount} 项` }),
            ]),
            statusBadge(doc, item.action === 'blocked' ? 'conflict' : 'verified', item.action),
          ])
        ))),
      ]),
      el(doc, 'div', {}, [
        el(doc, 'h3', { text: '缺少获准独立来源原因（guidance-only）' }),
        el(doc, 'ul', { className: 'deferred-list', 'data-serena-missing-sources': 'list' }, missingSources.map((/** @type {string} */ src) => (
          el(doc, 'li', { className: 'deferred-row' }, [
            el(doc, 'span', { className: 'mono small', text: src }),
            el(doc, 'span', { className: 'muted small', text: missingSourceLabel(src) }),
          ])
        ))),
      ]),
      preview.confirmable
        ? el(doc, 'div', { className: 'confirm-box', 'data-serena-confirm-box': 'open' }, [
            el(doc, 'strong', { text: '原生逐项确认（仅限本次隔离演练，不发生真实写入或服务启停）' }),
            ...checks.map((/** @type {any} */ item) => {
              const token = state.serenaConfirmToken(preview, item.id);
              const checked = state.isSerenaCheckConfirmed(preview, item.id);
              return el(doc, 'label', { className: 'checkbox-row small' }, [
                el(doc, 'input', {
                  type: 'checkbox',
                  'data-confirm-serena': item.id,
                  checked,
                  disabled: blockedReal || busyConfirm,
                  onChange: () => handlers.toggleSerenaConfirm(token),
                }),
                el(doc, 'span', { text: item.label }),
              ]);
            }),
            el(doc, 'div', { className: 'action-row' }, [
              el(doc, 'button', {
                type: 'button',
                className: 'btn btn-primary',
                'data-action': 'serena.confirm-approve',
                disabled: blockedReal || busyConfirm || !allChecked,
                'aria-busy': busyConfirm ? 'true' : undefined,
                onClick: () => handlers.confirmSerena('approve'),
              }, [busyConfirm ? '正在核验确认…' : '确认执行（仅隔离演练）']),
              el(doc, 'button', {
                type: 'button',
                className: 'btn btn-secondary',
                'data-action': 'serena.confirm-cancel',
                disabled: blockedReal || busyConfirm,
                onClick: () => handlers.confirmSerena('cancel'),
              }, ['取消确认']),
            ]),
          ])
        : el(doc, 'div', { className: 'feedback-bar feedback-danger', role: 'status' }, [
            `当前预览已安全拒绝（原因码：${preview.reasonCode}），不允许进入确认执行。`,
          ]),
    ]);
  }

  let outcomeCard = null;
  if (outcome) {
    const toneClass = outcome.outcome === 'drill-validated'
      ? 'card ok-card'
      : (outcome.outcome === 'cancelled' ? 'card' : 'card warn-card');
    const badgeStatus = outcome.outcome === 'drill-validated'
      ? 'verified'
      : (outcome.outcome === 'cancelled' ? 'cancelled' : 'failed');
    const badgeText = outcome.outcome === 'drill-validated'
      ? '演练通过 · 未真实执行'
      : (outcome.outcome === 'cancelled' ? '已取消 · 零变更' : `已安全拒绝（${outcome.reasonCode}）`);
    outcomeCard = el(doc, 'section', {
      className: toneClass,
      'data-serena-outcome': outcome.outcome,
      role: 'status',
      'aria-live': 'polite',
    }, [
      el(doc, 'div', { className: 'section-head' }, [
        el(doc, 'h3', { text: `安全结果：${outcome.operation}` }),
        statusBadge(doc, badgeStatus, badgeText),
      ]),
      el(doc, 'p', { text: outcome.notice }),
      el(doc, 'p', {
        className: 'muted small',
        text: `隔离标记：${outcome.isolatedDrill ? '是' : '否'} · 真实管理：未启用 · 实际写入：${outcome.mutations} · 停用意图保留：${outcome.desiredStatePreserved ? '是' : '否'}`,
      }),
    ]);
  }

  container.replaceChildren(...[boundaryCard, opsCard, previewCard, outcomeCard].filter(Boolean));
}
