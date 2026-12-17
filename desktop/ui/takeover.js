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

const RESUME_PREVIEW_STEPS = Object.freeze([
  'verify-unique-login-resume',
  'reconcile-owner-desired-states',
  'classify-resume-candidates',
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
  'verify-unique-login-resume': '恢复 1. 核验全局唯一登录恢复项且当前管理权已归属 Baton',
  'reconcile-owner-desired-states': '恢复 2. 交叉核对登记项目、服务标识、端口与三方期望状态',
  'classify-resume-candidates': '恢复 3. 分类拟唤醒项目与主动停用/离线/异常保留项（零真实启动）',
});

const DEMO_MISSING_SOURCES = Object.freeze([
  'managementSource', 'python313', 'serena', 'certificates', 'arm64Dependencies', 'hostCompatibility',
]);

const HEX64_RE = /^[0-9a-f]{64}$/;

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
 * @param {unknown} ref
 * @returns {boolean}
 */
function refsLegacyAppBundle(ref) {
  if (typeof ref !== 'string' || ref.length === 0) return false;
  const lower = ref.toLowerCase();
  return lower.includes('proxy rs') || lower.includes('proxy-rs.app') || lower.includes('.app/contents/');
}

/**
 * @param {any} owner
 * @param {string} rootBindingId
 * @returns {{ reasons: string[], stopWriteVerified: boolean, singleOwnerVerified: boolean, dualResumeDetected: boolean, prestateSnapshotVerified: boolean, hasLoginResume: boolean }}
 */
function evaluateStructuredOwnerFacts(owner, rootBindingId) {
  const reasons = [''].slice(1);
  if (!owner || typeof owner !== 'object') {
    return {
      reasons: ['missing-stop-write-proof', 'unverified-prestate-snapshot'],
      stopWriteVerified: false,
      singleOwnerVerified: false,
      dualResumeDetected: false,
      prestateSnapshotVerified: false,
      hasLoginResume: false,
    };
  }
  if (owner.realExecutionRequested === true) {
    reasons.push('real-management-disabled');
  }
  if (refsLegacyAppBundle(owner.candidateBatonExecutorRef)) {
    reasons.push('legacy-app-bundle-dependency');
  }
  const resumes = Array.isArray(owner.loginResumeItems) ? owner.loginResumeItems : [];
  const enabledResumes = resumes.filter((/** @type {any} */ r) => r && r.enabled === true);
  const dualResumeDetected = enabledResumes.length > 1;
  if (dualResumeDetected) {
    reasons.push('dual-resume-items-detected');
  }
  const projectServices = Array.isArray(owner.projectServiceLabels) ? owner.projectServiceLabels : [];
  const svcLabels = new Set(projectServices.map((/** @type {any} */ p) => p?.serviceLabel).filter((/** @type {any} */ s) => typeof s === 'string'));
  if (resumes.some((/** @type {any} */ r) => r && typeof r.label === 'string' && svcLabels.has(r.label))) {
    reasons.push('service-label-collision');
  }

  let singleOwnerVerified = true;
  if (owner.activeOwner === 'both' || owner.cliOwner === 'both') {
    singleOwnerVerified = false;
    reasons.push('dual-manager-detected');
  } else if (owner.activeOwner === 'unknown' || owner.cliOwner === 'unknown') {
    singleOwnerVerified = false;
    reasons.push('unverified-facts');
  } else if (owner.activeOwner !== 'proxy-rs' || owner.cliOwner !== 'proxy-rs') {
    singleOwnerVerified = false;
    reasons.push('wrong-owner');
  } else if (enabledResumes.length === 1 && enabledResumes[0]?.owner !== 'proxy-rs') {
    singleOwnerVerified = false;
    reasons.push('dual-manager-detected');
  }

  let stopWriteVerified = false;
  const proof = owner.stopWriteProof;
  if (!proof || typeof proof !== 'object') {
    reasons.push('missing-stop-write-proof');
  } else if (proof.verifiedBy !== 'independent-audit'
    || typeof proof.evidenceDigest !== 'string' || !HEX64_RE.test(proof.evidenceDigest)
    || proof.issuedForRootBindingId !== rootBindingId) {
    reasons.push('unverified-stop-write-proof');
  } else if (proof.startupWriteDisabled !== true || proof.restartWillNotOverwrite !== true || proof.updateWillNotOverwrite !== true) {
    reasons.push('legacy-reassert-risk');
  } else {
    stopWriteVerified = true;
  }

  let prestateSnapshotVerified = false;
  const snap = owner.prestateSnapshot;
  if (!snap || typeof snap !== 'object'
    || snap.verified !== true || snap.preservesRegistry !== true || snap.preservesPorts !== true
    || snap.preservesDesiredState !== true || snap.preservesIndexes !== true
    || snap.preservesLocks !== true || snap.preservesWhitelist !== true) {
    reasons.push('unverified-prestate-snapshot');
  } else {
    prestateSnapshotVerified = true;
  }

  return {
    reasons: Array.from(new Set(reasons)),
    stopWriteVerified,
    singleOwnerVerified,
    dualResumeDetected,
    prestateSnapshotVerified,
    hasLoginResume: resumes.length > 0,
  };
}

/**
 * 与后端 planTakeover / resumeDesired 严格同口径的本地合成演练预览：
 * 禁止使用任何布尔开关（如 takeoverProofReady）自证通过；必须依据结构化合成事实（takeoverFacts / resumeInput / takeoverRollbackReceipt）逐项核验。
 * @param {any} snapshot
 * @param {string} operation
 * @param {number} seq
 * @returns {any}
 */
export function evaluateDemoTakeoverPreview(snapshot, operation, seq) {
  const proj = snapshot?.project ?? { projectId: 'demo-project', rootBindingId: 'root-demo' };
  const validOp = operation === 'plan-takeover' || operation === 'apply-takeover'
    || operation === 'rollback-takeover' || operation === 'resume-desired';

  if (!validOp) {
    const fp = demoTakeoverHex64(JSON.stringify({ proj, operation, reason: 'invalid-action' }));
    return {
      previewId: `demo-tkp-${seq}-${fp.slice(0, 12)}`,
      project: proj,
      operation,
      previewFingerprint: fp,
      confirmable: false,
      previewOnly: true,
      isolatedDrill: true,
      realExecutionEnabled: false,
      mutations: 0,
      stopWriteVerified: false,
      singleOwnerVerified: false,
      dualResumeDetected: false,
      prestateSnapshotVerified: false,
      reasonCode: 'invalid-action',
      blockReasons: ['invalid-action'],
      steps: [...TAKEOVER_STEPS],
      rollbackOrder: [...ROLLBACK_STEPS],
      requiredChecks: [],
      missingSources: [...DEMO_MISSING_SOURCES],
    };
  }

  if (operation === 'resume-desired') {
    const resumeInput = snapshot?.resumeInput;
    const owner = resumeInput?.owner;
    const rbReasons = [''].slice(1);
    let dualResume = false;
    let singleOK = false;
    if (!resumeInput || typeof resumeInput !== 'object' || !owner || typeof owner !== 'object') {
      rbReasons.push('no-trusted-source');
    } else {
      const resumes = Array.isArray(owner.loginResumeItems) ? owner.loginResumeItems : [];
      const enabledResumes = resumes.filter((/** @type {any} */ r) => r && r.enabled === true);
      dualResume = enabledResumes.length > 1;
      const projectServices = Array.isArray(owner.projectServiceLabels) ? owner.projectServiceLabels : [];
      const svcLabels = new Set(projectServices.map((/** @type {any} */ p) => p?.serviceLabel).filter((/** @type {any} */ s) => typeof s === 'string'));
      if (owner.realExecutionRequested === true) rbReasons.push('real-management-disabled');
      if (dualResume) rbReasons.push('dual-resume-items-detected');
      if (owner.activeOwner === 'both' || owner.cliOwner === 'both') rbReasons.push('dual-manager-detected');
      if (resumes.some((/** @type {any} */ r) => r && typeof r.label === 'string' && svcLabels.has(r.label))) {
        rbReasons.push('service-label-collision');
      }
      if (refsLegacyAppBundle(owner.candidateBatonExecutorRef) || refsLegacyAppBundle(owner.cliBinaryRef)) {
        rbReasons.push('legacy-app-bundle-dependency');
      }
      if (owner.cliOwner !== 'baton') rbReasons.push('legacy-cli-still-active');
      if (owner.activeOwner !== 'baton') rbReasons.push('wrong-owner');
      if (enabledResumes.length !== 1 || enabledResumes[0]?.owner !== 'baton') {
        rbReasons.push('missing-unique-login-resume');
      }
      singleOK = rbReasons.length === 0;
    }
    const dedup = Array.from(new Set(rbReasons));
    const fp = demoTakeoverHex64(JSON.stringify({ proj, operation, dedup }));
    return {
      previewId: `demo-tkp-${seq}-${fp.slice(0, 12)}`,
      project: proj,
      operation,
      previewFingerprint: fp,
      confirmable: false,
      previewOnly: true,
      isolatedDrill: true,
      realExecutionEnabled: false,
      mutations: 0,
      stopWriteVerified: false,
      singleOwnerVerified: singleOK,
      dualResumeDetected: dualResume,
      prestateSnapshotVerified: false,
      reasonCode: dedup.length > 0 ? dedup[0] : 'preview-only-drill',
      blockReasons: dedup,
      steps: [...RESUME_PREVIEW_STEPS],
      rollbackOrder: [...ROLLBACK_STEPS],
      requiredChecks: [],
      missingSources: [...DEMO_MISSING_SOURCES],
    };
  }

  if (operation === 'rollback-takeover') {
    const receipt = snapshot?.takeoverRollbackReceipt;
    const owner = snapshot?.takeoverFacts;
    const resumes = Array.isArray(owner?.loginResumeItems) ? owner.loginResumeItems : [];
    const dualResume = resumes.filter((/** @type {any} */ r) => r && r.enabled === true).length > 1;
    const ownerBad = owner && (owner.activeOwner === 'both' || owner.cliOwner === 'both'
      || owner.activeOwner === 'unknown' || owner.cliOwner === 'unknown');
    const rbReasons = [''].slice(1);
    if (dualResume) rbReasons.push('dual-resume-items-detected');
    if (ownerBad) rbReasons.push('wrong-owner');
    const validReceipt = Boolean(
      receipt && typeof receipt === 'object'
      && typeof receipt.receiptId === 'string' && receipt.receiptId.length > 0
      && receipt.isolatedDrill === true
      && receipt.realExecutionEnabled === false
      && receipt.mutations === 0
      && receipt.project?.projectId === proj.projectId
      && receipt.project?.rootBindingId === proj.rootBindingId,
    );
    if (!validReceipt) rbReasons.push('no-rollback-receipt');
    const confirmable = rbReasons.length === 0;
    const requiredChecks = confirmable
      ? [
          { id: 'revoke-new-owner-first', label: '确认先撤销 Baton 新管理权与恢复项，再反向恢复旧管理方' },
          { id: 'preserve-post-handoff-changes', label: '确认核对交接后归属，不静默覆盖后续合法更改' },
          { id: 'isolated-drill-only', label: '确认本次仅为本地合成演练回退，零真实写入' },
        ]
      : [];
    const fp = demoTakeoverHex64(JSON.stringify({ proj, operation, receiptId: receipt?.receiptId ?? null, rbReasons }));
    return {
      previewId: `demo-tkp-${seq}-${fp.slice(0, 12)}`,
      project: proj,
      operation,
      previewFingerprint: fp,
      confirmable,
      previewOnly: !confirmable,
      isolatedDrill: true,
      realExecutionEnabled: false,
      mutations: 0,
      stopWriteVerified: confirmable,
      singleOwnerVerified: !dualResume && !ownerBad,
      dualResumeDetected: dualResume,
      prestateSnapshotVerified: confirmable,
      reasonCode: confirmable ? 'preview-ready' : rbReasons[0],
      blockReasons: rbReasons,
      steps: [...ROLLBACK_STEPS],
      rollbackOrder: [...ROLLBACK_STEPS],
      requiredChecks,
      missingSources: [...DEMO_MISSING_SOURCES],
    };
  }

  // plan-takeover / apply-takeover：严格按结构化 takeoverFacts 逐项核验（绝不接受布尔开关自证）
  const evalRes = evaluateStructuredOwnerFacts(snapshot?.takeoverFacts, proj.rootBindingId);
  const isPlanOnly = operation === 'plan-takeover';
  const confirmable = !isPlanOnly && evalRes.reasons.length === 0;
  const requiredChecks = confirmable
    ? [
        { id: 'previous-stop-write-verified', label: '确认旧管理方已停写且重启/更新不再覆写 CLI 与登录恢复项' },
        { id: 'single-owner-exclusive', label: '确认全程严格保持单一管理权，绝不出现双管理或双写入' },
        { id: 'reverse-rollback-ready', label: '确认保留可恢复前态快照，失败按逆序先撤新权再复旧方' },
        { id: 'isolated-drill-only', label: '确认本次仅为本地合成演练，真实切换未启用且零写入' },
        ...(evalRes.hasLoginResume
          ? [{ id: 'unique-login-resume-item', label: '确认登录恢复项全局唯一，与逐项目服务标识严格分离' }]
          : []),
      ]
    : [];

  const fp = demoTakeoverHex64(JSON.stringify({
    proj,
    operation,
    stopWriteVerified: evalRes.stopWriteVerified,
    singleOwnerVerified: evalRes.singleOwnerVerified,
    dualResumeDetected: evalRes.dualResumeDetected,
    prestateSnapshotVerified: evalRes.prestateSnapshotVerified,
    reasons: evalRes.reasons,
    proofDigest: snapshot?.takeoverFacts?.stopWriteProof?.evidenceDigest ?? null,
  }));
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
    stopWriteVerified: evalRes.stopWriteVerified,
    singleOwnerVerified: evalRes.singleOwnerVerified,
    dualResumeDetected: evalRes.dualResumeDetected,
    prestateSnapshotVerified: evalRes.prestateSnapshotVerified,
    reasonCode: evalRes.reasons.length > 0 ? evalRes.reasons[0] : (isPlanOnly ? 'preview-only-drill' : 'preview-ready'),
    blockReasons: evalRes.reasons,
    steps: [...TAKEOVER_STEPS],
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
  const unavailPreview = typeof state.isActionUnavailable === 'function' && state.isActionUnavailable('serena.takeover.preview');
  const unavailConfirm = typeof state.isActionUnavailable === 'function' && state.isActionUnavailable('serena.takeover.confirm');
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
        className: op.id === 'apply-takeover' ? 'text primary' : 'text action',
        'data-action': `serena.takeover.preview:${op.id}`,
        'data-takeover-op': op.id,
        disabled: blockedReal || busyPreview || unavailPreview,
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
                className: 'text primary',
                'data-action': 'takeover.confirm-approve',
                disabled: blockedReal || busyConfirm || unavailConfirm || !allChecked,
                onClick: () => handlers.confirmTakeover('approve'),
              }, [busyConfirm ? '正在核验…' : '确认交接演练（零真实切换）']),
              el(doc, 'button', {
                type: 'button',
                className: 'text action',
                'data-action': 'takeover.confirm-cancel',
                disabled: blockedReal || busyConfirm || unavailConfirm,
                onClick: () => handlers.confirmTakeover('cancel'),
              }, ['取消交接演练']),
            ]),
          ])
        : el(doc, 'div', { className: 'dangerbox', role: 'status' }, [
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
