import { readFile, readdir } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { TOOL_NAMES, type ToolName } from '../shim/tools.js';
export interface Preset { name: string; persona: string; tools: ToolName[]; runner: string; model?: string; execution: boolean }
export class PresetError extends Error { constructor(readonly code: string) { super(code); } }
const Schema = z.object({ persona: z.string(), tools: z.array(z.enum(TOOL_NAMES)), runner: z.string().min(1), model: z.string().optional(), execution: z.boolean() });
export async function loadPresets(dir: string): Promise<Map<string, Preset>> {
  const presets = new Map<string, Preset>();
  for (const file of (await readdir(dir)).sort()) {
    if (!['.yaml', '.yml'].includes(extname(file))) continue;
    const name = basename(file, extname(file));
    const preset = Schema.parse(parse(await readFile(join(dir, file), 'utf8')));
    if (name === 'lead' && preset.execution !== false) throw new PresetError('lead-execution-forbidden');
    presets.set(name, { ...preset, name });
  }
  if (!presets.has('lead') || !presets.has('worker')) throw new PresetError('builtin-missing');
  return presets;
}
