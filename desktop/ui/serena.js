// Serena 隔离管理预览与原生逐项确认界面：零 innerHTML，展示隔离标记、缺来源原因、本机回环信任、
// 语言及 Java 内存成本、五类项目内配置与 Antigravity 外部 Hook 边界、白名单受权 UI 边界，绝不宣称真实管理已启用。
import { el, statusBadge } from './commands.js';
import { renderTakeover } from './takeover.js';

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

const DEMO_MISSING_SOURCES = Object.freeze([
  'managementSource', 'python313', 'serena', 'certificates', 'arm64Dependencies', 'hostCompatibility',
]);
const DEMO_LOOPBACK_NOTICE = '可信本机模式（仅合成演练样例）：仅监听 127.0.0.1 回环，无 Bearer 网关，非多用户隔离。';
const DEMO_JAVA_NOTICE = '检测到 Java 语言（合成样例）：JDTLS 内存占用较高，请确认本机内存余量。';

/**
 * 为本地演练模式计算确定性 64 位十六进制摘要（仅用于无外部依赖的前端合成样例，不接触真实服务）。
 * @param {string} seed
 * @returns {string}
 */
function demoHex64(seed) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (ch * 31 + i), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ (ch + 17 * i), 0x27d4eb2d) >>> 0;
  }
  const part = (/** @type {number} */ n) => n.toString(16).padStart(8, '0');
  return `${part(h1)}${part(h2)}${part(h3)}${part(h4)}${part(h1 ^ h3)}${part(h2 ^ h4)}${part((h1 + h2) >>> 0)}${part((h3 + h4) >>> 0)}`;
}

/**
 * 与 SerenaManager / ConfirmAction 同口径的本地演练策略评估：
 * 绝不对未登记或未证实停止的合成样例放行不适用动作，确保白名单与 Java 成本核对项完整匹配。
 * @param {any} snap
 * @param {string} operation
 * @param {number} seq
 * @returns {any}
 */
export function evaluateDemoSerenaPreview(snap, operation, seq) {
  const proj = { projectId: snap.project.projectId, rootBindingId: snap.project.rootBindingId };
  const fact = snap.serenaDemoFact ?? {
    admissionState: 'unregistered',
    desiredState: 'unknown',
    processState: 'unverified',
    fileCount: 42,
    languages: ['typescript', 'java'],
  };
  const languages = Array.isArray(fact.languages) ? [...fact.languages] : ['typescript', 'java'];
  const hasJava = languages.some((/** @type {any} */ l) => typeof l === 'string' && l.toLowerCase() === 'java');
  const fileCount = typeof fact.fileCount === 'number' ? fact.fileCount : 42;
  const admissionState = String(fact.admissionState ?? 'unregistered');
  const desiredState = String(fact.desiredState ?? 'unknown');
  const processState = String(fact.processState ?? 'unverified');

  const blockReason = (() => {
    if (!Number.isSafeInteger(fileCount) || fileCount < 0) return 'invalid-file-count';
    if (fileCount > 30000) return 'over-limit';
    if (desiredState === 'stopped' && processState === 'running') return 'desired-state-conflict';
    switch (operation) {
      case 'register':
      case 'exempt-add':
        if (admissionState === 'registered') return 'already-registered';
        if (admissionState === 'exempted') return 'already-exempted';
        if (admissionState !== 'unregistered') return 'unverified-facts';
        return null;
      case 'start':
      case 'stop':
      case 'restart':
        if (admissionState !== 'registered') return 'not-registered';
        if (processState !== 'running' && processState !== 'stopped') return 'unverified-facts';
        return null;
      case 'reconcile-hosts':
        return admissionState !== 'registered' ? 'not-registered' : null;
      case 'unregister':
        if (admissionState !== 'registered') return 'not-registered';
        if (desiredState !== 'stopped' || processState !== 'stopped') return 'not-stopped';
        return null;
      case 'exempt-remove':
        return admissionState !== 'exempted' ? 'not-exempted' : null;
      default:
        return 'invalid-action';
    }
  })();

  const confirmable = blockReason === null;
  const requiredChecks = confirmable
    ? [
        { id: 'loopback-trust', label: '确认已知晓本机回环信任边界（仅 127.0.0.1，无 Bearer 网关，非多用户隔离）' },
        { id: 'isolated-drill', label: '确认本次仅为本地合成演练（无真实写入、无外部连接）' },
        { id: 'host-boundary', label: '确认仅针对当前样例工作区，区分五类项目内配置与 Antigravity 外部 Hook 且保留无关 MCP' },
        ...(hasJava ? [{ id: 'java-memory-cost', label: '确认已知晓 Java 项目 JDTLS 内存占用成本' }] : []),
        ...(operation === 'exempt-add' || operation === 'exempt-remove'
          ? [{ id: 'whitelist-ui-boundary', label: '确认白名单仅由受权 UI 逐项确认展示边界（CLI 不可越权，且本次不真实写入）' }]
          : []),
        ...(operation === 'unregister'
          ? [{ id: 'stopped-before-unregister', label: '确认服务已停止且保留停用意图后再执行受控注销演练' }]
          : []),
      ]
    : [];

  const hostAction = !confirmable
    ? 'blocked'
    : (operation === 'stop' || operation === 'exempt-add' || operation === 'exempt-remove'
        ? 'no-change'
        : (operation === 'unregister' ? 'remove-serena' : 'set-http'));
  const hostBindings = [
    { host: 'claude', management: 'project-file', action: hostAction, preservedMcpCount: 1 },
    { host: 'cursor', management: 'project-file', action: hostAction, preservedMcpCount: 1 },
    { host: 'codex', management: 'project-file', action: hostAction, preservedMcpCount: 1 },
    { host: 'kiro', management: 'project-file', action: hostAction, preservedMcpCount: 0 },
    { host: 'pi', management: 'project-file', action: hostAction, preservedMcpCount: 0 },
    { host: 'agy', management: 'external-hook', action: confirmable ? 'external-hook-managed' : 'blocked', preservedMcpCount: 1 },
  ];

  const fp = demoHex64(JSON.stringify({
    proj, operation, fileCount, languages, admissionState, desiredState, processState, confirmable, blockReason,
  }));

  return Object.assign({
    previewId: `demo-prv-${seq}-${fp.slice(0, 12)}`,
    project: proj,
    operation,
    previewFingerprint: fp,
    confirmable,
    isolatedDrill: true,
    realExecutionEnabled: false,
    mutations: 0,
    fileCount,
    maxFiles: 30000,
    languages,
    hasJava,
    admissionState,
    desiredState,
    processState,
    loopbackTrustNotice: DEMO_LOOPBACK_NOTICE,
    missingSources: [...DEMO_MISSING_SOURCES],
    requiredChecks,
    hostBindings,
    whitelistUiOnly: true,
    reasonCode: confirmable ? 'preview-ready' : blockReason,
  }, hasJava ? { javaCostNotice: DEMO_JAVA_NOTICE } : {});
}

/**
 * 与受控门禁一致校验本地演练确认决策，绝不无条件自报通过。
 * @param {any} preview
 * @param {'approve' | 'cancel'} decision
 * @param {readonly string[]} acknowledgedChecks
 * @returns {any}
 */
export function validateDemoSerenaConfirm(preview, decision, acknowledgedChecks) {
  if (decision === 'cancel') {
    return {
      previewId: preview.previewId,
      project: preview.project,
      operation: preview.operation,
      previewFingerprint: preview.previewFingerprint,
      outcome: 'cancelled',
      isolatedDrill: true,
      realExecutionEnabled: false,
      realEffectApplied: false,
      mutations: 0,
      desiredStatePreserved: true,
      reasonCode: 'cancelled',
      notice: '隔离演练样例：已取消确认，未发生任何变更。',
    };
  }
  const reqIds = Array.isArray(preview.requiredChecks) ? preview.requiredChecks.map((/** @type {any} */ c) => c?.id) : [];
  const exactMatch = decision === 'approve' && preview.confirmable === true
    && Array.isArray(acknowledgedChecks) && reqIds.length > 0
    && acknowledgedChecks.length === reqIds.length && new Set(reqIds).size === reqIds.length
    && reqIds.every((/** @type {string} */ id) => typeof id === 'string' && id.length > 0 && acknowledgedChecks.includes(id));
  if (!exactMatch) {
    return {
      previewId: preview.previewId,
      project: preview.project,
      operation: preview.operation,
      previewFingerprint: preview.previewFingerprint,
      outcome: 'rejected',
      isolatedDrill: true,
      realExecutionEnabled: false,
      realEffectApplied: false,
      mutations: 0,
      desiredStatePreserved: true,
      reasonCode: preview.confirmable ? 'permission-denied' : (preview.reasonCode || 'permission-denied'),
      notice: `隔离演练已按策略安全拒绝（${preview.confirmable ? 'permission-denied' : preview.reasonCode}），未发生任何变更。`,
    };
  }
  return {
    previewId: preview.previewId,
    project: preview.project,
    operation: preview.operation,
    previewFingerprint: preview.previewFingerprint,
    outcome: 'drill-validated',
    isolatedDrill: true,
    realExecutionEnabled: false,
    realEffectApplied: false,
    mutations: 0,
    desiredStatePreserved: true,
    reasonCode: 'isolated-drill-only',
    notice: `隔离演练样例通过策略校验（动作 ${preview.operation}，未真实执行，零写入，停用意图保留）。`,
  };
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
  const unavailPreview = typeof state.isActionUnavailable === 'function' && state.isActionUnavailable('serena.preview');
  const unavailConfirm = typeof state.isActionUnavailable === 'function' && state.isActionUnavailable('serena.confirm');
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
        className: active ? 'text primary' : 'text action',
        'data-serena-op': op.id,
        'aria-pressed': active ? 'true' : 'false',
        disabled: blockedReal || busyOp || busyConfirm || unavailPreview,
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
                className: 'text primary',
                'data-action': 'serena.confirm-approve',
                disabled: blockedReal || busyConfirm || unavailConfirm || !allChecked,
                'aria-busy': busyConfirm ? 'true' : undefined,
                onClick: () => handlers.confirmSerena('approve'),
              }, [busyConfirm ? '正在核验确认…' : '确认执行（仅隔离演练）']),
              el(doc, 'button', {
                type: 'button',
                className: 'text action',
                'data-action': 'serena.confirm-cancel',
                disabled: blockedReal || busyConfirm || unavailConfirm,
                onClick: () => handlers.confirmSerena('cancel'),
              }, ['取消确认']),
            ]),
          ])
        : el(doc, 'div', { className: 'dangerbox', role: 'status' }, [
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

  container.replaceChildren(...[
    boundaryCard,
    opsCard,
    previewCard,
    outcomeCard,
    renderTakeover(doc, state, handlers),
  ].filter(Boolean));
}
