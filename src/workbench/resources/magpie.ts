import { z } from 'zod';
import { CLI_IDS } from '../schedule/types.js';

export const resourceSchema = z.strictObject({
  kind: z.enum(['mcp', 'skill']),
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/),
  agent: z.enum(CLI_IDS),
  route: z.enum(['direct', 'shared', 'hub', 'routed']),
  localOnly: z.boolean(),
  perCallApproval: z.boolean(),
}).refine(ref => {
  if (/(^|[-_])serena([-_]|$)/i.test(ref.id)) return false;
  return ref.kind === 'mcp' ? ref.route === 'hub' || ref.route === 'direct' : ref.route !== 'hub';
});

// 仅识别非敏感清单投影，不接收服务器配置、命令行或凭据。
const manifest = z.strictObject({
  revision: z.number().int().safe().nonnegative(),
  resources: z.array(z.strictObject({ ref: resourceSchema, enabled: z.boolean(), mounted: z.boolean() })),
});

export function resourceKey(ref: ResourceRef): string {
  return `${ref.kind}:${ref.id}:${ref.agent}`;
}

export type ResourceRef = Readonly<z.infer<typeof resourceSchema>>;
export type ResourceState = 'registered' | 'applied' | 'verified' | 'unsupported';
export type Inventory =
  | { state: 'disconnected'; guidance: 'install-or-open-magpie' }
  | { state: 'unsupported'; guidance: 'open-magpie' }
  | { state: 'connected'; revision: number; resources: readonly { ref: ResourceRef; state: ResourceState }[] };

export interface InventorySource {
  discover(): Promise<unknown>;
  verify?(ref: ResourceRef, revision: number): Promise<boolean>;
}

export async function readInventory(source?: InventorySource): Promise<Inventory> {
  if (!source) return { state: 'disconnected', guidance: 'install-or-open-magpie' };
  try {
    const parsed = manifest.safeParse(await source.discover());
    if (!parsed.success) return { state: 'unsupported', guidance: 'open-magpie' };
    const { resources, revision } = parsed.data;
    if (new Set(resources.map(row => resourceKey(row.ref))).size !== resources.length) {
      return { state: 'unsupported', guidance: 'open-magpie' };
    }
    const rows = [];
    for (const { ref, enabled, mounted } of resources) {
      Object.freeze(ref);
      let state: ResourceState = !enabled ? 'unsupported' : mounted ? 'applied' : 'registered';
      if (state === 'applied') {
        try {
          if (await source.verify?.(ref, revision) === true) state = 'verified';
        } catch {
          // 宿主不能确认可用性时，仍保留所有者报告的挂载事实。
        }
      }
      rows.push(Object.freeze({ ref, state }));
    }
    return { state: 'connected', revision, resources: Object.freeze(rows) };
  } catch {
    return { state: 'disconnected', guidance: 'install-or-open-magpie' };
  }
}
