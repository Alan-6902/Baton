import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, symlink, utimes, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { approveGraph, prepareGraph, type GraphCommand, type GraphPreview } from '../../src/workbench/tools/graphify.js';
import { planInstall, type ToolId } from '../../src/workbench/tools/install.js';
import { probeProject, type ProjectAccess } from '../../src/workbench/tools/project.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rename(root, join(homedir(), '.Trash', `${basename(root)}-${randomUUID()}`));
});

const headTime = 1_700_000_000_000;
const graphFile = (root: string) => join(root, 'graphify-out', 'graph.json');

async function graphFixture(root: string, time = headTime) {
  await mkdir(join(root, 'graphify-out'), { recursive: true });
  await writeFile(graphFile(root), JSON.stringify({ root, nodes: ['Sample'] }));
  await utimes(graphFile(root), time / 1000, time / 1000);
}

async function workspace() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'bt-project-')));
  roots.push(dir);
  const main = join(dir, 'main', 'same-name');
  const linked = join(dir, 'other', 'same-name');
  await mkdir(join(main, '.git'), { recursive: true });
  await mkdir(linked, { recursive: true });
  await writeFile(join(linked, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'branch')}\n`);
  return { dir, main, linked };
}

function fixture(root: string) {
  const facts = { root, head: 'abcd', headTime, files: 42, graphify: 'available', toolRevision: 'fixture-1' };
  const inspect = vi.fn(async (_path: string) => ({ ...facts }));
  const confirm = vi.fn(async (_preview: GraphPreview) => true);
  const query = vi.fn(async (path: string) => {
    const data = JSON.parse(await readFile(graphFile(path), 'utf8'));
    return { root: data.root, matched: data.nodes.includes('Sample') };
  });
  const run = vi.fn(async (path: string, _args: GraphCommand) => {
    await graphFixture(path, facts.headTime);
    return { root: path, exit: 0 };
  });
  const command = vi.fn(async (id: string) => id === 'tmux' ? 'missing' : 'available');
  const access: ProjectAccess = { root, projectId: 'demo', agents: ['claude'], required: ['claude'],
    inspect, command, graph: { run, confirm, query } };
  return { access, facts, inspect, confirm, query, run, command };
}

async function perRoot() {
  const { main, linked } = await workspace();
  await graphFixture(main);
  const first = fixture(main);
  const second = fixture(linked);
  const a = await probeProject(main, first.access);
  const b = await probeProject(linked, second.access);
  expect(a.state).toBe('checked');
  expect(a.project?.rootBindingId).not.toBe(b.project?.rootBindingId);
  expect([a.graph, b.graph]).toEqual(['queryable', 'missing']);
  expect(first.query).toHaveBeenCalledWith(main);
  expect(second.query).not.toHaveBeenCalled();
  expect(second.run).not.toHaveBeenCalled();
  expect(second.confirm).not.toHaveBeenCalled();
  const grant = await approveGraph(b.project!);
  expect(second.confirm).toHaveBeenCalledWith(expect.objectContaining({ project: b.project, action: 'extract-code' }));
  expect(second.run).not.toHaveBeenCalled();
  expect(await prepareGraph(b.project!, grant)).toBe('queryable');
  expect(second.run.mock.calls).toEqual([[linked, ['extract', '.', '--code-only']]]);
  expect(second.query.mock.calls).toEqual([[linked]]);
  expect(JSON.parse(await readFile(graphFile(main), 'utf8')).root).toBe(main);
  await expect(prepareGraph(b.project!, grant)).rejects.toThrow('denied');
  await expect(approveGraph(a.project!)).rejects.toThrow('not-actionable');
}

it('缺少核验查询入口不准启动准备；确认期间替换工具也不执行', async () => {
  const { main } = await workspace();
  const f = fixture(main);
  const incomplete = { ...f.access, graph: { ...f.access.graph, query: undefined } } as unknown as ProjectAccess;
  const missing = await probeProject(main, incomplete);
  await expect(approveGraph(missing.project!)).rejects.toThrow('not-actionable');
  const live = await probeProject(main, f.access);
  const replacement = vi.fn(f.run);
  f.confirm.mockImplementationOnce(async () => {
    f.access.graph.run = replacement;
    return true;
  });
  await expect(approveGraph(live.project!)).rejects.toThrow('stale');
  expect(f.run).not.toHaveBeenCalled();
  expect(replacement).not.toHaveBeenCalled();
});

it('非零、错误目标、成功未产图及图更新后提交漂移都不能判定为可查询', async () => {
  const { main } = await workspace();
  const f = fixture(main);
  f.run.mockResolvedValueOnce({ root: main, exit: 0 });
  const before = await probeProject(main, f.access);
  expect(await prepareGraph(before.project!, await approveGraph(before.project!))).toBe('missing');
  const changed = await probeProject(main, f.access);
  f.run.mockImplementationOnce(async root => {
    await graphFixture(root);
    f.facts.head = 'later';
    return { root, exit: 0 };
  });
  expect(await prepareGraph(changed.project!, await approveGraph(changed.project!))).toBe('unverified');
  expect(f.query).not.toHaveBeenCalled();
});

it('同一路径的 linked 标记被原地改写时，旧批准不能继续建图', async () => {
  const { linked } = await workspace();
  const f = fixture(linked);
  const report = await probeProject(linked, f.access);
  const grant = await approveGraph(report.project!);
  await writeFile(join(linked, '.git'), 'gitdir: ../changed\n');
  await expect(prepareGraph(report.project!, grant)).rejects.toThrow('stale');
  expect(f.run).not.toHaveBeenCalled();
});

it('未安装时无需编造工具版本；没有版本证据的可用命令不能获得写入资格', async () => {
  const { main } = await workspace();
  const f = fixture(main);
  const inspect = async () => ({ root: main, files: 42, head: 'abcd', headTime, graphify: f.facts.graphify });
  f.facts.graphify = 'not-installed';
  expect((await probeProject(main, { ...f.access, inspect })).graph).toBe('not-installed');
  f.facts.graphify = 'available';
  const report = await probeProject(main, { ...f.access, inspect });
  expect(report.graph).toBe('unverified');
  expect(f.run).not.toHaveBeenCalled();
});

it('未证实的工具状态不回显诊断，读取中替换命令探针时不调用新入口', async () => {
  const { main } = await workspace();
  const f = fixture(main);
  const malformed = { ...f.access, inventory: { state: 'PRIVATE' } } as unknown as ProjectAccess;
  const report = await probeProject(main, malformed);
  expect(JSON.stringify(report).includes('PRIVATE')).toBe(false);
  const unrelated = vi.fn(async () => 'available');
  f.command.mockImplementationOnce(async () => {
    f.access.command = unrelated;
    return 'missing';
  });
  expect((await probeProject(main, f.access)).state).toBe('unverified');
  expect(unrelated).not.toHaveBeenCalled();
});

it('相同图路径在查询时被替换，或者运行回执归属错误，不证明已可用', async () => {
  const { main, dir } = await workspace();
  const f = fixture(main);
  const report = await probeProject(main, f.access);
  f.run.mockResolvedValueOnce({ root: dir, exit: 0 });
  expect(await prepareGraph(report.project!, await approveGraph(report.project!))).toBe('unverified');
  expect(f.query).not.toHaveBeenCalled();
  await graphFixture(main);
  f.query.mockImplementationOnce(async path => {
    await rename(graphFile(path), join(dir, 'old-graph'));
    await graphFixture(path);
    return { root: path, matched: true };
  });
  expect((await probeProject(main, f.access)).graph).toBe('unverified');
});

it('非 Git 的 Serena 项目标记也只允许私有样例按原根检查，不启用 Serena', async () => {
  const { dir } = await workspace();
  await mkdir(join(dir, '.serena'));
  await writeFile(join(dir, '.serena', 'project.yml'), 'project_name: temporary');
  const f = fixture(dir);
  const report = await probeProject(dir, { ...f.access, inventory: { state: 'disconnected' } });
  expect(report.state).toBe('checked');
  expect(report.tools).toContainEqual(expect.objectContaining({ id: 'serena', state: 'unverified' }));
  expect(report.tools).toContainEqual(expect.objectContaining({ id: 'magpie', state: 'disconnected' }));
  expect(f.run).not.toHaveBeenCalled();
});

it('perRoot：主检出与同名 linked worktree 有各自绑定和图，只改变获准根', perRoot);

it('未选定项目、相对路径、非项目根、其他目录和伪造元数据不能触发工具', async () => {
  const { dir, main, linked } = await workspace();
  const f = fixture(main);
  expect((await probeProject(main)).state).toBe('unverified');
  expect((await probeProject('.', f.access)).state).toBe('invalid-root');
  expect((await probeProject(dir, fixture(dir).access)).state).toBe('invalid-root');
  expect((await probeProject(linked, f.access)).state).toBe('wrong-root');
  expect(f.inspect).not.toHaveBeenCalled();
  f.facts.root = linked;
  expect((await probeProject(main, f.access)).state).toBe('unverified');
  f.facts.root = main;
  f.facts.files = -1;
  expect((await probeProject(main, f.access)).state).toBe('unverified');
  expect(f.command).not.toHaveBeenCalled();
  expect(f.run).not.toHaveBeenCalled();
});

it('同根别名得到同一绑定，确认后别名跳到另一根就拒绝', async () => {
  const { dir, main, linked } = await workspace();
  const alias = join(dir, 'alias');
  await symlink(main, alias);
  const f = fixture(main);
  const a = await probeProject(main, f.access);
  const b = await probeProject(alias, f.access);
  expect(b.project).toEqual(a.project);
  const grant = await approveGraph(b.project!);
  await rename(alias, join(dir, 'old-alias'));
  await symlink(linked, alias);
  await expect(prepareGraph(b.project!, grant)).rejects.toThrow('stale');
  expect(f.run).not.toHaveBeenCalled();
});

it('30000 可预览，30001 阻断且不调用任何工具', async () => {
  const { main } = await workspace();
  const f = fixture(main);
  f.facts.files = 30_001;
  expect(await probeProject(main, f.access)).toMatchObject({ state: 'over-limit', files: 30_001 });
  expect(f.command).not.toHaveBeenCalled();
  expect(f.query).not.toHaveBeenCalled();
  f.facts.files = 30_000;
  expect(await probeProject(main, f.access)).toMatchObject({ state: 'checked', files: 30_000, graph: 'missing' });
  expect(f.run).not.toHaveBeenCalled();
});

it('无命令、仅命令可用、无图、陈旧、不可查询和状态未知分别判定', async () => {
  const { main } = await workspace();
  const f = fixture(main);
  for (const status of ['not-installed', 'unverified', 'command-unavailable']) {
    f.facts.graphify = status;
    const report = await probeProject(main, f.access);
    expect(report.graph).toBe(status);
    await expect(approveGraph(report.project!)).rejects.toThrow('not-actionable');
  }
  f.facts.graphify = 'available';
  const missing = await probeProject(main, f.access);
  expect(missing.tools).toContainEqual(expect.objectContaining({ id: 'graphifyy', state: 'available' }));
  expect(missing.graph).toBe('missing');
  await graphFixture(main, headTime - 1_000);
  expect((await probeProject(main, f.access)).graph).toBe('stale');
  expect(f.query).not.toHaveBeenCalled();
  await graphFixture(main);
  f.query.mockResolvedValueOnce({ root: main, matched: false }).mockResolvedValueOnce({ root: 'other', matched: true });
  for (let i = 0; i < 2; i++) {
    const bad = await probeProject(main, f.access);
    expect(bad.graph).toBe('unqueryable');
    await expect(approveGraph(bad.project!)).rejects.toThrow('not-actionable');
  }
  expect(f.run).not.toHaveBeenCalled();
});

it('过期图只准 update；命令退出成功不等于核验查询通过', async () => {
  const { main } = await workspace();
  await graphFixture(main, headTime - 1_000);
  const f = fixture(main);
  const report = await probeProject(main, f.access);
  const approval = await approveGraph(report.project!);
  f.query.mockRejectedValueOnce(new Error('PRIVATE'));
  expect(await prepareGraph(report.project!, approval)).toBe('unqueryable');
  expect(f.run.mock.calls).toEqual([[main, ['update', '.']]]);
  expect(f.query).toHaveBeenCalledOnce();
});

it('取消、伪造审批和跨根复用均不执行，错误尝试也消费原批准', async () => {
  const { main, linked } = await workspace();
  const f = fixture(main);
  const a = await probeProject(main, f.access);
  const b = await probeProject(linked, fixture(linked).access);
  f.confirm.mockResolvedValueOnce(false);
  await expect(approveGraph(a.project!)).rejects.toThrow('denied');
  const grant = await approveGraph(a.project!);
  await expect(prepareGraph(a.project!, { ...grant })).rejects.toThrow('denied');
  await expect(prepareGraph(b.project!, grant)).rejects.toThrow('denied');
  await expect(prepareGraph(a.project!, grant)).rejects.toThrow('denied');
  expect(f.run).not.toHaveBeenCalled();
});

it.each(['head', 'files', 'tool', 'graph', 'operation', 'root'])('审批后 %s 改变，不允许换目标或盲目继续', async change => {
  const { main, dir } = await workspace();
  const f = fixture(main);
  const report = await probeProject(main, f.access);
  const grant = await approveGraph(report.project!);
  const replacement = vi.fn(f.run);
  if (change === 'head') f.facts.head = 'new';
  if (change === 'files') f.facts.files++;
  if (change === 'tool') f.facts.toolRevision = 'fixture-2';
  if (change === 'graph') await graphFixture(main, headTime - 1_000);
  if (change === 'operation') f.access.graph.run = replacement;
  if (change === 'root') {
    await rename(main, join(dir, 'retired'));
    await mkdir(join(main, '.git'), { recursive: true });
  }
  await expect(prepareGraph(report.project!, grant)).rejects.toThrow('stale');
  expect(f.run).not.toHaveBeenCalled();
  expect(replacement).not.toHaveBeenCalled();
});

it('拒绝跟随图目录、图文件或项目标识软链，不查询其他根', async () => {
  const { main, linked } = await workspace();
  await graphFixture(linked);
  await symlink(join(linked, 'graphify-out'), join(main, 'graphify-out'));
  const f = fixture(main);
  const bad = await probeProject(main, f.access);
  expect(bad.graph).toBe('unsafe-index');
  await expect(approveGraph(bad.project!)).rejects.toThrow('not-actionable');
  await rename(join(main, 'graphify-out'), join(main, 'alias'));
  await mkdir(join(main, 'graphify-out'));
  await symlink(graphFile(linked), graphFile(main));
  expect((await probeProject(main, f.access)).graph).toBe('unsafe-index');
  await rename(join(main, '.git'), join(main, 'old'));
  await symlink(join(linked, '.git'), join(main, '.git'));
  expect((await probeProject(main, f.access)).state).toBe('invalid-root');
  expect(f.query).not.toHaveBeenCalled();
  expect(f.run).not.toHaveBeenCalled();
});

it('同一实际根两次确认并发只写一次；非零退出不补发或回退', async () => {
  const { main } = await workspace();
  const f = fixture(main);
  const a = await probeProject(main, f.access);
  const b = await probeProject(main, f.access);
  const grants = await Promise.all([approveGraph(a.project!), approveGraph(b.project!)]);
  f.run.mockResolvedValue({ root: main, exit: 1 });
  const results = await Promise.allSettled([prepareGraph(a.project!, grants[0]), prepareGraph(b.project!, grants[1])]);
  expect(results.filter(r => r.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: 'failed' }]);
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.query).not.toHaveBeenCalled();
});

it('只检查选择的 CLI，可选项缺失不锁全局，Serena 和作者流程不假报就绪', async () => {
  const { main } = await workspace();
  const f = fixture(main);
  const report = await probeProject(main, f.access);
  expect(report.tools.map(t => t.id).sort()).toEqual(['claude', 'graphifyy', 'magpie', 'serena', 'tmux']);
  expect(report.tools).toContainEqual(expect.objectContaining({ id: 'tmux', state: 'missing', required: false }));
  expect(report.tools).toContainEqual(expect.objectContaining({ id: 'serena', state: 'unverified' }));
  expect(report.tools).toContainEqual(expect.objectContaining({ id: 'magpie', state: 'unverified' }));
  expect(report.workflow).toBe('unverified');
  expect(report.blockers).toEqual([]);
  expect(f.command.mock.calls.map(([id]) => id).sort()).toEqual(['claude', 'tmux']);
  const required = await probeProject(main, { ...f.access, required: ['graphifyy', 'tmux', 'serena'] });
  expect(required.blockers.slice().sort()).toEqual(['graphifyy', 'serena', 'tmux']);
  expect(f.run).not.toHaveBeenCalled();
});

it('固定准备入口只给预览，不接受命令、路径或任意工具', () => {
  for (const id of ['graphifyy', 'serena', 'magpie', 'tmux', 'claude', 'codex', 'pi', 'agy'] as const) {
    const preview = planInstall(id);
    expect(preview).toMatchObject({ id, requiresApproval: true, state: 'preview' });
    expect(preview.guidance.length).toBeGreaterThan(0);
    expect(preview).not.toHaveProperty('command');
    expect(preview).not.toHaveProperty('run');
  }
  for (const bad of ['../graphify', 'tmux;echo', 'constructor', '__proto__']) {
    expect(() => planInstall(bad as ToolId)).toThrow('unsupported-tool');
  }
});
