import { createHash, randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { parseFrame, type StatusFrame } from './contracts.js';
import { runIdSchema } from './ipc.js';

export const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;
const SNAPSHOT_VERSION = 1;

export async function checkPrivateDirectory(path: string): Promise<void> {
  const info = await fs.lstat(path);
  if (!info.isDirectory() || info.uid !== process.getuid!() || (info.mode & 0o777) !== PRIVATE_DIR_MODE) {
    throw new Error('unsafe-directory');
  }
}

export async function ensurePrivateDirectory(path: string): Promise<void> {
  await fs.mkdir(path, { recursive: true, mode: PRIVATE_DIR_MODE });
  await checkPrivateDirectory(path);
}

export async function readPrivateFile(path: string): Promise<Buffer> {
  const file = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid!() || (info.mode & 0o777) !== PRIVATE_FILE_MODE) {
      throw new Error('unsafe-file');
    }
    return await file.readFile();
  } finally {
    await file.close();
  }
}

const snapshotSchema = z.strictObject({
  version: z.literal(SNAPSHOT_VERSION),
  generation: z.number().int().safe().positive(),
  runId: runIdSchema,
  frames: z.array(z.unknown()),
});
const storedSchema = snapshotSchema.extend({ checksum: z.string() });
export type Snapshot = Omit<z.infer<typeof snapshotSchema>, 'frames'> & { frames: StatusFrame[] };

function validated(value: unknown): Snapshot {
  const parsed = snapshotSchema.safeParse(value);
  if (!parsed.success) throw new Error('invalid-snapshot');
  const frames = parsed.data.frames.map(parseFrame);
  if (frames.some(frame => frame.ref.runId !== parsed.data.runId)) throw new Error('invalid-snapshot');
  return { ...parsed.data, frames };
}

function checksum(snapshot: Snapshot): string {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

export async function readSnapshot(path: string): Promise<Snapshot> {
  await checkPrivateDirectory(dirname(path));
  const bytes = await readPrivateFile(path);
  try {
    const { checksum: expected, ...value } = storedSchema.parse(JSON.parse(bytes.toString('utf8')));
    const snapshot = validated(value);
    if (checksum(snapshot) !== expected) throw new Error('checksum-mismatch');
    return snapshot;
  } catch {
    throw new Error('invalid-snapshot');
  }
}

export async function writePrivateFileAtomic(path: string, data: string | Buffer): Promise<void> {
  const directory = dirname(path);
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  const file = await fs.open(temporary, 'wx', PRIVATE_FILE_MODE);
  try {
    await file.writeFile(data);
    await file.sync();
  } finally {
    await file.close();
  }
  await fs.rename(temporary, path);
  const parent = await fs.open(directory, 'r');
  try {
    await parent.sync();
  } finally {
    await parent.close();
  }
}

async function commitSnapshot(path: string, snapshot: Snapshot): Promise<void> {
  const directory = dirname(path);
  await ensurePrivateDirectory(directory);
  const current = await readSnapshot(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (current && (current.runId !== snapshot.runId || current.generation >= snapshot.generation)) {
    throw new Error('snapshot-conflict');
  }
  await writePrivateFileAtomic(path, JSON.stringify({ ...snapshot, checksum: checksum(snapshot) }));
}

// 单实例服务内，同一文件的代次校验和替换不能互相穿插。
const writes = new Map<string, Promise<void>>();

export async function replaceSnapshot(path: string, value: Snapshot): Promise<void> {
  const snapshot = validated(value);
  const target = resolve(path);
  const previous = writes.get(target) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(() => commitSnapshot(target, snapshot));
  writes.set(target, next);
  try {
    await next;
  } finally {
    if (writes.get(target) === next) writes.delete(target);
  }
}
