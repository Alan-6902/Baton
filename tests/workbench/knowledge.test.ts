import { createHash, randomUUID } from 'node:crypto';
import { chmod, link, mkdir, mkdtemp, realpath, rename, symlink, truncate, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsensusStore } from '../../src/consensus/store.js';
import { resolvePaths } from '../../src/core/paths.js';
import { memoryExport, type MagpieMemoryAdapter } from '../../src/workbench/knowledge/magpie.js';
import { noteLink, ObsidianLinkError, type Binding } from '../../src/workbench/knowledge/obsidian.js';
import {
  collectSelection,
  KnowledgeSelectionError,
  type Scope,
} from '../../src/workbench/knowledge/sources.js';

const roots: string[] = [];
const lockedDirs: string[] = [];

afterEach(async () => {
  for (const dir of lockedDirs.splice(0).reverse()) {
    await chmod(dir, 0o700).catch(() => {});
  }
  for (const root of roots.splice(0)) {
    await rename(root, join(homedir(), '.Trash', `${basename(root)}-${randomUUID()}`));
  }
});

async function makeTempRoot(prefix = 'bt-know-'): Promise<string> {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  const canonical = await realpath(raw);
  roots.push(canonical);
  return canonical;
}

async function lockDir(dir: string): Promise<void> {
  await chmod(dir, 0o000);
  lockedDirs.push(dir);
}

function sha256(content: string | Uint8Array): string {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`;
}

function makePortableDeclaration(overrides?: Record<string, unknown>) {
  return {
    schemaVersion: 1,
    team: {
      id: 'portable-team',
      version: 'v1',
      rulesVersion: 'rules-1',
      roles: [
        {
          roleId: 'dev',
          cli: 'claude',
          modelGroup: 'code',
          count: 1,
          permissions: ['read', 'write'],
        },
      ],
    },
    resources: [
      {
        kind: 'skill',
        id: 'shared-guide',
        agent: 'claude',
        route: 'shared',
        localOnly: false,
        perCallApproval: true,
      },
    ],
    ...overrides,
  };
}

function makeIsolatedMagpieAdapter(
  items: Array<Record<string, unknown>>,
  capabilityOverrides?: Record<string, unknown>,
  payloadOverrides?: Record<string, unknown>,
) {
  const describeCapabilities = vi.fn(async () => ({
    isolated: true,
    exportWithoutSecrets: true,
    exportWithoutUsage: true,
    exportWithoutSessionAuth: true,
    splittableFromPublicLibrary: true,
    importMergeSemantics: 'scoped-non-destructive',
    ...capabilityOverrides,
  }));
  const exportMemories = vi.fn(async (req: { logicalId: string }) => ({
    schemaVersion: 1,
    logicalId: req.logicalId,
    mergeSemantics: 'scoped-non-destructive',
    items,
    ...payloadOverrides,
  }));
  const adapter: MagpieMemoryAdapter = { describeCapabilities, exportMemories };
  return { adapter, describeCapabilities, exportMemories };
}

describe('scopedVault', () => {
  it('整库与选中子目录同时选择时同一笔记只计一次，且不混淆不同逻辑来源', async () => {
    const root = await makeTempRoot();
    const vaultA = join(root, 'vault-a');
    const vaultB = join(root, 'vault-b');
    const personal = join(root, 'personal');

    await mkdir(join(vaultA, 'notes', 'arch'), { recursive: true });
    await mkdir(join(vaultB, 'notes', 'arch'), { recursive: true });
    await mkdir(join(personal, 'notes', 'arch'), { recursive: true });

    const sharedMarkdown = '# 架构决策\n\n保持隔离。\n';
    const otherMarkdown = '# 首页\n\n欢迎。\n';

    await writeFile(join(vaultA, 'notes', 'arch', 'design.md'), sharedMarkdown, 'utf8');
    await writeFile(join(vaultA, 'index.md'), otherMarkdown, 'utf8');
    await writeFile(join(vaultB, 'notes', 'arch', 'design.md'), sharedMarkdown, 'utf8');
    await writeFile(join(personal, 'notes', 'arch', 'design.md'), sharedMarkdown, 'utf8');

    const bindingA: Binding = { vaultId: 'vault-a', vaultName: 'Vault A', rootPath: vaultA };
    const bindingB: Binding = { vaultId: 'vault-b', vaultName: 'Vault B', rootPath: vaultB };

    const result = await collectSelection({
      selectedSources: ['obsidian', 'personal-memory'],
      obsidian: [
        { binding: bindingA, mode: 'vault' },
        { binding: bindingA, mode: 'subpaths', subpaths: ['notes/arch'] },
        { binding: bindingB, mode: 'subpaths', subpaths: ['notes/arch'] },
      ],
      personalMemory: [{ logicalId: 'me', rootPath: personal, subpaths: ['notes/arch'] }],
    });

    expect(result.status).toBe('ready');
    expect(result.conflicts).toEqual([]);
    expect(result.blockedSources).toEqual([]);

    const keys = result.entries.map(e => `${e.source}:${e.logicalId}:${e.relativePath}`);
    expect(keys).toEqual([
      'obsidian:vault-a:index.md',
      'obsidian:vault-a:notes/arch/design.md',
      'obsidian:vault-b:notes/arch/design.md',
      'personal-memory:me:notes/arch/design.md',
    ]);

    expect(result.manifest.deduplicatedCount).toBe(1);
    expect(result.deduplicated).toEqual([
      {
        source: 'obsidian',
        logicalId: 'vault-a',
        relativePath: 'notes/arch/design.md',
        digest: sha256(sharedMarkdown),
        occurrences: 2,
      },
    ]);
  });

  it('仅选中子目录时物理上不触碰未选区域', async () => {
    const root = await makeTempRoot();
    const vault = join(root, 'vault');
    const selectedDir = join(vault, 'public');
    const unselectedDir = join(vault, 'unselected-journal');
    await mkdir(selectedDir, { recursive: true });
    await mkdir(unselectedDir, { recursive: true });

    await writeFile(join(selectedDir, 'note.md'), '# 选中笔记\n', 'utf8');
    await writeFile(join(unselectedDir, 'diary.md'), 'SECRET_UNSELECTED_MARKER\n', 'utf8');
    await lockDir(unselectedDir);

    const result = await collectSelection({
      selectedSources: ['obsidian'],
      obsidian: [
        {
          binding: { vaultId: 'work-vault', vaultName: 'Work', rootPath: vault },
          mode: 'subpaths',
          subpaths: ['public'],
        },
      ],
    });

    expect(result.status).toBe('ready');
    expect(result.entries.map(e => e.relativePath)).toEqual(['public/note.md']);
    expect(JSON.stringify(result.manifest)).not.toContain('SECRET_UNSELECTED_MARKER');
    expect(JSON.stringify(result.manifest)).not.toContain('unselected-journal');
  });

  it('整库扫描跳过插件、缓存、私密目录、机器设置和版本库且零读取内部文件', async () => {
    const root = await makeTempRoot();
    const vault = join(root, 'vault');
    const pluginDir = join(vault, '.obsidian', 'plugins', 'evil-plugin');
    const cacheDir = join(vault, '.cache');
    const privateDir = join(vault, '.private');
    const gitDir = join(vault, '.git');
    const trashDir = join(vault, '.trash');
    const cliDir = join(vault, '.claude');

    await mkdir(join(vault, 'notes'), { recursive: true });
    await mkdir(pluginDir, { recursive: true });
    await mkdir(cacheDir, { recursive: true });
    await mkdir(privateDir, { recursive: true });
    await mkdir(gitDir, { recursive: true });
    await mkdir(trashDir, { recursive: true });
    await mkdir(cliDir, { recursive: true });

    await writeFile(join(vault, 'notes', 'valid.md'), '# 正常笔记\n', 'utf8');
    await writeFile(join(pluginDir, 'main.js'), 'SECRET_PLUGIN_CODE', 'utf8');
    await writeFile(join(vault, '.obsidian', 'workspace.json'), '{"machine":"secret"}', 'utf8');
    await writeFile(join(cacheDir, 'index.bin'), 'SECRET_CACHE', 'utf8');
    await writeFile(join(privateDir, 'keys.md'), 'SECRET_PRIVATE_MARKER', 'utf8');
    await writeFile(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
    await writeFile(join(trashDir, 'old.md'), 'SECRET_TRASH', 'utf8');
    await writeFile(join(cliDir, 'history.jsonl'), '{"prompt":"SECRET_HISTORY"}\n', 'utf8');

    // 锁死所有禁区目录与机器配置文件（保持 .obsidian 可核验不存在 sync.json，同时硬证明绝不进入 plugins 且绝不读 workspace.json）
    await lockDir(join(vault, '.obsidian', 'plugins'));
    await lockDir(join(vault, '.obsidian', 'workspace.json'));
    await lockDir(cacheDir);
    await lockDir(privateDir);
    await lockDir(gitDir);
    await lockDir(trashDir);
    await lockDir(cliDir);

    const result = await collectSelection({
      selectedSources: ['obsidian'],
      obsidian: [
        {
          binding: { vaultId: 'main', vaultName: 'Main', rootPath: vault },
          mode: 'vault',
        },
      ],
    });

    expect(result.status).toBe('ready');
    expect(result.entries.map(e => e.relativePath)).toEqual(['notes/valid.md']);
    expect(result.excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ relativePath: '.obsidian', reason: 'obsidian-machine-settings' }),
        expect.objectContaining({ relativePath: '.cache', reason: 'cache-directory' }),
        expect.objectContaining({ relativePath: '.private', reason: 'private-directory' }),
        expect.objectContaining({ relativePath: '.git', reason: 'vcs-directory' }),
        expect.objectContaining({ relativePath: '.trash', reason: 'cache-directory' }),
        expect.objectContaining({ relativePath: '.claude', reason: 'cli-private-history' }),
      ]),
    );
    const serialized = JSON.stringify(result.manifest);
    expect(serialized).not.toContain('SECRET_');
  });

  it('拒绝指向库外与库内未选区的软链及目录别名且零越界读取', async () => {
    const root = await makeTempRoot();
    const outside = join(root, 'outside');
    const vault = join(root, 'vault');
    await mkdir(outside, { recursive: true });
    await mkdir(join(vault, 'allowed'), { recursive: true });
    await mkdir(join(vault, 'unselected'), { recursive: true });

    await writeFile(join(outside, 'secret.md'), 'OUTSIDE_SECRET_MARKER', 'utf8');
    await writeFile(join(vault, 'unselected', 'private.md'), 'UNSELECTED_SECRET_MARKER', 'utf8');
    await writeFile(join(vault, 'allowed', 'ok.md'), '# ok\n', 'utf8');

    // 1. 库内文件软链指向库外
    await symlink(join(outside, 'secret.md'), join(vault, 'allowed', 'escape.md'));
    await lockDir(outside);

    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [
          {
            binding: { vaultId: 'v1', vaultName: 'V1', rootPath: vault },
            mode: 'subpaths',
            subpaths: ['allowed'],
          },
        ],
      }),
    ).rejects.toMatchObject({ name: 'KnowledgeSelectionError', code: 'symlink-escape' });

    // 2. 选中目录内软链指向库内未选目录（目录别名越界）
    const vault2 = join(root, 'vault2');
    await mkdir(join(vault2, 'allowed'), { recursive: true });
    await mkdir(join(vault2, 'unselected'), { recursive: true });
    await writeFile(join(vault2, 'unselected', 'hidden.md'), 'HIDDEN_SECRET', 'utf8');
    await symlink(join(vault2, 'unselected'), join(vault2, 'allowed', 'alias-dir'));
    await lockDir(join(vault2, 'unselected'));

    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [
          {
            binding: { vaultId: 'v2', vaultName: 'V2', rootPath: vault2 },
            mode: 'subpaths',
            subpaths: ['allowed'],
          },
        ],
      }),
    ).rejects.toMatchObject({ name: 'KnowledgeSelectionError', code: 'symlink-escape' });

    // 3. 根路径本身是软链目录别名
    const aliasRoot = join(root, 'vault-alias');
    await symlink(vault2, aliasRoot);
    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [
          {
            binding: { vaultId: 'v3', vaultName: 'V3', rootPath: aliasRoot },
            mode: 'subpaths',
            subpaths: ['allowed'],
          },
        ],
      }),
    ).rejects.toMatchObject({ name: 'KnowledgeSelectionError', code: 'directory-alias' });

    // 4. 祖先中间存在用户自建目录软链别名
    const parentReal = join(root, 'real-parent');
    const nestedVault = join(parentReal, 'nested-vault');
    await mkdir(join(nestedVault, 'docs'), { recursive: true });
    await writeFile(join(nestedVault, 'docs', 'a.md'), '# a\n', 'utf8');
    const parentAlias = join(root, 'alias-parent');
    await symlink(parentReal, parentAlias);

    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [
          {
            binding: { vaultId: 'v4', vaultName: 'V4', rootPath: join(parentAlias, 'nested-vault') },
            mode: 'vault',
          },
        ],
      }),
    ).rejects.toMatchObject({ name: 'KnowledgeSelectionError', code: 'directory-alias' });
  });

  it('显式选择绝对路径、目录穿越、私密目录、插件、缓存或 CLI 私有历史目录一律拒绝', async () => {
    const root = await makeTempRoot();
    const vault = join(root, 'vault');
    await mkdir(join(vault, '.obsidian', 'plugins'), { recursive: true });
    await mkdir(join(vault, '.cache'), { recursive: true });
    await mkdir(join(vault, '.private'), { recursive: true });
    await lockDir(join(vault, '.obsidian', 'plugins'));
    await lockDir(join(vault, '.private'));

    const binding: Binding = { vaultId: 'v-bad', vaultName: 'VBad', rootPath: vault };

    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [{ binding, mode: 'subpaths', subpaths: ['/etc/passwd'] }],
      }),
    ).rejects.toMatchObject({ code: 'absolute-path' });

    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [{ binding, mode: 'subpaths', subpaths: ['../outside'] }],
      }),
    ).rejects.toMatchObject({ code: 'path-traversal' });

    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [{ binding, mode: 'subpaths', subpaths: ['.obsidian/plugins'] }],
      }),
    ).rejects.toMatchObject({ code: 'forbidden-directory' });

    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [{ binding, mode: 'subpaths', subpaths: ['.cache'] }],
      }),
    ).rejects.toMatchObject({ code: 'forbidden-directory' });

    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [{ binding, mode: 'subpaths', subpaths: ['.private'] }],
      }),
    ).rejects.toMatchObject({ code: 'forbidden-directory' });

    // CLI 私有历史路径（包括旧 resolvePaths 产出的结构）拒绝读取
    const fakeCliHistory = join(root, '.claude', 'projects');
    await mkdir(fakeCliHistory, { recursive: true });
    await writeFile(join(fakeCliHistory, 'session.md'), 'CLI_PRIVATE_MARKER', 'utf8');
    await lockDir(fakeCliHistory);

    await expect(
      collectSelection({
        selectedSources: ['personal-memory'],
        personalMemory: [{ logicalId: 'bad-cli', rootPath: fakeCliHistory }],
      }),
    ).rejects.toMatchObject({ code: 'cli-private-history' });

    const oldPaths = resolvePaths({
      cwd: join(root, 'project'),
      stateDir: join(root, '.local', 'state', 'baton', 'by-workspace', 'abc'),
      configDir: join(root, '.config', 'baton'),
    });
    await mkdir(oldPaths.stateDir, { recursive: true });
    await expect(
      collectSelection({
        selectedSources: ['project-memory'],
        projectMemory: [{ logicalId: 'bad-state', rootPath: oldPaths.stateDir }],
      }),
    ).rejects.toMatchObject({ code: 'cli-private-history' });
  });

  it('拒绝未选来源以及与已有同步目录重叠的双同步', async () => {
    const root = await makeTempRoot();
    const vault = join(root, 'vault');
    const personal = join(root, 'personal');
    await mkdir(vault, { recursive: true });
    await mkdir(personal, { recursive: true });
    await writeFile(join(vault, 'ok.md'), '# ok\n', 'utf8');
    await writeFile(join(personal, 'p.md'), '# p\n', 'utf8');
    await lockDir(personal);

    // 1. 传入未在 selectedSources 中的来源 -> 直接拒绝且零触碰
    const { adapter, describeCapabilities, exportMemories } = makeIsolatedMagpieAdapter([]);
    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [{ binding: { vaultId: 'v', vaultName: 'V', rootPath: vault }, mode: 'vault' }],
        personalMemory: [{ logicalId: 'me', rootPath: personal }],
      }),
    ).rejects.toMatchObject({ code: 'unselected-source' });

    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [{ binding: { vaultId: 'v', vaultName: 'V', rootPath: vault }, mode: 'vault' }],
        magpie: { logicalId: 'mg', adapter },
      }),
    ).rejects.toMatchObject({ code: 'unselected-source' });
    expect(describeCapabilities).not.toHaveBeenCalled();
    expect(exportMemories).not.toHaveBeenCalled();

    // 2. 双同步：显式 existingSync 声明
    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [
          {
            binding: {
              vaultId: 'v-sync',
              vaultName: 'VSync',
              rootPath: vault,
              existingSync: 'obsidian-sync',
            },
            mode: 'vault',
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'duplicate-sync-conflict' });

    // 3. 双同步：existingSyncRoots 与 Vault 父子目录重叠
    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [
          {
            binding: {
              vaultId: 'v-overlap',
              vaultName: 'VOverlap',
              rootPath: vault,
              existingSyncRoots: [root],
            },
            mode: 'vault',
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'duplicate-sync-conflict' });

    // 4. 双同步：目录内存在 .obsidian/sync.json 或 .stfolder 同步标记
    const syncedVault = join(root, 'synced-vault');
    await mkdir(join(syncedVault, '.obsidian'), { recursive: true });
    await mkdir(join(syncedVault, 'notes'), { recursive: true });
    await writeFile(join(syncedVault, '.obsidian', 'sync.json'), '{"enabled":true}', 'utf8');
    await writeFile(join(syncedVault, 'notes', 'a.md'), '# a\n', 'utf8');
    await lockDir(join(syncedVault, 'notes'));

    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [
          {
            binding: { vaultId: 'v-marker', vaultName: 'VMarker', rootPath: syncedVault },
            mode: 'vault',
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'duplicate-sync-conflict' });
  });
});

describe('附件校验、精确字节与冲突检测', () => {
  it('校验附件类型和大小，保留允许附件的精确字节，超限明确列出且不读入大文件', async () => {
    const root = await makeTempRoot();
    const vault = join(root, 'vault');
    await mkdir(join(vault, 'assets'), { recursive: true });

    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
    const hugePdfBytes = Buffer.alloc(1024, 0x25);
    await writeFile(join(vault, 'note.md'), '# 带附件\n', 'utf8');
    await writeFile(join(vault, 'assets', 'diagram.png'), pngBytes);
    await writeFile(join(vault, 'assets', 'oversized.pdf'), hugePdfBytes);
    await writeFile(join(vault, 'assets', 'runner.sh'), '#!/bin/sh\necho bad\n', 'utf8');

    const result = await collectSelection({
      selectedSources: ['obsidian'],
      obsidian: [
        {
          binding: { vaultId: 'att-vault', vaultName: 'AttVault', rootPath: vault },
          mode: 'vault',
        },
      ],
      limits: { maxAttachmentBytes: 256 },
    });

    expect(result.status).toBe('ready');
    const paths = result.entries.map(e => e.relativePath);
    expect(paths).toEqual(['assets/diagram.png', 'note.md']);

    const pngEntry = result.entries.find(e => e.relativePath === 'assets/diagram.png');
    expect(pngEntry).toBeDefined();
    expect(pngEntry?.kind).toBe('attachment');
    expect(pngEntry?.mediaType).toBe('image/png');
    expect(pngEntry?.sizeBytes).toBe(pngBytes.byteLength);
    expect(pngEntry?.digest).toBe(sha256(pngBytes));
    expect(Buffer.from(pngEntry!.bytes).equals(Buffer.from(pngBytes))).toBe(true);

    expect(result.oversizedAttachments).toEqual([
      {
        source: 'obsidian',
        logicalId: 'att-vault',
        relativePath: 'assets/oversized.pdf',
        mediaType: 'application/pdf',
        sizeBytes: 1024,
        maxBytes: 256,
        reason: 'attachment-too-large',
      },
    ]);
    expect(result.manifest.oversizedAttachments).toEqual(result.oversizedAttachments);

    expect(result.excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          relativePath: 'assets/runner.sh',
          reason: 'unsupported-attachment-type',
        }),
        expect.objectContaining({
          relativePath: 'assets/oversized.pdf',
          reason: 'attachment-too-large',
        }),
      ]),
    );
  });

  it('同路径内容变化、大小写冲突与 Unicode NFC/NFD 冲突均阻断并返回可核实结果，绝不静默覆盖', async () => {
    const root = await makeTempRoot();
    const dirA = join(root, 'copy-a');
    const dirB = join(root, 'copy-b');
    await mkdir(join(dirA, 'Notes'), { recursive: true });
    await mkdir(join(dirB, 'notes'), { recursive: true });

    // 1. 同一路径不同内容
    await writeFile(join(dirA, 'same.md'), 'version A\n', 'utf8');
    await writeFile(join(dirB, 'same.md'), 'version B\n', 'utf8');

    // 2. 大小写折叠冲突（跨两个物理目录在 APFS 上可独立构造）
    await writeFile(join(dirA, 'Notes', 'Plan.md'), '# Upper\n', 'utf8');
    await writeFile(join(dirB, 'notes', 'plan.md'), '# Lower\n', 'utf8');

    // 3. Unicode NFC vs NFD 冲突
    const nfcName = 'caf\u00e9.md';
    const nfdName = 'cafe\u0301.md';
    await writeFile(join(dirA, nfcName), '# NFC\n', 'utf8');
    await writeFile(join(dirB, nfdName), '# NFD\n', 'utf8');

    // 4. 一条无冲突正常笔记
    await writeFile(join(dirA, 'clean.md'), '# Clean\n', 'utf8');

    const result = await collectSelection({
      selectedSources: ['project-memory'],
      projectMemory: [
        { logicalId: 'proj-conflict', rootPath: dirA },
        { logicalId: 'proj-conflict', rootPath: dirB },
      ],
    });

    expect(result.status).toBe('blocked');
    // 冲突条目不得静默保留在 entries 中
    expect(result.entries.map(e => e.relativePath)).toEqual(['clean.md']);

    const reasons = result.conflicts.map(c => c.reason).sort();
    expect(reasons).toEqual(['case-collision', 'content-mismatch', 'unicode-collision']);

    const contentConflict = result.conflicts.find(c => c.reason === 'content-mismatch');
    expect(contentConflict?.paths).toEqual(['same.md']);
    expect(contentConflict?.digests).toEqual([sha256('version A\n'), sha256('version B\n')].sort());

    const caseConflict = result.conflicts.find(c => c.reason === 'case-collision');
    expect(caseConflict?.paths).toEqual(['Notes/Plan.md', 'notes/plan.md']);

    const unicodeConflict = result.conflicts.find(c => c.reason === 'unicode-collision');
    expect(unicodeConflict?.canonicalKey).toBe('caf\u00e9.md');
    expect(unicodeConflict?.paths.length).toBe(2);
  });

  it('新机换根后相同逻辑内容产出完全一致的 Manifest 且不含本机路径或绑定标识', async () => {
    const machineA = await makeTempRoot('bt-machine-a-');
    const machineB = await makeTempRoot('bt-machine-b-');

    const rootA = join(machineA, 'old-folder', 'knowledge');
    const rootB = join(machineB, 'brand-new-root', 'renamed-vault');
    await mkdir(join(rootA, '主题 目录'), { recursive: true });
    await mkdir(join(rootB, '主题 目录'), { recursive: true });

    const noteContent = '# 换机测试\n\n内容必须逐字节一致。\n';
    await writeFile(join(rootA, '主题 目录', '计划 #1.md'), noteContent, 'utf8');
    await writeFile(join(rootB, '主题 目录', '计划 #1.md'), noteContent, 'utf8');

    const setA = await collectSelection({
      selectedSources: ['obsidian'],
      obsidian: [
        {
          binding: { vaultId: 'logic-vault', vaultName: 'OldName', rootPath: rootA },
          mode: 'vault',
        },
      ],
    });

    const setB = await collectSelection({
      selectedSources: ['obsidian'],
      obsidian: [
        {
          binding: { vaultId: 'logic-vault', vaultName: 'NewName', rootPath: rootB },
          mode: 'vault',
        },
      ],
    });

    expect(setA.status).toBe('ready');
    expect(setB.status).toBe('ready');
    expect(setA.manifest).toEqual(setB.manifest);

    const serialized = JSON.stringify(setA.manifest);
    expect(serialized).not.toContain(machineA);
    expect(serialized).not.toContain(machineB);
    expect(serialized).not.toContain('old-folder');
    expect(serialized).not.toContain('OldName');
    expect(serialized).not.toContain('/private/');
    expect(serialized).not.toContain('/var/');
  });
});

describe('noteLink 官方 URI 构造与边界防护', () => {
  it('正确编码中文、空格与特殊字符且不含本机路径', () => {
    const binding: Binding = {
      vaultId: 'work-vault',
      vaultName: '研发 笔记 #1 & A+B (100%)',
      rootPath: '/synthetic/local/should-not-leak',
      trigger: 'user-action',
    };
    const rel = '模块 目录/设计 #2 & 方案+A (50%) [终稿].md';
    const url = noteLink(binding, rel);

    expect(url).toBeInstanceOf(URL);
    expect(url.protocol).toBe('obsidian:');
    expect(url.hostname).toBe('open');
    expect(url.href).not.toContain('/synthetic/local');
    expect(url.href).not.toContain('should-not-leak');
    // 空格必须编码为 %20 而非 +
    expect(url.href).toContain('%20');
    expect(url.searchParams.get('vault')).toBe(binding.vaultName);
    expect(url.searchParams.get('file')).toBe(rel);
  });

  it('拒绝非用户动作触发、双同步冲突、越界路径与插件路径', async () => {
    const root = await makeTempRoot();
    const syncedVault = join(root, 'synced');
    await mkdir(join(syncedVault, '.obsidian'), { recursive: true });
    await writeFile(join(syncedVault, '.obsidian', 'sync.json'), '{}', 'utf8');

    const base: Binding = { vaultId: 'v', vaultName: 'Vault' };

    expect(() => noteLink({ ...base, trigger: 'background' }, 'a.md')).toThrow(ObsidianLinkError);
    try {
      noteLink({ ...base, trigger: 'auto' }, 'a.md');
    } catch (err) {
      expect(err).toMatchObject({ code: 'user-action-required' });
    }

    expect(() => noteLink({ ...base, existingSync: 'icloud' }, 'a.md')).toThrow(
      expect.objectContaining({ code: 'duplicate-sync-conflict' }),
    );
    expect(() =>
      noteLink({ ...base, rootPath: syncedVault, existingSyncRoots: [root] }, 'a.md'),
    ).toThrow(expect.objectContaining({ code: 'duplicate-sync-conflict' }));
    expect(() => noteLink({ ...base, rootPath: syncedVault }, 'a.md')).toThrow(
      expect.objectContaining({ code: 'duplicate-sync-conflict' }),
    );

    expect(() => noteLink(base, '/etc/passwd')).toThrow(
      expect.objectContaining({ code: 'absolute-path' }),
    );
    expect(() => noteLink(base, '../escape.md')).toThrow(
      expect.objectContaining({ code: 'path-traversal' }),
    );
    expect(() => noteLink(base, '.obsidian/plugins/p/main.js')).toThrow(
      expect.objectContaining({ code: 'forbidden-path' }),
    );
    expect(() => noteLink(base, 'scripts/run.sh')).toThrow(
      expect.objectContaining({ code: 'forbidden-path' }),
    );
  });
});

describe('memoryExport 与 Magpie 合成能力契约隔离', () => {
  it('能力契约全部通过时按逻辑 ID、相对路径和摘要导出并记录合并语义', async () => {
    const { adapter, describeCapabilities, exportMemories } = makeIsolatedMagpieAdapter([
      { relativePath: 'preferences/style.md', content: '# 偏好\n简洁。\n', mediaType: 'text/markdown' },
      { relativePath: 'facts/team.json', content: JSON.stringify({ lang: 'zh-CN' }), mediaType: 'application/json' },
    ]);

    const result = await memoryExport({
      selectedSources: ['magpie-memory'],
      magpie: { logicalId: 'magpie-main', adapter },
    });

    expect(describeCapabilities).toHaveBeenCalledOnce();
    expect(exportMemories).toHaveBeenCalledWith({ logicalId: 'magpie-main', requestedScopes: undefined });
    expect(result.status).toBe('ready');
    expect(result.blockedSources).toEqual([]);
    expect(result.entries.map(e => e.relativePath)).toEqual([
      'facts/team.json',
      'preferences/style.md',
    ]);
    expect(result.manifest.sourceSummaries).toEqual([
      expect.objectContaining({
        source: 'magpie-memory',
        logicalId: 'magpie-main',
        entryCount: 2,
        mergeSemantics: 'scoped-non-destructive',
      }),
    ]);
  });

  it.each([
    ['未证实真实后端', { isolated: false }, 'magpie-real-backend-unverified'],
    ['含密钥风险', { exportWithoutSecrets: false }, 'magpie-capability-unsupported'],
    ['含用量风险', { exportWithoutUsage: false }, 'magpie-capability-unsupported'],
    ['含登录态风险', { exportWithoutSessionAuth: false }, 'magpie-capability-unsupported'],
    ['不可从公共库拆分', { splittableFromPublicLibrary: false }, 'magpie-unsplittable'],
    ['破坏性合并语义', { importMergeSemantics: 'overwrite-all' }, 'magpie-merge-semantics-unverified'],
    ['夹带未声明能力字段', { apiKey: 'SECRET_CAP' }, 'magpie-capability-unclean'],
  ])('能力契约不满足（%s）时在调用导出前即阻断，绝不读后再猜脱敏', async (_name, capOverride, expectedReason) => {
    const { adapter, exportMemories } = makeIsolatedMagpieAdapter(
      [{ relativePath: 'a.md', content: 'SECRET_NEVER_READ', mediaType: 'text/markdown' }],
      capOverride,
    );

    const result = await memoryExport({
      selectedSources: ['magpie-memory'],
      magpie: { logicalId: 'mg-blocked', adapter },
    });

    expect(exportMemories).not.toHaveBeenCalled();
    expect(result.status).toBe('blocked');
    expect(result.entries).toEqual([]);
    expect(result.blockedSources).toEqual([
      {
        source: 'magpie-memory',
        logicalId: 'mg-blocked',
        reason: expectedReason,
      },
    ]);
    expect(JSON.stringify(result.manifest)).not.toContain('SECRET_');
  });

  it('导出载荷夹带秘密、用量、登录态、本机路径或绑定字段时整体阻断且不猜测脱敏', async () => {
    const withExtraField = makeIsolatedMagpieAdapter(
      [{ relativePath: 'a.md', content: '# ok\n', mediaType: 'text/markdown' }],
      undefined,
      { usage: { totalTokens: 999 }, sessionToken: 'SECRET_TOKEN' },
    );
    const res1 = await memoryExport({
      selectedSources: ['magpie-memory'],
      magpie: { logicalId: 'mg-dirty-1', adapter: withExtraField.adapter },
    });
    expect(res1.status).toBe('blocked');
    expect(res1.entries).toEqual([]);
    expect(res1.blockedSources[0]?.reason).toBe('magpie-payload-forbidden-fields');
    expect(JSON.stringify(res1.manifest)).not.toContain('SECRET_TOKEN');

    const withNestedSecret = makeIsolatedMagpieAdapter([
      {
        relativePath: 'facts/bad.json',
        content: JSON.stringify({ nested: { apiKey: 'SECRET_NESTED', localPath: '/Users/ma/secret' } }),
        mediaType: 'application/json',
      },
    ]);
    const res2 = await memoryExport({
      selectedSources: ['magpie-memory'],
      magpie: { logicalId: 'mg-dirty-2', adapter: withNestedSecret.adapter },
    });
    expect(res2.status).toBe('blocked');
    expect(res2.entries).toEqual([]);
    expect(res2.blockedSources[0]?.reason).toBe('magpie-payload-forbidden-fields');
    expect(JSON.stringify(res2.manifest)).not.toContain('SECRET_NESTED');
  });

  it('未配置适配器或传入公共资源清单/ConsensusStore 时一律阻断且零调用', async () => {
    const missing = await memoryExport({ selectedSources: ['magpie-memory'] });
    expect(missing.status).toBe('blocked');
    expect(missing.entries).toEqual([]);
    expect(missing.blockedSources[0]?.reason).toBe('magpie-source-unconfigured');

    // Task 13 InventorySource 不是私人记忆导出接口
    const inventoryDiscover = vi.fn(async () => ({ revision: 1, resources: [] }));
    const resInv = await memoryExport({
      selectedSources: ['magpie-memory'],
      magpie: { logicalId: 'not-inv', adapter: { discover: inventoryDiscover } },
    });
    expect(inventoryDiscover).not.toHaveBeenCalled();
    expect(resInv.status).toBe('blocked');
    expect(resInv.blockedSources[0]?.reason).toBe('magpie-invalid-adapter');

    // ConsensusStore.query 不是私人记忆导出接口
    const root = await makeTempRoot();
    const consensus = await ConsensusStore.load(join(root, 'consensus'));
    const querySpy = vi.spyOn(consensus, 'query');
    const resConsensus = await memoryExport({
      selectedSources: ['magpie-memory'],
      magpie: { logicalId: 'not-consensus', adapter: consensus },
    });
    expect(querySpy).not.toHaveBeenCalled();
    expect(resConsensus.status).toBe('blocked');
    expect(resConsensus.blockedSources[0]?.reason).toBe('magpie-invalid-adapter');
  });
});

describe('便携配置隔离', () => {
  it('仅接受 Task 15 纯便携声明，拒绝夹带本机绑定、localOnly 资源、Serena 或凭据字段', async () => {
    const valid = await collectSelection({
      selectedSources: ['portable-config'],
      portableConfig: [{ logicalId: 'team-pref', declaration: makePortableDeclaration() }],
    });

    expect(valid.status).toBe('ready');
    expect(valid.entries).toHaveLength(1);
    expect(valid.entries[0]?.kind).toBe('portable-config');
    expect(valid.entries[0]?.mediaType).toBe('application/json');

    // 夹带本机绑定 project.rootBindingId
    await expect(
      collectSelection({
        selectedSources: ['portable-config'],
        portableConfig: [
          {
            logicalId: 'with-binding',
            declaration: makePortableDeclaration({
              project: { projectId: 'p1', rootBindingId: 'local-bind-1' },
            }),
          },
        ],
      }),
    ).rejects.toMatchObject({ name: 'KnowledgeSelectionError', code: 'invalid-portable-config' });

    // 夹带仅本机资源 localOnly: true
    await expect(
      collectSelection({
        selectedSources: ['portable-config'],
        portableConfig: [
          {
            logicalId: 'with-local-only',
            declaration: makePortableDeclaration({
              resources: [
                {
                  kind: 'mcp',
                  id: 'local-db',
                  agent: 'claude',
                  route: 'direct',
                  localOnly: true,
                  perCallApproval: true,
                },
              ],
            }),
          },
        ],
      }),
    ).rejects.toMatchObject({ name: 'KnowledgeSelectionError', code: 'local-only-resource' });

    // 夹带凭据/信任/端口
    await expect(
      collectSelection({
        selectedSources: ['portable-config'],
        portableConfig: [
          {
            logicalId: 'with-secret',
            declaration: makePortableDeclaration({ apiKey: 'SECRET_KEY', port: 39105 }),
          },
        ],
      }),
    ).rejects.toMatchObject({ name: 'KnowledgeSelectionError', code: 'invalid-portable-config' });

    // 拒绝非便携实例类型校验：确认错误实例为 KnowledgeSelectionError
    await expect(
      collectSelection({
        selectedSources: ['portable-config'],
        portableConfig: [{ logicalId: 'bad', declaration: { invalid: true } }],
      }),
    ).rejects.toBeInstanceOf(KnowledgeSelectionError);
  });

  it('便携配置文件仅允许 0600 无别名私有文件，拒绝宽权限与父目录软链别名', async () => {
    const root = await makeTempRoot();
    const realDir = join(root, 'cfg-real');
    const aliasDir = join(root, 'cfg-alias');
    await mkdir(realDir, { mode: 0o700 });
    await symlink(realDir, aliasDir);

    const okFile = join(realDir, 'team-portable.json');
    await writeFile(okFile, JSON.stringify(makePortableDeclaration()), { encoding: 'utf8', mode: 0o600 });
    await chmod(okFile, 0o600);

    const okRes = await collectSelection({
      selectedSources: ['portable-config'],
      portableConfig: [{ logicalId: 'from-file', filePath: okFile }],
    });
    expect(okRes.status).toBe('ready');
    expect(okRes.entries).toHaveLength(1);

    // 通过父目录软链别名访问必须拒绝
    await expect(
      collectSelection({
        selectedSources: ['portable-config'],
        portableConfig: [{ logicalId: 'from-alias', filePath: join(aliasDir, 'team-portable.json') }],
      }),
    ).rejects.toMatchObject({ code: 'directory-alias' });

    // 宽权限 0644 文件必须拒绝
    const wideFile = join(realDir, 'wide.json');
    await writeFile(wideFile, JSON.stringify(makePortableDeclaration()), 'utf8');
    await chmod(wideFile, 0o644);
    await expect(
      collectSelection({
        selectedSources: ['portable-config'],
        portableConfig: [{ logicalId: 'wide-perm', filePath: wideFile }],
      }),
    ).rejects.toMatchObject({ code: 'invalid-portable-config' });
  });
});

describe('安全加固与对抗边界', () => {
  it('拒绝硬链接文件别名逃逸，防止绕过软链检查读取库外秘密', async () => {
    const root = await makeTempRoot();
    const outside = join(root, 'outside');
    const vault = join(root, 'vault');
    await mkdir(outside, { recursive: true });
    await mkdir(vault, { recursive: true });

    const secretFile = join(outside, 'secret.md');
    await writeFile(secretFile, 'HARDLINK_SECRET_MARKER', 'utf8');
    await link(secretFile, join(vault, 'alias.md'));

    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [
          {
            binding: { vaultId: 'hl-vault', vaultName: 'HL', rootPath: vault },
            mode: 'vault',
          },
        ],
      }),
    ).rejects.toMatchObject({ name: 'KnowledgeSelectionError', code: 'directory-alias' });
  });

  it('拒绝选中子目录内潜藏的 Syncthing 或 iCloud 双同步标记', async () => {
    const root = await makeTempRoot();
    const vault = join(root, 'vault');
    await mkdir(join(vault, 'sub', '.stfolder'), { recursive: true });
    await writeFile(join(vault, 'sub', 'note.md'), '# note\n', 'utf8');

    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [
          {
            binding: { vaultId: 'sub-sync', vaultName: 'SubSync', rootPath: vault },
            mode: 'subpaths',
            subpaths: ['sub'],
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'duplicate-sync-conflict' });

    const vault2 = join(root, 'vault-icloud');
    await mkdir(join(vault2, 'docs'), { recursive: true });
    await writeFile(join(vault2, 'docs', '.note.md.icloud'), 'placeholder', 'utf8');

    await expect(
      collectSelection({
        selectedSources: ['obsidian'],
        obsidian: [
          {
            binding: { vaultId: 'ic-sync', vaultName: 'IC', rootPath: vault2 },
            mode: 'subpaths',
            subpaths: ['docs'],
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'duplicate-sync-conflict' });
  });

  it('512 MiB 稀疏大附件经 stat 预检即列出超限，绝不读入内存', async () => {
    const root = await makeTempRoot();
    const vault = join(root, 'vault-sparse');
    await mkdir(join(vault, 'media'), { recursive: true });
    const sparsePdf = join(vault, 'media', 'giant.pdf');
    await writeFile(sparsePdf, Buffer.alloc(0));
    const giantBytes = 512 * 1024 * 1024;
    await truncate(sparsePdf, giantBytes);
    await writeFile(join(vault, 'ok.md'), '# ok\n', 'utf8');

    const result = await collectSelection({
      selectedSources: ['obsidian'],
      obsidian: [
        {
          binding: { vaultId: 'sparse-v', vaultName: 'Sparse', rootPath: vault },
          mode: 'vault',
        },
      ],
      limits: { maxAttachmentBytes: 1024 },
    });

    expect(result.status).toBe('ready');
    expect(result.entries.map(e => e.relativePath)).toEqual(['ok.md']);
    expect(result.oversizedAttachments).toEqual([
      {
        source: 'obsidian',
        logicalId: 'sparse-v',
        relativePath: 'media/giant.pdf',
        mediaType: 'application/pdf',
        sizeBytes: giantBytes,
        maxBytes: 1024,
        reason: 'attachment-too-large',
      },
    ]);
  });

  it('混合来源时 Magpie 不可拆分仅阻断该来源并标整体 blocked，同时保留正常 Obsidian 条目与明确原因', async () => {
    const root = await makeTempRoot();
    const vault = join(root, 'vault-mix');
    await mkdir(vault, { recursive: true });
    await writeFile(join(vault, 'good.md'), '# good\n', 'utf8');

    const { adapter, exportMemories } = makeIsolatedMagpieAdapter(
      [{ relativePath: 'secret.md', content: 'NEVER_EXPORT', mediaType: 'text/markdown' }],
      { splittableFromPublicLibrary: false },
    );

    const result = await collectSelection({
      selectedSources: ['obsidian', 'magpie-memory'],
      obsidian: [
        {
          binding: { vaultId: 'mix-v', vaultName: 'Mix', rootPath: vault },
          mode: 'vault',
        },
      ],
      magpie: { logicalId: 'mix-mg', adapter },
    });

    expect(exportMemories).not.toHaveBeenCalled();
    expect(result.status).toBe('blocked');
    expect(result.entries.map(e => `${e.source}:${e.relativePath}`)).toEqual(['obsidian:good.md']);
    expect(result.blockedSources).toEqual([
      {
        source: 'magpie-memory',
        logicalId: 'mix-mg',
        reason: 'magpie-unsplittable',
      },
    ]);
  });

  it('拒绝来源项中夹带未声明字段及相对路径 existingSyncRoots', async () => {
    const root = await makeTempRoot();
    const personal = join(root, 'personal');
    await mkdir(personal, { recursive: true });
    await writeFile(join(personal, 'a.md'), '# a\n', 'utf8');

    await expect(
      collectSelection({
        selectedSources: ['personal-memory'],
        personalMemory: [
          {
            logicalId: 'me',
            rootPath: personal,
            // @ts-expect-error 故意注入未声明的凭据字段以验证运行时严格校验
            apiKey: 'SECRET_EXTRA',
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'invalid-scope' });

    await expect(
      collectSelection({
        selectedSources: ['personal-memory'],
        personalMemory: [
          {
            logicalId: 'me',
            rootPath: personal,
            existingSyncRoots: ['relative/not-allowed'],
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'invalid-scope' });
  });
});
