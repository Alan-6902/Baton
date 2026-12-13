import type { Approval } from '../contracts.js';
import type { Team } from '../schedule/types.js';
import { writePrivateFileAtomic } from '../storage.js';
import { CONFIG_VERSION } from './discover.js';
import { previewConfig, previewContext, type ConfigDiff } from './import.js';

const approvals = new WeakMap<Approval, ConfigDiff>();
const saving = new Set<string>();

export async function approveTeam(diff: ConfigDiff): Promise<Approval> {
  const context = previewContext(diff);
  if (!context || diff.blocked) throw new Error('blocked');
  try {
    if (!context.current() || await context.selection.confirm(diff) !== true || !context.current()) {
      throw new Error('denied');
    }
  } catch {
    throw new Error('denied');
  }
  const grant = Object.freeze({ action: 'save-team', target: diff.team.id, fingerprint: context.fingerprint });
  approvals.set(grant, diff);
  return grant;
}

export async function saveTeam(diff: ConfigDiff, approval: Approval): Promise<Team> {
  const approved = approvals.get(approval);
  approvals.delete(approval);
  const context = previewContext(diff);
  if (!context || approved !== diff) throw new Error('denied');
  const { file, selection, source } = context;
  if (saving.has(file) || !context.current()) throw new Error('stale');
  saving.add(file);
  try {
    const fresh = await previewConfig(source, selection).catch(() => undefined);
    const checked = fresh && previewContext(fresh);
    if (!checked || checked.file !== file || !context.current()
      || checked.fingerprint !== approval.fingerprint) throw new Error('stale');
    const { project, team, resources } = diff;
    try {
      await writePrivateFileAtomic(file, JSON.stringify({ schemaVersion: CONFIG_VERSION, project, team, resources }));
    } catch {
      throw new Error('save-unconfirmed');
    }
    return team;
  } finally {
    saving.delete(file);
  }
}
