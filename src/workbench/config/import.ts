import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ProjectRef } from '../contracts.js';
import { capabilitiesFor } from '../execution/capabilities.js';
import type { SessionHost } from '../execution/claude.js';
import { readInventory, resourceKey, type InventorySource, type ResourceRef } from '../resources/magpie.js';
import type { CliId, Permission, Team } from '../schedule/types.js';
import { checkPrivateDirectory, readPrivateFile } from '../storage.js';
import { collectLocal, declaration, projectSchema, scopeSchema, type LocalSource } from './discover.js';

export type Source = { readonly kind: 'package'; read(): Promise<string> } | LocalSource;

// 由持有项目绑定的服务提供，配置声明本身不能指定来源、授权上限和偏好目录。
export interface Selection {
  readonly project: ProjectRef;
  readonly agents: readonly CliId[];
  readonly policies: readonly {
    readonly roleId: string;
    readonly cli: CliId;
    readonly maxCount: number;
    readonly permissions: readonly Permission[];
    readonly requiresRootSafe?: boolean;
  }[];
  readonly hosts: Partial<Record<CliId, SessionHost>>;
  readonly modelGroups: readonly string[];
  readonly inventory?: InventorySource;
  readonly preferences: string;
  confirm(diff: ConfigDiff): Promise<boolean>;
}

interface Change {
  readonly owner: 'baton' | 'magpie' | 'host';
  readonly item: string;
  readonly state: 'new' | 'unchanged' | 'conflict' | 'verified' | 'missing' | 'registered' | 'applied'
    | 'unsupported' | 'disconnected' | 'nonportable';
}

export interface ConfigDiff {
  readonly source: Source['kind'];
  readonly project: ProjectRef;
  readonly team: Team;
  readonly resources: readonly ResourceRef[];
  readonly previous?: { team: Team; resources: readonly ResourceRef[] };
  readonly changes: readonly Change[];
  readonly actualModel: 'unconfirmed';
  readonly blocked: boolean;
}

const storedConfig = declaration.extend({ project: projectSchema });
const previews = new WeakMap<ConfigDiff, {
  source: Source; selection: Selection; file: string; fingerprint: string; current: () => boolean;
}>();

export function previewContext(diff: ConfigDiff) {
  return previews.get(diff);
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const field of Object.values(value)) freeze(field);
    Object.freeze(value);
  }
  return value;
}

async function preferences(directory: string, project: ProjectRef) {
  try {
    if (!isAbsolute(directory)) throw new Error();
    await checkPrivateDirectory(directory);
    const root = await realpath(directory);
    const file = join(root, 'team.json');
    const { dev, ino } = await stat(root, { bigint: true });
    const key = `${dev}:${ino}`;
    const data = await readPrivateFile(file).catch(error => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!data) return { file, key };
    const stored = storedConfig.parse(JSON.parse(data.toString('utf8')));
    if (!isDeepStrictEqual(stored.project, project)) throw new Error();
    return { file, key, previous: { team: stored.team, resources: stored.resources } };
  } catch {
    throw new Error('unsafe-preferences');
  }
}

function checkTeam(team: Team, selection: Selection) {
  const roles = new Set<string>();
  const instances = new Set<string>();
  for (const role of team.roles) {
    const limits = selection.policies.filter(p => p.roleId === role.roleId && p.cli === role.cli);
    const policy = limits[0];
    const root = role.roleId === 'lead' || policy?.requiresRootSafe === true;
    if (roles.has(role.roleId) || !selection.agents.includes(role.cli) || limits.length !== 1
      || !Number.isSafeInteger(policy.maxCount) || role.count > policy.maxCount
      || role.permissions.some(p => !policy.permissions.includes(p) || (role.maxPermissions && !role.maxPermissions.includes(p)))
      || role.maxPermissions?.some(p => !policy.permissions.includes(p))
      || (root && !role.rootSafe) || (role.rootSafe && (role.cli !== 'claude'
        || role.permissions.some(p => p === 'write' || p === 'execute')))
      || (role.instanceIds && role.instanceIds.length !== role.count)) throw new Error('invalid-config');
    roles.add(role.roleId);
    for (let i = 0; i < role.count; i++) {
      const member = role.instanceIds?.[i] ?? `${role.roleId}-${i + 1}`;
      if (instances.has(member)) throw new Error('invalid-config');
      instances.add(member);
    }
  }
  const pairs = new Set<string>();
  for (const [left, right] of team.parallelRoles ?? []) {
    const pair = [left, right].sort().join(':');
    if (left === right || !roles.has(left) || !roles.has(right) || pairs.has(pair)) throw new Error('invalid-config');
    pairs.add(pair);
  }
}

// 等异步资源和前版读取结束，再核实当前宿主能力，不能把配置的模型当成实际运行证明。
function checkAvailability(team: Team, selection: Selection, changes: Change[]) {
  for (const role of team.roles) {
    const host = selection.hosts[role.cli];
    let state: Change['state'] = 'missing';
    if (host) {
      try {
        const caps = capabilitiesFor(role.cli, host.version, host);
        state = caps.launch && caps.statusChannel && (!role.rootSafe || caps.rootSafe) ? 'verified' : 'unsupported';
      } catch {
        state = 'unsupported';
      }
    }
    changes.push({ owner: 'host', item: role.roleId, state });
    changes.push({ owner: 'magpie', item: `model:${role.modelGroup}`,
      state: selection.modelGroups.includes(role.modelGroup) ? 'verified' : 'missing' });
  }
}

async function checkResources(
  refs: readonly ResourceRef[], selection: Selection, kind: Source['kind'], changes: Change[], current: () => boolean,
) {
  if (!refs.length) return;
  if (new Set(refs.map(resourceKey)).size !== refs.length || refs.some(r => !selection.agents.includes(r.agent))) {
    throw new Error('invalid-config');
  }
  const owner = selection.inventory;
  const inventory = await readInventory(owner && {
    discover: () => owner.discover(),
    verify: async (ref, revision) => current() && refs.some(request => isDeepStrictEqual(request, ref))
      && await owner.verify?.(ref, revision) === true,
  });
  for (const ref of refs) {
    const item = resourceKey(ref);
    let state: Change['state'];
    if (kind === 'package' && ref.localOnly) state = 'nonportable';
    else if (inventory.state !== 'connected') state = inventory.state;
    else {
      const actual = inventory.resources.find(entry => resourceKey(entry.ref) === item);
      state = !actual ? 'missing' : isDeepStrictEqual(actual.ref, ref) ? actual.state : 'conflict';
    }
    changes.push({ owner: 'magpie', item, state });
  }
  return inventory.state === 'connected' ? inventory.revision : undefined;
}

async function readPackage(source: Extract<Source, { kind: 'package' }>): Promise<unknown> {
  let raw: string;
  try {
    raw = await source.read();
  } catch {
    throw new Error('source-unavailable');
  }
  try {
    if (typeof raw !== 'string') throw new Error();
    return JSON.parse(raw);
  } catch {
    throw new Error('invalid-config');
  }
}

// 捕获的是服务侧已选授权，不把读取器、绝对路径或本机信任传入预览和导出物。
function bindScope(source: Source, selection: Selection, project: ProjectRef, agents: CliId[]) {
  const { preferences, confirm, inventory } = selection;
  const { kind } = source;
  const policies = structuredClone(selection.policies);
  const models = [...selection.modelGroups];
  const readers = () => source.kind === 'package' ? [source.read] : agents.map(id => source.hosts[id]);
  const endpoints = () => [inventory?.discover, inventory?.verify, ...readers(), ...agents.map(id => selection.hosts[id])];
  const originals = endpoints();
  return () => source.kind === kind && selection.preferences === preferences && selection.confirm === confirm
    && selection.inventory === inventory && isDeepStrictEqual(project, selection.project)
    && isDeepStrictEqual(agents, selection.agents) && isDeepStrictEqual(policies, selection.policies)
    && isDeepStrictEqual(models, selection.modelGroups) && endpoints().every((fn, i) => fn === originals[i]);
}

export async function previewConfig(source: Source, selection: Selection): Promise<ConfigDiff> {
  const scope = scopeSchema.safeParse({ project: selection.project, agents: selection.agents });
  const kind = source.kind;
  if (!scope.success || (kind !== 'local' && kind !== 'package')) throw new Error('invalid-config');
  const { project, agents } = scope.data;
  const directory = selection.preferences;
  const current = bindScope(source, selection, project, agents);
  const raw = kind === 'package' ? await readPackage(source) : await collectLocal(source, project, agents, current);
  if (!current()) throw new Error('stale');
  const parsed = declaration.safeParse(raw);
  if (!parsed.success) throw new Error('invalid-config');
  const { team, resources } = parsed.data;
  const changes: Change[] = [];
  checkTeam(team, selection);
  const revision = await checkResources(resources, selection, kind, changes, current);
  if (!current()) throw new Error('stale');
  const { previous, file, key } = await preferences(directory, project);
  if (!current()) throw new Error('stale');
  checkAvailability(team, selection, changes);
  const unchanged = previous && isDeepStrictEqual(previous, { team, resources });
  // 预览只列外部变更，绝不替原管理方写入。版本不变但内容被替换也不能覆盖。
  const blocked = changes.some(change => change.state !== 'verified')
    || !!(previous && !unchanged && previous.team.id === team.id && previous.team.version === team.version);
  changes.unshift({ owner: 'baton', item: team.id, state: !previous ? 'new' : unchanged ? 'unchanged' : 'conflict' });
  const diff: ConfigDiff = freeze({ source: kind, project, team, resources, previous, changes, blocked, actualModel: 'unconfirmed' });
  const fingerprint = createHash('sha256').update(JSON.stringify({ diff, agents, key, revision })).digest('hex');
  previews.set(diff, Object.freeze({ source, selection, file, fingerprint, current }));
  return diff;
}
