import { z } from 'zod';
import { LIMITS, REPORT_STATUSES } from '../core/enums.js';
export const TOOL_NAMES = ['delegate', 'report', 'send_message', 'wait_agent', 'list_agents', 'interrupt_agent', 'consensus_query', 'ask_user', 'answer_attention', 'ticket_list', 'ticket_get', 'ticket_retry', 'inbox_claim', 'read_more'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];
export const TOOL_SCHEMAS: Record<ToolName, z.ZodRawShape> = {
  delegate: { prompt: z.string().min(1), name: z.string().optional(), preset: z.string().optional(), runner: z.string().optional(), output_schema: z.record(z.unknown()).optional(), cwd: z.string().optional() },
  report: { status: z.enum(REPORT_STATUSES), summary: z.string(), artifacts: z.array(z.string()).optional(), decisions: z.array(z.object({ kind: z.enum(['user-decided', 'agent-decided', 'pending']), text: z.string() })).optional(), attention: z.object({ id: z.string().optional(), question: z.string().min(1), options: z.array(z.string()).optional() }).optional(), structured: z.unknown().optional() },
  send_message: { agent: z.string(), message: z.string() },
  wait_agent: { timeout_ms: z.number().int().min(LIMITS.waitMinMs).max(LIMITS.waitMaxMs) },
  list_agents: {}, inbox_claim: {}, read_more: { id: z.string(), offset: z.number().int().min(0).optional() }, interrupt_agent: { agent: z.string() },
  consensus_query: { key: z.string().optional(), topic: z.string().optional() },
  ask_user: { question: z.string().min(1), options: z.array(z.string()).optional(), attentionId: z.string().optional() },
  answer_attention: { attentionId: z.string(), answer: z.string() },
  ticket_list: {}, ticket_get: { id: z.string(), assignment: z.string().optional() },
  ticket_retry: { id: z.string(), runner: z.string().optional(), preset: z.string().optional() },
};
export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  inbox_claim: '领取本节点收件箱消息正文；wait_agent 不消费后用此工具读取。', read_more: '按返回的 spill ID 分页读取原文，每页最多 600 字符。',
  delegate: '创建工单并立即启动下级节点，不等待结果。', report: '向直接上级提交结构化汇报；待决问题放在 attention。',
  send_message: '仅向直接父节点或子节点发送消息。', wait_agent: '等待本节点收件箱有新消息，不消费正文。', list_agents: '按稳定前序列出协作树节点与运行状态。',
  interrupt_agent: '停止自己的后代当前轮次。', consensus_query: '按 key 或单个 topic 查询共享事实；不允许全量导出。',
  ask_user: '仅根节点可向用户提出一个问题并等待回答。', answer_attention: '回答后代待决问题，按 ID 路由到发起节点。',
  ticket_list: '列出自己创建或承接的工单。', ticket_get: '获取授权工单摘要，指定 assignment 可展开报告。', ticket_retry: '工单创建者重新派工，可换角色或 Runner。',
};
export const DEFAULT_TOOLS = {
  lead: TOOL_NAMES.filter(name => name !== 'report'),
  worker: TOOL_NAMES.filter(name => !['ask_user', 'answer_attention', 'interrupt_agent', 'ticket_retry'].includes(name)),
};
