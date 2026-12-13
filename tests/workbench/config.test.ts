import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, stat, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { previewConfig, type Selection, type Source } from '../../src/workbench/config/import.js';
import { approveTeam, saveTeam } from '../../src/workbench/config/team.js';
import { adapterFor } from '../../src/workbench/execution/capabilities.js';
import type { SessionHost } from '../../src/workbench/execution/claude.js';
import type { ResourceRef } from '../../src/workbench/resources/magpie.js';
import { compileRun } from '../../src/workbench/schedule/graph.js';
import type { CliId, Flow, Team } from '../../src/workbench/schedule/types.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rename(root, join(homedir(), '.Trash', `${basename(root)}-${randomUUID()}`));
  }
});

const project = { projectId: 'demo', rootBindingId: 'binding' };
const tool: ResourceRef = { kind: 'mcp', id: 'db', agent: 'claude', route: 'direct', localOnly: false, perCallApproval: true };
const team: Team = {
  id: 'sample', version: 'v1', rulesVersion: 'rules-1',
  roles: [
    { roleId: 'dev', cli: 'claude', permissions: ['read', 'write'], count: 1, modelGroup: 'code' },
    { roleId: 'check', cli: 'codex', permissions: ['read'], count: 2, modelGroup: 'review' },
  ],
  parallelRoles: [['dev', 'check']],
};
const flow: Flow = { id: 'example', version: 'v1', steps: [
  { id: 'work', roleId: 'dev', phase: 'build', dependsOn: [], requiredPermissions: ['read'], readScopes: [], writeScopes: [] },
] };

function host(cli: CliId): SessionHost {
  return {
    executable: `/synthetic/${cli}`, version: adapterFor(cli).version,
    capabilitiesFor: () => ({ discover: true, launch: true, statusChannel: true, waitingUser: true,
      exactResume: false, focusOrigin: false, rootSafe: true, gracefulStop: false }),
    lookup: () => { throw new Error('不得建立或读取真实会话'); },
  };
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'bt-team-'));
  roots.push(root);
  await mkdir(join(root, '.git'));
  const preferences = join(root, 'preferences');
  await mkdir(preferences, { mode: 0o700 });
  const config = { schemaVersion: 1, team: structuredClone(team), resources: [tool] };
  const pack = { kind: 'package', read: vi.fn(async () => JSON.stringify(config)) } as const;
  const unselected = vi.fn(() => { throw new Error('不允许读取未选择的宿主'); });
  const localRead = vi.fn(async () => ({ project, roles: [config.team.roles[0]], resources: [tool] }));
  const local = {
    kind: 'local', template: { id: 'sample', version: 'v1', rulesVersion: 'rules-1', parallelRoles: team.parallelRoles },
    hosts: { claude: localRead, codex: async () => ({ project, roles: [config.team.roles[1]], resources: [] }), pi: unselected },
  } as const;
  const inventory = { revision: 1, resources: [{ ref: tool, enabled: true, mounted: true }] };
  const confirm = vi.fn(async () => true);
  const selection: Selection = {
    project, agents: ['claude', 'codex'], preferences, confirm,
    policies: [
      { roleId: 'dev', cli: 'claude', maxCount: 1, permissions: ['read', 'write'] },
      { roleId: 'check', cli: 'codex', maxCount: 2, permissions: ['read'] },
    ],
    hosts: { claude: host('claude'), codex: host('codex') }, modelGroups: ['code', 'review', 'next'],
    inventory: { discover: async () => inventory, verify: async () => true },
  };
  return { root, preferences, config, pack, local, selection, confirm, inventory, localRead, unselected };
}

async function twoEntries(kind: Source['kind']) {
  const f = await fixture();
  const diff = await previewConfig(kind === 'package' ? f.pack : f.local, f.selection);
  expect(diff.source).toBe(kind);
  expect(diff.team).toEqual(team);
  expect(diff.blocked).toBe(false);
  expect(diff.changes).toEqual(expect.arrayContaining([
    expect.objectContaining({ owner: 'baton', state: 'new' }),
    expect.objectContaining({ owner: 'magpie', state: 'verified', item: 'mcp:db:claude' }),
  ]));
  expect(diff.actualModel).toBe('unconfirmed');
  expect(diff.team.roles[1]).toMatchObject({ count: 2, cli: 'codex', modelGroup: 'review' });
  expect(diff.team.parallelRoles).toEqual([['dev', 'check']]);
  expect(f.confirm).not.toHaveBeenCalled();
  expect(await readdir(f.preferences)).toEqual([]);
  const approval = await approveTeam(diff);
  expect(f.confirm).toHaveBeenCalledWith(diff);
  const saved = await saveTeam(diff, approval);
  expect(saved).toEqual(team);
  const path = join(f.preferences, 'team.json');
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  const stored = JSON.parse(await readFile(path, 'utf8'));
  expect(stored).toEqual({ schemaVersion: 1, project, team, resources: [tool] });
  expect(f.unselected).not.toHaveBeenCalled();
  if (kind === 'package') expect(f.localRead).not.toHaveBeenCalled();
  else {
    expect(f.pack.read).not.toHaveBeenCalled();
    expect(f.localRead).toHaveBeenCalledWith(project);
  }
  expect(compileRun(flow, saved, project, 'local', { workspaceRoots: { binding: f.root } }).units[0])
    .toMatchObject({ roleId: 'dev', modelGroup: 'code' });
}

it('本机来源更新后不能保存旧预览；缺宿主能力时只给出未支持差异', async () => {
  const f = await fixture();
  const diff = await previewConfig(f.local, f.selection);
  const grant = await approveTeam(diff);
  f.config.team = { ...team, roles: [{ ...team.roles[0], modelGroup: 'next' }, team.roles[1]] };
  await expect(saveTeam(diff, grant)).rejects.toThrow('stale');
  const changed = await previewConfig(f.local, { ...f.selection,
    hosts: { ...f.selection.hosts, claude: { ...host('claude'), version: 'unsupported' } } });
  expect(changed.changes).toContainEqual({ owner: 'host', item: 'dev', state: 'unsupported' });
  expect(changed.blocked).toBe(true);
  expect(await readdir(f.preferences)).toEqual([]);
});

it('资源复核期间撤回运行资格，拒绝把原先的能力证明沿用到落盘', async () => {
  const f = await fixture();
  let allowed = true;
  let revoke = false;
  const selected = host('claude');
  const proof = selected.capabilitiesFor;
  selected.capabilitiesFor = (id, version) => allowed ? proof(id, version) : undefined;
  const selection = { ...f.selection, hosts: { ...f.selection.hosts, claude: selected },
    inventory: { ...f.selection.inventory!, verify: async () => { if (revoke) allowed = false; return true; } } };
  const diff = await previewConfig(f.pack, selection);
  const grant = await approveTeam(diff);
  revoke = true;
  await expect(saveTeam(diff, grant)).rejects.toThrow('stale');
  expect(await readdir(f.preferences)).toEqual([]);
});

it('批准后宿主选择变大或来源被替换时，保存前不调用越权读取器', async () => {
  const f = await fixture();
  const selection = { ...f.selection, agents: [...f.selection.agents] };
  const diff = await previewConfig(f.local, selection);
  const grant = await approveTeam(diff);
  selection.agents.push('pi');
  await expect(saveTeam(diff, grant)).rejects.toThrow('stale');
  expect(f.unselected).not.toHaveBeenCalled();
  const source = { ...f.pack };
  const second = await previewConfig(source, f.selection);
  const next = await approveTeam(second);
  source.read = vi.fn(async () => JSON.stringify(f.config));
  await expect(saveTeam(second, next)).rejects.toThrow('stale');
  expect(source.read).not.toHaveBeenCalled();
  expect(await readdir(f.preferences)).toEqual([]);
});

it('库中多余宿主未选中，不能为其发起宿主验证', async () => {
  const f = await fixture();
  const verify = vi.fn(async (_ref: ResourceRef, _revision: number) => true);
  f.inventory.resources.push({ ref: { ...tool, agent: 'pi' }, enabled: true, mounted: true });
  const diff = await previewConfig(f.pack, { ...f.selection, inventory: { ...f.selection.inventory!, verify } });
  expect(diff.blocked).toBe(false);
  expect(verify.mock.calls.map(([ref]) => ref.agent)).toEqual(['claude']);
});

it('重读期间权限回收时拒绝提交，审批不因后续权限恢复而复活', async () => {
  const f = await fixture();
  const selection = { ...f.selection, modelGroups: [...f.selection.modelGroups] };
  let revoke = false;
  selection.inventory = { ...selection.inventory!, verify: async () => {
    if (revoke) selection.modelGroups = [];
    return true;
  } };
  const diff = await previewConfig(f.pack, selection);
  const grant = await approveTeam(diff);
  revoke = true;
  await expect(saveTeam(diff, grant)).rejects.toThrow('stale');
  expect(selection.modelGroups).toEqual([]);
  selection.modelGroups = [...f.selection.modelGroups];
  await expect(saveTeam(diff, grant)).rejects.toThrow('denied');
  expect(await readdir(f.preferences)).toEqual([]);
});

it('相同版本不能悄悄替换内容，且冻结预览不影响来源对象', async () => {
  const f = await fixture();
  const diff = await previewConfig(f.pack, f.selection);
  expect(Object.isFrozen(diff.team.roles[0].permissions)).toBe(true);
  expect(Object.isFrozen(f.config.team)).toBe(false);
  await saveTeam(diff, await approveTeam(diff));
  f.config.team = { ...team, roles: [{ ...team.roles[0], modelGroup: 'next' }, team.roles[1]] };
  const second = await previewConfig(f.pack, f.selection);
  expect(second.blocked).toBe(true);
  await expect(approveTeam(second)).rejects.toThrow('blocked');
  expect(JSON.parse(await readFile(join(f.preferences, 'team.json'), 'utf8')).team).toEqual(team);
});

it.each(['package', 'local'] as const)('twoEntries：仅靠 %s 形成可编译的团队，不读另一入口', twoEntries);

it('取消、伪造、越范围及重复使用批准均不写，拒绝绕过显式确认', async () => {
  const f = await fixture();
  const diff = await previewConfig(f.pack, f.selection);
  f.confirm.mockResolvedValueOnce(false);
  await expect(approveTeam(diff)).rejects.toThrow('denied');
  const grant = await approveTeam(diff);
  await expect(saveTeam(diff, { ...grant })).rejects.toThrow('denied');
  await expect(saveTeam({ ...diff }, grant)).rejects.toThrow('denied');
  await expect(saveTeam(diff, grant)).rejects.toThrow('denied');
  expect(await readdir(f.preferences)).toEqual([]);
});

it('拒绝版本、额外命令、嵌套凭据、配置正文与自报的实际模型，不回显载荷', async () => {
  const { selection, config, local, preferences } = await fixture();
  const marker = `PRIVATE_${randomUUID()}`;
  for (const bad of [
    { ...config, schemaVersion: 2 }, { ...config, script: marker },
    { ...config, team: { ...team, roles: [{ ...team.roles[0], env: { token: marker } }] } },
    { ...config, team: { ...team, actualModelRef: marker } },
    { ...config, resources: [{ ...tool, config: { secret: marker } }] },
    { ...config, resources: [{ ...tool, id: 'serena-project' }] },
    { ...config, resources: [{ ...tool, id: '../private' }] }, { ...config, resources: [tool, tool] },
  ]) {
    await expect(previewConfig({ kind: 'package', read: async () => JSON.stringify(bad) }, selection))
      .rejects.toThrow(/^invalid-config$/);
  }
  const dirty = { ...local, hosts: { ...local.hosts,
    claude: async () => ({ project, roles: [team.roles[0]], resources: [], command: marker }) } };
  await expect(previewConfig(dirty, selection)).rejects.toThrow(/^invalid-config$/);
  expect(await readdir(preferences)).toEqual([]);
});

it('仅收本项目本宿主；无支持入口不假报已连接，缺少选择时不触达来源', async () => {
  const f = await fixture();
  const scoped = { ...f.selection, agents: ['claude'] as const };
  for (const data of [
    { project: { ...project, rootBindingId: 'elsewhere' }, roles: [team.roles[0]], resources: [] },
    { project, roles: [team.roles[1]], resources: [] }, { project, roles: [team.roles[0]], resources: [{ ...tool, agent: 'pi' }] },
  ]) {
    await expect(previewConfig({ ...f.local, hosts: { claude: async () => data } }, scoped)).rejects.toThrow('invalid-config');
  }
  await expect(previewConfig({ ...f.local, hosts: {} }, scoped)).rejects.toThrow('source-unavailable');
  await expect(previewConfig(f.local, { ...f.selection, agents: [] })).rejects.toThrow('invalid-config');
  expect(f.localRead).not.toHaveBeenCalled();
  await expect(previewConfig(f.pack, scoped)).rejects.toThrow('invalid-config');
});

it('角色、并行、权限上限和无执行根不可由导入包提升', async () => {
  const { config, selection, preferences } = await fixture();
  const [dev, check] = team.roles;
  for (const roles of [
    [dev, dev], [dev, { ...check, count: 3 }], [dev, { ...check, count: 0 }],
    [dev, { ...check, permissions: ['execute'] }], [dev, { ...check, maxPermissions: ['read', 'write'] }],
    [dev, { ...check, rootSafe: true }], [{ ...dev, rootSafe: true }, check],
    [dev, { ...check, instanceIds: ['dev-1', 'check-1'] }], [dev, { ...check, instanceIds: ['one'] }],
  ]) {
    const read = async () => JSON.stringify({ ...config, team: { ...team, roles } });
    await expect(previewConfig({ kind: 'package', read }, selection)).rejects.toThrow('invalid-config');
  }
  for (const parallelRoles of [[['dev', 'missing']], [['dev', 'dev']], [['dev', 'check'], ['check', 'dev']]]) {
    const read = async () => JSON.stringify({ ...config, team: { ...team, parallelRoles } });
    await expect(previewConfig({ kind: 'package', read }, selection)).rejects.toThrow('invalid-config');
  }
  expect(await readdir(preferences)).toEqual([]);
});

it('区分指定工具的缺失、未验证、不支持、不可迁移和策略冲突；外部资源绝不代写', async () => {
  const f = await fixture();
  for (const [state, resources] of [
    ['missing', []], ['registered', [{ ref: tool, enabled: true, mounted: false }]],
    ['unsupported', [{ ref: tool, enabled: false, mounted: true }]],
    ['conflict', [{ ref: { ...tool, perCallApproval: false }, enabled: true, mounted: true }]],
  ] as const) {
    const source = { discover: async () => ({ revision: 1, resources }), verify: async () => true };
    const diff = await previewConfig(f.pack, { ...f.selection, inventory: source });
    expect(diff.changes).toContainEqual({ owner: 'magpie', state, item: 'mcp:db:claude' });
    expect(diff.blocked).toBe(true);
    await expect(approveTeam(diff)).rejects.toThrow('blocked');
  }
  const unavailable = await previewConfig(f.pack, { ...f.selection, inventory: undefined, hosts: {}, modelGroups: [] });
  expect(unavailable.changes.map(row => row.state)).toEqual(expect.arrayContaining(['missing', 'disconnected']));
  expect(unavailable.blocked).toBe(true);
  f.inventory.resources[0].ref = f.config.resources[0] = { ...tool, localOnly: true };
  const nonportable = await previewConfig(f.pack, f.selection);
  expect(nonportable.changes).toContainEqual({ owner: 'magpie', state: 'nonportable', item: 'mcp:db:claude' });
  expect(nonportable.blocked).toBe(true);
  expect(f.confirm).not.toHaveBeenCalled();
  expect(await readdir(f.preferences)).toEqual([]);
});

it('同一预览重复确认并发保存最多一次，变更后需重审且旧运行固定原版本', async () => {
  const f = await fixture();
  const preview = await previewConfig(f.pack, f.selection);
  const approvals = await Promise.all([approveTeam(preview), approveTeam(preview)]);
  const writes = await Promise.allSettled(approvals.map(approval => saveTeam(preview, approval)));
  expect(writes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  const options = { workspaceRoots: { binding: f.root } };
  const run = compileRun(flow, preview.team, project, 'local', options);
  f.config.team = { ...team, version: 'v2', roles: [{ ...team.roles[0], modelGroup: 'next' }, team.roles[1]] };
  const diff = await previewConfig(f.pack, f.selection);
  expect(diff.changes).toContainEqual({ owner: 'baton', state: 'conflict', item: 'sample' });
  expect(diff.previous?.team).toEqual(team);
  const updated = await saveTeam(diff, await approveTeam(diff));
  expect(run.versions.teamVersion).toBe('v1');
  expect(run.units[0].modelGroup).toBe('code');
  expect(compileRun(flow, updated, project, 'local', options).units[0].modelGroup).toBe('next');
});

it('预览后来源、绑定、资源修订或目标变化必须拒绝，前版保持不变', async () => {
  for (const change of ['source', 'project', 'resource', 'destination']) {
    const f = await fixture();
    const current = { ...f.selection, project: { ...project } };
    const first = await previewConfig(f.pack, current);
    await saveTeam(first, await approveTeam(first));
    const path = join(f.preferences, 'team.json');
    f.config.team = { ...team, version: 'v2' };
    const diff = await previewConfig(f.pack, current);
    const grant = await approveTeam(diff);
    if (change === 'source') f.config.team = { ...team, version: 'other' };
    if (change === 'project') current.project = { ...project, rootBindingId: 'other' };
    if (change === 'resource') f.inventory.revision++;
    if (change === 'destination') await writeFile(path, 'unrelated');
    const before = await readFile(path);
    await expect(saveTeam(diff, grant)).rejects.toThrow('stale');
    expect(await readFile(path)).toEqual(before);
  }
});

it('不跟随偏好文件软链或写入权限异常的目录', async () => {
  const f = await fixture();
  const outside = join(f.root, 'unrelated');
  await writeFile(outside, 'keep');
  await symlink(outside, join(f.preferences, 'team.json'));
  await expect(previewConfig(f.pack, f.selection)).rejects.toThrow('unsafe-preferences');
  await chmod(f.preferences, 0o755);
  await expect(previewConfig(f.local, f.selection)).rejects.toThrow('unsafe-preferences');
  expect(await readFile(outside, 'utf8')).toBe('keep');
});
