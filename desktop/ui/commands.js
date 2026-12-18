// 桌面受控命令白名单、安全编解码、原因码人话字典与零 innerHTML DOM/SVG 辅助。
export const BRIDGE_METHOD = 'main.Bridge.Call';
export const WAILS_RUNTIME = '/wails/runtime.js'; // 由 App 内的 Wails 运行时提供，不在源码树里
export const IPC_VERSION = 1;

export const ALLOWED_ACTIONS = Object.freeze([
  'health',
  'workbench.state',
  'project.check',
  'project.prepare-graph',
  'team.preview',
  'team.apply',
  'resource.apply',
  'review.start',
  'board.focus',
  'serena.preview',
  'serena.confirm',
  'serena.takeover.preview',
  'serena.takeover.confirm',
  'sync.state',
  'knowledge.preview',
  'knowledge.confirm',
  'sync.connect',
  'sync.action',
  'devices.action',
  'app.icon.state',
  'app.icon.select',
  'app.icon.upload',
  'app.icon.reset',
  'workspace.add',
  'workspace.remove',
  'workspace.orca.preview',
  'workspace.orca.import',
]);

const WORKSPACE_ACTION_SET = new Set([
  'workspace.add',
  'workspace.remove',
  'workspace.orca.preview',
  'workspace.orca.import',
]);
const UNSELECTED_PROJECT_ID = 'proj-unselected';
const UNSELECTED_ROOT_BINDING_ID = 'root-unselected';
const ALLOWED_WORKSPACE_SOURCES = new Set(['manual', 'orca']);
const ALLOWED_WORKSPACE_ADD_OUTCOMES = new Set(['added', 'existing', 'cancelled']);
const ALLOWED_WORKSPACE_REMOVE_OUTCOMES = new Set(['removed', 'not-found']);
const ALLOWED_ORCA_STATES = new Set(['ready', 'not-installed', 'not-running', 'failed']);
const ALLOWED_ORCA_CANDIDATE_STATUSES = new Set(['new', 'existing', 'missing']);
const ALLOWED_ORCA_IMPORT_OUTCOMES = new Set(['imported', 'noop']);

const APP_ICON_ACTION_SET = new Set([
  'app.icon.state',
  'app.icon.select',
  'app.icon.upload',
  'app.icon.reset',
]);
const BUILTIN_APP_ICON_ID_SET = new Set([
  'pixel-01', 'pixel-02', 'pixel-03', 'pixel-04', 'pixel-05',
  'pixel-06', 'pixel-07', 'pixel-08', 'pixel-09', 'pixel-11', 'pixel-12',
  'tech-01', 'tech-02', 'tech-03', 'tech-04', 'tech-05',
  'tech-09', 'tech-10', 'tech-11', 'tech-12',
]);
const APP_ICON_REVISION_PATTERN = /^[0-9a-f]{16}$/;
const ALLOWED_APP_ICON_OUTCOMES = new Set(['applied', 'reset', 'cancelled']);
const ALLOWED_APP_ICON_PLATFORMS = new Set(['darwin', 'linux', 'windows']);
const ALLOWED_APP_ICON_FINDER_STATUSES = new Set(['applied', 'default', 'failed', 'unsupported']);

const ALLOWED_ACTION_SET = new Set(ALLOWED_ACTIONS);
const FLOW_DISABLED_PREFIX = /^(?:flow|stage)\./;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const HEX64_PATTERN = /^[0-9a-f]{64}$/;
const SERENA_NAME_PATTERN = /(^|[-_])serena([-_]|$)/i;
const SOURCE_KEY_PATTERN = /^(?:personal-memory|project-memory|obsidian|magpie-memory|portable-config):[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_REPO_KEY_PATTERN = /^(?:unconfigured|[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._-]{0,63})$/;
const CONFLICT_KEY_PATTERN = /^(?:personal-memory|project-memory|obsidian|magpie-memory|portable-config):[A-Za-z0-9][A-Za-z0-9._-]{0,127}:[A-Za-z0-9._/-]{1,256}$/;
const OID40_PATTERN = /^[0-9a-f]{40}$/;
const FORBIDDEN_SECRET_KEY_PATTERN = /(password|passphrase|secret|token|credential|apikey|privatekey|cookie|authorization)/i;
const URL_CREDENTIAL_PATTERN = /:\/\/[^/\s:@]+:[^/\s@]+@/i;
const ALLOWED_KNOWLEDGE_SOURCES = new Set([
  'personal-memory', 'project-memory', 'obsidian', 'magpie-memory', 'portable-config',
]);
const ALLOWED_KNOWLEDGE_OPS = new Set(['scope-preview', 'bind-preview']);
const ALLOWED_KNOWLEDGE_BIND_STATUS = new Set([
  'bound', 'unbound', 'ambiguous', 'identity-changed', 'sync-overlap', 'unsafe-destination',
]);
const ALLOWED_SYNC_CONNECT_OPS = new Set(['connect-receive-only', 'unlock-with-handle', 'disconnect']);
const ALLOWED_SYNC_RUNTIME_OPS = new Set(['restore', 'retry-source', 'resolve-conflict', 'pause', 'resume']);
const ALLOWED_SYNC_RESOLUTIONS = new Set(['keep-local', 'accept-remote-copy', 'confirm-remote-delete']);
const ALLOWED_DEVICE_OPS = new Set([
  'preview-transfer', 'confirm-transfer', 'revoke-lost-device', 'suspend-publishing',
]);
const ALLOWED_SYNC_OVERALL_STATES = new Set([
  'idle', 'disconnected', 'staged-locked', 'staged-awaiting-binding', 'restored', 'conflict', 'interrupted', 'decryption-failed',
]);
const ALLOWED_SYNC_SOURCE_STATES = new Set([
  'applied', 'applied-with-conflicts', 'staged-awaiting-binding', 'blocked-identity-changed', 'interrupted', 'failed',
]);
const ALLOWED_SYNC_CONFLICT_REASONS = new Set([
  'both-modified', 'remote-deleted', 'local-deleted-remote-modified', 'path-collision',
]);
const ALLOWED_OWNER_STATES = new Set(['uninitialized', 'active', 'transferring', 'suspended', 'unknown']);
const ALLOWED_DEVICE_ROLES = new Set(['receiver-only', 'verified-publisher', 'revoked-stale']);
const ALLOWED_KNOWLEDGE_CONFIRM_OUTCOMES = new Set(['applied', 'cancelled', 'rejected']);
const ALLOWED_SYNC_ACTION_OUTCOMES = new Set(['applied', 'staged', 'conflict', 'blocked', 'paused', 'resumed', 'rejected']);
const ALLOWED_DEVICE_ACTION_OUTCOMES = new Set(['previewed', 'applied', 'cancelled', 'blocked', 'rejected']);
const ALLOWED_MODES = new Set(['real', 'demo']);
const ALLOWED_SOURCES = new Set(['package', 'local']);
const ALLOWED_RESOURCE_KINDS = new Set(['mcp', 'skill']);
const ALLOWED_AGENTS = new Set(['claude', 'codex', 'pi', 'agy']);
const ALLOWED_RESOURCE_OPS = new Set(['distribute', 'restore']);
const ALLOWED_BACKENDS = new Set(['local', 'orca']);
const ALLOWED_GRAPH_STATUSES = new Set([
  'not-installed', 'command-unavailable', 'unverified', 'missing', 'stale',
  'unqueryable', 'queryable', 'unsafe-index', 'failed',
]);
const ALLOWED_RESOURCE_RESULTS = new Set(['registered', 'applied', 'verified']);
const ALLOWED_FOCUS_STATES = new Set(['focused-isolated', 'manual-entry-required']);
const ALLOWED_SERENA_OPS = new Set([
  'register', 'start', 'stop', 'restart', 'unregister', 'reconcile-hosts', 'exempt-add', 'exempt-remove',
]);
const ALLOWED_SERENA_DECISIONS = new Set(['approve', 'cancel']);
const ALLOWED_SERENA_OUTCOMES = new Set(['drill-validated', 'cancelled', 'rejected']);
const ALLOWED_TAKEOVER_OPS = new Set(['plan-takeover', 'apply-takeover', 'rollback-takeover', 'resume-desired']);
const ALLOWED_TAKEOVER_OUTCOMES = new Set(['drill-validated', 'paused-for-rollback', 'cancelled', 'rejected']);
const TAKEOVER_APPLY_STEPS = Object.freeze([
  'verify-previous-stop-write',
  'snapshot-prestate',
  'handover-cli',
  'handover-login-resume',
  'enable-baton-owner',
]);
const TAKEOVER_ROLLBACK_STEPS = Object.freeze([
  'revoke-baton-owner',
  'restore-previous-login-resume',
  'restore-previous-cli',
  'verify-single-owner-restored',
]);
const TAKEOVER_RESUME_STEPS = Object.freeze([
  'verify-unique-login-resume',
  'reconcile-owner-desired-states',
  'classify-resume-candidates',
]);
const TAKEOVER_APPLY_CHECKS_BASE = Object.freeze([
  'previous-stop-write-verified',
  'single-owner-exclusive',
  'reverse-rollback-ready',
  'isolated-drill-only',
]);
const TAKEOVER_APPLY_CHECKS_WITH_RESUME = Object.freeze([
  ...TAKEOVER_APPLY_CHECKS_BASE,
  'unique-login-resume-item',
]);
const TAKEOVER_ROLLBACK_CHECKS = Object.freeze([
  'revoke-new-owner-first',
  'preserve-post-handoff-changes',
  'isolated-drill-only',
]);

/**
 * @param {readonly unknown[]} actual
 * @param {readonly string[]} expected
 * @returns {boolean}
 */
function sameOrderedStrings(actual, expected) {
  return Array.isArray(actual)
    && actual.length === expected.length
    && actual.every((item, idx) => item === expected[idx]);
}

/**
 * @param {readonly string[]} actual
 * @param {readonly string[]} expected
 * @returns {boolean}
 */
function sameIdSet(actual, expected) {
  if (actual.length !== expected.length) return false;
  const set = new Set(actual);
  return set.size === expected.length && expected.every(id => set.has(id));
}
const ALLOWED_SERENA_HOSTS = new Set(['claude', 'cursor', 'codex', 'kiro', 'pi', 'agy']);
const ALLOWED_SERENA_HOST_MANAGES = new Set(['project-file', 'external-hook']);
const ALLOWED_SERENA_HOST_ACTIONS = new Set(['set-http', 'remove-serena', 'no-change', 'external-hook-managed', 'blocked']);

export const ERROR_MESSAGES = Object.freeze({
  'bridge-rejected': '请求不符合安全白名单要求，已被本地桥接拦截。',
  'service-unavailable': '暂时无法连接本机任务服务，当前仅可离线预览。',
  'service-rejected': '本机任务服务拒绝了此次请求。',
  'action-unavailable': '该功能在当前版本尚未接入',
  'workflow-not-connected': 'Super-X 流程入口尚未接入（任务 4 与任务 17 暂缓），不可执行。',
  'project-mismatch': '请求引用的项目绑定与当前受控工作区不一致，已阻止操作。',
  'dependency-missing': '存在未满足的必要前置条件或缺失模型，已阻止操作。',
  'permission-denied': '未获得所需授权或本人确认，操作已取消。',
  'source-unavailable': '受控数据源或原版 Magpie 暂未连接，请检查后重试。',
  'session-not-found': '找不到对应的原会话，无法自动跳转（不猜测最近窗口）。',
  'stale-preview': '预览已过期或状态已变化，请重新预览并确认后再试。',
  'invalid-config': '配置或团队模板不符合安全约束，未执行写入。',
  'duplicate-request': '相同操作正在处理中，已拦截重复提交。',
  'request-conflict': '请求号与已有操作冲突，请重试。',
  'invalid-response': '收到错配或过期的服务响应，已安全忽略。',
  'over-limit': '项目文件数超过 30000 上限，已安全拒绝。',
  'not-stopped': '目标 Serena 服务尚未停用或状态未知，禁止注销。',
  'concurrent-write': '同一规范项目根存在并发写操作，已按互斥锁拒绝。',
  'real-management-disabled': '缺少获准独立管理核心与运行时发布物，真实管理未启用。',
  cancelled: '已取消确认，未发生任何变更。',
  'invalid-root': '目标项目根不符合规范或包含软链，已安全拒绝。',
  'secret-input-forbidden': '禁止在前端请求、URL 或状态中传递密码、口令或凭据，请改用本机密钥句柄。',
  'decryption-required': '尚未通过本机密钥句柄完成解密认证，禁止应用任何同步内容。',
  'preview-required': '请先完成范围、绑定或交接预览，再进行显式确认。',
  'transfer-in-progress': '当前处于发布权转移中，请先核实旧设备撤销结果。',
  'remote-proof-required': '缺少远端独占证明，不可启用发布权限。',
  'recheck-required': '同步完成后请重新执行环境检查，同步成功不代表 Agent 已配置。',
  'icon-invalid-format': '仅支持 PNG、JPEG、WebP、GIF、TIFF、ICNS、BMP 格式图片，已保留当前图标。',
  'icon-too-large': '图片文件超过 10 MB 上限，请选择更小的图片（已保留当前图标）。',
  'icon-invalid-dimensions': '图片分辨率需在 32×32 至 8192×8192 像素之间，已保留当前图标。',
  'icon-decode-failed': '图片无法解码或文件不可用，已保留当前图标。',
  'icon-apply-failed': '无法保存或应用所选图标，已保留当前图标。',
});

export const STATUS_META = Object.freeze({
  connecting: Object.freeze({ label: '正在连接', icon: 'ring', tone: 'neutral' }),
  connected: Object.freeze({ label: '已连接服务', icon: 'check', tone: 'ok' }),
  unavailable: Object.freeze({ label: '服务未连接', icon: 'slash', tone: 'danger' }),
  'waiting-user': Object.freeze({ label: '等我确认', icon: 'diamond', tone: 'warn' }),
  'waiting-upstream': Object.freeze({ label: '等待上游', icon: 'clock', tone: 'info' }),
  running: Object.freeze({ label: '运行中', icon: 'play', tone: 'info' }),
  starting: Object.freeze({ label: '启动中', icon: 'play', tone: 'info' }),
  delivered: Object.freeze({ label: '已送达', icon: 'play', tone: 'info' }),
  'pending-confirmation': Object.freeze({ label: '待确认', icon: 'diamond', tone: 'warn' }),
  succeeded: Object.freeze({ label: '已完成', icon: 'check', tone: 'ok' }),
  failed: Object.freeze({ label: '失败', icon: 'cross', tone: 'danger' }),
  cancelled: Object.freeze({ label: '已取消', icon: 'slash', tone: 'neutral' }),
  unknown: Object.freeze({ label: '状态未知', icon: 'question', tone: 'warn' }),
  present: Object.freeze({ label: '仅检测到存在', icon: 'dot', tone: 'neutral' }),
  disabled: Object.freeze({ label: '已禁用', icon: 'slash', tone: 'neutral' }),
  'not-integrated': Object.freeze({ label: '未接入', icon: 'lock', tone: 'warn' }),
  available: Object.freeze({ label: '可用', icon: 'check', tone: 'ok' }),
  missing: Object.freeze({ label: '缺失', icon: 'cross', tone: 'danger' }),
  unverified: Object.freeze({ label: '未核验', icon: 'question', tone: 'warn' }),
  unsupported: Object.freeze({ label: '不支持', icon: 'slash', tone: 'danger' }),
  disconnected: Object.freeze({ label: '未连接', icon: 'slash', tone: 'danger' }),
  queryable: Object.freeze({ label: '可查询', icon: 'check', tone: 'ok' }),
  stale: Object.freeze({ label: '已陈旧', icon: 'clock', tone: 'warn' }),
  'not-installed': Object.freeze({ label: '未安装', icon: 'cross', tone: 'danger' }),
  'command-unavailable': Object.freeze({ label: '命令不可用', icon: 'slash', tone: 'danger' }),
  unqueryable: Object.freeze({ label: '不可查询', icon: 'cross', tone: 'danger' }),
  'unsafe-index': Object.freeze({ label: '索引受限', icon: 'lock', tone: 'danger' }),
  registered: Object.freeze({ label: '已登记', icon: 'dot', tone: 'info' }),
  applied: Object.freeze({ label: '已挂载', icon: 'ring', tone: 'info' }),
  verified: Object.freeze({ label: '已核验', icon: 'check', tone: 'ok' }),
  new: Object.freeze({ label: '新增', icon: 'play', tone: 'info' }),
  existing: Object.freeze({ label: '已存在', icon: 'check', tone: 'neutral' }),
  unchanged: Object.freeze({ label: '无变化', icon: 'check', tone: 'neutral' }),
  conflict: Object.freeze({ label: '有冲突', icon: 'cross', tone: 'danger' }),
  nonportable: Object.freeze({ label: '仅本机不可迁移', icon: 'lock', tone: 'warn' }),
});

/** @returns {string} */
export function requestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * UTF-8 安全编码 JSON 为 base64，兼容 ASCII 与中文字符。
 * @param {unknown} value
 * @returns {string}
 */
export function encodeBase64Json(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * UTF-8 安全解码 base64 为 JSON 对象。
 * @param {string} payload
 * @returns {any}
 */
export function decodeBase64Json(payload) {
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return JSON.parse(new TextDecoder('utf-8').decode(bytes));
}

/**
 * @param {string} payload
 * @returns {Promise<string>}
 */
export async function callWailsBridge(payload) {
  const { Call } = await import(WAILS_RUNTIME);
  return Call.ByName(BRIDGE_METHOD, payload);
}

/**
 * @param {string} code
 * @returns {string}
 */
/**
 * @param {object} obj
 * @param {string} key
 * @returns {boolean}
 */
export function hasOwnKey(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * 递归阻断任何密码/口令/凭据键名或含 URL 凭据的输入载荷。
 * @param {unknown} node
 * @param {number} depth
 * @returns {boolean}
 */
function containsForbiddenSecretInput(node, depth) {
  if (depth > 12 || node === null || node === undefined) return false;
  if (typeof node === 'string') {
    return URL_CREDENTIAL_PATTERN.test(node);
  }
  if (Array.isArray(node)) {
    return node.some(item => containsForbiddenSecretInput(item, depth + 1));
  }
  if (typeof node === 'object') {
    for (const key of Object.keys(/** @type {Record<string, unknown>} */ (node))) {
      if (FORBIDDEN_SECRET_KEY_PATTERN.test(key)) return true;
      if (containsForbiddenSecretInput(/** @type {Record<string, unknown>} */ (node)[key], depth + 1)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 递归阻断回包中任何密码/口令/凭据键名或本机用户绝对路径泄露。
 * @param {unknown} node
 * @param {number} depth
 * @returns {boolean}
 */
function containsForbiddenSecretOrPath(node, depth) {
  if (depth > 12 || node === null || node === undefined) return false;
  if (typeof node === 'string') {
    return node.includes('/Users/') || URL_CREDENTIAL_PATTERN.test(node);
  }
  if (Array.isArray(node)) {
    return node.some(item => containsForbiddenSecretOrPath(item, depth + 1));
  }
  if (typeof node === 'object') {
    for (const key of Object.keys(/** @type {Record<string, unknown>} */ (node))) {
      if (FORBIDDEN_SECRET_KEY_PATTERN.test(key)) return true;
      if (containsForbiddenSecretOrPath(/** @type {Record<string, unknown>} */ (node)[key], depth + 1)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * @param {string} code
 * @returns {string}
 */
export function messageForCode(code) {
  return hasOwnKey(ERROR_MESSAGES, code)
    ? ERROR_MESSAGES[/** @type {keyof typeof ERROR_MESSAGES} */ (code)]
    : ERROR_MESSAGES['service-unavailable'];
}

/**
 * @param {Record<string, unknown>} obj
 * @param {readonly string[]} required
 * @param {readonly string[]} [optional]
 */
/**
 * @param {Record<string, unknown>} obj
 * @param {readonly string[]} required
 * @param {...any} rest
 */
function hasOnlyKeys(obj, required, ...rest) {
  /** @type {readonly string[]} */
  const optional = rest[0] ?? [];
  const allowed = new Set([...required, ...optional]);
  for (const key of required) {
    if (!hasOwnKey(obj, key)) return false;
  }
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function validId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function validHex64(value) {
  return typeof value === 'string' && HEX64_PATTERN.test(value);
}

/**
 * 校验并规范化动作参数，杜绝多余字段、路径、正文与未批准动作。
 * @param {string} action
 * @param {unknown} ref
 * @returns {{ ok: true, params: Record<string, unknown>, projectId?: string, rootBindingId?: string } | { ok: false, code: keyof typeof ERROR_MESSAGES }}
 */
export function validateActionRef(action, ref) {
  if (typeof action !== 'string') return { ok: false, code: 'bridge-rejected' };
  if (FLOW_DISABLED_PREFIX.test(action)) return { ok: false, code: 'workflow-not-connected' };
  if (!ALLOWED_ACTION_SET.has(action)) return { ok: false, code: 'bridge-rejected' };
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return { ok: false, code: 'bridge-rejected' };
  const input = /** @type {Record<string, unknown>} */ (ref);

  if (action === 'health') {
    return Object.keys(input).length === 0 ? { ok: true, params: {} } : { ok: false, code: 'bridge-rejected' };
  }

  if (containsForbiddenSecretInput(input, 0)) {
    return { ok: false, code: 'secret-input-forbidden' };
  }

  if (APP_ICON_ACTION_SET.has(action)) {
    if (action === 'app.icon.select') {
      if (!hasOnlyKeys(input, ['iconId']) || typeof input.iconId !== 'string') {
        return { ok: false, code: 'bridge-rejected' };
      }
      if (input.iconId !== 'custom' && !BUILTIN_APP_ICON_ID_SET.has(input.iconId)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      return { ok: true, params: { iconId: input.iconId } };
    }
    return Object.keys(input).length === 0 ? { ok: true, params: {} } : { ok: false, code: 'bridge-rejected' };
  }

  if (WORKSPACE_ACTION_SET.has(action)) {
    if (action === 'workspace.add') {
      if (!hasOnlyKeys(input, ['mode']) || input.mode !== 'real') {
        return { ok: false, code: 'bridge-rejected' };
      }
      return { ok: true, params: { mode: 'real' } };
    }
    if (action === 'workspace.remove') {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId']) || !validId(input.projectId) || !validId(input.rootBindingId)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      return { ok: true, params: { projectId: input.projectId, rootBindingId: input.rootBindingId } };
    }
    if (action === 'workspace.orca.preview') {
      return Object.keys(input).length === 0 ? { ok: true, params: {} } : { ok: false, code: 'bridge-rejected' };
    }
    if (action === 'workspace.orca.import') {
      if (!hasOnlyKeys(input, ['previewId', 'candidateIds'], ['removeCandidateIds'])
        || !validId(input.previewId)
        || !Array.isArray(input.candidateIds)
        || input.candidateIds.length > 500
        || !input.candidateIds.every(item => validId(item))) {
        return { ok: false, code: 'bridge-rejected' };
      }
      if (input.removeCandidateIds !== undefined) {
        if (!Array.isArray(input.removeCandidateIds)
          || input.removeCandidateIds.length > 500
          || !input.removeCandidateIds.every(item => validId(item))) {
          return { ok: false, code: 'bridge-rejected' };
        }
      }
      const params = Object.assign(
        { previewId: input.previewId, candidateIds: [...input.candidateIds] },
        input.removeCandidateIds !== undefined ? { removeCandidateIds: [...input.removeCandidateIds] } : {},
      );
      return { ok: true, params };
    }
  }

  const projectId = input.projectId;
  const rootBindingId = input.rootBindingId;
  if (!validId(projectId) || !validId(rootBindingId)) return { ok: false, code: 'bridge-rejected' };

  switch (action) {
    case 'workbench.state': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'mode']) || typeof input.mode !== 'string' || !ALLOWED_MODES.has(input.mode)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      return { ok: true, projectId, rootBindingId, params: { projectId, rootBindingId, mode: input.mode } };
    }
    case 'project.check': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId'])) return { ok: false, code: 'bridge-rejected' };
      return { ok: true, projectId, rootBindingId, params: { projectId, rootBindingId } };
    }
    case 'project.prepare-graph': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'previewFingerprint']) || !validHex64(input.previewFingerprint)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      return { ok: true, projectId, rootBindingId, params: { projectId, rootBindingId, previewFingerprint: input.previewFingerprint } };
    }
    case 'team.preview': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'sourceKind'], ['templateId'])
        || typeof input.sourceKind !== 'string' || !ALLOWED_SOURCES.has(input.sourceKind)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      const templateId = input.templateId;
      if (templateId !== undefined && !validId(templateId)) return { ok: false, code: 'bridge-rejected' };
      const params = Object.assign(
        { projectId, rootBindingId, sourceKind: input.sourceKind },
        templateId !== undefined ? { templateId } : {},
      );
      return { ok: true, projectId, rootBindingId, params };
    }
    case 'team.apply': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'sourceKind', 'previewFingerprint'], ['templateId'])
        || typeof input.sourceKind !== 'string' || !ALLOWED_SOURCES.has(input.sourceKind)
        || !validHex64(input.previewFingerprint)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      const templateId = input.templateId;
      if (templateId !== undefined && !validId(templateId)) return { ok: false, code: 'bridge-rejected' };
      const params = Object.assign(
        {
          projectId,
          rootBindingId,
          sourceKind: input.sourceKind,
          previewFingerprint: input.previewFingerprint,
        },
        templateId !== undefined ? { templateId } : {},
      );
      return { ok: true, projectId, rootBindingId, params };
    }
    case 'resource.apply': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'resourceKind', 'resourceId', 'agent', 'operation', 'revision'])
        || typeof input.resourceKind !== 'string' || !ALLOWED_RESOURCE_KINDS.has(input.resourceKind)
        || !validId(input.resourceId) || SERENA_NAME_PATTERN.test(input.resourceId)
        || typeof input.agent !== 'string' || !ALLOWED_AGENTS.has(input.agent)
        || typeof input.operation !== 'string' || !ALLOWED_RESOURCE_OPS.has(input.operation)
        || !Number.isSafeInteger(input.revision) || /** @type {number} */ (input.revision) < 0) {
        return { ok: false, code: 'bridge-rejected' };
      }
      return {
        ok: true,
        projectId,
        rootBindingId,
        params: {
          projectId,
          rootBindingId,
          resourceKind: input.resourceKind,
          resourceId: input.resourceId,
          agent: input.agent,
          operation: input.operation,
          revision: input.revision,
        },
      };
    }
    case 'review.start': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'templateId', 'backend'])
        || !validId(input.templateId)
        || typeof input.backend !== 'string' || !ALLOWED_BACKENDS.has(input.backend)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      return { ok: true, projectId, rootBindingId, params: { projectId, rootBindingId, templateId: input.templateId, backend: input.backend } };
    }
    case 'board.focus': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'runId', 'taskId', 'attemptId', 'ownerEpoch', 'jumpRef'])
        || !validId(input.runId) || !validId(input.taskId) || !validId(input.attemptId)
        || !Number.isSafeInteger(input.ownerEpoch) || /** @type {number} */ (input.ownerEpoch) <= 0
        || !validId(input.jumpRef)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      return {
        ok: true,
        projectId,
        rootBindingId,
        params: {
          projectId,
          rootBindingId,
          runId: input.runId,
          taskId: input.taskId,
          attemptId: input.attemptId,
          ownerEpoch: input.ownerEpoch,
          jumpRef: input.jumpRef,
        },
      };
    }
    case 'serena.preview': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'operation'])
        || typeof input.operation !== 'string' || !ALLOWED_SERENA_OPS.has(input.operation)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      return { ok: true, projectId, rootBindingId, params: { projectId, rootBindingId, operation: input.operation } };
    }
    case 'serena.confirm': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'previewId', 'operation', 'previewFingerprint', 'decision', 'acknowledgedChecks'])
        || !validId(input.previewId)
        || typeof input.operation !== 'string' || !ALLOWED_SERENA_OPS.has(input.operation)
        || !validHex64(input.previewFingerprint)
        || typeof input.decision !== 'string' || !ALLOWED_SERENA_DECISIONS.has(input.decision)
        || !Array.isArray(input.acknowledgedChecks) || input.acknowledgedChecks.length > 16
        || !input.acknowledgedChecks.every(item => validId(item))) {
        return { ok: false, code: 'bridge-rejected' };
      }
      return {
        ok: true,
        projectId,
        rootBindingId,
        params: {
          projectId,
          rootBindingId,
          previewId: input.previewId,
          operation: input.operation,
          previewFingerprint: input.previewFingerprint,
          decision: input.decision,
          acknowledgedChecks: [...input.acknowledgedChecks],
        },
      };
    }
    case 'serena.takeover.preview': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'operation'])
        || typeof input.operation !== 'string' || !ALLOWED_TAKEOVER_OPS.has(input.operation)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      return { ok: true, projectId, rootBindingId, params: { projectId, rootBindingId, operation: input.operation } };
    }
    case 'serena.takeover.confirm': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'previewId', 'operation', 'previewFingerprint', 'decision', 'acknowledgedChecks'])
        || !validId(input.previewId)
        || typeof input.operation !== 'string' || !ALLOWED_TAKEOVER_OPS.has(input.operation)
        || !validHex64(input.previewFingerprint)
        || typeof input.decision !== 'string' || !ALLOWED_SERENA_DECISIONS.has(input.decision)
        || !Array.isArray(input.acknowledgedChecks) || input.acknowledgedChecks.length > 16
        || !input.acknowledgedChecks.every(item => validId(item))) {
        return { ok: false, code: 'bridge-rejected' };
      }
      return {
        ok: true,
        projectId,
        rootBindingId,
        params: {
          projectId,
          rootBindingId,
          previewId: input.previewId,
          operation: input.operation,
          previewFingerprint: input.previewFingerprint,
          decision: input.decision,
          acknowledgedChecks: [...input.acknowledgedChecks],
        },
      };
    }
    case 'sync.state': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId'])) {
        return { ok: false, code: 'bridge-rejected' };
      }
      return { ok: true, projectId, rootBindingId, params: { projectId, rootBindingId } };
    }
    case 'knowledge.preview': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'sourceKey', 'operation'])
        || typeof input.sourceKey !== 'string' || !SOURCE_KEY_PATTERN.test(input.sourceKey)
        || typeof input.operation !== 'string' || !ALLOWED_KNOWLEDGE_OPS.has(input.operation)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      return {
        ok: true,
        projectId,
        rootBindingId,
        params: {
          projectId,
          rootBindingId,
          sourceKey: input.sourceKey,
          operation: input.operation,
        },
      };
    }
    case 'knowledge.confirm': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'sourceKey', 'operation', 'previewFingerprint', 'decision'], ['selectedCandidateId'])
        || typeof input.sourceKey !== 'string' || !SOURCE_KEY_PATTERN.test(input.sourceKey)
        || typeof input.operation !== 'string' || !ALLOWED_KNOWLEDGE_OPS.has(input.operation)
        || !validHex64(input.previewFingerprint)
        || typeof input.decision !== 'string' || !ALLOWED_SERENA_DECISIONS.has(input.decision)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      if (input.selectedCandidateId !== undefined && !validId(input.selectedCandidateId)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      const params = Object.assign(
        {
          projectId,
          rootBindingId,
          sourceKey: input.sourceKey,
          operation: input.operation,
          previewFingerprint: input.previewFingerprint,
          decision: input.decision,
        },
        input.selectedCandidateId !== undefined ? { selectedCandidateId: input.selectedCandidateId } : {},
      );
      return { ok: true, projectId, rootBindingId, params };
    }
    case 'sync.connect': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'operation'], ['repoKey', 'keyHandleId'])
        || typeof input.operation !== 'string' || !ALLOWED_SYNC_CONNECT_OPS.has(input.operation)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      if (input.repoKey !== undefined && (typeof input.repoKey !== 'string' || !SAFE_REPO_KEY_PATTERN.test(input.repoKey))) {
        return { ok: false, code: 'bridge-rejected' };
      }
      if (input.keyHandleId !== undefined && !validId(input.keyHandleId)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      const params = Object.assign(
        { projectId, rootBindingId, operation: input.operation },
        input.repoKey !== undefined ? { repoKey: input.repoKey } : {},
        input.keyHandleId !== undefined ? { keyHandleId: input.keyHandleId } : {},
      );
      return { ok: true, projectId, rootBindingId, params };
    }
    case 'sync.action': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'operation'], ['sourceKey', 'conflictKey', 'resolution'])
        || typeof input.operation !== 'string' || !ALLOWED_SYNC_RUNTIME_OPS.has(input.operation)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      if (input.sourceKey !== undefined && (typeof input.sourceKey !== 'string' || !SOURCE_KEY_PATTERN.test(input.sourceKey))) {
        return { ok: false, code: 'bridge-rejected' };
      }
      if (input.conflictKey !== undefined && (
        typeof input.conflictKey !== 'string'
        || !CONFLICT_KEY_PATTERN.test(input.conflictKey)
        || input.conflictKey.includes('..')
        || input.conflictKey.includes('\\')
      )) {
        return { ok: false, code: 'bridge-rejected' };
      }
      if (input.resolution !== undefined && (typeof input.resolution !== 'string' || !ALLOWED_SYNC_RESOLUTIONS.has(input.resolution))) {
        return { ok: false, code: 'bridge-rejected' };
      }
      const params = Object.assign(
        { projectId, rootBindingId, operation: input.operation },
        input.sourceKey !== undefined ? { sourceKey: input.sourceKey } : {},
        input.conflictKey !== undefined ? { conflictKey: input.conflictKey } : {},
        input.resolution !== undefined ? { resolution: input.resolution } : {},
      );
      return { ok: true, projectId, rootBindingId, params };
    }
    case 'devices.action': {
      if (!hasOnlyKeys(input, ['projectId', 'rootBindingId', 'operation'], ['targetDeviceId', 'previewFingerprint', 'decision'])
        || typeof input.operation !== 'string' || !ALLOWED_DEVICE_OPS.has(input.operation)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      if (input.targetDeviceId !== undefined && !validId(input.targetDeviceId)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      if (input.previewFingerprint !== undefined && !validHex64(input.previewFingerprint)) {
        return { ok: false, code: 'bridge-rejected' };
      }
      if (input.decision !== undefined && (typeof input.decision !== 'string' || !ALLOWED_SERENA_DECISIONS.has(input.decision))) {
        return { ok: false, code: 'bridge-rejected' };
      }
      const params = Object.assign(
        { projectId, rootBindingId, operation: input.operation },
        input.targetDeviceId !== undefined ? { targetDeviceId: input.targetDeviceId } : {},
        input.previewFingerprint !== undefined ? { previewFingerprint: input.previewFingerprint } : {},
        input.decision !== undefined ? { decision: input.decision } : {},
      );
      return { ok: true, projectId, rootBindingId, params };
    }
    default:
      return { ok: false, code: 'bridge-rejected' };
  }
}

function isValidAppIconPreviewPath(value) {
  if (typeof value !== 'string') return false;
  if (value.startsWith('/icons/') && value.endsWith('.png')) {
    return BUILTIN_APP_ICON_ID_SET.has(value.slice('/icons/'.length, -'.png'.length));
  }
  if (value.startsWith('/app-icon/custom.png?v=')) {
    return APP_ICON_REVISION_PATTERN.test(value.slice('/app-icon/custom.png?v='.length));
  }
  return false;
}

/**
 * @param {any} st
 * @returns {boolean}
 */
function verifyAppIconStateData(st) {
  if (!st || typeof st !== 'object' || Array.isArray(st) || containsForbiddenSecretOrPath(st, 0)) return false;
  if (!hasOnlyKeys(
    st,
    ['mode', 'iconId', 'defaultIconId', 'isDefault', 'hasCustom', 'revision', 'previewPath', 'platform', 'supportsRuntimeDockIcon', 'bundleIconReadOnly', 'finderIcon', 'platformNotice'],
    ['customRevision', 'customPreviewPath'],
  )) {
    return false;
  }
  if (st.defaultIconId !== 'pixel-01' || typeof st.isDefault !== 'boolean' || typeof st.hasCustom !== 'boolean'
    || typeof st.supportsRuntimeDockIcon !== 'boolean' || typeof st.bundleIconReadOnly !== 'boolean'
    || !ALLOWED_APP_ICON_FINDER_STATUSES.has(st.finderIcon)
    || typeof st.revision !== 'string' || !APP_ICON_REVISION_PATTERN.test(st.revision)
    || !isValidAppIconPreviewPath(st.previewPath)
    || !ALLOWED_APP_ICON_PLATFORMS.has(st.platform)
    || typeof st.platformNotice !== 'string' || st.platformNotice.length === 0 || st.platformNotice.length > 160) {
    return false;
  }
  if (st.mode === 'builtin') {
    if (!BUILTIN_APP_ICON_ID_SET.has(st.iconId) || st.isDefault !== (st.iconId === 'pixel-01') || st.previewPath !== `/icons/${st.iconId}.png`) {
      return false;
    }
  } else if (st.mode === 'custom') {
    if (st.iconId !== 'custom' || st.isDefault !== false || !st.hasCustom || !st.previewPath.startsWith('/app-icon/custom.png?v=')) {
      return false;
    }
  } else {
    return false;
  }
  if (st.hasCustom) {
    if (typeof st.customRevision !== 'string' || !APP_ICON_REVISION_PATTERN.test(st.customRevision)) return false;
    if (typeof st.customPreviewPath !== 'string' || !st.customPreviewPath.startsWith('/app-icon/custom.png?v=') || !isValidAppIconPreviewPath(st.customPreviewPath)) return false;
  } else if (st.customRevision !== undefined || st.customPreviewPath !== undefined) {
    return false;
  }
  return true;
}

/**
 * @param {any} text
 * @returns {boolean}
 */
function isSafeUiText(text) {
  return typeof text === 'string' && text.length > 0 && text.length <= 160 && !/[\r\n\0]/.test(text) && !text.includes('/Users/');
}

/**
 * @param {any} item
 * @returns {boolean}
 */
function isValidWorkspaceSummary(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  if (!hasOnlyKeys(item, ['projectId', 'rootBindingId', 'label'], ['location', 'source', 'repoName', 'branch', 'repoKey'])) {
    return false;
  }
  if (!validId(item.projectId) || !validId(item.rootBindingId) || !isSafeUiText(item.label)) {
    return false;
  }
  if (item.location !== undefined && !isSafeUiText(item.location)) return false;
  if (item.source !== undefined && !ALLOWED_WORKSPACE_SOURCES.has(item.source)) return false;
  if (item.repoKey !== undefined && !validId(item.repoKey)) return false;
  if (item.repoName !== undefined && !isSafeUiText(item.repoName)) return false;
  if (item.branch !== undefined && !isSafeUiText(item.branch)) return false;
  return true;
}

/**
 * @param {any} proj
 * @returns {boolean}
 */
function isValidProjectRef(proj) {
  return Boolean(
    proj && typeof proj === 'object' && !Array.isArray(proj)
    && hasOnlyKeys(proj, ['projectId', 'rootBindingId'])
    && validId(proj.projectId) && validId(proj.rootBindingId),
  );
}

/**
 * @param {any} proj
 * @returns {boolean}
 */
function isUnselectedProject(proj) {
  return Boolean(proj && proj.projectId === UNSELECTED_PROJECT_ID && proj.rootBindingId === UNSELECTED_ROOT_BINDING_ID);
}

/**
 * @param {readonly any[]} list
 * @param {{ projectId: string, rootBindingId: string }} proj
 * @returns {boolean}
 */
function projectListContains(list, proj) {
  return list.some(item => item.projectId === proj.projectId && item.rootBindingId === proj.rootBindingId);
}

/**
 * 按动作校验返回投影结构、必需字段与引用一致性，拒绝缺 data、缺 project、引用错配或伪流程成功。
 * @param {string} action
 * @param {Record<string, any>} params
 * @param {any} data
 * @returns {boolean}
 */
function verifyActionReplyData(action, params, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (APP_ICON_ACTION_SET.has(action)) {
    if (action === 'app.icon.state') {
      return verifyAppIconStateData(data);
    }
    return !containsForbiddenSecretOrPath(data, 0)
      && hasOnlyKeys(data, ['outcome', 'notice', 'state'])
      && ALLOWED_APP_ICON_OUTCOMES.has(data.outcome)
      && typeof data.notice === 'string' && data.notice.length > 0 && data.notice.length <= 160
      && verifyAppIconStateData(data.state);
  }
  if (WORKSPACE_ACTION_SET.has(action)) {
    if (containsForbiddenSecretOrPath(data, 0)) return false;
    if (action === 'workspace.add') {
      if (!hasOnlyKeys(data, ['outcome', 'notice'], ['workspace', 'project', 'projects'])
        || !ALLOWED_WORKSPACE_ADD_OUTCOMES.has(data.outcome)
        || !isSafeUiText(data.notice)) {
        return false;
      }
      if (data.outcome === 'cancelled') {
        return data.workspace === undefined && data.project === undefined && data.projects === undefined;
      }
      return isValidWorkspaceSummary(data.workspace)
        && isValidProjectRef(data.project)
        && Array.isArray(data.projects)
        && data.projects.every(isValidWorkspaceSummary)
        && (isUnselectedProject(data.project) || projectListContains(data.projects, data.project));
    }
    if (action === 'workspace.remove') {
      return hasOnlyKeys(data, ['outcome', 'project', 'projects', 'notice'])
        && ALLOWED_WORKSPACE_REMOVE_OUTCOMES.has(data.outcome)
        && isSafeUiText(data.notice)
        && isValidProjectRef(data.project)
        && Array.isArray(data.projects)
        && data.projects.every(isValidWorkspaceSummary)
        && (isUnselectedProject(data.project) || projectListContains(data.projects, data.project));
    }
    if (action === 'workspace.orca.preview') {
      if (!hasOnlyKeys(data, ['orcaState', 'truncated', 'candidates', 'notice'], ['previewId'])
        || !ALLOWED_ORCA_STATES.has(data.orcaState)
        || typeof data.truncated !== 'boolean'
        || !Array.isArray(data.candidates)
        || !isSafeUiText(data.notice)) {
        return false;
      }
      const validCandidates = data.candidates.every((/** @type {any} */ c) => (
        c && typeof c === 'object' && !Array.isArray(c)
        && hasOnlyKeys(c, ['candidateId', 'label', 'location', 'status'], ['repoName', 'branch'])
        && validId(c.candidateId)
        && isSafeUiText(c.label)
        && isSafeUiText(c.location)
        && ALLOWED_ORCA_CANDIDATE_STATUSES.has(c.status)
        && (c.repoName === undefined || isSafeUiText(c.repoName))
        && (c.branch === undefined || isSafeUiText(c.branch))
      ));
      if (!validCandidates) return false;
      if (data.orcaState === 'ready') {
        return validId(data.previewId);
      }
      return data.previewId === undefined && data.candidates.length === 0;
    }
    if (action === 'workspace.orca.import') {
      return hasOnlyKeys(data, ['outcome', 'addedCount', 'removedCount', 'project', 'projects', 'notice'])
        && ALLOWED_ORCA_IMPORT_OUTCOMES.has(data.outcome)
        && Number.isSafeInteger(data.addedCount) && data.addedCount >= 0
        && Number.isSafeInteger(data.removedCount) && data.removedCount >= 0
        && isSafeUiText(data.notice)
        && isValidProjectRef(data.project)
        && Array.isArray(data.projects)
        && data.projects.every(isValidWorkspaceSummary)
        && (isUnselectedProject(data.project) || projectListContains(data.projects, data.project));
    }
    return false;
  }

  const proj = data.project;
  if (!isValidProjectRef(proj)) return false;
  if (action !== 'workbench.state' && (proj.projectId !== params.projectId || proj.rootBindingId !== params.rootBindingId)) {
    return false;
  }

  const checkBoard = (/** @type {any} */ rows, /** @type {string} */ expectedProjectId = params.projectId) => (
    Array.isArray(rows) && rows.every((/** @type {any} */ row) => (
      row && typeof row === 'object' && !Array.isArray(row)
      && hasOnlyKeys(row, ['ref', 'source', 'roleId', 'phase', 'ownerEpoch', 'state', 'observedAt'], ['instance', 'jumpRef', 'reasonCode'])
      && row.ref && typeof row.ref === 'object' && hasOnlyKeys(row.ref, ['projectId', 'runId', 'taskId', 'attemptId'])
      && row.ref.projectId === expectedProjectId
    ))
  );

  const checkRun = (/** @type {any} */ run, /** @type {boolean} */ strictMatch, /** @type {{ projectId: string, rootBindingId: string }} */ expectedRef = { projectId: params.projectId, rootBindingId: params.rootBindingId }) => (
    run && typeof run === 'object' && !Array.isArray(run)
    && hasOnlyKeys(run, ['runId', 'projectId', 'rootBindingId', 'teamId', 'teamVersion', 'backend', 'isolated', 'tasks'])
    && run.projectId === expectedRef.projectId
    && run.rootBindingId === expectedRef.rootBindingId
    && run.isolated === true
    && Array.isArray(run.tasks)
    && (!strictMatch || (run.teamId === params.templateId && run.backend === params.backend))
  );

  const checkReadiness = (/** @type {any} */ readiness) => (
    readiness && typeof readiness === 'object' && !Array.isArray(readiness)
    && hasOnlyKeys(readiness, ['state', 'graph', 'workflow', 'tools', 'blockers'], ['files', 'installGuides', 'graphPreviewFingerprint'])
    && readiness.workflow === 'unverified'
    && typeof readiness.graph === 'string' && ALLOWED_GRAPH_STATUSES.has(readiness.graph)
    && Array.isArray(readiness.tools) && Array.isArray(readiness.blockers)
  );

  switch (action) {
    case 'workbench.state': {
      if (containsForbiddenSecretOrPath(data, 0)) return false;
      if (!hasOnlyKeys(data,
        ['mode', 'project', 'projects', 'configured', 'workflow', 'readiness', 'templates', 'inventory', 'serena', 'board'],
        ['capabilities', 'activeTeam', 'run'])) {
        return false;
      }
      const wf = data.workflow;
      if (data.mode !== 'real' || data.mode !== params.mode || typeof data.configured !== 'boolean'
        || !wf || typeof wf !== 'object' || !hasOnlyKeys(wf, ['state', 'actionable', 'reasonCode'])
        || wf.state !== 'not-integrated' || wf.actionable !== false || wf.reasonCode !== 'workflow-not-connected') {
        return false;
      }
      if (!Array.isArray(data.projects) || !data.projects.every(isValidWorkspaceSummary)) {
        return false;
      }
      if (data.capabilities !== undefined) {
        if (!Array.isArray(data.capabilities) || !data.capabilities.every((/** @type {any} */ cap) => typeof cap === 'string' && ALLOWED_ACTION_SET.has(cap))) {
          return false;
        }
      }
      const exactProj = proj.projectId === params.projectId && proj.rootBindingId === params.rootBindingId;
      const fellBackUnselected = isUnselectedProject(proj) && !data.configured && Array.isArray(data.board) && data.board.length === 0 && data.run === undefined;
      const autoSelected = isUnselectedProject(params) && projectListContains(data.projects, proj);
      if (!exactProj && !fellBackUnselected && !autoSelected) {
        return false;
      }
      if (!checkReadiness(data.readiness) || !Array.isArray(data.templates)
        || !data.inventory || typeof data.inventory !== 'object' || !checkBoard(data.board, proj.projectId)) {
        return false;
      }
      if (isUnselectedProject(proj) && data.board.length > 0) return false;
      if (data.run !== undefined && !checkRun(data.run, false, proj)) return false;
      return true;
    }
    case 'project.check':
      return hasOnlyKeys(data, ['project', 'readiness']) && checkReadiness(data.readiness);
    case 'project.prepare-graph':
      return hasOnlyKeys(data, ['project', 'graph']) && typeof data.graph === 'string' && ALLOWED_GRAPH_STATUSES.has(data.graph);
    case 'team.preview':
      return hasOnlyKeys(data, ['project', 'previewFingerprint', 'source', 'team', 'changes', 'actualModel', 'blocked'])
        && validHex64(data.previewFingerprint)
        && data.source === params.sourceKind
        && data.actualModel === 'unconfirmed'
        && typeof data.blocked === 'boolean'
        && Array.isArray(data.changes)
        && data.team && typeof data.team === 'object'
        && (params.templateId === undefined || data.team.id === params.templateId);
    case 'team.apply':
      return hasOnlyKeys(data, ['project', 'team'])
        && data.team && typeof data.team === 'object'
        && data.team.actualModel === 'unconfirmed'
        && (params.templateId === undefined || data.team.id === params.templateId);
    case 'resource.apply':
      return hasOnlyKeys(data, ['project', 'resultState', 'inventory'])
        && typeof data.resultState === 'string' && ALLOWED_RESOURCE_RESULTS.has(data.resultState)
        && data.inventory && typeof data.inventory === 'object';
    case 'review.start':
      return hasOnlyKeys(data, ['project', 'run', 'board']) && checkRun(data.run, true) && checkBoard(data.board);
    case 'board.focus':
      return hasOnlyKeys(data, ['project', 'ref', 'ownerEpoch', 'jumpRef', 'focusState'])
        && data.ref && typeof data.ref === 'object' && hasOnlyKeys(data.ref, ['projectId', 'runId', 'taskId', 'attemptId'])
        && data.ref.projectId === params.projectId
        && data.ref.runId === params.runId
        && data.ref.taskId === params.taskId
        && data.ref.attemptId === params.attemptId
        && data.ownerEpoch === params.ownerEpoch
        && data.jumpRef === params.jumpRef
        && typeof data.focusState === 'string' && ALLOWED_FOCUS_STATES.has(data.focusState);
    case 'serena.preview': {
      if (!hasOnlyKeys(
        data,
        [
          'previewId', 'project', 'operation', 'previewFingerprint', 'confirmable', 'isolatedDrill',
          'realExecutionEnabled', 'mutations', 'maxFiles', 'languages', 'hasJava',
          'admissionState', 'desiredState', 'processState', 'loopbackTrustNotice',
          'missingSources', 'requiredChecks', 'hostBindings', 'whitelistUiOnly', 'reasonCode',
        ],
        ['fileCount', 'javaCostNotice'],
      )) return false;
      if (!validId(data.previewId)
        || data.operation !== params.operation
        || !validHex64(data.previewFingerprint)
        || typeof data.confirmable !== 'boolean'
        || data.isolatedDrill !== true
        || data.realExecutionEnabled !== false
        || data.mutations !== 0
        || data.maxFiles !== 30000
        || data.whitelistUiOnly !== true
        || typeof data.loopbackTrustNotice !== 'string' || data.loopbackTrustNotice.length === 0 || data.loopbackTrustNotice.includes('/Users/')
        || !Array.isArray(data.languages)
        || typeof data.hasJava !== 'boolean'
        || !Array.isArray(data.missingSources) || data.missingSources.length === 0
        || !Array.isArray(data.requiredChecks)
        || !Array.isArray(data.hostBindings)) {
        return false;
      }
      if (data.fileCount !== undefined && (!Number.isSafeInteger(data.fileCount) || data.fileCount < 0)) return false;
      if (!data.requiredChecks.every((/** @type {any} */ c) => (
        c && typeof c === 'object' && hasOnlyKeys(c, ['id', 'label']) && validId(c.id) && typeof c.label === 'string' && c.label.length > 0 && !c.label.includes('/Users/')
      ))) return false;
      if (!data.hostBindings.every((/** @type {any} */ h) => (
        h && typeof h === 'object' && hasOnlyKeys(h, ['host', 'management', 'action', 'preservedMcpCount'])
        && ALLOWED_SERENA_HOSTS.has(h.host)
        && ALLOWED_SERENA_HOST_MANAGES.has(h.management)
        && ALLOWED_SERENA_HOST_ACTIONS.has(h.action)
        && Number.isSafeInteger(h.preservedMcpCount) && h.preservedMcpCount >= 0
      ))) return false;
      if (data.confirmable) {
        if (data.fileCount === undefined || data.fileCount > 30000 || data.languages.length === 0) return false;
        const detectedJava = data.languages.some((/** @type {any} */ l) => typeof l === 'string' && l.toLowerCase() === 'java');
        if (data.hasJava !== detectedJava) return false;
        if (data.hasJava && (typeof data.javaCostNotice !== 'string' || data.javaCostNotice.length === 0 || data.javaCostNotice.includes('/Users/'))) return false;
        if (data.desiredState === 'stopped' && data.processState === 'running') return false;
        const op = data.operation;
        if ((op === 'register' || op === 'exempt-add') && data.admissionState !== 'unregistered') return false;
        if ((op === 'start' || op === 'stop' || op === 'restart') && (data.admissionState !== 'registered' || (data.processState !== 'running' && data.processState !== 'stopped'))) return false;
        if (op === 'reconcile-hosts' && data.admissionState !== 'registered') return false;
        if (op === 'unregister' && (data.admissionState !== 'registered' || data.desiredState !== 'stopped' || data.processState !== 'stopped')) return false;
        if (op === 'exempt-remove' && data.admissionState !== 'exempted') return false;
        const expected = ['loopback-trust', 'isolated-drill', 'host-boundary'];
        if (data.hasJava) expected.push('java-memory-cost');
        if (op === 'exempt-add' || op === 'exempt-remove') expected.push('whitelist-ui-boundary');
        if (op === 'unregister') expected.push('stopped-before-unregister');
        const actualIds = data.requiredChecks.map((/** @type {any} */ c) => c.id);
        if (actualIds.length !== expected.length || new Set(actualIds).size !== expected.length || !expected.every(id => actualIds.includes(id))) {
          return false;
        }
        const hostNames = new Set(data.hostBindings.map((/** @type {any} */ h) => h.host));
        if (data.hostBindings.length !== 6 || hostNames.size !== 6) return false;
        if (data.hostBindings.some((/** @type {any} */ h) => (
          h.action === 'blocked'
          || (h.host === 'agy' ? (h.management !== 'external-hook' || h.action !== 'external-hook-managed') : h.management !== 'project-file')
        ))) return false;
      }
      return true;
    }
    case 'serena.confirm':
      return hasOnlyKeys(data, [
        'previewId', 'project', 'operation', 'previewFingerprint', 'outcome', 'isolatedDrill',
        'realExecutionEnabled', 'realEffectApplied', 'mutations', 'desiredStatePreserved',
        'reasonCode', 'notice',
      ])
        && data.previewId === params.previewId
        && data.operation === params.operation
        && data.previewFingerprint === params.previewFingerprint
        && typeof data.outcome === 'string' && ALLOWED_SERENA_OUTCOMES.has(data.outcome)
        && data.isolatedDrill === true
        && data.realExecutionEnabled === false
        && data.realEffectApplied === false
        && data.mutations === 0
        && typeof data.desiredStatePreserved === 'boolean'
        && typeof data.notice === 'string' && data.notice.length > 0 && !data.notice.includes('/Users/')
        && (params.decision === 'cancel'
          ? (data.outcome === 'cancelled' && data.reasonCode === 'cancelled' && data.desiredStatePreserved === true)
          : (data.outcome !== 'drill-validated' || (data.desiredStatePreserved === true && data.reasonCode === 'isolated-drill-only')));
    case 'serena.takeover.preview': {
      if (!hasOnlyKeys(data, [
        'previewId', 'project', 'operation', 'previewFingerprint', 'confirmable', 'previewOnly',
        'isolatedDrill', 'realExecutionEnabled', 'mutations', 'stopWriteVerified',
        'singleOwnerVerified', 'dualResumeDetected', 'prestateSnapshotVerified',
        'reasonCode', 'blockReasons', 'steps', 'rollbackOrder', 'requiredChecks', 'missingSources',
      ])
        || !validId(data.previewId)
        || data.operation !== params.operation
        || !validHex64(data.previewFingerprint)
        || typeof data.confirmable !== 'boolean'
        || typeof data.previewOnly !== 'boolean'
        || data.isolatedDrill !== true
        || data.realExecutionEnabled !== false
        || data.mutations !== 0
        || typeof data.stopWriteVerified !== 'boolean'
        || typeof data.singleOwnerVerified !== 'boolean'
        || typeof data.dualResumeDetected !== 'boolean'
        || typeof data.prestateSnapshotVerified !== 'boolean'
        || !Array.isArray(data.blockReasons)
        || !Array.isArray(data.steps)
        || !Array.isArray(data.rollbackOrder)
        || !Array.isArray(data.missingSources) || data.missingSources.length === 0
        || !Array.isArray(data.requiredChecks)
        || !data.requiredChecks.every((/** @type {any} */ c) => c && typeof c === 'object' && hasOnlyKeys(c, ['id', 'label']) && validId(c.id) && typeof c.label === 'string' && c.label.length > 0 && !c.label.includes('/Users/'))) {
        return false;
      }
      if (!sameOrderedStrings(data.rollbackOrder, TAKEOVER_ROLLBACK_STEPS)) return false;
      const expectedSteps = data.operation === 'rollback-takeover'
        ? TAKEOVER_ROLLBACK_STEPS
        : (data.operation === 'resume-desired' ? TAKEOVER_RESUME_STEPS : TAKEOVER_APPLY_STEPS);
      if (!sameOrderedStrings(data.steps, expectedSteps)) return false;

      const ids = data.requiredChecks.map((/** @type {any} */ c) => c.id);
      const isPlanOnly = data.operation === 'plan-takeover' || data.operation === 'resume-desired';
      if (isPlanOnly) {
        return data.confirmable === false && data.previewOnly === true && ids.length === 0;
      }
      if (!data.confirmable) {
        return data.previewOnly === true && ids.length === 0;
      }
      if (data.previewOnly || !data.stopWriteVerified || !data.singleOwnerVerified
        || data.dualResumeDetected || !data.prestateSnapshotVerified || data.blockReasons.length > 0) {
        return false;
      }
      if (data.operation === 'apply-takeover') {
        return sameIdSet(ids, TAKEOVER_APPLY_CHECKS_BASE)
          || sameIdSet(ids, TAKEOVER_APPLY_CHECKS_WITH_RESUME);
      }
      if (data.operation === 'rollback-takeover') {
        return sameIdSet(ids, TAKEOVER_ROLLBACK_CHECKS);
      }
      return false;
    }
    case 'serena.takeover.confirm':
      return hasOnlyKeys(data, [
        'previewId', 'project', 'operation', 'previewFingerprint', 'outcome', 'isolatedDrill',
        'realExecutionEnabled', 'realEffectApplied', 'mutations', 'desiredStatePreserved',
        'singleOwnerInvariantHeld', 'dualResumeDetected', 'reasonCode', 'notice',
      ])
        && data.previewId === params.previewId
        && data.operation === params.operation
        && data.previewFingerprint === params.previewFingerprint
        && typeof data.outcome === 'string' && ALLOWED_TAKEOVER_OUTCOMES.has(data.outcome)
        && data.isolatedDrill === true
        && data.realExecutionEnabled === false
        && data.realEffectApplied === false
        && data.mutations === 0
        && typeof data.desiredStatePreserved === 'boolean'
        && typeof data.singleOwnerInvariantHeld === 'boolean'
        && typeof data.dualResumeDetected === 'boolean'
        && typeof data.notice === 'string' && data.notice.length > 0 && !data.notice.includes('/Users/')
        && (params.decision === 'cancel'
          ? (data.outcome === 'cancelled' && data.reasonCode === 'cancelled' && data.desiredStatePreserved === true && data.singleOwnerInvariantHeld === true && data.dualResumeDetected === false)
          : (data.outcome !== 'drill-validated' || (data.desiredStatePreserved === true && data.singleOwnerInvariantHeld === true && data.dualResumeDetected === false && data.reasonCode === 'isolated-drill-only')));
    case 'sync.state': {
      if (containsForbiddenSecretOrPath(data, 0)) return false;
      if (!hasOnlyKeys(data, ['project', 'isolatedDrill', 'connected', 'repo', 'keyHandle', 'knowledge', 'sync', 'devices'])
        || data.isolatedDrill !== true
        || typeof data.connected !== 'boolean') {
        return false;
      }
      const r = data.repo;
      const kh = data.keyHandle;
      const kn = data.knowledge;
      const sy = data.sync;
      const dv = data.devices;
      if (!r || typeof r !== 'object' || !hasOnlyKeys(r, ['repoKey', 'visibility', 'mode', 'initialized', 'remoteHeadOid', 'lastValidSnapshotId'])
        || typeof r.repoKey !== 'string' || !SAFE_REPO_KEY_PATTERN.test(r.repoKey)
        || (r.remoteHeadOid !== null && (typeof r.remoteHeadOid !== 'string' || !OID40_PATTERN.test(r.remoteHeadOid)))
        || (r.lastValidSnapshotId !== null && !validId(r.lastValidSnapshotId))) {
        return false;
      }
      if (!kh || typeof kh !== 'object' || !hasOnlyKeys(kh, ['present', 'handleId', 'unlocked', 'storage'])
        || typeof kh.present !== 'boolean' || typeof kh.unlocked !== 'boolean'
        || kh.storage !== 'local-handle-only'
        || (kh.handleId !== null && !validId(kh.handleId))) {
        return false;
      }
      if (!kn || typeof kn !== 'object' || !hasOnlyKeys(kn, ['sources']) || !Array.isArray(kn.sources)) {
        return false;
      }
      if (!kn.sources.every((/** @type {any} */ ks) => (
        ks && typeof ks === 'object'
        && hasOnlyKeys(ks, ['sourceKey', 'source', 'logicalId', 'status', 'bindingStatus', 'bindingLabel', 'entryCount'], ['blockedReason', 'previewFingerprint'])
        && typeof ks.sourceKey === 'string' && SOURCE_KEY_PATTERN.test(ks.sourceKey)
        && ALLOWED_KNOWLEDGE_SOURCES.has(ks.source)
        && validId(ks.logicalId)
        && (ks.status === 'ready' || ks.status === 'blocked' || ks.status === 'unconfigured')
        && ALLOWED_KNOWLEDGE_BIND_STATUS.has(ks.bindingStatus)
        && (ks.bindingLabel === null || (typeof ks.bindingLabel === 'string' && !ks.bindingLabel.includes('/Users/')))
        && Number.isSafeInteger(ks.entryCount) && ks.entryCount >= 0
      ))) {
        return false;
      }
      if (!sy || typeof sy !== 'object'
        || !hasOnlyKeys(sy, ['status', 'decrypted', 'applied', 'paused', 'postRestoreRecheckRequired', 'agentConfiguredBySync', 'serenaAdmissionMigrated', 'lastValidSnapshotId', 'interruptedSourceKeys', 'sources'])
        || !ALLOWED_SYNC_OVERALL_STATES.has(sy.status)
        || typeof sy.decrypted !== 'boolean' || typeof sy.applied !== 'boolean'
        || (!sy.decrypted && sy.applied)
        || sy.agentConfiguredBySync !== false || sy.serenaAdmissionMigrated !== false
        || !Array.isArray(sy.sources)) {
        return false;
      }
      if (!dv || typeof dv !== 'object'
        || !hasOnlyKeys(dv, ['ownerState', 'remoteProofVerified', 'clientToggleIgnored', 'currentOwnerDeviceId', 'currentOwnerEpoch', 'thisDeviceId', 'thisDeviceRole', 'lostOldDeviceDetected', 'transferInProgress', 'activeWriterCount', 'realPublishVerified', 'serenaAdmissionMigrated', 'localAuthMigrated'])
        || !ALLOWED_OWNER_STATES.has(dv.ownerState)
        || typeof dv.remoteProofVerified !== 'boolean'
        || dv.clientToggleIgnored !== true
        || !ALLOWED_DEVICE_ROLES.has(dv.thisDeviceRole)
        || (!dv.remoteProofVerified && dv.thisDeviceRole === 'verified-publisher')
        || dv.realPublishVerified !== false
        || dv.serenaAdmissionMigrated !== false
        || dv.localAuthMigrated !== false) {
        return false;
      }
      return sy.sources.every((/** @type {any} */ s) => (
        s && typeof s === 'object'
        && ALLOWED_KNOWLEDGE_SOURCES.has(s.source)
        && ALLOWED_SYNC_SOURCE_STATES.has(s.status)
        && Array.isArray(s.conflicts)
        && s.conflicts.every((/** @type {any} */ c) => (
          c && typeof c === 'object' && ALLOWED_SYNC_CONFLICT_REASONS.has(c.reason) && c.localPreserved === true
        ))
      ));
    }
    case 'knowledge.preview':
      return !containsForbiddenSecretOrPath(data, 0)
        && hasOnlyKeys(data, ['project', 'sourceKey', 'source', 'logicalId', 'operation', 'previewFingerprint', 'confirmable', 'entryCount', 'bindingStatus', 'candidateLabels', 'warningNotice'], ['blockedReason'])
        && data.sourceKey === params.sourceKey
        && data.operation === params.operation
        && ALLOWED_KNOWLEDGE_SOURCES.has(data.source)
        && ALLOWED_KNOWLEDGE_BIND_STATUS.has(data.bindingStatus)
        && validHex64(data.previewFingerprint)
        && typeof data.confirmable === 'boolean'
        && (!data.blockedReason || data.confirmable === false)
        && Array.isArray(data.candidateLabels);
    case 'knowledge.confirm':
      return !containsForbiddenSecretOrPath(data, 0)
        && hasOnlyKeys(data, ['project', 'sourceKey', 'operation', 'previewFingerprint', 'outcome', 'reasonCode', 'notice'])
        && data.sourceKey === params.sourceKey
        && data.operation === params.operation
        && data.previewFingerprint === params.previewFingerprint
        && ALLOWED_KNOWLEDGE_CONFIRM_OUTCOMES.has(data.outcome);
    case 'sync.connect':
      return !containsForbiddenSecretOrPath(data, 0)
        && hasOnlyKeys(data, ['project', 'operation', 'mode', 'connected', 'decrypted', 'applied', 'realPublishVerified', 'reasonCode', 'notice'])
        && data.operation === params.operation
        && data.mode === 'receive-only'
        && typeof data.connected === 'boolean'
        && typeof data.decrypted === 'boolean'
        && data.applied === false
        && data.realPublishVerified === false;
    case 'sync.action':
      return !containsForbiddenSecretOrPath(data, 0)
        && hasOnlyKeys(data, ['project', 'operation', 'outcome', 'decrypted', 'applied', 'postRestoreRecheckRequired', 'agentConfiguredBySync', 'serenaAdmissionMigrated', 'reasonCode', 'notice'], ['sourceKey'])
        && data.operation === params.operation
        && ALLOWED_SYNC_ACTION_OUTCOMES.has(data.outcome)
        && typeof data.decrypted === 'boolean'
        && typeof data.applied === 'boolean'
        && (data.decrypted || data.applied === false)
        && data.agentConfiguredBySync === false
        && data.serenaAdmissionMigrated === false;
    case 'devices.action':
      return !containsForbiddenSecretOrPath(data, 0)
        && hasOnlyKeys(data, ['project', 'operation', 'ownerState', 'remoteProofVerified', 'realPublishVerified', 'transferInProgress', 'lostOldDeviceHandled', 'localDiffCount', 'willAutoPublishLocalDiffs', 'serenaAdmissionMigrated', 'localAuthMigrated', 'outcome', 'reasonCode', 'notice'], ['previewFingerprint'])
        && data.operation === params.operation
        && ALLOWED_OWNER_STATES.has(data.ownerState)
        && ALLOWED_DEVICE_ACTION_OUTCOMES.has(data.outcome)
        && data.realPublishVerified === false
        && data.willAutoPublishLocalDiffs === false
        && data.serenaAdmissionMigrated === false
        && data.localAuthMigrated === false;
    default:
      return false;
  }
}

/**
 * 所有用户操作唯一受控出口：白名单校验 + 防重 + 安全编解码 + 响应归属核验 + 人话错误映射。
 * @param {string} id
 * @param {Record<string, unknown>} ref
 * @param {{ bridge?: (payload: string) => Promise<string>, expectedProject?: { projectId: string, rootBindingId: string }, inflight?: Set<string>, lockKey?: string }} [options]
 * @returns {Promise<{ ok: true, requestId: string, data?: any } | { ok: false, code: string, message: string, requestId?: string }>}
 */
export async function dispatchAction(id, ref, options) {
  const opts = /** @type {{ bridge?: (payload: string) => Promise<string>, expectedProject?: { projectId: string, rootBindingId: string }, inflight?: Set<string>, lockKey?: string }} */ (options ?? {});
  const checked = validateActionRef(id, ref);
  if (!checked.ok) {
    return { ok: false, code: checked.code, message: messageForCode(checked.code) };
  }
  if (opts.expectedProject && checked.projectId) {
    if (opts.expectedProject.projectId !== checked.projectId
      || opts.expectedProject.rootBindingId !== checked.rootBindingId) {
      return { ok: false, code: 'project-mismatch', message: messageForCode('project-mismatch') };
    }
  }
  const lockKey = opts.lockKey;
  if (opts.inflight && lockKey) {
    if (opts.inflight.has(lockKey)) {
      return { ok: false, code: 'duplicate-request', message: messageForCode('duplicate-request') };
    }
    opts.inflight.add(lockKey);
  }
  const reqId = requestId();
  const bridge = opts.bridge ?? callWailsBridge;
  try {
    const encoded = encodeBase64Json({ version: IPC_VERSION, requestId: reqId, action: id, params: checked.params });
    const rawReply = await bridge(encoded);
    const reply = decodeBase64Json(rawReply);
    if (!reply || typeof reply !== 'object' || reply.version !== IPC_VERSION) {
      return { ok: false, code: 'invalid-response', message: messageForCode('invalid-response'), requestId: reqId };
    }
    if (reply.ok === true) {
      if (reply.requestId !== reqId) {
        return { ok: false, code: 'invalid-response', message: messageForCode('invalid-response'), requestId: reqId };
      }
      if (id === 'health') {
        if (!hasOnlyKeys(reply, ['version', 'requestId', 'ok'])) {
          return { ok: false, code: 'invalid-response', message: messageForCode('invalid-response'), requestId: reqId };
        }
        return { ok: true, requestId: reqId };
      }
      if (!hasOnlyKeys(reply, ['version', 'requestId', 'ok', 'data'])) {
        return { ok: false, code: 'invalid-response', message: messageForCode('invalid-response'), requestId: reqId };
      }
      if (!verifyActionReplyData(id, checked.params, reply.data)) {
        const proj = reply.data && typeof reply.data === 'object' ? reply.data.project : undefined;
        const mismatch = Boolean(proj && checked.projectId && (proj.projectId !== checked.projectId || proj.rootBindingId !== checked.rootBindingId));
        const code = mismatch ? 'project-mismatch' : 'invalid-response';
        return { ok: false, code, message: messageForCode(code), requestId: reqId };
      }
      return { ok: true, requestId: reqId, data: reply.data };
    }
    if (reply.ok === false && typeof reply.code === 'string' && hasOwnKey(ERROR_MESSAGES, reply.code)) {
      if (reply.requestId !== undefined && reply.requestId !== reqId) {
        return { ok: false, code: 'invalid-response', message: messageForCode('invalid-response'), requestId: reqId };
      }
      return { ok: false, code: reply.code, message: messageForCode(reply.code), requestId: reqId };
    }
    return { ok: false, code: 'service-rejected', message: messageForCode('service-rejected'), requestId: reqId };
  } catch {
    return { ok: false, code: 'service-unavailable', message: messageForCode('service-unavailable'), requestId: reqId };
  } finally {
    if (opts.inflight && lockKey) opts.inflight.delete(lockKey);
  }
}

// ---------------------------------------------------------------------------
// 零 innerHTML 安全 DOM / SVG 辅助工具
// ---------------------------------------------------------------------------
const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * 创建安全 DOM 节点（全部文本走 textContent，不使用 innerHTML）。
 * @param {any} doc
 * @param {string} tag
 * @param {...any} rest
 * @returns {any}
 */
export function el(doc, tag, ...rest) {
  const safeProps = /** @type {Record<string, any>} */ (rest[0] ?? {});
  const safeChildren = /** @type {any[]} */ (rest[1] ?? []);
  const node = doc.createElement(tag);
  for (const [key, val] of Object.entries(safeProps)) {
    if (val === undefined || val === null || val === false) continue;
    if (key === 'className') node.className = String(val);
    else if (key === 'text') node.textContent = String(val);
    else if (key === 'disabled') {
      node.disabled = Boolean(val);
      if (val) node.setAttribute('disabled', '');
    } else if (key === 'checked') {
      node.checked = Boolean(val);
      if (val) node.setAttribute('checked', '');
    } else if (key === 'value') {
      node.value = String(val);
      node.setAttribute('value', String(val));
    } else if (key.startsWith('on') && typeof val === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), val);
    } else {
      node.setAttribute(key, String(val));
    }
  }
  for (const child of safeChildren) {
    if (child === undefined || child === null || child === false) continue;
    if (typeof child === 'string') {
      const span = doc.createElement('span');
      span.textContent = child;
      node.appendChild(span);
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

/**
 * 构建矢量状态图标（非颜色编码，无 emoji，兼容最严 CSP）。
 * @param {any} doc
 * @param {string} kind
 */
export function statusSvg(doc, kind) {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'status-icon');

  const add = (/** @type {string} */ tag, /** @type {Record<string, string>} */ attrs) => {
    const shape = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
    svg.appendChild(shape);
  };

  switch (kind) {
    case 'check':
      add('path', { d: 'M3 8.5L6.5 12L13 4.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' });
      break;
    case 'cross':
      add('path', { d: 'M4 4L12 12M12 4L4 12', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' });
      break;
    case 'diamond':
      add('polygon', { points: '8,2 14,8 8,14 2,8', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8' });
      break;
    case 'clock':
      add('circle', { cx: '8', cy: '8', r: '6', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' });
      add('path', { d: 'M8 5V8.5L10.5 10', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round' });
      break;
    case 'play':
      add('polygon', { points: '5,3 13,8 5,13', fill: 'currentColor' });
      break;
    case 'slash':
      add('circle', { cx: '8', cy: '8', r: '6', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' });
      add('path', { d: 'M4 12L12 4', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' });
      break;
    case 'lock':
      add('rect', { x: '3.5', y: '7', width: '9', height: '6.5', rx: '1.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' });
      add('path', { d: 'M5.5 7V5a2.5 2.5 0 0 1 5 0v2', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' });
      break;
    case 'question':
      add('circle', { cx: '8', cy: '8', r: '6', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' });
      add('path', { d: 'M6.5 6.2a1.7 1.7 0 0 1 3 .9c0 1.2-1.5 1.4-1.5 2.4', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' });
      add('circle', { cx: '8', cy: '11.8', r: '0.8', fill: 'currentColor' });
      break;
    case 'ring':
      add('circle', { cx: '8', cy: '8', r: '5', fill: 'none', stroke: 'currentColor', 'stroke-width': '2' });
      break;
    default:
      add('circle', { cx: '8', cy: '8', r: '3.5', fill: 'currentColor' });
      break;
  }
  return svg;
}

/**
 * 渲染具备非颜色图形 + 文字标签的状态徽章。
 * @param {any} doc
 * @param {string} status
 * @param {...any} rest
 * @returns {any}
 */
export function statusBadge(doc, status, ...rest) {
  const labelOverride = typeof rest[0] === 'string' ? rest[0] : undefined;
  const meta = hasOwnKey(STATUS_META, status)
    ? STATUS_META[/** @type {keyof typeof STATUS_META} */ (status)]
    : STATUS_META.unknown;
  return el(doc, 'span', {
    className: `badge badge-${meta.tone}`,
    'data-status': status,
  }, [
    statusSvg(doc, meta.icon),
    el(doc, 'span', { className: 'badge-text', text: labelOverride ?? meta.label }),
  ]);
}

/**
 * 隔离演练模式的独立合成数据（绝不复用真实项目或运行标识，也不向真实服务发送写入）。
 */
/** @returns {any} */
export function createDemoSnapshot() {
  const demoProject = { projectId: 'demo-proj-sample', rootBindingId: 'demo-root-sample' };
  return {
    mode: 'demo',
    project: demoProject,
    projects: [{ ...demoProject, label: '隔离演练样例项目（仅合成数据）' }],
    configured: false,
    workflow: { state: 'not-integrated', actionable: false, reasonCode: 'workflow-not-connected' },
    readiness: {
      state: 'unverified',
      files: 42,
      graph: 'missing',
      workflow: 'unverified',
      tools: [
        { id: 'graphifyy', state: 'available', required: true },
        { id: 'serena', state: 'unverified', required: false },
        { id: 'magpie', state: 'disconnected', required: false },
        { id: 'claude', state: 'available', required: true },
        { id: 'codex', state: 'available', required: false },
      ],
      blockers: ['graphifyy'],
      installGuides: [
        { id: 'graphifyy', guidance: '仅演练说明：本地代码建图需确认后执行。', requiresApproval: true, state: 'preview' },
        { id: 'serena', guidance: '仅演练说明：Serena 由独立项目准入管理，不归 Magpie。', requiresApproval: true, state: 'preview' },
        { id: 'magpie', guidance: '仅演练说明：模型与公共资源由原版 Magpie 管理。', requiresApproval: true, state: 'preview' },
      ],
    },
    templates: [
      {
        id: 'demo-tpl-review',
        version: '1.0.0',
        roles: [
          { roleId: 'lead', cli: 'claude', modelGroup: 'demo-model-lead', count: 1, rootSafe: true },
          { roleId: 'reviewer', cli: 'codex', modelGroup: 'demo-model-review', count: 2, rootSafe: false },
        ],
      },
    ],
    activeTeam: undefined,
    inventory: { state: 'disconnected', guidance: 'install-or-open-magpie' },
    serena: { managedBy: 'independent', state: 'unverified' },
    run: undefined,
    board: [
      {
        ref: { projectId: 'demo-proj-sample', runId: 'demo-run-1', taskId: 'demo-review', attemptId: 'demo-att-1' },
        source: 'local',
        roleId: 'reviewer',
        phase: 'review',
        ownerEpoch: 1,
        instance: { instanceId: 'demo-inst-1', processEpoch: 1 },
        state: 'waiting-user',
        observedAt: 0,
        jumpRef: 'demo-jump-1',
      },
    ],
  };
}
