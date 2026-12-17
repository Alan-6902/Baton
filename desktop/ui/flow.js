// 工作流说明页：严格按第 7 段范围，任务 4 与任务 17 暂缓，流程入口明确未接入且不可执行。
import { el, statusBadge } from './commands.js';

const DEFERRED_ENTRIES = Object.freeze([
  { id: 'super-init', name: '初始化阶段入口', note: '等待任务 4 发行资产授权与任务 17 阶段接入后开放。' },
  { id: 'super-plan', name: '需求规划阶段入口', note: '暂缓：未接入作者流程清单与真实审批归属。' },
  { id: 'super-dev', name: '开发实施阶段入口', note: '暂缓：当前不提供虚拟流程步骤，也不执行真实 CLI 调度。' },
  { id: 'super-test', name: '测试验证阶段入口', note: '暂缓：需任务 4 与任务 17 获准实施后再启用。' },
]);

/**
 * @param {any} container
 * @param {any} _state
 * @param {any} handlers
 */
export function renderFlow(container, _state, handlers) {
  const doc = container.ownerDocument;

  const unintegratedNote = el(doc, 'div', {
    className: 'pm-idle',
    role: 'note',
    'data-unintegrated-notice': 'true',
  }, [
    el(doc, 'span', { className: 'pm-idle-dot', 'aria-hidden': 'true' }),
    el(doc, 'div', { className: 'pm-idle-body' }, [
      el(doc, 'span', { className: 'pm-idle-title', text: '此功能尚未接入本机服务' }),
      el(doc, 'p', {
        className: 'pm-idle-desc',
        text: 'Super-X 阶段入口因任务 4 与任务 17 暂缓，相关流程动作已禁用；桌面桥接与本机服务协议双端均拒绝触发。',
      }),
    ]),
  ]);

  const banner = el(doc, 'section', { className: 'card notice-card', 'data-flow-state': 'not-integrated' }, [
    el(doc, 'div', { className: 'section-head' }, [
      el(doc, 'div', {}, [
        el(doc, 'h2', { text: 'Super-X 工作流入口（未接入）' }),
        el(doc, 'p', { className: 'muted', text: '任务 4（作者可分发资产授权）与任务 17（阶段入口编排）已按当前阶段决策暂缓。本页面不构造虚拟流程或 StageView，不读取作者私有资产，也不执行任何真实 CLI 调度。' }),
      ]),
      statusBadge(doc, 'not-integrated', '未接入 · 不可执行'),
    ]),
    el(doc, 'p', { className: 'muted small', text: '安全边界：流程动作同时被桌面桥接（Go Bridge）与本机服务协议双端拒绝，无法绕过界面触发。' }),
  ]);

  const entries = el(doc, 'section', { className: 'card' }, [
    el(doc, 'h3', { text: '暂缓阶段入口（全部禁用）' }),
    el(doc, 'ul', { className: 'list' }, DEFERRED_ENTRIES.map(item =>
      el(doc, 'li', { className: 'row' }, [
        el(doc, 'div', { className: 'row-main' }, [
          el(doc, 'span', { className: 'row-title', text: item.name }),
          el(doc, 'span', { className: 'row-sub', text: item.note }),
        ]),
        el(doc, 'button', {
          type: 'button',
          className: 'text',
          'data-flow-action': item.id,
          disabled: true,
          'aria-disabled': 'true',
        }, ['未接入（不可执行）']),
      ]))),
  ]);

  const safeNext = el(doc, 'section', { className: 'card' }, [
    el(doc, 'h3', { text: '当前可执行的安全替代操作' }),
    el(doc, 'p', { className: 'muted', text: '流程入口暂缓期间，您仍可完成环境检查、团队模板双入口预览确认、资源归属核对，以及隔离独立评审与待办定位。' }),
    el(doc, 'div', { className: 'action-row' }, [
      el(doc, 'button', { type: 'button', className: 'text primary', onClick: () => handlers.setView('setup') }, ['返回概览']),
      el(doc, 'button', { type: 'button', className: 'text action', onClick: () => handlers.setView('board') }, ['前往待办与隔离评审']),
    ]),
  ]);

  container.replaceChildren(unintegratedNote, banner, entries, safeNext);
}
