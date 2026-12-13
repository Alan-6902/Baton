import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Approval } from '../contracts.js';
import { readInventory, resourceKey, resourceSchema, type Inventory, type InventorySource, type ResourceRef, type ResourceState } from './magpie.js';

type Action = 'distribute' | 'restore';
export interface ResourcePreview {
  readonly action: Action;
  readonly ref: ResourceRef;
  readonly revision: number;
  readonly state: ResourceState;
}

// 只接受受信调用方提供的所有者操作，不能由配置包或 UI 提供命令。
export interface LibraryOwner extends InventorySource {
  confirm(preview: ResourcePreview): Promise<boolean>;
  distribute?(preview: ResourcePreview): Promise<void>;
  restore?(preview: ResourcePreview): Promise<void>;
}

type Blocked = Exclude<Inventory, { state: 'connected' }> | { state: 'missing'; guidance: 'open-magpie' } | { state: 'denied' };
export type ApplyResult = Blocked | { state: 'registered' | 'applied' | 'verified' | 'stale' | 'failed' | 'unconfirmed' };

const approvals = new WeakMap<Approval, {
  owner: LibraryOwner;
  operation: (preview: ResourcePreview) => Promise<void>;
  preview: ResourcePreview;
}>();

function fingerprint(preview: ResourcePreview): string {
  return createHash('sha256').update(JSON.stringify(preview)).digest('hex');
}

function findResource(inventory: Inventory, ref: ResourceRef) {
  if (inventory.state !== 'connected') return undefined;
  return inventory.resources.find(row => isDeepStrictEqual(row.ref, ref));
}

export async function requestApproval(
  ref: ResourceRef, action: Action, owner: LibraryOwner,
): Promise<Blocked | { state: 'approved'; approval: Approval }> {
  const requested = resourceSchema.safeParse(ref);
  if (!requested.success || (action !== 'distribute' && action !== 'restore')) {
    return { state: 'unsupported', guidance: 'open-magpie' };
  }
  const inventory = await readInventory(owner);
  if (inventory.state !== 'connected') return inventory;
  const item = findResource(inventory, requested.data);
  if (!item) return { state: 'missing', guidance: 'open-magpie' };
  const operation = owner[action];
  if (typeof operation !== 'function' || item.state === 'unsupported' ||
      (action === 'distribute') !== (item.state === 'registered')) {
    return { state: 'unsupported', guidance: 'open-magpie' };
  }
  const preview = Object.freeze({ action, ref: item.ref, revision: inventory.revision, state: item.state });
  try {
    if (await owner.confirm(preview) !== true) return { state: 'denied' };
  } catch {
    return { state: 'denied' };
  }
  const approval = Object.freeze({ action, target: resourceKey(item.ref), fingerprint: fingerprint(preview) });
  approvals.set(approval, { owner, operation, preview });
  return { state: 'approved', approval };
}

// 同一所有者共享库版本。写入及复核期间，其他审批须基于最新版本重新预览。
const updating = new WeakSet<LibraryOwner>();

export async function applyResource(ref: ResourceRef, approval: Approval): Promise<ApplyResult> {
  const grant = approvals.get(approval);
  if (!grant) return { state: 'denied' };
  // 在任何等待前消费；失败、失联和重复点击都不能触发第二次写入。
  approvals.delete(approval);
  const { owner, operation, preview } = grant;
  if (!isDeepStrictEqual(ref, preview.ref)) return { state: 'denied' };
  if (updating.has(owner)) return { state: 'stale' };
  updating.add(owner);
  try {
    const before = await readInventory(owner);
    if (before.state !== 'connected') return before;
    const current = findResource(before, preview.ref);
    if (!current || owner[preview.action] !== operation ||
        fingerprint({ action: preview.action, ref: current.ref, revision: before.revision, state: current.state }) !== approval.fingerprint) {
      return { state: 'stale' };
    }

    // 失败后仍复核原库，不另写配置、不擅自发起恢复。
    let rejected = false;
    try {
      await operation.call(owner, preview);
    } catch {
      rejected = true;
    }
    const after = await readInventory(owner);
    const result = findResource(after, preview.ref);
    if (after.state !== 'connected' || !result) return { state: 'unconfirmed' };
    if (rejected && after.revision === preview.revision && result.state === preview.state) return { state: 'failed' };
    if (after.revision <= preview.revision || result.state === 'unsupported') return { state: 'unconfirmed' };
    if ((preview.action === 'restore') !== (result.state === 'registered')) return { state: 'unconfirmed' };
    return { state: result.state };
  } finally {
    updating.delete(owner);
  }
}
