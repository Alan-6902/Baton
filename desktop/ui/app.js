// 窗口脚本只经 Bridge.Call 发送固定的健康请求；界面只显示固定文案，不显示服务或错误原文。
const BRIDGE_METHOD = 'main.Bridge.Call';
const WAILS_RUNTIME = '/wails/runtime.js'; // 由 App 内的 Wails 运行时提供，不在源码树里
const IPC_VERSION = 1;
const STATES = Object.freeze({
  connecting: '正在连接本机任务服务…',
  connected: '已连接本机任务服务',
  unavailable: '暂时无法连接本机任务服务',
});

function requestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * @param {{ textContent: string, dataset: Record<string, string> }} root
 * @param {keyof typeof STATES} state
 */
function render(root, state) {
  root.dataset.state = state;
  root.textContent = STATES[state];
}

/**
 * Wails 绑定以 base64 字符串传递 Go 的 []byte。
 * @param {string} payload
 * @returns {Promise<string>}
 */
async function callBridge(payload) {
  const { Call } = await import(WAILS_RUNTIME);
  return Call.ByName(BRIDGE_METHOD, payload);
}

/**
 * @param {{ textContent: string, dataset: Record<string, string> }} root
 * @param {(payload: string) => Promise<string>} [bridge]
 */
export async function mount(root, bridge = callBridge) {
  render(root, 'connecting');
  const id = requestId();
  try {
    const request = btoa(JSON.stringify({ version: IPC_VERSION, requestId: id, action: 'health', params: {} }));
    const reply = JSON.parse(atob(await bridge(request)));
    render(root, reply?.version === IPC_VERSION && reply.requestId === id && reply.ok === true ? 'connected' : 'unavailable');
  } catch {
    render(root, 'unavailable');
  }
}

if (globalThis.document) {
  const root = document.getElementById('app');
  if (root) void mount(root);
}
