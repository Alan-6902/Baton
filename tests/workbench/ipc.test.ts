import { spawn } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseFrame } from '../../src/workbench/contracts.js';
import { serveWorkbench, type ServiceHandle } from '../../src/workbench/service.js';
import { readSnapshot, replaceSnapshot, type Snapshot } from '../../src/workbench/storage.js';

const frame = parseFrame({
  ref: { projectId: 'p', runId: 'run-1', taskId: 'task-1', attemptId: 'attempt-1' },
  source: 'local', roleId: 'dev', phase: 'super-dev', state: 'running',
  ownerEpoch: 1, seq: 1, observedAt: 100,
});
const snapshot: Snapshot = { version: 1, generation: 1, runId: 'run-1', frames: [frame] };
const health = { version: 1, action: 'health', params: {} };
const subscribe = { version: 1, action: 'subscribe', params: { runId: 'run-1' } };
let home: string;
let service: ServiceHandle | undefined;
const sockets = new Set<Socket>();

beforeEach(async () => {
  home = await fs.mkdtemp(join(tmpdir(), 'bt-ipc-'));
});

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await service?.close();
  service = undefined;
});

async function openWindow() {
  const socket = connect(join(home, 'workbench.sock'));
  sockets.add(socket);
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  const read = async () => {
    const line = await lines.next();
    if (line.done) throw new Error('窗口连接提前关闭');
    return JSON.parse(line.value);
  };
  const send = (value: unknown) => socket.write(`${JSON.stringify(value)}\n`);
  const challenge = await read();
  expect(challenge).toEqual({ version: 1, challenge: expect.stringMatching(/^[0-9a-f]{64}$/) });
  const key = await fs.readFile(join(home, 'workbench.key'));
  const proof = createHmac('sha256', key).update(`baton:1:${challenge.challenge}`).digest('hex');
  return { socket, send, read, hello: { version: 1, action: 'hello', proof } };
}

async function reconnect() {
  const window = await openWindow();
  window.send(window.hello);
  expect(await window.read()).toEqual({ version: 1, ok: true });
  return window;
}

describe('reconnect', () => {
  it('并发启动只有一个监听者，再次启动不抢占套接字、凭据或旧 CLI 文件', async () => {
    const legacy = join(home, 'core.sock');
    await fs.writeFile(legacy, 'legacy');
    const starts = await Promise.allSettled([serveWorkbench(home, {}), serveWorkbench(home, {})]);
    const winners = starts.filter(result => result.status === 'fulfilled');
    service = winners[0]?.value;
    expect(winners).toHaveLength(1);
    const window = await reconnect();
    const key = join(home, 'workbench.key');
    const original = await fs.stat(key);
    expect(original.mode & 0o777).toBe(0o600);
    expect((await fs.stat(join(home, 'workbench.sock'))).mode & 0o777).toBe(0o600);
    await expect(serveWorkbench(home, {})).rejects.toThrow();
    expect((await fs.stat(key)).ino).toBe(original.ino);
    expect(await fs.readFile(legacy, 'utf8')).toBe('legacy');
    const requestId = randomUUID();
    window.send({ ...health, requestId });
    expect(await window.read()).toEqual({ version: 1, requestId, ok: true });
    await service!.close();
    service = await serveWorkbench(home, {});
    await reconnect();
  });

  it('拒绝非私有目录和软链凭据，不修改其指向的文件', async () => {
    const path = join(home, 'unsafe');
    await fs.mkdir(path);
    await fs.chmod(path, 0o755);
    await expect(serveWorkbench(path, {})).rejects.toThrow();
    const other = join(home, 'other');
    await fs.writeFile(other, 'private', { mode: 0o600 });
    await fs.symlink(other, join(home, 'workbench.key'));
    await expect(serveWorkbench(home, {})).rejects.toThrow();
    expect(await fs.readFile(other, 'utf8')).toBe('private');
  });

  it('启动和关闭都不删除无归属凭据的同名路径', async () => {
    const path = join(home, 'workbench.sock');
    await fs.writeFile(path, 'other');
    await expect(serveWorkbench(home, {})).rejects.toThrow();
    expect(await fs.readFile(path, 'utf8')).toBe('other');
    await fs.rename(path, join(home, 'saved'));
    service = await serveWorkbench(home, {});
    await fs.rename(path, join(home, 'moved.sock'));
    await fs.writeFile(path, 'replacement');
    await service.close();
    expect(await fs.readFile(path, 'utf8')).toBe('replacement');
    await fs.rename(path, join(home, 'preserved'));
    await fs.rename(join(home, 'moved.sock'), path);
    const old = await fs.lstat(path);
    await expect(serveWorkbench(home, {})).rejects.toThrow();
    expect((await fs.lstat(path)).ino).toBe(old.ino);
  });

  it('每条连接单独握手，拒绝错版本、错凭据、旧证明和自报身份', async () => {
    let calls = 0;
    service = await serveWorkbench(home, { health() { calls++; } });
    const first = await reconnect();
    for (const invalid of [
      { version: 2 }, { proof: '0'.repeat(64) }, first.hello, { authenticated: true },
      { ...health, requestId: randomUUID() },
    ]) {
      const next = await openWindow();
      next.send({ ...next.hello, ...invalid });
      expect(await next.read()).toEqual({ version: 1, ok: false, error: 'rejected' });
    }
    expect(calls).toBe(0);
  });

  it('拒绝未握手的业务请求和握手后的任意命令、文件、非法版本与参数', async () => {
    service = await serveWorkbench(home, {});
    const pending = await openWindow();
    pending.send({ ...health, requestId: randomUUID() });
    expect((await pending.read()).ok).toBe(false);
    for (const bad of [
      { version: 2 }, { requestId: '' }, { action: 'exec' }, { action: 'constructor' },
      { uid: process.getuid!() }, { params: { path: '/private' } },
      { ...subscribe, params: { runId: 'run-1', command: 'private text' } },
      { ...subscribe, params: { runId: '../private' } },
    ]) {
      const window = await reconnect();
      window.send({ ...health, requestId: randomUUID(), ...bad });
      expect(await window.read()).toEqual({ version: 1, ok: false, error: 'rejected' });
    }
  });

  it('并发重复请求和重连重放只执行一次，同号不同操作被拒绝', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    service = await serveWorkbench(home, { async health() { calls++; await gate; } });
    const requestId = randomUUID();
    const first = await reconnect();
    const second = await reconnect();
    first.send({ ...health, requestId });
    second.send({ ...health, requestId });
    await vi.waitFor(() => expect(calls).toBeGreaterThan(0));
    release();
    const reply = { version: 1, requestId, ok: true };
    expect(await first.read()).toEqual(reply);
    expect(await second.read()).toEqual(reply);
    const third = await reconnect();
    third.send({ ...health, requestId });
    expect(await third.read()).toEqual(reply);
    expect(calls).toBe(1);
    third.send({ ...subscribe, requestId });
    expect((await third.read()).ok).toBe(false);
  });

  it('窗口断开只退订，原执行者后续状态可在新窗口收到，且不泄露跨运行内容', async () => {
    let registrations = 0;
    service = await serveWorkbench(home, { subscribe() { registrations++; } });
    const first = await reconnect();
    const request = { ...subscribe, requestId: randomUUID() };
    first.send(request);
    expect((await first.read()).ok).toBe(true);
    first.socket.destroy();
    await once(first.socket, 'close');
    const second = await reconnect();
    second.send(request);
    expect((await second.read()).ok).toBe(true);
    expect(registrations).toBe(1);
    const polluted = { ...frame, subject: '私密标题' };
    expect(() => service!.publish(polluted)).toThrow('invalid-status-frame');
    service.publish({ ...frame, ref: { ...frame.ref, runId: 'run-2' } });
    const done = { ...frame, state: 'succeeded' as const, seq: 2 };
    service.publish(done);
    expect(await second.read()).toEqual({ version: 1, event: 'status', frame: done });
  });

  it('握手和请求可以分片、合并传输，失败只返回受限错误', async () => {
    service = await serveWorkbench(home, { health() { throw new Error('私密执行器诊断'); } });
    const window = await openWindow();
    const hello = JSON.stringify(window.hello);
    window.socket.write(hello.slice(0, 10));
    window.socket.write(`${hello.slice(10)}\n${JSON.stringify({ ...health, requestId: randomUUID() })}\n`);
    expect(await window.read()).toEqual({ version: 1, ok: true });
    expect(await window.read()).toEqual({ version: 1, ok: false, error: 'rejected' });
  });

  it('仅导入模块不监听，也不生成启动凭据', async () => {
    const entry = new URL('../../src/workbench/service.ts', import.meta.url);
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
      'await import(process.argv[1])', entry.href, home], { timeout: 3000 });
    expect(await once(child, 'close')).toEqual([0, null]);
    expect(await fs.readdir(home)).toEqual([]);
  });

  it('独立模块通过专用管道交接启动凭据，不把凭据写入标准输出', async () => {
    const entry = fileURLToPath(new URL('../../src/workbench/service.ts', import.meta.url));
    const child = spawn(process.execPath, ['--import', 'tsx', entry, home, '--bootstrap-fd3'], {
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout!.on('data', chunk => { output += chunk; });
    child.stderr!.on('data', chunk => { output += chunk; });
    const exited = once(child, 'close');
    try {
      const pipe = child.stdio[3];
      if (!(pipe instanceof Readable)) throw new Error('缺少独立启动管道');
      const chunks: Buffer[] = [];
      for await (const chunk of pipe) chunks.push(chunk);
      const secret = Buffer.concat(chunks);
      expect(secret.length).toBe(32);
      expect(secret.equals(await fs.readFile(join(home, 'workbench.key')))).toBe(true);
      await reconnect();
    } finally {
      child.kill('SIGTERM');
      await exited;
    }
    expect(output).toBe('');
  });
});

describe('快照', () => {
  it('同卷替换前中断，恢复只读到上一份完整状态；成功后拒绝旧代次', async () => {
    const path = join(home, 'run.json');
    await replaceSnapshot(path, snapshot);
    expect((await fs.stat(path)).mode & 0o777).toBe(0o600);
    const next = { ...snapshot, generation: 2, frames: [{ ...frame, seq: 2 }] };
    const interrupt = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('interrupted'));
    try {
      await expect(replaceSnapshot(path, next)).rejects.toThrow();
    } finally {
      interrupt.mockRestore();
    }
    expect(await readSnapshot(path)).toEqual(snapshot);
    await replaceSnapshot(path, next);
    await expect(replaceSnapshot(path, snapshot)).rejects.toThrow();
    expect(await readSnapshot(path)).toEqual(next);
  });

  it('同一路径并发竞争同一代次只有一次成功，不能换成别的运行', async () => {
    const path = join(home, 'race.json');
    const writes = await Promise.allSettled([replaceSnapshot(path, snapshot), replaceSnapshot(path, snapshot)]);
    expect(writes.filter(write => write.status === 'fulfilled')).toHaveLength(1);
    await expect(replaceSnapshot(path, { ...snapshot, generation: 2, runId: 'run-2', frames: [] })).rejects.toThrow();
    expect(await readSnapshot(path)).toEqual(snapshot);
  });

  it('只读恢复不创建缺失的状态目录', async () => {
    const missing = join(home, 'missing');
    await expect(readSnapshot(join(missing, 'run.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(missing)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('不覆盖损坏快照或路径上的软链', async () => {
    const path = join(home, 'corrupt.json');
    await fs.writeFile(path, '{', { mode: 0o600 });
    await expect(replaceSnapshot(path, snapshot)).rejects.toThrow('invalid-snapshot');
    const alias = join(home, 'alias.json');
    await fs.symlink(path, alias);
    await expect(replaceSnapshot(alias, snapshot)).rejects.toThrow();
    expect(await fs.readlink(alias)).toBe(path);
    expect(await fs.readFile(path, 'utf8')).toBe('{');
  });

  it('拒绝校验值不符、截断、跨运行、错版本、非法代次及正文污染的快照', async () => {
    const path = join(home, 'run.json');
    for (const bad of [
      { ...snapshot, version: 2 }, { ...snapshot, generation: 0 }, { ...snapshot, runId: 'other' },
      { ...snapshot, frames: [{ ...frame, reports: ['私密正文'] }] },
    ]) {
      await expect(replaceSnapshot(path, bad as Snapshot)).rejects.toThrow();
    }
    await replaceSnapshot(path, snapshot);
    const encoded = await fs.readFile(path, 'utf8');
    expect(JSON.parse(encoded).checksum).toBe(createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'));
    await fs.writeFile(path, encoded.replace('running', 'unknown'));
    await expect(readSnapshot(path)).rejects.toThrow('invalid-snapshot');
    await fs.writeFile(path, encoded.slice(0, -3));
    await expect(readSnapshot(path)).rejects.toThrow('invalid-snapshot');
  });
});
