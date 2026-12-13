import { describe, expect, it, vi } from 'vitest';
import { readInventory, type ResourceRef } from '../../src/workbench/resources/magpie.js';
import { requestApproval, applyResource, type ResourcePreview } from '../../src/workbench/resources/ownership.js';

const direct: ResourceRef = {
  kind: 'mcp', id: 'example-server', agent: 'claude', route: 'direct', localOnly: true, perCallApproval: true,
};
const shared: ResourceRef = {
  kind: 'skill', id: 'example-skill', agent: 'codex', route: 'shared', localOnly: false, perCallApproval: true,
};

function library(ref: ResourceRef = direct) {
  const item = { ref: { ...ref }, enabled: true, mounted: false };
  const data = { revision: 1, resources: [item] };
  const discover = vi.fn(async (): Promise<unknown> => structuredClone(data));
  const verify = vi.fn(async (_ref: ResourceRef, _revision: number) => false);
  const confirm = vi.fn(async (_preview: ResourcePreview) => true);
  const distribute = vi.fn(async (_preview: ResourcePreview) => {
    item.mounted = true;
    data.revision++;
  });
  const restore = vi.fn(async (_preview: ResourcePreview) => {
    item.mounted = false;
    data.revision++;
  });
  const owner = { discover, verify, confirm, distribute, restore };
  return { owner, data, item };
}

async function approved(ref: ResourceRef, owner: ReturnType<typeof library>['owner'], action: 'distribute' | 'restore' = 'distribute') {
  const result = await requestApproval(ref, action, owner);
  if (result.state !== 'approved') throw new Error(`预览未获准：${result.state}`);
  return result.approval;
}

describe('ownerOnly：确认后的变化', () => {
  it('同一库的两个相同预览同时提交也只分发一次', async () => {
    const { owner, data } = library();
    const first = await approved(direct, owner);
    const second = await approved(direct, owner);
    const results = await Promise.all([applyResource(direct, first), applyResource(direct, second)]);
    expect(results.map(result => result.state).sort()).toEqual(['applied', 'stale']);
    expect(owner.distribute).toHaveBeenCalledOnce();
    expect(data.revision).toBe(2);
  });

  it('确认后换执行入口或执行后路由漂移均不能报告成功', async () => {
    const { item, owner, data } = library();
    const token = await approved(direct, owner);
    owner.distribute = vi.fn(async () => {
      item.ref.route = 'hub';
      item.mounted = true;
      data.revision++;
    });
    expect(await applyResource(direct, token)).toEqual({ state: 'stale' });
    expect(owner.distribute).not.toHaveBeenCalled();
    expect(await applyResource(direct, await approved(direct, owner))).toEqual({ state: 'unconfirmed' });
    expect(owner.restore).not.toHaveBeenCalled();
  });
});

describe('ownerOnly', () => {
  it('未安装时给出引导；失联不是空库，不触碰先前登记和已有挂载', async () => {
    expect(await readInventory()).toEqual({ state: 'disconnected', guidance: 'install-or-open-magpie' });
    const { owner, item, data } = library(shared);
    item.mounted = true;
    const before = structuredClone(data);
    const previous = await readInventory(owner);
    owner.discover.mockRejectedValue(new Error('PRIVATE_CONFIG'));
    const offline = await readInventory(owner);
    expect(offline.state).toBe('disconnected');
    expect(offline).not.toHaveProperty('resources');
    expect(previous).toMatchObject({ state: 'connected', resources: [{ ref: shared, state: 'applied' }] });
    expect(await requestApproval(shared, 'distribute', owner)).toMatchObject({ state: 'disconnected' });
    expect(data).toEqual(before);
    expect(owner.distribute).not.toHaveBeenCalled();
    expect(owner.restore).not.toHaveBeenCalled();
    expect(JSON.stringify(offline)).not.toContain('PRIVATE_CONFIG');
  });

  it('已有空库和缺少指定资源可以区分，不读取设置正文或尝试自动安装', async () => {
    const { owner, data } = library();
    data.resources = [];
    expect(await readInventory(owner)).toEqual({ state: 'connected', revision: 1, resources: [] });
    expect(await requestApproval(direct, 'distribute', owner)).toEqual({ state: 'missing', guidance: 'open-magpie' });
    expect(owner.confirm).not.toHaveBeenCalled();
  });

  it.each([direct, shared, { ...direct, route: 'hub' as const }])('登记、挂载与当前宿主验证分离，保留 $route 及原权限', async ref => {
    const { owner, item } = library(ref);
    expect(await readInventory(owner)).toMatchObject({ resources: [{ ref, state: 'registered' }] });
    expect(owner.verify).not.toHaveBeenCalled();
    const approval = await approved(ref, owner);
    expect(owner.distribute).not.toHaveBeenCalled();
    expect(owner.confirm).toHaveBeenCalledWith({ action: 'distribute', ref, revision: 1, state: 'registered' });
    expect(await applyResource(ref, approval)).toEqual({ state: 'applied' });
    expect(owner.distribute).toHaveBeenCalledWith(owner.confirm.mock.calls[0][0]);
    expect(item.ref).toEqual(ref);
    expect(item.enabled).toBe(true);
    expect(owner.verify).toHaveBeenCalledWith(ref, 2);
    owner.verify.mockRejectedValueOnce(new Error('no-host'));
    expect(await readInventory(owner)).toMatchObject({ resources: [{ state: 'applied' }] });
    owner.verify.mockResolvedValue(true);
    expect(await readInventory(owner)).toMatchObject({ resources: [{ state: 'verified' }] });
    const rollback = await approved(ref, owner, 'restore');
    expect(await applyResource(ref, rollback)).toEqual({ state: 'registered' });
    expect(owner.restore).toHaveBeenCalledOnce();
    expect(item.ref).toEqual(ref);
  });

  it('不支持的接口只提示进入原管理方，禁用项绝不通过分发开启', async () => {
    const { item, owner } = library(shared);
    const readOnly = { discover: owner.discover, confirm: owner.confirm };
    expect(await requestApproval(shared, 'distribute', readOnly)).toEqual({ state: 'unsupported', guidance: 'open-magpie' });
    item.enabled = false;
    expect(await readInventory(owner)).toMatchObject({ resources: [{ state: 'unsupported' }] });
    expect(await requestApproval(shared, 'distribute', owner)).toMatchObject({ state: 'unsupported' });
    expect(item.enabled).toBe(false);
    expect(owner.confirm).not.toHaveBeenCalled();
    expect(owner.distribute).not.toHaveBeenCalled();
  });

  it.each(['serena', 'Serena-project', 'native_serena', 'project-serena-local'])('项目服务 %s 不得经公共库或 Hub', async id => {
    const ref = { ...direct, id, route: 'hub' as const };
    const { owner } = library(ref);
    expect(await requestApproval(ref, 'distribute', owner)).toMatchObject({ state: 'unsupported' });
    expect(owner.discover).not.toHaveBeenCalled();
    expect(owner.confirm).not.toHaveBeenCalled();
    expect(owner.distribute).not.toHaveBeenCalled();
    expect(JSON.stringify(await readInventory(owner))).not.toContain(id);
  });

  it('伪造权限、换宿主与跨路由均不能变更原登记', async () => {
    const { owner } = library();
    for (const change of [
      { agent: 'pi' as const }, { route: 'hub' as const }, { localOnly: false },
      { perCallApproval: false }, { command: 'PRIVATE_CONFIG' },
    ]) {
      const result = await requestApproval({ ...direct, ...change }, 'distribute', owner);
      expect(result.state).not.toBe('approved');
      expect(JSON.stringify(result)).not.toContain('PRIVATE_CONFIG');
    }
    expect(owner.confirm).not.toHaveBeenCalled();
    expect(owner.distribute).not.toHaveBeenCalled();
  });

  it('库存拒绝多余配置字段、同一宿主歧义和自报验证成功', async () => {
    const { owner, data, item } = library();
    for (const bad of [
      { ...data, config: 'PRIVATE_CONFIG' }, { ...data, resources: [item, item] },
      { ...data, resources: [{ ...item, verified: true }] },
      { ...data, resources: [{ ...item, ref: { ...direct, header: 'PRIVATE_CONFIG' } }] },
    ]) {
      owner.discover.mockResolvedValueOnce(bad);
      const result = await readInventory(owner);
      expect(result).toEqual({ state: 'unsupported', guidance: 'open-magpie' });
    }
    expect(owner.verify).not.toHaveBeenCalled();
  });

  it('确认必须绑定一次预览；拒绝、伪造、复制、并发重放和换目标均不放行', async () => {
    const { owner } = library();
    owner.confirm.mockResolvedValueOnce(false);
    expect(await requestApproval(direct, 'distribute', owner)).toEqual({ state: 'denied' });
    const token = await approved(direct, owner);
    expect(await applyResource(direct, { ...token })).toEqual({ state: 'denied' });
    expect(await applyResource(shared, token)).toEqual({ state: 'denied' });
    expect(owner.distribute).not.toHaveBeenCalled();
    const once = await approved(direct, owner);
    const results = await Promise.all([applyResource(direct, once), applyResource(direct, once)]);
    expect(results.map(r => r.state).sort()).toEqual(['applied', 'denied']);
    expect(owner.distribute).toHaveBeenCalledOnce();
  });

  it('人工确认后所有者版本或权限发生变化必须重新预览', async () => {
    const { owner, data, item } = library();
    const version = await approved(direct, owner);
    data.revision++;
    expect(await applyResource(direct, version)).toEqual({ state: 'stale' });
    const permission = await approved(direct, owner);
    item.ref.localOnly = false;
    expect(await applyResource(direct, permission)).toEqual({ state: 'stale' });
    expect(owner.distribute).not.toHaveBeenCalled();
  });

  it('导入失败只复核原库，不重试、不另写配置或自动回滚', async () => {
    const { owner, data } = library();
    const before = structuredClone(data);
    owner.distribute.mockRejectedValueOnce(new Error('PRIVATE_CONFIG'));
    const token = await approved(direct, owner);
    expect(await applyResource(direct, token)).toEqual({ state: 'failed' });
    expect(await applyResource(direct, token)).toEqual({ state: 'denied' });
    expect(owner.discover).toHaveBeenCalledTimes(3);
    expect(data).toEqual(before);
    expect(owner.distribute).toHaveBeenCalledOnce();
    expect(owner.restore).not.toHaveBeenCalled();
  });

  it('原管理方未实际变更或复核断连时不把请求送达当成应用成功', async () => {
    const { owner } = library();
    owner.distribute.mockResolvedValueOnce(undefined);
    expect(await applyResource(direct, await approved(direct, owner))).toEqual({ state: 'unconfirmed' });
    owner.distribute.mockImplementationOnce(async () => { owner.discover.mockRejectedValue(new Error('offline')); });
    expect(await applyResource(direct, await approved(direct, owner))).toEqual({ state: 'unconfirmed' });
    expect(owner.distribute).toHaveBeenCalledTimes(2);
  });
});
