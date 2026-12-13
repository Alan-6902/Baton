import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Approval, ProjectRef } from '../contracts.js';

export type GraphStatus = 'not-installed' | 'command-unavailable' | 'unverified' | 'missing' | 'stale'
  | 'unqueryable' | 'queryable' | 'unsafe-index' | 'failed';
export type GraphCommand = readonly ['extract', '.', '--code-only'] | readonly ['update', '.'];
export interface GraphPreview {
  readonly project: ProjectRef;
  readonly action: 'extract-code' | 'update';
  readonly files: number;
  readonly head: string;
}
export interface GraphTools {
  query(root: string): Promise<unknown>;
  confirm(preview: GraphPreview): Promise<boolean>;
  run(root: string, args: GraphCommand): Promise<unknown>;
}

export interface GraphFacts {
  readonly root: string;
  readonly identity: string;
  readonly head: string;
  readonly files: number;
  readonly headTime: number;
  readonly toolRevision: string;
}

const commands: Readonly<Record<GraphPreview['action'], GraphCommand>> = Object.freeze({
  'extract-code': Object.freeze(['extract', '.', '--code-only'] as const),
  update: Object.freeze(['update', '.'] as const),
});
const queryResult = z.strictObject({ root: z.string(), matched: z.boolean() });
const receipt = z.strictObject({ root: z.string(), exit: z.number().int() });
const preparing = new Set<string>();
interface Plan {
  preview: GraphPreview;
  fingerprint: string;
  root: string;
  tools: GraphTools;
  current: () => Promise<boolean>;
  execute: () => Promise<GraphStatus>;
}
const plans = new WeakMap<ProjectRef, Plan>();
const grants = new WeakMap<Approval, Plan>();

async function indexOf({ root, headTime }: GraphFacts) {
  const dir = join(root, 'graphify-out');
  const info = (path: string) => lstat(path, { bigint: true }).catch(error => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  const folder = await info(dir);
  if (!folder) return { state: 'missing' as const };
  if (!folder.isDirectory()) return { state: 'unsafe-index' as const };
  const directory = `${folder.dev}:${folder.ino}`;
  const file = await info(join(dir, 'graph.json'));
  if (!file) return { state: 'missing' as const, directory };
  if (!file.isFile() || file.nlink !== 1n) return { state: 'unsafe-index' as const };
  const stamp = `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`;
  return { directory, stamp, state: file.mtimeMs < BigInt(headTime) ? 'stale' as const : 'fresh' as const };
}

// 没有默认命令执行器。适配器只能接收当前规范根和固定参数，不能从配置包提供命令。
export async function inspectGraph(
  project: ProjectRef, facts: GraphFacts, tools: GraphTools, validate: () => Promise<boolean>,
): Promise<GraphStatus> {
  const { root, files, head } = facts;
  const { query, confirm, run } = tools;
  const current = async () => await validate() && run === tools.run && query === tools.query && confirm === tools.confirm;
  const verify = async (index: Awaited<ReturnType<typeof indexOf>>): Promise<GraphStatus> => {
    if (index.state !== 'fresh') return index.state;
    try {
      const result = queryResult.safeParse(await query.call(tools, root));
      if (!result.success || !result.data.matched || result.data.root !== root) return 'unqueryable';
      return await current() && isDeepStrictEqual(index, await indexOf(facts)) ? 'queryable' : 'unverified';
    } catch {
      return 'unqueryable';
    }
  };
  const index = await indexOf(facts);
  if (index.state !== 'missing' && index.state !== 'stale') return verify(index);
  if (typeof query !== 'function' || typeof confirm !== 'function' || typeof run !== 'function') return index.state;
  const action = index.state === 'missing' ? 'extract-code' : 'update';
  const preview: GraphPreview = Object.freeze({ project, files, head, action });
  const fingerprint = createHash('sha256').update(JSON.stringify({ preview, facts, index })).digest('hex');
  plans.set(project, {
    preview, fingerprint, root, tools,
    current: async () => await current() && isDeepStrictEqual(index, await indexOf(facts)),
    async execute() {
      const response = receipt.safeParse(await run.call(tools, root, commands[action]));
      if (!response.success || response.data.root !== root || !await current()) return 'unverified';
      if (response.data.exit !== 0) return 'failed';
      return verify(await indexOf(facts));
    },
  });
  return index.state;
}

export async function approveGraph(project: ProjectRef): Promise<Approval> {
  const plan = plans.get(project);
  if (!plan) throw new Error('not-actionable');
  if (!await plan.current().catch(() => false)) throw new Error('stale');
  let approved = false;
  try {
    approved = await plan.tools.confirm(plan.preview) === true;
  } catch {
    // 不传播外部诊断或将失联当作确认。
  }
  if (!approved) throw new Error('denied');
  if (plans.get(project) !== plan || !await plan.current().catch(() => false)) throw new Error('stale');
  const grant = Object.freeze({ action: plan.preview.action, target: project.rootBindingId, fingerprint: plan.fingerprint });
  grants.set(grant, plan);
  return grant;
}

export async function prepareGraph(project: ProjectRef, approval: Approval): Promise<GraphStatus> {
  const plan = grants.get(approval);
  grants.delete(approval);
  if (!plan || plan !== plans.get(project)) throw new Error('denied');
  if (preparing.has(plan.root)) throw new Error('stale');
  preparing.add(plan.root);
  try {
    if (!await plan.current().catch(() => false)) throw new Error('stale');
    plans.delete(project);
    return await plan.execute().catch(() => 'unverified' as const);
  } finally {
    preparing.delete(plan.root);
  }
}
