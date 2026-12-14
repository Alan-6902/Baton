#!/usr/bin/env node
import React, { useEffect, useState } from 'react';
import { render } from 'ink';
import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolvePaths } from './core/paths.js';
import { EventLog } from './core/events.js';
import { BatonState } from './core/state.js';
import { Protocol } from './core/protocol.js';
import { Inbox } from './core/inbox.js';
import { AskUser } from './core/ask-user.js';
import { loadPresets } from './core/preset.js';
import { identityText } from './core/identity.js';
import { CoreServer } from './core/socket-server.js';
import { ConsensusStore } from './consensus/store.js';
import { RunnerRegistry } from './runners/registry.js';
import { ClaudeRunner } from './runners/claude.js';
import { CodexRunner } from './runners/codex.js';
import { PiRunner } from './runners/pi.js';
import type { Runner } from './runners/types.js';
import { LIMITS, NODE_STATES } from './core/enums.js';
import { App } from './tui/App.js';
import { runShim } from './shim/index.js';

export async function createRuntime(opts: { cwd: string; stateDir?: string; configDir?: string; presetsDir?: string; consensusDir?: string; rootRunner?: string; maxDepth?: number; runners?: Runner[]; trashDir?: string }) {
  const paths = resolvePaths(opts), packageRoot = fileURLToPath(new URL('../', import.meta.url));
  const examples = existsSync(join(packageRoot, 'examples')) ? join(packageRoot, 'examples') : fileURLToPath(new URL('../../examples', import.meta.url));
  const presets = await loadPresets(opts.presetsDir ?? (existsSync(paths.presetsDir) ? paths.presetsDir : join(examples, 'presets')));
  const consensus = await ConsensusStore.load(opts.consensusDir ?? (existsSync(paths.consensusDir) ? paths.consensusDir : join(examples, 'consensus')));
  const log = new EventLog(paths.eventsFile), state = new BatonState(log), inbox = new Inbox(), ask = new AskUser(), registry = new RunnerRegistry();
  for (const runner of opts.runners ?? [new ClaudeRunner(), new CodexRunner(), new PiRunner()]) registry.register(runner);
  const leadPreset = presets.get('lead')!, rootRunner = opts.rootRunner ?? leadPreset.runner;
  if (!registry.get(rootRunner).capabilities.rootSafe) throw new Error('root-execution-unsupported');
  const lead = await state.createNode({ name: 'lead', runner: rootRunner, preset: 'lead', depth: 0, cwd: opts.cwd });
  const protocol = new Protocol(state, inbox, registry, { maxDepth: opts.maxDepth ?? LIMITS.maxDepthDefault, presets, ask });
  const server = new CoreServer(protocol, consensus, paths.socketPath, opts.trashDir ? { trashDir: opts.trashDir } : undefined);
  const originalStart = registry.start.bind(registry);
  registry.start = (node, ticket, assignment, prompt) => { server.setTools(node.name, presets.get(node.preset)!.tools); originalStart(node, ticket, assignment, prompt); };
  registry.bind(protocol, { cwd: opts.cwd, socketPath: paths.socketPath, configDir: join(paths.stateDir, 'mcp'), command: process.execPath, prefix: import.meta.url.endsWith('.ts') ? ['--import', 'tsx', fileURLToPath(import.meta.url)] : [fileURLToPath(import.meta.url)], identity: node => identityText(node, presets.get(node.preset)!), execution: node => presets.get(node.preset)!.execution, model: node => node.runner === presets.get(node.preset)!.runner ? presets.get(node.preset)!.model : undefined });
  server.setTools('lead', leadPreset.tools);
  server.setHandler('ask_user', (node, args) => protocol.askUser(node, args.question as string, args.options as string[] | undefined, args.attentionId as string | undefined));
  server.setHandler('ticket_list', async node => protocol.ticketList(node));
  server.setHandler('ticket_get', async (node, args) => protocol.ticketGet(node, args.id as string, { assignment: args.assignment as string | undefined }));
  server.setHandler('ticket_retry', async (node, args) => protocol.ticketRetry(node, args.id as string, args as { runner?: string; preset?: string }));
  await server.listen();
  let closed = false;
  return { state, log, protocol, registry, ask, server,
    async submit(text: string) {
      if (!text.trim()) return;
      if (registry.isActive('lead') || ask.pending || lead.state === NODE_STATES[1]) throw new Error('root-busy');
      await state.setNodeState('lead', NODE_STATES[1]);
      registry.start(lead, { id: 'root', creator: 'lead', subject: text, mandate: { prompt: text }, channels: [], assignments: [] }, { id: 'root', ticketId: 'root', node: 'lead', state: 'running', reports: [] }, text);
    },
    async close() { if (closed) return; closed = true; ask.close(); await server.close(); await registry.close(); },
  };
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  if (argv[0] === 'mcp-shim') {
    const parsed = parseArgs({ args: argv.slice(1), options: { node: { type: 'string' }, socket: { type: 'string' } } });
    if (!parsed.values.node || !parsed.values.socket) throw new Error('mcp-shim requires --node and --socket');
    try { await runShim(parsed.values.node, parsed.values.socket); } catch { console.error(`baton core socket not found: ${parsed.values.socket}`); process.exitCode = 2; }
    return;
  }
  const parsed = parseArgs({ args: argv, options: { cwd: { type: 'string' }, 'state-dir': { type: 'string' }, 'config-dir': { type: 'string' }, 'presets-dir': { type: 'string' }, 'consensus-dir': { type: 'string' }, 'max-depth': { type: 'string' }, 'root-runner': { type: 'string' }, help: { type: 'boolean' } } });
  if (parsed.values.help) { console.log('baton [--cwd PATH] [--state-dir PATH] [--config-dir PATH] [--max-depth N] [--root-runner claude|pi]'); return; }
  const depth = parsed.values['max-depth'] === undefined ? LIMITS.maxDepthDefault : Number(parsed.values['max-depth']);
  if (!Number.isInteger(depth) || depth < 0) throw new Error('invalid-max-depth');
  const runtime = await createRuntime({ cwd: resolve(parsed.values.cwd ?? process.cwd()), stateDir: parsed.values['state-dir'], configDir: parsed.values['config-dir'], presetsDir: parsed.values['presets-dir'], consensusDir: parsed.values['consensus-dir'], rootRunner: parsed.values['root-runner'], maxDepth: depth });
  function RootApp() { const [, update] = useState(0); useEffect(() => runtime.ask.subscribe(() => update(n => n + 1)), []); return React.createElement(App, { state: runtime.state, log: runtime.log, pendingAsk: runtime.ask.pending, onUserInput: text => { void runtime.submit(text).catch(error => console.error(error.message)); } }); }
  const ui = render(React.createElement(RootApp));
  try { await ui.waitUntilExit(); } finally { await runtime.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main().catch(error => { console.error(error.message); process.exitCode = 1; });
