import { readFile, readdir } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { LIMITS } from '../core/enums.js';

export const CONSENSUS_ERRORS = ['query-required', 'topic-too-broad'] as const;
export class ConsensusError extends Error {
  constructor(readonly code: (typeof CONSENSUS_ERRORS)[number]) { super(code); }
}
const EntrySchema = z.object({ key: z.string().min(1), value: z.string() });
interface Entry { key: string; value: string; source: string; topic: string }
function normalized(text: string): string { return text.normalize('NFKC').replace(/\s+/g, '').toLowerCase(); }

export class ConsensusStore {
  private constructor(private readonly entries: Entry[]) {}
  static async load(dir: string): Promise<ConsensusStore> {
    const entries: Entry[] = [];
    let files: string[];
    try { files = await readdir(dir); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new ConsensusStore([]); throw error; }
    for (const file of files.sort()) {
      if (!['.yaml', '.yml', '.md'].includes(extname(file))) continue;
      const source = join(dir, file);
      const text = await readFile(source, 'utf8');
      const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
      const metadata = front ? z.object({ topic: z.string() }).parse(parse(front[1]!)) : { topic: basename(file, extname(file)) };
      const rows = z.array(EntrySchema).parse(parse(front ? front[2]! : text));
      for (const row of rows) entries.push({ ...row, topic: metadata.topic, source });
    }
    return new ConsensusStore(entries);
  }
  query(q: { key?: string; topic?: string }): Array<{ key: string; value: string; source: string }> {
    const key = normalized(q.key ?? ''), topic = normalized(q.topic ?? '');
    if (!key && !topic) throw new ConsensusError('query-required');
    const rows = this.entries.filter(row => (!key || normalized(row.key) === key) && (!topic || normalized(row.topic) === topic));
    if (!key && rows.length > LIMITS.topicMax) throw new ConsensusError('topic-too-broad');
    return rows.map(({ key, value, source }) => ({ key, value, source }));
  }
}
