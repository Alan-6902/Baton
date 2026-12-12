import { describe, expect, it } from 'vitest';
import { parseFrame, type StatusFrame } from '../../src/workbench/contracts.js';

const strictFrame = {
  ref: { projectId: 'project-1', runId: 'run-1', taskId: 'task-1', attemptId: 'attempt-1' },
  source: 'local',
  roleId: 'dev-worker',
  phase: 'super-dev',
  state: 'running',
  ownerEpoch: 1,
  seq: 1,
  observedAt: 1_800_000_000_000,
} satisfies StatusFrame;

function expectRejected(fields: Record<string, unknown>) {
  expect(() => parseFrame({ ...strictFrame, ...fields })).toThrow(/^invalid-status-frame$/);
}

describe('strictFrame', () => {
  it('接受最小状态帧，不从配置推断实际模型', () => {
    expect(parseFrame(strictFrame)).toStrictEqual(strictFrame);
    const configured = { ...strictFrame, source: 'orca', configuredModelRef: 'model-1' };
    expect(parseFrame(configured)).toStrictEqual(configured);
  });

  it('允许经核验的外部来源，仅携带分离的模型、跳转引用和受限原因码', () => {
    const frame = {
      ...strictFrame, source: 'verified-external', state: 'failed', reasonCode: 'permission-denied',
      configuredModelRef: 'model-1', actualModelRef: 'model-2', jumpRef: 'origin-1',
    };
    expect(parseFrame(frame)).toStrictEqual(frame);
  });

  it.each([
    'present', 'pending-confirmation', 'starting', 'delivered', 'running', 'waiting-user',
    'waiting-upstream', 'succeeded', 'failed', 'cancelled', 'unknown', 'disabled',
  ])('保留 %s 的独立语义，不合并等待对象或把未知、送达当成功', state => {
    expect(parseFrame({ ...strictFrame, state }).state).toBe(state);
  });

  it.each([
    { subject: '私密标题' },
    { reports: [{ body: '私密报告' }] },
    { diagnostic: { stderr: '私密诊断' } },
    { ref: { ...strictFrame.ref, prompt: '私密提示词' } },
    { '私密字段名': true },
  ])('拒收正文和未知字段，不默默剔除，也不在错误中回显（%#）', expectRejected);

  it.each([
    { ref: { ...strictFrame.ref, attemptId: undefined } },
    { ref: { ...strictFrame.ref, projectId: '' } },
    { source: 'external' },
    { state: 'unrecognized' },
    { roleId: 'worker\nprivate' },
    { phase: 'private text' },
    { actualModelRef: { name: '私密模型' } },
    { configuredModelRef: 'provider/model' },
    { jumpRef: 'file:///private' },
    { reasonCode: '任意错误正文' },
  ])('拒绝缺失身份、未核验来源和伪装成元数据的内容（%#）', expectRejected);

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1'])('拒绝异常序号 %s', seq => {
    expectRejected({ seq });
  });

  it('校验归属代次和观测时间，保留安全整数边界', () => {
    expectRejected({ ownerEpoch: -1 });
    expectRejected({ observedAt: Infinity });
    const boundary = { ...strictFrame, seq: Number.MAX_SAFE_INTEGER, observedAt: 0 };
    expect(parseFrame(boundary)).toStrictEqual(boundary);
  });
});
