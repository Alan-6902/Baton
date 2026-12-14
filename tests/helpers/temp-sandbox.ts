// 测试专用临时根目录管理：统一在 TMPDIR 下创建短名称隔离根目录，结束时仅清理自身创建的临时目录，
// 绝不向用户真实的 ~/.Trash 写入任何测试残留；并为产品代码提供沙箱 .Trash 注入目录。
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative } from 'node:path';

const ROOT_PREFIX = 'bt';

function resolveBaseTmpDir(): string {
  const raw = process.env.TMPDIR?.trim() || tmpdir() || '/tmp';
  const normalized = raw.replace(/\/+$/, '') || '/tmp';
  mkdirSync(normalized, { recursive: true });
  return normalized;
}

function isInsideRoot(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

export interface TestTempSandbox {
  /** 获取或创建位于 TMPDIR 下的唯一套件临时根目录（尽量保持短路径以兼容 macOS Unix socket 上限）。 */
  ensureRoot(): string;
  /** 获取或创建套件临时根目录的 canonical 路径。 */
  ensureRootReal(): string;
  /** 异步在套件临时根下新建并跟踪一个子目录。 */
  makeDir(prefix?: string): Promise<string>;
  /** 异步在套件临时根下新建并跟踪一个子目录，返回 realpath。 */
  makeDirReal(prefix?: string): Promise<string>;
  /** 同步在套件临时根下新建并跟踪一个子目录。 */
  makeDirSync(prefix?: string): string;
  /** 同步在套件临时根下新建并跟踪一个子目录，返回 realpath。 */
  makeDirRealSync(prefix?: string): string;
  /** 在套件临时根下确保沙箱 .Trash 目录存在，用于注入产品代码的 trashDir。 */
  ensureTrashDir(): Promise<string>;
  /** 同步版本：在套件临时根下确保沙箱 .Trash 目录存在。 */
  ensureTrashDirSync(): string;
  /** 判断给定路径是否严格属于当前套件临时根下的自建目录。 */
  isOwned(dirPath: string): boolean;
  /** 仅当路径属于当前套件临时根内时删除之（绝不触碰外部目录）。 */
  removeOwned(dirPath: string): Promise<void>;
  /** 同步版本：仅当路径属于当前套件临时根内时删除之。 */
  removeOwnedSync(dirPath: string): void;
  /** 清理本次已跟踪的所有子目录（适用于 afterEach）。 */
  cleanupTracked(): Promise<void>;
  /** 同步清理本次已跟踪的所有子目录（适用于同步 afterEach）。 */
  cleanupTrackedSync(): void;
  /** 清理整个套件临时根目录含沙箱 .Trash（适用于 afterAll）。 */
  cleanupRoot(): Promise<void>;
  /** 同步清理整个套件临时根目录含沙箱 .Trash（适用于同步 afterAll）。 */
  cleanupRootSync(): void;
}

export function createTestTempSandbox(): TestTempSandbox {
  let root = '';
  let rootReal = '';
  let trashDir = '';
  const tracked: string[] = [];

  function ensureRoot(): string {
    if (root) return root;
    const base = resolveBaseTmpDir();
    root = mkdtempSync(join(base, ROOT_PREFIX));
    chmodSync(root, 0o700);
    rootReal = realpathSync(root);
    return root;
  }

  function ensureRootReal(): string {
    ensureRoot();
    return rootReal;
  }

  function isOwned(dirPath: string): boolean {
    if (!root || !isAbsolute(dirPath)) return false;
    return isInsideRoot(dirPath, root) || (rootReal !== '' && isInsideRoot(dirPath, rootReal));
  }

  function assertSafeRoot(): boolean {
    if (!root || !rootReal) return false;
    if (!basename(rootReal).startsWith(ROOT_PREFIX)) return false;
    try {
      const info = statSync(root);
      if (typeof process.getuid === 'function' && info.uid !== process.getuid()) return false;
    } catch {
      return false;
    }
    return true;
  }

  async function removeOwned(dirPath: string): Promise<void> {
    if (!isOwned(dirPath)) {
      throw new Error(`refuse-clean-unowned-dir:${dirPath}`);
    }
    try {
      await rm(dirPath, { recursive: true, force: true });
    } catch {
      await chmod(dirPath, 0o700).catch(() => {});
      await rm(dirPath, { recursive: true, force: true }).catch(() => {});
    }
  }

  function removeOwnedSync(dirPath: string): void {
    if (!isOwned(dirPath)) {
      throw new Error(`refuse-clean-unowned-dir:${dirPath}`);
    }
    try {
      rmSync(dirPath, { recursive: true, force: true });
    } catch {
      try { chmodSync(dirPath, 0o700); } catch { /* ignore */ }
      rmSync(dirPath, { recursive: true, force: true });
    }
  }

  return {
    ensureRoot,
    ensureRootReal,
    async makeDir(prefix = 'd-'): Promise<string> {
      const dir = await mkdtemp(join(ensureRoot(), prefix));
      tracked.push(dir);
      return dir;
    },
    async makeDirReal(prefix = 'd-'): Promise<string> {
      const raw = await mkdtemp(join(ensureRoot(), prefix));
      const canonical = await realpath(raw);
      tracked.push(canonical);
      return canonical;
    },
    makeDirSync(prefix = 'd-'): string {
      const dir = mkdtempSync(join(ensureRoot(), prefix));
      tracked.push(dir);
      return dir;
    },
    makeDirRealSync(prefix = 'd-'): string {
      const raw = mkdtempSync(join(ensureRoot(), prefix));
      const canonical = realpathSync(raw);
      tracked.push(canonical);
      return canonical;
    },
    async ensureTrashDir(): Promise<string> {
      if (!trashDir) {
        trashDir = join(ensureRoot(), '.Trash');
      }
      await mkdir(trashDir, { recursive: true, mode: 0o700 });
      return trashDir;
    },
    ensureTrashDirSync(): string {
      if (!trashDir) {
        trashDir = join(ensureRoot(), '.Trash');
      }
      mkdirSync(trashDir, { recursive: true, mode: 0o700 });
      return trashDir;
    },
    isOwned,
    removeOwned,
    removeOwnedSync,
    async cleanupTracked(): Promise<void> {
      for (const dir of tracked.splice(0).reverse()) {
        await removeOwned(dir);
      }
    },
    cleanupTrackedSync(): void {
      for (const dir of tracked.splice(0).reverse()) {
        removeOwnedSync(dir);
      }
    },
    async cleanupRoot(): Promise<void> {
      tracked.length = 0;
      if (!assertSafeRoot()) {
        root = '';
        rootReal = '';
        trashDir = '';
        return;
      }
      const target = root;
      root = '';
      rootReal = '';
      trashDir = '';
      await rm(target, { recursive: true, force: true });
    },
    cleanupRootSync(): void {
      tracked.length = 0;
      if (!assertSafeRoot()) {
        root = '';
        rootReal = '';
        trashDir = '';
        return;
      }
      const target = root;
      root = '';
      rootReal = '';
      trashDir = '';
      rmSync(target, { recursive: true, force: true });
    },
  };
}
