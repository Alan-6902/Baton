import type { ProjectRef } from '../contracts.js';
import { z } from 'zod';
import { runIdSchema as id } from '../ipc.js';
import { resourceSchema } from '../resources/magpie.js';
import { CLI_IDS, PERMISSIONS, type CliId, type Team } from '../schedule/types.js';

export const CONFIG_VERSION = 1;
export const projectSchema = z.strictObject({ projectId: id, rootBindingId: id });
const version = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const permissions = z.array(z.enum(PERMISSIONS)).min(1).refine(list => new Set(list).size === list.length);
const role = z.strictObject({
  roleId: id, cli: z.enum(CLI_IDS), modelGroup: id, count: z.number().int().safe().positive(),
  instanceIds: z.array(id).optional(), permissions, maxPermissions: permissions.optional(), rootSafe: z.boolean().optional(),
});
const template = z.strictObject({
  id, version, rulesVersion: version.optional(), parallelRoles: z.array(z.tuple([id, id])).optional(),
});
export const declaration = z.strictObject({
  schemaVersion: z.literal(CONFIG_VERSION), team: template.extend({ roles: z.array(role).min(1) }),
  resources: z.array(resourceSchema),
});
const projection = z.strictObject({ project: projectSchema, roles: z.array(role), resources: z.array(resourceSchema) });
export const scopeSchema = z.strictObject({
  project: projectSchema,
  agents: z.array(z.enum(CLI_IDS)).min(1).refine(list => new Set(list).size === list.length),
});

export interface LocalSource {
  readonly kind: 'local';
  readonly template: Omit<Team, 'roles'>;
  readonly hosts: Partial<Record<CliId, (project: ProjectRef) => Promise<unknown>>>;
}

// 只在选择范围仍有效时读取下一项，避免第一个宿主返回后误用新登记的入口。
export type CheckScope = () => boolean;

export async function collectLocal(
  source: LocalSource, project: ProjectRef, agents: readonly CliId[], current: CheckScope,
): Promise<unknown> {
  const scope = scopeSchema.safeParse({ project, agents });
  const header = template.safeParse(source.template);
  if (!scope.success || !header.success) throw new Error('invalid-config');
  const roles = [];
  const resources = [];
  // 每个受信适配器只拿到所选项目的绑定，不枚举宿主、目录或旧预设。
  for (const agent of scope.data.agents) {
    if (!current()) throw new Error('stale');
    const read = source.hosts[agent];
    if (!read) throw new Error('source-unavailable');
    let data: unknown;
    try {
      data = await read({ ...scope.data.project });
    } catch {
      throw new Error('source-unavailable');
    }
    const result = projection.safeParse(data);
    if (!result.success || result.data.project.projectId !== scope.data.project.projectId
      || result.data.project.rootBindingId !== scope.data.project.rootBindingId
      || result.data.roles.some(item => item.cli !== agent) || result.data.resources.some(ref => ref.agent !== agent)) {
      throw new Error('invalid-config');
    }
    roles.push(...result.data.roles);
    resources.push(...result.data.resources);
  }
  return { schemaVersion: CONFIG_VERSION, team: { ...header.data, roles }, resources };
}
