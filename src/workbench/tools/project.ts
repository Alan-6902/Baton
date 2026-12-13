import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { projectSchema } from '../config/discover.js';
import type { ProjectRef } from '../contracts.js';
import { runIdSchema as id } from '../ipc.js';
import type { Inventory } from '../resources/magpie.js';
import { CLI_IDS, type CliId } from '../schedule/types.js';
import { inspectReadOnly, type SerenaFacts, type SerenaReadOnlyAccess } from '../serena/inventory.js';
import { inspectGraph, type GraphStatus, type GraphTools } from './graphify.js';
import type { ToolId } from './install.js';

// 只接受服务侧明确选定的规范根和受控元信息入口，无默认宿主扫描或写入后端。
export interface ProjectAccess {
  readonly root: string;
  readonly projectId: string;
  readonly agents: readonly CliId[];
  readonly required: readonly ToolId[];
  readonly inventory?: Pick<Inventory, 'state'>;
  readonly serena?: SerenaReadOnlyAccess;
  inspect(root: string): Promise<unknown>;
  command(id: CliId | 'tmux'): Promise<unknown>;
  readonly graph: GraphTools;
}

type ToolState = 'available' | 'missing' | 'unverified' | 'unsupported' | 'disconnected';
export interface ProjectReadiness {
  readonly state: 'invalid-root' | 'wrong-root' | 'over-limit' | 'unverified' | 'checked';
  readonly project?: ProjectRef;
  readonly files?: number;
  readonly graph: GraphStatus;
  readonly workflow: 'unverified';
  readonly tools: readonly { id: ToolId; state: ToolState; required: boolean }[];
  readonly blockers: readonly ToolId[];
  readonly serena?: SerenaFacts;
}

function mapSerenaToolState(facts: SerenaFacts): ToolState {
  if (facts.overall === 'ready') return 'available';
  if (facts.overall === 'not-registered') return 'missing';
  if (facts.overall === 'stopped' || facts.overall === 'offline-volume') return 'disconnected';
  if (facts.overall === 'degraded' && facts.admission.state === 'registered'
    && (facts.process.state === 'stopped' || facts.hostConnection.state === 'disconnected' || facts.hostConnection.state === 'mismatched')) {
    return 'disconnected';
  }
  return 'unverified';
}

const MAX_PROJECT_FILES = 30_000;
const builtins = ['graphifyy', 'serena', 'magpie', 'tmux'] as const;
const stamp = z.number().int().safe().nonnegative();
// inspect 是已选根的只读计量接口：跟踪文件加未忽略文件，不接受载荷或命令行。
const factsSchema = z.strictObject({
  root: z.string(), files: stamp, head: id, headTime: stamp,
  graphify: z.enum(['available', 'not-installed', 'command-unavailable', 'unverified']),
  toolRevision: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/).optional(),
});

function blocked(state: ProjectReadiness['state'], files?: number): ProjectReadiness {
  return { state, files, graph: 'unverified', workflow: 'unverified', tools: [], blockers: [] };
}

async function identify(input: string, selected: string) {
  if (!isAbsolute(input) || input.includes('\0')) return 'invalid-root';
  const root = await realpath(input);
  if (root !== selected) return 'wrong-root';
  const home = homedir();
  if (dirname(root) === root || [home, join(home, 'Desktop'), join(home, 'Downloads'), join(home, 'cache')].includes(root)) {
    return 'invalid-root';
  }
  const dir = await lstat(root, { bigint: true });
  if (!dir.isDirectory()) return 'invalid-root';
  const git = await lstat(join(root, '.git'), { bigint: true }).catch(error => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  let marker = git;
  if (marker) {
    if (!marker.isDirectory() && !(marker.isFile() && marker.size > 0n && marker.nlink === 1n)) return 'invalid-root';
  } else {
    if (!(await lstat(join(root, '.serena'))).isDirectory()) return 'invalid-root';
    marker = await lstat(join(root, '.serena', 'project.yml'), { bigint: true });
    if (!marker.isFile() || marker.nlink !== 1n) return 'invalid-root';
  }
  // linked worktree 的 .git 可以在同一 inode 上改写；只核实元信息，不读取指向的其他目录。
  const version = marker.isFile() ? `${marker.size}:${marker.mtimeNs}:${marker.ctimeNs}` : 'directory';
  return { root, identity: `${dir.dev}:${dir.ino}:${marker.dev}:${marker.ino}:${version}` };
}

async function commandStatus(access: ProjectAccess, tool: CliId | 'tmux'): Promise<ToolState> {
  try {
    const state = await access.command(tool);
    if (state === 'available' || state === 'missing' || state === 'unsupported') return state;
  } catch {
    // 无法核验不是未安装，也不向窗口回显异常。
  }
  return 'unverified';
}

export async function probeProject(root: string, access?: ProjectAccess): Promise<ProjectReadiness> {
  if (!access) return blocked('unverified');
  const { root: selected, projectId, inspect, command, graph: owner, serena: serenaAccess } = access;
  const location = await identify(root, selected).catch(() => 'invalid-root' as const);
  if (typeof location === 'string') return blocked(location);
  const agents = z.array(z.enum(CLI_IDS)).safeParse(access.agents);
  if (!agents.success || new Set(agents.data).size !== agents.data.length) return blocked('unverified');
  const tools: ToolId[] = [...builtins, ...agents.data];
  const required = [...access.required];
  if (required.some(item => !tools.includes(item))) return blocked('unverified');
  const rootBindingId = `root-${createHash('sha256').update(selected).digest('hex')}`;
  const parsed = projectSchema.safeParse({ projectId, rootBindingId });
  if (!parsed.success) return blocked('unverified');
  const project = Object.freeze(parsed.data);
  const current = () => access.root === selected && access.projectId === projectId && access.inspect === inspect
    && access.command === command && access.graph === owner && access.serena === serenaAccess
    && isDeepStrictEqual(access.agents, agents.data) && isDeepStrictEqual(access.required, required);
  async function measure() {
    if (!current() || !isDeepStrictEqual(await identify(root, selected), location)) return;
    const result = factsSchema.safeParse(await inspect.call(access, selected));
    if (result.success && result.data.root === selected && current()
      && isDeepStrictEqual(await identify(root, selected), location)) return result.data;
  }
  const facts = await measure().catch(() => undefined);
  if (!facts) return blocked('unverified');
  if (facts.files > MAX_PROJECT_FILES) return blocked('over-limit', facts.files);
  const inventory = access.inventory?.state;
  const states = new Map<ToolId, ToolState>();
  states.set('serena', 'unverified');
  states.set('magpie', inventory === 'connected' ? 'available'
    : inventory === 'disconnected' || inventory === 'unsupported' ? inventory : 'unverified');
  states.set('graphifyy', facts.graphify === 'not-installed' ? 'missing'
    : facts.graphify === 'command-unavailable' ? 'unsupported' : facts.graphify);
  for (const tool of ['tmux', ...agents.data] as const) {
    if (!current()) return blocked('unverified');
    states.set(tool, await commandStatus(access, tool));
  }
  const validate = async () => isDeepStrictEqual(await measure(), facts);
  if (!await validate().catch(() => false)) return blocked('unverified');
  let graph: GraphStatus = 'unverified';
  if (facts.graphify !== 'available') graph = facts.graphify;
  else if (facts.toolRevision) {
    const context = { ...facts, toolRevision: facts.toolRevision, identity: location.identity };
    graph = await inspectGraph(project, context, owner, validate).catch(() => 'unverified' as const);
  }
  let serenaFacts: SerenaFacts | undefined;
  if (serenaAccess !== undefined) {
    if (!current()) return blocked('unverified');
    serenaFacts = await inspectReadOnly(selected, serenaAccess).catch(() => undefined);
    if (!current() || !await validate().catch(() => false)) return blocked('unverified');
    if (serenaFacts) {
      states.set('serena', mapSerenaToolState(serenaFacts));
    }
  }
  if (!current()) return blocked('unverified');
  return {
    state: 'checked', project, files: facts.files, graph, workflow: 'unverified',
    tools: tools.map(id => ({ id, state: states.get(id)!, required: required.includes(id) })),
    blockers: required.filter(id => id === 'graphifyy' ? graph !== 'queryable' : states.get(id) !== 'available'),
    ...(serenaFacts ? { serena: serenaFacts } : {}),
  };
}
