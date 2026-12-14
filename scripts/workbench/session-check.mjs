import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { basename, join } from 'node:path';
import { tsImport } from 'tsx/esm/api';

const EXECUTION = new URL('../../src/workbench/execution/', import.meta.url);
const REGISTRY = new URL('capabilities.ts', EXECUTION).href;

// 只跑固定的 Node 伪程序。检查真实传入的 argv，状态只经本次尝试的独立通道传递。
const FIXTURE = `
import { sendAttemptStatus } from ${JSON.stringify(new URL('status-channel.ts', EXECUTION).href)};
const env = process.env;
const [flag, id, ...extra] = process.argv.slice(2);
// 伪宿主独立校验收到的命令行，不使用被测适配器计算预期值。
const expected = { claude: '--resume', codex: 'resume', pi: '--session', agy: '--conversation' }[env.FIXTURE_CLI];
if (!expected || extra.length || flag !== expected || id !== env.FIXTURE_ID) process.exit(2);
let seq = 0;
for (const state of ['running', 'waiting-user', 'succeeded']) {
  const result = await sendAttemptStatus({
    socketPath: env.BATON_STATUS_SOCKET, keyFilePath: env.BATON_ATTEMPT_KEY_FILE,
    bindingId: env.BATON_BINDING_ID, attemptId: env.BATON_ATTEMPT_ID,
    sessionId: env.BATON_SESSION_ID, processEpoch: Number(env.BATON_PROCESS_EPOCH),
    report: { state, seq: ++seq, observedAt: Date.now() },
  });
  if (!result.ok || result.status !== 'accepted') process.exit(3);
}
`;

/**
 * @param {string} home
 * @param {string} id
 * @param {string} nativeId
 * @param {readonly string[]} args
 * @param {import('../../src/workbench/execution/status-channel.js').AttemptBinding} binding
 */
async function runFixture(home, id, nativeId, args, binding) {
  const script = join(home, 'fixture.mjs');
  await writeFile(script, FIXTURE, { mode: 0o600, flag: 'wx' });
  const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  const code = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', loader, script, ...args], {
      cwd: home, shell: false, stdio: 'ignore', timeout: 5000,
      env: {
        HOME: home, TMPDIR: home, TSX_DISABLE_CACHE: '1', FIXTURE_CLI: id, FIXTURE_ID: nativeId,
        BATON_STATUS_SOCKET: binding.socketPath, BATON_ATTEMPT_KEY_FILE: binding.keyFilePath,
        BATON_BINDING_ID: binding.bindingId, BATON_ATTEMPT_ID: binding.ref.attemptId,
        BATON_SESSION_ID: binding.sessionId, BATON_PROCESS_EPOCH: String(binding.processEpoch),
      },
    });
    child.once('error', () => reject(new Error('fixture-start-failed')));
    child.once('close', resolve);
  });
  if (code !== 0) throw new Error('fixture-failed');
}

/** @param {string} id @param {string} [mode] @param {{ trashDir?: string }} [options] */

export async function checkSession(id, mode = 'fixture', options = {}) {
  if (mode !== 'fixture') throw new Error('real-session-authorization-required');
  const { adapterFor } = await tsImport(REGISTRY, import.meta.url);
  const { Session, version } = adapterFor(id);
  const { bindAttempt, createStatusChannel } = await tsImport(new URL('status-channel.ts', EXECUTION).href, import.meta.url);
  const home = await mkdtemp('/tmp/baton-check-');
  let channel;
  try {
    await chmod(home, 0o700);
    const ref = { projectId: 'fixture', runId: randomUUID(), taskId: 'check', attemptId: randomUUID() };
    const sessionId = `sess-${randomUUID()}`;
    const nativeId = randomUUID();
    const ctx = { ref, sessionId, workspaceRoot: home };
    const session = new Session({
      executable: join(home, id), version,
      capabilitiesFor: () => ({ exactResume: true }),
      lookup: () => ({ ...ctx, cli: id, nativeId, workspaceBindingId: 'fixture', rootSafe: false }),
    });
    const command = session.buildResumeCommand(ctx);
    /** @type {string[]} */
    const events = new Array();
    channel = await createStatusChannel(home, {
      /** @param {import('../../src/workbench/contracts.js').StatusFrame} frame */
      onFrame(frame) { events.push(frame.state); },
    });
    const binding = await bindAttempt(channel, {
      claim: { ref, backend: 'local', ownerEpoch: 1, roleId: 'fixture', phase: 'check' },
      sessionId, instanceId: randomUUID(), processEpoch: 1,
    });
    await runFixture(home, id, nativeId, command.args, binding);
    if (events.join(',') !== 'running,waiting-user,succeeded') throw new Error('fixture-channel-unverified');
    return { id, mode, exactResume: true, events, nativeSession: 'unverified', nativeStatusChannel: 'unverified' };
  } finally {
    await channel?.close({ revokeActiveBindings: true });
    const targetTrashDir = options?.trashDir ?? join(homedir(), '.Trash');
    if (options?.trashDir) await mkdir(options.trashDir, { recursive: true });
    await rename(home, join(targetTrashDir, `${basename(home)}-${randomUUID()}`));
  }
}

if (import.meta.main) {
  const [, , id, mode, ...extra] = process.argv;
  try {
    if (extra.length) throw new Error('invalid-arguments');
    console.log(JSON.stringify(await checkSession(id, mode)));
  } catch {
    console.error('session-check-unavailable');
    process.exitCode = 1;
  }
}
