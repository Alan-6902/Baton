import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, fstatSync, promises as fs, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { FRAME_REASON_CODES, FRAME_SOURCES, FRAME_STATES, parseFrame, type StatusFrame } from './contracts.js';
import { acceptRequest, createDispatcher, IPC_VERSION, KEY_BYTES, Peer, runIdSchema, type ActionMap, type Request } from './ipc.js';
import { ensurePrivateDirectory, PRIVATE_FILE_MODE, readPrivateFile } from './storage.js';

const SOCKET_NAME = 'workbench.sock';
const KEY_NAME = 'workbench.key';
const BOOTSTRAP_FD = 3;
const MAX_REQUEST_BYTES = 4096;
const MAX_SOCKET_BYTES = 103; // macOS sockaddr_un.sun_path 留出结尾的 NUL。

export interface StatusChannelAdapter {
  readonly socketPath: string;
  subscribe(listener: (frame: StatusFrame) => void): () => void;
  close(): Promise<void>;
}

export interface CoordinatorFrameSink {
  onStatusFrame?(frame: StatusFrame): void | Promise<void>;
  close?(): void | Promise<void>;
}

// 独立服务只依赖打包清单中的模块。来源由服务端注入，发送前再次校验最小投影。
const epoch = z.number().int().safe().positive();
const boardRowSchema = z.strictObject({
  ref: z.strictObject({ projectId: runIdSchema, runId: runIdSchema, taskId: runIdSchema, attemptId: runIdSchema }),
  source: z.enum(FRAME_SOURCES),
  roleId: runIdSchema,
  phase: runIdSchema,
  ownerEpoch: epoch,
  instance: z.strictObject({ instanceId: runIdSchema, processEpoch: epoch }).optional(),
  state: z.enum(FRAME_STATES),
  observedAt: z.number().int().safe().nonnegative(),
  jumpRef: runIdSchema.optional(),
  reasonCode: z.enum(FRAME_REASON_CODES).optional(),
}).refine(row => (row.instance !== undefined || row.state === 'unknown')
  && (row.jumpRef === undefined || (row.state !== 'unknown' && row.state !== 'present')));
export type BoardRow = z.infer<typeof boardRowSchema>;
const boardSnapshot = z.array(boardRowSchema);

export interface ServeWorkbenchOptions {
  readonly statusChannel?: StatusChannelAdapter;
  readonly closeStatusChannelOnClose?: boolean;
  readonly coordinator?: CoordinatorFrameSink;
  readonly closeCoordinatorOnClose?: boolean;
  readonly readBoard?: () => Promise<readonly BoardRow[]>;
}

export interface ServiceHandle {
  socketPath: string;
  statusSocketPath?: string;
  publish(frame: StatusFrame): void;
  attachStatusChannel(channel: StatusChannelAdapter): () => void;
  attachCoordinator(coordinator: CoordinatorFrameSink): () => void;
  subscriberCount(): number;
  close(): Promise<void>;
}

async function credential(home: string): Promise<Buffer> {
  const path = join(home, KEY_NAME);
  try {
    const key = await readPrivateFile(path);
    if (key.length !== KEY_BYTES) throw new Error('invalid-key');
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const key = randomBytes(KEY_BYTES);
    await fs.writeFile(path, key, { flag: 'wx', mode: PRIVATE_FILE_MODE });
    return key;
  }
}

function encode(message: object): string {
  return JSON.stringify({ version: IPC_VERSION, ...message }) + '\n';
}

type Subscription = Extract<Request, { action: 'subscribe' }>['params'];

async function receive(socket: Socket, key: Buffer, execute: (request: Request) => Promise<void>,
  clients: Map<Socket, Subscription | null>, readBoard: ServeWorkbenchOptions['readBoard']): Promise<void> {
  const peer = new Peer();
  socket.write(encode({ challenge: peer.challenge }));
  socket.setEncoding('utf8');
  let pending = '';
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    try {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop()!;
      if (Buffer.byteLength(pending) > MAX_REQUEST_BYTES) throw new Error('oversized-request');
      for (const line of lines) {
        if (Buffer.byteLength(line) > MAX_REQUEST_BYTES) throw new Error('oversized-request');
        const raw: unknown = JSON.parse(line);
        if (!peer.authenticated) {
          peer.authenticate(raw, key);
          socket.write(encode({ ok: true }));
          continue;
        }
        const request = acceptRequest(raw, peer);
        await execute(request);
        if (socket.destroyed) return;
        let snapshot: string | undefined;
        if (request.action === 'subscribe') {
          if (readBoard) {
            const { runId } = request.params;
            const rows = boardSnapshot.parse(await readBoard());
            if (socket.destroyed) return;
            snapshot = encode({ event: 'board', rows: runId ? rows.filter(row => row.ref.runId === runId) : rows });
          }
          clients.set(socket, request.params);
        }
        socket.write(encode({ requestId: request.requestId, ok: true }));
        if (snapshot) socket.write(snapshot);
      }
    } catch {
      if (socket.destroyed) return;
      clients.set(socket, null);
      socket.end(encode({ ok: false, error: 'rejected' }), () => socket.destroy());
      return;
    }
  }
}

async function publishSocket(bound: string, path: string) {
  const owner = await fs.lstat(bound, { bigint: true });
  if (!owner.isSocket() || owner.uid !== BigInt(process.getuid!())) throw new Error('unsafe-socket');
  await fs.chmod(bound, PRIVATE_FILE_MODE);
  // 新旧实例都不能覆盖已有地址，包括看似失效但归属不明的旧套接字。
  const reservation = await fs.open(path, 'wx', PRIVATE_FILE_MODE);
  try {
    const reserved = await reservation.stat({ bigint: true });
    const current = await fs.lstat(path, { bigint: true });
    if (reserved.dev !== current.dev || reserved.ino !== current.ino) throw new Error('socket-path-changed');
    await fs.rename(bound, path);
    return owner;
  } finally {
    await reservation.close();
  }
}

export async function serveWorkbench(
  home: string,
  handlers: ActionMap,
  options?: ServeWorkbenchOptions,
): Promise<ServiceHandle> {
  const socketPath = join(home, SOCKET_NAME);
  // Node 关闭监听器时会自动移除最初绑定的名字，不能让它误删被替换的公共路径。
  const bound = join(home, `.${randomBytes(8).toString('hex')}`);
  if (!isAbsolute(home) || Buffer.byteLength(bound) > MAX_SOCKET_BYTES) throw new Error('invalid-home');
  await ensurePrivateDirectory(home);
  const key = await credential(home);
  const clients = new Map<Socket, Subscription | null>();
  const execute = createDispatcher(handlers);
  const server = createServer(socket => {
    clients.set(socket, null);
    socket.once('close', () => clients.delete(socket));
    socket.on('error', () => socket.destroy());
    void receive(socket, key, execute, clients, options?.readBoard).catch(() => socket.destroy());
  });
  server.listen(bound);
  await once(server, 'listening');
  const owner = await publishSocket(bound, socketPath).catch(error => {
    server.close();
    for (const socket of clients.keys()) socket.destroy();
    throw error;
  });

  const coordinators = new Set<CoordinatorFrameSink>();

  function publish(raw: StatusFrame): void {
    const frame = parseFrame(raw);
    const event = encode({ event: 'status', frame });
    for (const [socket, filter] of clients) {
      if (!filter || (filter.runId && filter.runId !== frame.ref.runId)) continue;
      if (socket.writableNeedDrain) socket.destroy();
      else socket.write(event);
    }
    for (const coordinator of coordinators) {
      try {
        const result = coordinator.onStatusFrame?.(frame);
        if (result && typeof (result as Promise<void>).catch === 'function') {
          void (result as Promise<void>).catch(() => {});
        }
      } catch {
        // 单个协调监听异常不拖垮独立服务事件循环
      }
    }
  }

  const attached = new Set<{ channel: StatusChannelAdapter; detach: () => void }>();
  let currentStatusSocketPath: string | undefined;

  function attachStatusChannel(channel: StatusChannelAdapter): () => void {
    const detach = channel.subscribe(frame => publish(frame));
    const entry = { channel, detach };
    attached.add(entry);
    currentStatusSocketPath = channel.socketPath;
    return () => {
      if (!attached.delete(entry)) return;
      detach();
      const last = [...attached].at(-1);
      currentStatusSocketPath = last?.channel.socketPath;
    };
  }

  function attachCoordinator(coordinator: CoordinatorFrameSink): () => void {
    coordinators.add(coordinator);
    return () => {
      coordinators.delete(coordinator);
    };
  }

  if (options?.statusChannel) {
    attachStatusChannel(options.statusChannel);
  }
  if (options?.coordinator) {
    attachCoordinator(options.coordinator);
  }

  let closing: Promise<void> | undefined;
  async function close() {
    const channelsToClose: StatusChannelAdapter[] = [];
    for (const entry of attached) {
      entry.detach();
      if (options?.closeStatusChannelOnClose) channelsToClose.push(entry.channel);
    }
    attached.clear();
    currentStatusSocketPath = undefined;
    const coordinatorsToClose = options?.closeCoordinatorOnClose ? [...coordinators] : [];
    coordinators.clear();
    try {
      const current = await fs.lstat(socketPath, { bigint: true }).catch(() => undefined);
      if (current?.isSocket() && current.dev === owner.dev && current.ino === owner.ino) {
        await fs.rename(socketPath, bound);
      }
    } finally {
      const stopped = once(server, 'close');
      server.close();
      for (const socket of clients.keys()) socket.destroy();
      await stopped;
      for (const channel of channelsToClose) {
        await channel.close().catch(() => {});
      }
      for (const coordinator of coordinatorsToClose) {
        await Promise.resolve(coordinator.close?.()).catch(() => {});
      }
    }
  }
  return {
    socketPath,
    get statusSocketPath() {
      return currentStatusSocketPath;
    },
    publish,
    attachStatusChannel,
    attachCoordinator,
    subscriberCount() {
      let count = 0;
      for (const filter of clients.values()) {
        if (filter !== null) count++;
      }
      return count;
    },
    close: () => closing ??= close(),
  };
}

async function main(): Promise<void> {
  const [, , home, bootstrap] = process.argv;
  if (!home || (bootstrap && bootstrap !== '--bootstrap-fd3')) throw new Error('invalid-launch');
  const service = await serveWorkbench(home, {});
  try {
    if (bootstrap) {
      const pipe = fstatSync(BOOTSTRAP_FD);
      if (!pipe.isFIFO() && !pipe.isSocket()) throw new Error('invalid-pipe');
      writeFileSync(BOOTSTRAP_FD, await readPrivateFile(join(home, KEY_NAME)));
      closeSync(BOOTSTRAP_FD);
    }
    const stop = () => { void service.close(); };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  } catch (error) {
    await service.close();
    throw error;
  }
}

if (import.meta.main) {
  main().catch(() => {
    console.error('workbench-start-failed');
    process.exitCode = 1;
  });
}
