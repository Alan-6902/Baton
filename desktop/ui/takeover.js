// Serena 交接、登录恢复与逆序回退隔离演练面板：零 innerHTML，展示隔离边界、缺停写证明原因、
// 分阶段交接顺序、严格逆序回退顺序与逐项确认，绝不接入真实执行或自称已切换/退役。
import { el, statusBadge } from './commands.js';

const TAKEOVER_OPS = Object.freeze([
  { id: 'plan-takeover', label: '交接预览（只读）' },
  { id: 'apply-takeover', label: '交接隔离演练' },
  { id: 'rollback-takeover', label: '逆序回退演练' },
  { id: 'resume-desired', label: '登录恢复预览' },
]);

const TAKEOVER_STEPS = Object.freeze([
  'verify-previous-stop-write',
  'snapshot-prestate',
  'handover-cli',
  'handover-login-resume',
  'enable-baton-owner',
]);

const ROLLBACK_STEPS = Object.freeze([
  'revoke-baton-owner',
  'restore-previous-login-resume',
  'restore-previous-cli',
  'verify-single-owner-restored',
]);

const STEP_LABELS = Object.freeze({
  'verify-previous-stop-write': '1. 核验旧管理方已停写且重启/更新不再覆写',
  'snapshot-prestate': '2. 固化可恢复前态快照（登记/端口/期望态/索引/锁/白名单）',
  'handover-cli': '3. 先释旧方 CLI，再切换唯一 Baton CLI',
  'handover-login-resume': '4. 先停旧登录恢复项归零，再启用唯一 Baton 恢复项（与逐项目服务标识分离）',
  'enable-baton-owner': '5. 启用 Baton 单一管理权（演练态，零真实写入）',
  'revoke-baton-owner': '逆序 1. 先撤销 Baton 新管理权',
  'restore-previous-login-resume': '逆序 2. 停用新恢复项后再恢复旧方唯一登录恢复项',
  'restore-previous-cli': '逆序 3. 释放新 CLI 后再恢复旧方唯一 CLI',
  'verify-single-owner-restored': '逆序 4. 核验旧方单管理权恢复且未覆盖后续合法改动',
});

const DEMO_MISSING_SOURCES = Object.freeze([
  'managementSource', 'python313', 'serena', 'certificates', 'arm64Dependencies', 'hostCompatibility',
]);

/**
 * 确定性 64 位十六进制指纹（仅用于隔离演练视图绑定）。
 * @param {string} seed
 * @returns {string}
 */
function demoTakeoverHex64(seed) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < seed.length; i += 1) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  const part = `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
  return part.repeat(4);
}

/**
 * 与后端 planTakeover 同口径的本地合成演练预览：默认缺少旧方停写证明，仅预览并阻断；
 * 仅在显式合成样例标记 takeoverProofReady=true 时开放隔离演练逐项确认（零真实切换）。
 * @param {any} snapshot
 * @param {string} operation
 * @param {number} seq
 * @returns {any}
 */
export function evaluateDemoTakeoverPreview(snapshot, operation, seq) {
  const proj = snapshot?.project ?? { projectId: 'demo-project', rootBindingId: 'root-demo' };
  const proofReady = snapshot?.takeoverProofReady === true;
  const dualResume = snapshot?.takeoverDualResume === true;
  const isPlanOnly = operation === 'plan-takeover' || operation === 'resume-desired';
  const isRollback = operation === 'rollback-takeover';

  const blockReasons = (() => {
    if (operation !== 'plan-takeover' && operation !== 'apply-takeover'
      && operation !== 'rollback-takeover' && operation !== 'resume-desired') {
      return ['invalid-action'];
    }
    if (dualResume) return ['dual-resume-items-detected'];
    if (isRollback && snapshot?.takeoverRollbackReady !== true) return ['no-rollback-receipt'];
    if (!isRollback && !proofReady) return ['missing-stop-write-proof'];
    return [];
  })();

  const confirmable = !isPlanOnly && blockReasons.length === 0;
  const requiredChecks = (() => {
    if (!confirmable) return [];
    if (isRollback) {
      return [
        { id: 'revoke-new-owner-first', label: '确认先撤销 Baton 新管理权与恢复项，再反向恢复旧管理方' },
        { id: 'preserve-post-handoff-changes', label: '确认核对交接后归属，不静默覆盖后续合法更改' },
        { id: 'isolated-drill-only', label: '确认本次仅为本地合成演练回退，零真实写入' },
      ];
    }
    return [
      { id: 'previous-stop-write-verified', label: '确认旧管理方已停写且重启/更新不再覆写 CLI 与登录恢复项' },
      { id: 'single-owner-exclusive', label: '确认全程严格保持单一管理权，绝不出现双管理或双写入' },
      { id: 'reverse-rollback-ready', label: '确认保留可恢复前态快照，失败按逆序先撤新权再复旧方' },
      { id: 'isolated-drill-only', label: '确认本次仅为本地合成演练，真实切换未启用且零写入' },
      { id: 'unique-login-resume-item', label: '确认登录恢复项全局唯一，与逐项目服务标识严格分离' },
    ];
  })();

  const fp = demoTakeoverHex64(JSON.stringify({ proj, operation, proofReady, dualResume, blockReasons }));
  return {
    previewId: `demo-tkp-${seq}-${fp.slice(0, 12)}`,
    project: proj,
    operation,
    previewFingerprint: fp,
    confirmable,
    previewOnly: isPlanOnly || !confirmable,
    isolatedDrill: true,
    realExecutionEnabled: false,
    mutations: 0,
    stopWriteVerified: isRollback ? confirmable : proofReady,
    singleOwnerVerified: !dualResume,
    dualResumeDetected: dualResume,
    prestateSnapshotVerified: isRollback ? confirmable : proofReady,
    reasonCode: blockReasons.length > 0 ? blockReasons[0] : (isPlanOnly ? 'preview-only-drill' : 'preview-ready'),
    blockReasons,
    steps: isRollback ? [...ROLLBACK_STEPS] : [...TAKEOVER_STEPS],
    rollbackOrder: [...ROLLBACK_STEPS],
    requiredChecks,
    missingSources: [...DEMO_MISSING_SOURCES],
  };
}

/**
 * 与 Go exactChecksMatch 和 Task 20 9adaddf 严格同口径校验本地交接演练确认：
 * 仅接受显式 approve 或 cancel，拒绝重复、多余、缺项、非法元素或未知决策。
 * @param {any} preview
 * @param {string} decision
 * @param {readonly string[]} acknowledgedChecks
 * @returns {any}
 */
export function validateDemoTakeoverConfirm(preview, decision, acknowledgedChecks) {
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
      singleOwnerInvariantHeld: true,
      dualResumeDetected: false,
      reasonCode: 'cancelled',
      notice: '隔离演练样例：已取消交接确认，未发生任何变更。',
    };
  }

  const reqIds = Array.isArray(preview?.requiredChecks)
    ? preview.requiredChecks.map((/** @type {any} */ c) => c?.id)
    : [];
  const exactMatch = decision === 'approve'
    && preview?.confirmable === true
    && Array.isArray(acknowledgedChecks)
    && reqIds.length > 0
    && acknowledgedChecks.length === reqIds.length
    && new Set(reqIds).size === reqIds.length
    && reqIds.every((/** @type {any} */ id) => typeof id === 'string' && id.length > 0 && acknowledgedChecks.includes(id));

  if (!exactMatch) {
    return {
      previewId: preview?.previewId ?? 'demo-tkp-invalid',
      project: preview?.project ?? { projectId: 'demo-project', rootBindingId: 'root-demo' },
      operation: preview?.operation ?? 'apply-takeover',
      previewFingerprint: preview?.previewFingerprint ?? '0'.repeat(64),
      outcome: 'rejected',
      isolatedDrill: true,
      realExecutionEnabled: false,
      realEffectApplied: false,
      mutations: 0,
      desiredStatePreserved: true,
      singleOwnerInvariantHeld: true,
      dualResumeDetected: false,
      reasonCode: preview?.confirmable === true ? 'permission-denied' : (preview?.reasonCode ?? 'permission-denied'),
      notice: '隔离演练门禁已拒绝：预览未通过停写校验、决策非法或未精确逐项勾选全部必选项。',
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
    singleOwnerInvariantHeld: true,
    dualResumeDetected: false,
    reasonCode: 'isolated-drill-only',
    notice: '隔离演练样例通过单管理权交接/回退门禁；真实切换与旧方退役未启用，零实际写入。',
  };
}

/**
 * @param {string} step
 * @returns {string}
 */
function labelForStep(step) {
  return Object.prototype.hasOwnProperty.call(STEP_LABELS, step)
    ? STEP_LABELS[/** @type {keyof typeof STEP_LABELS} */ (step)]
    : step;
}

/**
 * 渲染 Serena 交接预览、停写门禁、登录恢复与逆序回退隔离演练面板。
 * @param {any} doc
 * @param {any} state
 * @param {any} handlers
 */
export function renderTakeover(doc, state, handlers) {
  const isDemo = state.mode === 'demo';
  const blockedReal = !isDemo && (!state.hasAuthorizedProject || state.connection !== 'connected');
  const preview = state.takeoverPreview;
  const outcome = state.takeoverOutcome;
  const busyPreview = state.isBusy('serena.takeover.preview');
  const busyConfirm = state.isBusy('serena.takeover.confirm');

  const controlsCard = el(doc, 'section', {
    className: 'card',
    'data-takeover-panel': 'true',
    'data-takeover-mode': isDemo ? 'demo' : 'isolated-real',
  }, [
    el(doc, 'div', { className: 'section-head' }, [
      el(doc, 'div', {}, [
        el(doc, 'h3', { text: '交接预览、登录恢复与逆序回退（仅隔离演练）' }),
        el(doc, 'p', {
          className: 'muted small',
          text: '缺少旧管理方停写证明或获准独立核心时仅允许预览并安全阻断；绝不接管真实 CLI/登录项，亦不宣称旧管理方已退役。',
        }),
      ]),
      statusBadge(doc, 'pending-confirmation', '真实切换已禁用'),
    ]),
    el(doc, 'div', { className: 'action-row' }, TAKEOVER_OPS.map(op => (
      el(doc, 'button', {
        type: 'button',
        className: op.id === 'apply-takeover' ? 'btn btn-primary' : 'btn btn-secondary',
        'data-action': `serena.takeover.preview:${op.id}`,
        'data-takeover-op': op.id,
        disabled: blockedReal || busyPreview,
        onClick: () => handlers.previewTakeover(op.id),
      }, [op.label])
    ))),
  ]);

  let previewCard = null;
  if (preview) {
    const checks = Array.isArray(preview.requiredChecks) ? preview.requiredChecks : [];
    const steps = Array.isArray(preview.steps) ? preview.steps : [];
    const rollbackOrder = Array.isArray(preview.rollbackOrder) ? preview.rollbackOrder : [];
    const allChecked = Boolean(preview.confirmable)
      && checks.length > 0
      && checks.every((/** @type {any} */ item) => state.isTakeoverCheckConfirmed(preview, item.id));

    previewCard = el(doc, 'section', {
      className: 'card',
      'data-takeover-preview-op': preview.operation,
      'data-takeover-confirmable': String(Boolean(preview.confirmable)),
    }, [
      el(doc, 'div', { className: 'section-head' }, [
        el(doc, 'div', {}, [
          el(doc, 'h3', { text: `交接演练预览：${preview.operation}` }),
          el(doc, 'p', {
            className: 'muted small mono',
            text: `签发标识：${preview.previewId} · 指纹：${String(preview.previewFingerprint ?? '').slice(0, 16)}…`,
          }),
        ]),
        statusBadge(
          doc,
          preview.confirmable ? 'pending-confirmation' : 'conflict',
          preview.confirmable ? '待逐项确认（仅演练）' : `已阻断/仅预览（${preview.reasonCode}）`,
        ),
      ]),
      el(doc, 'div', { className: 'summary-pills' }, [
        el(doc, 'span', { className: 'chip-static', text: `旧方停写证明：${preview.stopWriteVerified ? '合成已核验' : '缺失/未核验'}` }),
        el(doc, 'span', { className: 'chip-static', text: `单管理权：${preview.singleOwnerVerified ? '单一' : '冲突/未知'}` }),
        el(doc, 'span', { className: 'chip-static', text: `双恢复项检测：${preview.dualResumeDetected ? '发现双恢复' : '唯一'}` }),
        el(doc, 'span', { className: 'chip-static', text: `前态快照：${preview.prestateSnapshotVerified ? '已核验' : '未核验'}` }),
      ]),
      el(doc, 'div', {}, [
        el(doc, 'h4', { text: '分阶段顺序（先停写旧方，再切唯一 CLI 与恢复项）' }),
        el(doc, 'ul', { className: 'change-list', 'data-takeover-steps': 'list' }, steps.map((/** @type {string} */ s) => (
          el(doc, 'li', { className: 'change-item', text: labelForStep(s) })
        ))),
      ]),
      el(doc, 'div', {}, [
        el(doc, 'h4', { text: '失败暂停与严格逆序回退顺序（先撤新权，不覆盖后续合法改动）' }),
        el(doc, 'ul', { className: 'change-list', 'data-takeover-rollback': 'list' }, rollbackOrder.map((/** @type {string} */ s) => (
          el(doc, 'li', { className: 'change-item', text: labelForStep(s) })
        ))),
      ]),
      preview.confirmable
        ? el(doc, 'div', { className: 'confirm-block' }, [
            el(doc, 'h4', { text: '逐项确认（必须全部勾选后方可执行隔离演练，真实切换已禁用）' }),
            ...checks.map((/** @type {any} */ item) => {
              const token = state.takeoverConfirmToken(preview, item.id);
              const checked = state.isTakeoverCheckConfirmed(preview, item.id);
              return el(doc, 'label', { className: 'confirm-item' }, [
                el(doc, 'input', {
                  type: 'checkbox',
                  checked,
                  'data-confirm-takeover': item.id,
                  onChange: () => handlers.toggleTakeoverConfirm(token),
                }),
                el(doc, 'span', { text: item.label }),
              ]);
            }),
            el(doc, 'div', { className: 'action-row' }, [
              el(doc, 'button', {
                type: 'button',
                className: 'btn btn-primary',
                'data-action': 'takeover.confirm-approve',
                disabled: blockedReal || busyConfirm || !allChecked,
                onClick: () => handlers.confirmTakeover('approve'),
              }, [busyConfirm ? '正在核验…' : '确认交接演练（零真实切换）']),
              el(doc, 'button', {
                type: 'button',
                className: 'btn btn-secondary',
                'data-action': 'takeover.confirm-cancel',
                disabled: blockedReal || busyConfirm,
                onClick: () => handlers.confirmTakeover('cancel'),
              }, ['取消交接演练']),
            ]),
          ])
        : el(doc, 'div', { className: 'feedback-bar feedback-danger', role: 'status' }, [
            `交接预览已安全阻断或仅限只读预览（原因码：${preview.reasonCode}），不允许触发确认或真实切换。`,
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
      ? '交接演练通过 · 未真实切换'
      : (outcome.outcome === 'cancelled' ? '已取消 · 零变更' : `已暂停/阻断（${outcome.reasonCode}）`);
    outcomeCard = el(doc, 'section', {
      className: toneClass,
      'data-takeover-outcome': outcome.outcome,
      role: 'status',
      'aria-live': 'polite',
    }, [
      el(doc, 'div', { className: 'section-head' }, [
        el(doc, 'h3', { text: `交接演练结果：${outcome.operation}` }),
        statusBadge(doc, badgeStatus, badgeText),
      ]),
      el(doc, 'p', { text: outcome.notice }),
      el(doc, 'p', {
        className: 'muted small',
        text: `隔离模式：${outcome.isolatedDrill ? '是' : '否'} · 真实切换：未启用 · 实际写入：${outcome.mutations} · 单管理权不变量：${outcome.singleOwnerInvariantHeld ? '保持' : '异常'}`,
      }),
    ]);
  }

  return el(doc, 'div', { className: 'view-stack', 'data-takeover-section': 'true' }, [
    controlsCard,
    previewCard,
    outcomeCard,
  ]);
}
