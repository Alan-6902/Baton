import { describe, expect, it, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  collectSelection,
  KNOWLEDGE_SCHEMA_VERSION,
  type PortableEntry,
  type PortableSet,
} from '../../src/workbench/knowledge/sources.js';
import {
  PORTABLE_CONFIG_SCHEMA_VERSION,
  PortableConfigError,
  parsePortableConfigBytes,
  portableConfig,
  serializePortableConfig,
} from '../../src/workbench/sync/portable.js';
import {
  createLocalKeyStore,
  createSnapshotStore,
  openSnapshot,
  sealSnapshot,
  SNAPSHOT_FORMAT_VERSION,
  SnapshotError,
  type KeyRef,
  type SealedSnapshot,
} from '../../src/workbench/sync/snapshot.js';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const GO_BINARY = process.env.GO_BINARY ?? 'go';
const RUNTIME_LOCK = JSON.parse(
  await readFile(join(ROOT, 'desktop', 'runtime.lock.json'), 'utf8'),
) as { minimumSystemVersion: string };

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function validPortableConfigInput() {
  return {
    schemaVersion: PORTABLE_CONFIG_SCHEMA_VERSION,
    team: {
      id: 'baton-team-main',
      version: '1.2.0',
      rulesVersion: '2.0.0',
      parallelRoles: [['spec-reviewer', 'quality-reviewer']] as [string, string][],
      roles: [
        {
          roleId: 'lead',
          cli: 'claude' as const,
          modelGroup: 'default-pro',
          count: 1,
          permissions: ['read', 'coordinate'] as ('read' | 'coordinate')[],
          rootSafe: true,
        },
        {
          roleId: 'spec-reviewer',
          cli: 'codex' as const,
          modelGroup: 'review-fast',
          count: 1,
          permissions: ['read'] as 'read'[],
        },
      ],
    },
    resources: [
      {
        kind: 'skill' as const,
        id: 'super-plan',
        agent: 'claude' as const,
        route: 'shared' as const,
        localOnly: false,
        perCallApproval: false,
      },
      {
        kind: 'mcp' as const,
        id: 'github-reader',
        agent: 'codex' as const,
        route: 'direct' as const,
        localOnly: false,
        perCallApproval: true,
      },
    ],
    preferences: {
      theme: 'dark' as const,
      locale: 'zh-CN',
      defaultBackend: 'local' as const,
      editorMode: 'obsidian-uri' as const,
      knowledgeScopes: [
        {
          source: 'obsidian' as const,
          logicalId: 'vault-personal',
          includeSubpaths: ['notes/architecture', 'daily'],
        },
      ],
    },
  };
}

function makeAllByteValuesPayload(repeat = 8): Uint8Array {
  const total = 256 * repeat;
  const bytes = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    bytes[i] = i & 0xff;
  }
  return bytes;
}

async function buildRichPortableSet(markers: { noteMarker: string; configTeamId?: string }): Promise<{
  set: PortableSet;
  binaryBytes: Uint8Array;
  workspaceDir: string;
}> {
  const base = await makeTempDir('baton-t23-set-');
  const personalDir = join(base, 'personal');
  const projectDir = join(base, 'project');
  const vaultDir = join(base, 'vault');
  await mkdir(join(personalDir, 'journal'), { recursive: true });
  await mkdir(join(projectDir, 'decisions'), { recursive: true });
  await mkdir(join(vaultDir, 'assets'), { recursive: true });

  await writeFile(
    join(personalDir, 'journal', '笔记-🚀.md'),
    `# 合成笔记\n内容包含测试标记 ${markers.noteMarker} 以及组合字符 e\u0301。\n`,
    'utf8',
  );
  await writeFile(
    join(projectDir, 'decisions', 'adr-01.md'),
    '# 架构决策\n本文件为合成项目记忆，不包含任何真实凭据。\n',
    'utf8',
  );

  // PNG 魔数开头 + 全部 0x00..0xFF 字节序列，确保多块分片与严格二进制往返
  const pngHeader = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const rawPattern = makeAllByteValuesPayload(10); // 2560 字节
  const binaryBytes = new Uint8Array(pngHeader.length + rawPattern.length);
  binaryBytes.set(pngHeader, 0);
  binaryBytes.set(rawPattern, pngHeader.length);
  await writeFile(join(vaultDir, 'assets', 'diagram.png'), binaryBytes);
  await writeFile(join(vaultDir, 'index.md'), '# Obsidian 合成目录\n链接 [[assets/diagram.png]]\n', 'utf8');

  const cfg = validPortableConfigInput();
  if (markers.configTeamId) {
    cfg.team.id = markers.configTeamId;
  }

  const set = await collectSelection({
    selectedSources: ['personal-memory', 'project-memory', 'obsidian', 'portable-config'],
    personalMemory: [{ logicalId: 'personal-main', rootPath: personalDir }],
    projectMemory: [{ logicalId: 'proj-alpha', rootPath: projectDir }],
    obsidian: [
      {
        binding: { vaultId: 'vault-personal', vaultName: 'SynthVault', rootPath: vaultDir },
        mode: 'vault',
      },
    ],
    portableConfig: [
      {
        logicalId: 'portable-main',
        relativePath: 'baton-portable.json',
        declaration: {
          schemaVersion: cfg.schemaVersion,
          team: cfg.team,
          resources: cfg.resources,
        },
      },
    ],
  });

  expect(set.status).toBe('ready');
  return { set, binaryBytes, workspaceDir: base };
}

function flipBase64Byte(base64: string, byteIndex = 0): string {
  const buf = Buffer.from(base64, 'base64');
  const idx = Math.min(byteIndex, buf.length - 1);
  buf[idx] = (buf[idx]! ^ 0x01) & 0xff;
  return buf.toString('base64');
}

function expectNoMarkerLeak(err: unknown, marker: string): void {
  const text =
    err instanceof Error
      ? `${err.name} ${err.message} ${JSON.stringify(err)}`
      : String(err);
  expect(text).not.toContain(marker);
}

describe('sealedOnly', () => {
  it('真实 Go 子进程离线执行 TestLocalOnly 全部子测试均通过', () => {
    const minimum = `-mmacosx-version-min=${RUNTIME_LOCK.minimumSystemVersion}`;
    const result = spawnSync(
      GO_BINARY,
      ['-C', join(ROOT, 'desktop'), 'test', '-count=1', '-v', '-run', 'TestLocalOnly', './...'],
      {
        encoding: 'utf8',
        timeout: 180_000,
        env: {
          ...process.env,
          GOTOOLCHAIN: 'local',
          GOWORK: 'off',
          GOPROXY: 'off',
          GOSUMDB: 'off',
          GOFLAGS: '-mod=readonly',
          MACOSX_DEPLOYMENT_TARGET: RUNTIME_LOCK.minimumSystemVersion,
          CGO_CFLAGS: minimum,
          CGO_LDFLAGS: minimum,
        },
      },
    );
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    for (const sub of [
      '默认拒绝未验证真实系统钥匙串且RealKeychainVerified为false',
      '存取快照密钥与设备授权仅返回本地不可导出句柄且零秘密泄露',
      '严禁随同步包导出或序列化密钥存储与内部秘密',
      '错句柄错种类伪造句柄跨实例句柄与撤销后均拒绝',
      '非法输入拒绝且诊断与错误零回显RF3敏感标记',
      '并发读写撤销无竞争且状态一致',
    ]) {
      expect(result.stdout).toContain(`--- PASS: TestLocalOnly/${sub} (`);
    }
    expect(result.stdout).toContain('--- PASS: TestLocalOnly (');
    expect(result.stdout).not.toMatch(/--- (FAIL|SKIP):/);
  }, 200_000);

  it('RF3 portableConfig 只接受枚举允许字段并拒绝密钥、绝对路径、正文标记、端口、会话、设备授权与嵌套敏感数据', () => {
    const marker = 'RF3-PORTABLE-LEAK-MARKER-9a7f3c';

    // 1. 合法可携带配置通过且深度冻结
    const input = validPortableConfigInput();
    const cleaned = portableConfig(input);
    expect(cleaned.schemaVersion).toBe(PORTABLE_CONFIG_SCHEMA_VERSION);
    expect(cleaned.team.id).toBe('baton-team-main');
    expect(cleaned.resources).toHaveLength(2);
    expect(cleaned.preferences?.theme).toBe('dark');
    expect(Object.isFrozen(cleaned)).toBe(true);
    expect(Object.isFrozen(cleaned.team)).toBe(true);
    expect(Object.isFrozen(cleaned.resources)).toBe(true);
    // 修改原输入不影响已产出的不可变结果
    input.team.id = 'mutated-after-call';
    expect(cleaned.team.id).toBe('baton-team-main');

    // 序列化再解析往返一致
    const serialized = serializePortableConfig(cleaned);
    expect(parsePortableConfigBytes(serialized)).toEqual(cleaned);

    // 2. 逐类 RF3 违禁注入（含顶层、嵌套对象、嵌套数组、敏感键名、旧 EventLog/Ticket 字段）
    const forbiddenCases: Array<{ name: string; payload: unknown }> = [
      {
        name: '顶层密钥字段',
        payload: { ...validPortableConfigInput(), apiKey: `sk-${marker}` },
      },
      {
        name: '嵌套令牌与口令',
        payload: {
          ...validPortableConfigInput(),
          team: { ...validPortableConfigInput().team, passphrase: `secret-${marker}` },
        },
      },
      {
        name: '合法字段塞入密钥前缀值',
        payload: {
          ...validPortableConfigInput(),
          team: { ...validPortableConfigInput().team, id: `ghp_${marker}` },
        },
      },
      {
        name: '绝对配置路径（POSIX）',
        payload: {
          ...validPortableConfigInput(),
          configPath: `/Users/alice/.config/baton/${marker}`,
        },
      },
      {
        name: '嵌套绝对路径与路径穿越（knowledgeScopes）',
        payload: {
          ...validPortableConfigInput(),
          preferences: {
            ...validPortableConfigInput().preferences,
            knowledgeScopes: [
              {
                source: 'obsidian',
                logicalId: 'vault-1',
                includeSubpaths: [`/Users/alice/${marker}`],
              },
            ],
          },
        },
      },
      {
        name: '相对路径穿越',
        payload: {
          ...validPortableConfigInput(),
          preferences: {
            ...validPortableConfigInput().preferences,
            knowledgeScopes: [
              {
                source: 'obsidian',
                logicalId: 'vault-1',
                includeSubpaths: [`../secret/${marker}`],
              },
            ],
          },
        },
      },
      {
        name: '旧 Ticket/EventLog 正文标记（subject/mandate/reports）',
        payload: {
          ...validPortableConfigInput(),
          subject: `ticket prompt ${marker}`,
          mandate: { prompt: marker },
          reports: [{ summary: marker }],
        },
      },
      {
        name: '端口与回环地址',
        payload: {
          ...validPortableConfigInput(),
          serenaPort: 39105,
          endpoint: `http://127.0.0.1:39105/${marker}`,
        },
      },
      {
        name: '会话标识（sessionId / tmuxPane / conversationId）',
        payload: {
          ...validPortableConfigInput(),
          team: {
            ...validPortableConfigInput().team,
            roles: [
              {
                ...validPortableConfigInput().team.roles[0]!,
                sessionId: `sess-${marker}`,
              },
            ],
          },
        },
      },
      {
        name: '合法字段塞入会话句柄前缀',
        payload: {
          ...validPortableConfigInput(),
          team: { ...validPortableConfigInput().team, id: `sess-${marker}` },
        },
      },
      {
        name: '设备授权与发布许可',
        payload: {
          ...validPortableConfigInput(),
          deviceAuth: { deviceId: 'mac-1', publishPermit: marker },
        },
      },
      {
        name: '本机专用资源（localOnly: true）',
        payload: {
          ...validPortableConfigInput(),
          resources: [
            {
              kind: 'mcp',
              id: 'local-tool',
              agent: 'claude',
              route: 'direct',
              localOnly: true,
              perCallApproval: false,
            },
          ],
        },
      },
      {
        name: 'Serena 项目资源禁止进入便携配置',
        payload: {
          ...validPortableConfigInput(),
          resources: [
            {
              kind: 'mcp',
              id: 'serena',
              agent: 'claude',
              route: 'direct',
              localOnly: false,
              perCallApproval: false,
            },
          ],
        },
      },
      {
        name: '将 RF3 标记藏在未知键名中',
        payload: {
          ...validPortableConfigInput(),
          [marker]: 'benign',
        },
      },
      {
        name: '原型污染属性与 undefined 未知键',
        payload: Object.assign(validPortableConfigInput(), { extraHidden: undefined }),
      },
    ];

    for (const tc of forbiddenCases) {
      let caught: unknown;
      try {
        portableConfig(tc.payload);
      } catch (err) {
        caught = err;
      }
      expect(caught, `预期拒绝场景：${tc.name}`).toBeInstanceOf(PortableConfigError);
      expectNoMarkerLeak(caught, marker);
    }

    // 不可枚举隐藏属性同样必须被拒绝
    const nonEnum = validPortableConfigInput();
    Object.defineProperty(nonEnum, 'hiddenNote', {
      value: marker,
      enumerable: false,
    });
    let nonEnumErr: unknown;
    try {
      portableConfig(nonEnum);
    } catch (err) {
      nonEnumErr = err;
    }
    expect(nonEnumErr).toBeInstanceOf(PortableConfigError);
    expectNoMarkerLeak(nonEnumErr, marker);

    // parallelRoles 自环拒绝
    const selfLoop = validPortableConfigInput();
    selfLoop.team.parallelRoles = [['spec-reviewer', 'spec-reviewer']];
    expect(() => portableConfig(selfLoop)).toThrow(PortableConfigError);

    // 3. 重复 JSON 成员覆盖绕过拒绝且零回显
    const dupJson = Buffer.from(
      `{"schemaVersion":1,"team":{"id":"safe","version":"1.0.0","roles":[{"roleId":"lead","cli":"claude","modelGroup":"m1","count":1,"permissions":["read"]}]},"team":{"secret":"${marker}"},"resources":[]}`,
      'utf8',
    );
    let dupErr: unknown;
    try {
      parsePortableConfigBytes(dupJson);
    } catch (err) {
      dupErr = err;
    }
    expect(dupErr).toBeInstanceOf(PortableConfigError);
    expect((dupErr as PortableConfigError).code).toBe('duplicate-json-member');
    expectNoMarkerLeak(dupErr, marker);
  });

  it('真实认证加密与随机盐口令派生：内容与配置分块分离、密文零明文、二进制与Unicode往返字节完全一致', async () => {
    const noteMarker = 'RF3-NOTE-ONLY-CONTENT-MARKER-7741b';
    const passphrase = 'correct-horse-battery-staple-rf3-passphrase-2026';
    const { set, binaryBytes, workspaceDir } = await buildRichPortableSet({ noteMarker });

    const keyStore = createLocalKeyStore();
    const passKey = keyStore.registerPassphrase('sync-pass-1', passphrase);
    const rawKey = keyStore.registerRawKey('sync-raw-1', new Uint8Array(32).map((_, i) => (i * 7 + 13) & 0xff));

    // 本机 KeyRef 不含原始口令或密钥
    expect(passKey.localOnly).toBe(true);
    expect(passKey.exportable).toBe(false);
    expect(JSON.stringify(passKey)).not.toContain(passphrase);

    // 相同输入 + 相同口令封存两次，必须使用独立随机盐和独立随机 nonce，产出不同密文
    const sealedA = await sealSnapshot(set, passKey, { chunkSizeBytes: 512 });
    const sealedB = await sealSnapshot(set, passKey, { chunkSizeBytes: 512 });

    expect(sealedA.formatVersion).toBe(SNAPSHOT_FORMAT_VERSION);
    expect(sealedA.cipher).toBe('aes-256-gcm');
    expect(sealedA.kdf.algorithm).toBe('scrypt');
    expect(sealedA.kdf.saltBase64).not.toBe(sealedB.kdf.saltBase64);
    expect(sealedA.snapshotId).not.toBe(sealedB.snapshotId);
    expect(sealedA.encryptedManifest.nonceBase64).not.toBe(sealedB.encryptedManifest.nonceBase64);
    expect(sealedA.encryptedManifest.ciphertextBase64).not.toBe(sealedB.encryptedManifest.ciphertextBase64);

    // 内容分块与可携带配置分块严格分离，且因 binaryBytes > 2560 与 chunkSize=512，内容必须跨多个认证分块
    expect(sealedA.contentChunkCount).toBeGreaterThanOrEqual(5);
    expect(sealedA.configChunkCount).toBeGreaterThanOrEqual(1);
    expect(sealedA.chunkCount).toBe(sealedA.contentChunkCount + sealedA.configChunkCount);
    expect(sealedA.chunks).toHaveLength(sealedA.chunkCount);
    const contentChunks = sealedA.chunks.filter(c => c.section === 'content');
    const configChunks = sealedA.chunks.filter(c => c.section === 'config');
    expect(contentChunks).toHaveLength(sealedA.contentChunkCount);
    expect(configChunks).toHaveLength(sealedA.configChunkCount);

    // 所有 nonce（含加密清单和全部分块）均为 12 字节且互不重复
    const allNonces = [
      sealedA.encryptedManifest.nonceBase64,
      ...sealedA.chunks.map(c => c.nonceBase64),
    ];
    expect(new Set(allNonces).size).toBe(allNonces.length);
    for (const nonce of allNonces) {
      expect(Buffer.from(nonce, 'base64').byteLength).toBe(12);
    }

    // 外层明文结构与密文中绝不出现笔记原文、文件名、logicalId、口令、密钥句柄 ID 或本机绝对路径
    const sealedJson = JSON.stringify(sealedA);
    for (const leaked of [
      noteMarker,
      passphrase,
      passKey.handleId,
      workspaceDir,
      'baton-team-main',
      'diagram.png',
      'personal-main',
      'adr-01.md',
    ]) {
      expect(sealedJson).not.toContain(leaked);
    }

    // 口令句柄解封往返：结构、清单与所有条目字节 100% 一致
    const opened = await openSnapshot(sealedA, passKey);
    expect(opened.schemaVersion).toBe(KNOWLEDGE_SCHEMA_VERSION);
    expect(opened.status).toBe('ready');
    expect(opened.manifest).toEqual(set.manifest);
    expect(opened.entries).toHaveLength(set.entries.length);
    for (let i = 0; i < set.entries.length; i++) {
      const want = set.entries[i]!;
      const got = opened.entries[i]!;
      expect(got.id).toBe(want.id);
      expect(got.source).toBe(want.source);
      expect(got.logicalId).toBe(want.logicalId);
      expect(got.relativePath).toBe(want.relativePath);
      expect(got.digest).toBe(want.digest);
      expect(got.sizeBytes).toBe(want.sizeBytes);
      expect(Buffer.compare(Buffer.from(got.bytes), Buffer.from(want.bytes))).toBe(0);
    }
    const restoredPng = opened.entries.find(e => e.relativePath === 'assets/diagram.png');
    expect(restoredPng).toBeDefined();
    expect(Buffer.compare(Buffer.from(restoredPng!.bytes), Buffer.from(binaryBytes))).toBe(0);

    // 随机 32 字节密钥句柄往返（hkdf-sha256）
    const sealedRaw = await sealSnapshot(set, rawKey, { chunkSizeBytes: 512 });
    expect(sealedRaw.kdf.algorithm).toBe('hkdf-sha256');
    const openedRaw = await openSnapshot(sealedRaw, rawKey);
    expect(openedRaw.entries).toHaveLength(set.entries.length);
    expect(Buffer.compare(Buffer.from(openedRaw.entries[0]!.bytes), Buffer.from(set.entries[0]!.bytes))).toBe(0);

    // 空就绪 PortableSet 往返
    const emptySet: PortableSet = {
      schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
      status: 'ready',
      manifest: {
        schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
        entries: [],
        sourceSummaries: [],
        deduplicatedCount: 0,
        excluded: [],
        oversizedAttachments: [],
        conflicts: [],
        blockedSources: [],
      },
      entries: [],
      deduplicated: [],
      excluded: [],
      oversizedAttachments: [],
      conflicts: [],
      blockedSources: [],
    };
    const sealedEmpty = await sealSnapshot(emptySet, rawKey);
    expect(sealedEmpty.chunkCount).toBe(0);
    const openedEmpty = await openSnapshot(sealedEmpty, rawKey);
    expect(openedEmpty.entries).toEqual([]);
    expect(openedEmpty.manifest.entries).toEqual([]);
  });

  it('错密钥、设备授权句柄、撤销/伪造句柄、篡改、缺块、重排与跨快照拼接均拒绝且不泄露秘密', async () => {
    const marker = 'RF3-TAMPER-SECRET-MARKER-5521d';
    const { set } = await buildRichPortableSet({ noteMarker: marker });

    const keyStore = createLocalKeyStore();
    const goodKey = keyStore.registerPassphrase('good-pass', `pass-${marker}`);
    const wrongPassKey = keyStore.registerPassphrase('wrong-pass', `wrong-${marker}`);
    const wrongRawKey = keyStore.registerRawKey('wrong-raw', new Uint8Array(32).fill(0x5a));
    const deviceAuthRef = keyStore.registerDeviceAuth('dev-auth-1', Buffer.from(`dev-${marker}`, 'utf8'));

    const sealed = await sealSnapshot(set, goodKey, { chunkSizeBytes: 512 });
    const sealedOther = await sealSnapshot(set, goodKey, { chunkSizeBytes: 512 });

    // 设备授权句柄禁止用于封存或解封
    await expect(sealSnapshot(set, deviceAuthRef)).rejects.toMatchObject({ code: 'wrong-key-kind' });
    await expect(openSnapshot(sealed, deviceAuthRef)).rejects.toMatchObject({ code: 'wrong-key-kind' });

    // 伪造的纯 JSON KeyRef（未在本地 KeyStore 注册）拒绝
    const forgedRef: KeyRef = {
      kind: 'snapshot-key',
      keyId: 'good-pass',
      handleId: goodKey.handleId,
      derivation: 'passphrase',
      localOnly: true,
      exportable: false,
    };
    await expect(openSnapshot(sealed, forgedRef)).rejects.toMatchObject({ code: 'unregistered-key-ref' });

    // 错口令与错密钥拒绝，且错误不含口令/内容标记
    for (const badKey of [wrongPassKey, wrongRawKey]) {
      let err: unknown;
      try {
        await openSnapshot(sealed, badKey);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(SnapshotError);
      expectNoMarkerLeak(err, marker);
    }

    // 篡改场景全覆盖
    const tamperedCases: Array<{ name: string; mutated: SealedSnapshot }> = [
      {
        name: '篡改结构版本',
        mutated: { ...sealed, formatVersion: 99 as unknown as typeof SNAPSHOT_FORMAT_VERSION },
      },
      {
        name: '篡改 snapshotId（AAD 绑定）',
        mutated: { ...sealed, snapshotId: sealedOther.snapshotId },
      },
      {
        name: '篡改 KDF 盐',
        mutated: { ...sealed, kdf: { ...sealed.kdf, saltBase64: flipBase64Byte(sealed.kdf.saltBase64) } },
      },
      {
        name: '篡改清单密文单字节',
        mutated: {
          ...sealed,
          encryptedManifest: {
            ...sealed.encryptedManifest,
            ciphertextBase64: flipBase64Byte(sealed.encryptedManifest.ciphertextBase64),
          },
        },
      },
      {
        name: '篡改清单认证标签',
        mutated: {
          ...sealed,
          encryptedManifest: {
            ...sealed.encryptedManifest,
            tagBase64: flipBase64Byte(sealed.encryptedManifest.tagBase64),
          },
        },
      },
      {
        name: '篡改分块密文单字节',
        mutated: {
          ...sealed,
          chunks: sealed.chunks.map((c, idx) =>
            idx === 0 ? { ...c, ciphertextBase64: flipBase64Byte(c.ciphertextBase64) } : c,
          ),
        },
      },
      {
        name: '篡改分块认证标签',
        mutated: {
          ...sealed,
          chunks: sealed.chunks.map((c, idx) =>
            idx === 0 ? { ...c, tagBase64: flipBase64Byte(c.tagBase64) } : c,
          ),
        },
      },
      {
        name: '缺块（删除第 2 个分块）',
        mutated: {
          ...sealed,
          chunks: sealed.chunks.filter((_, idx) => idx !== 1),
        },
      },
      {
        name: '缺块且伪改 chunkCount 同步缩短',
        mutated: {
          ...sealed,
          chunkCount: sealed.chunkCount - 1,
          contentChunkCount: sealed.contentChunkCount - 1,
          chunks: sealed.chunks.filter((_, idx) => idx !== 1),
        },
      },
      {
        name: '分块重排（交换 chunk 0 与 chunk 1 位置）',
        mutated: {
          ...sealed,
          chunks: [sealed.chunks[1]!, sealed.chunks[0]!, ...sealed.chunks.slice(2)],
        },
      },
      {
        name: '分块重排且伪改 index 编号伪装有序',
        mutated: {
          ...sealed,
          chunks: [
            { ...sealed.chunks[1]!, index: 0 },
            { ...sealed.chunks[0]!, index: 1 },
            ...sealed.chunks.slice(2),
          ],
        },
      },
      {
        name: '跨快照分块移植（同密钥另一快照 chunk 替换）',
        mutated: {
          ...sealed,
          chunks: [sealedOther.chunks[0]!, ...sealed.chunks.slice(1)],
        },
      },
      {
        name: '伪造重用 nonce',
        mutated: {
          ...sealed,
          chunks: sealed.chunks.map((c, idx) =>
            idx === 1 ? { ...c, nonceBase64: sealed.chunks[0]!.nonceBase64 } : c,
          ),
        },
      },
    ];

    for (const tc of tamperedCases) {
      let err: unknown;
      try {
        await openSnapshot(tc.mutated, goodKey);
      } catch (e) {
        err = e;
      }
      expect(err, `预期拒绝篡改场景：${tc.name}`).toBeInstanceOf(SnapshotError);
      expectNoMarkerLeak(err, marker);
    }

    // 撤销原密钥句柄后不可再解封
    keyStore.revoke(goodKey);
    await expect(openSnapshot(sealed, goodKey)).rejects.toMatchObject({ code: 'unregistered-key-ref' });
  });

  it('限制解包资源并拒绝恶意 KDF 参数与非就绪/脏配置的 PortableSet', async () => {
    const marker = 'RF3-LIMIT-DIRTY-MARKER-10bb2';
    const { set } = await buildRichPortableSet({ noteMarker: marker });

    const keyStore = createLocalKeyStore();
    const key = keyStore.registerRawKey('limit-key', new Uint8Array(32).fill(0x23));
    const sealed = await sealSnapshot(set, key, { chunkSizeBytes: 512 });

    // 解包上限拒绝
    await expect(openSnapshot(sealed, key, { maxChunks: 2 })).rejects.toMatchObject({
      code: 'resource-limit-exceeded',
    });
    await expect(openSnapshot(sealed, key, { maxChunkBytes: 128 })).rejects.toMatchObject({
      code: 'resource-limit-exceeded',
    });
    await expect(openSnapshot(sealed, key, { maxTotalPlaintextBytes: 512 })).rejects.toMatchObject({
      code: 'resource-limit-exceeded',
    });
    await expect(openSnapshot(sealed, key, { maxEntries: 1 })).rejects.toMatchObject({
      code: 'resource-limit-exceeded',
    });
    await expect(openSnapshot(sealed, key, { maxManifestBytes: 64 })).rejects.toMatchObject({
      code: 'resource-limit-exceeded',
    });

    // 恶意弱/超大 KDF 参数在计算 KDF 前即被拒绝
    const passKey = keyStore.registerPassphrase('kdf-check', 'valid-passphrase-1234');
    const sealedPass = await sealSnapshot(set, passKey, { chunkSizeBytes: 1024 });
    await expect(
      openSnapshot({ ...sealedPass, kdf: { ...sealedPass.kdf, n: 1024 } }, passKey),
    ).rejects.toMatchObject({ code: 'unsafe-kdf-params' });
    await expect(
      openSnapshot({ ...sealedPass, kdf: { ...sealedPass.kdf, n: 1024 * 1024 } }, passKey),
    ).rejects.toMatchObject({ code: 'unsafe-kdf-params' });

    // status !== 'ready' 的 PortableSet 禁止封存
    await expect(
      sealSnapshot({ ...set, status: 'blocked' }, key),
    ).rejects.toMatchObject({ code: 'portable-set-not-ready' });

    // PortableSet 中挂入额外敏感字段禁止封存且零回显
    let extraErr: unknown;
    try {
      await sealSnapshot(
        { ...set, leakedSecret: marker } as unknown as PortableSet,
        key,
      );
    } catch (e) {
      extraErr = e;
    }
    expect(extraErr).toBeInstanceOf(SnapshotError);
    expectNoMarkerLeak(extraErr, marker);

    // PortableSet 中的 portable-config 携带脏字段时，sealSnapshot 必须拒绝
    const dirtyCfgBytes = Buffer.from(
      JSON.stringify({ ...validPortableConfigInput(), deviceAuth: { token: marker } }),
      'utf8',
    );
    const dirtyEntries: PortableEntry[] = set.entries.map(entry =>
      entry.source === 'portable-config'
        ? { ...entry, bytes: new Uint8Array(dirtyCfgBytes), sizeBytes: dirtyCfgBytes.byteLength }
        : entry,
    );
    let dirtyErr: unknown;
    try {
      await sealSnapshot(
        {
          ...set,
          entries: dirtyEntries,
          manifest: {
            ...set.manifest,
            entries: dirtyEntries.map(({ bytes: _b, ...meta }) => meta),
          },
        },
        key,
      );
    } catch (e) {
      dirtyErr = e;
    }
    expect(dirtyErr).toBeInstanceOf(SnapshotError);
    expectNoMarkerLeak(dirtyErr, marker);
  });

  it('结构版本、加密清单、认证分块与上一份有效快照分开：篡改无落地，失败保留旧快照', async () => {
    const dir = await makeTempDir('baton-t23-vault-');
    const storeDir = join(dir, 'vault-store');
    await mkdir(storeDir, { mode: 0o700 });

    const keyStore = createLocalKeyStore();
    const keyV1 = keyStore.registerPassphrase('vault-key', 'vault-passphrase-alpha-2026');
    const wrongKey = keyStore.registerPassphrase('wrong-key', 'wrong-passphrase-beta-2026');

    const v1 = await buildRichPortableSet({ noteMarker: 'VERSION-ONE-MARKER', configTeamId: 'team-v1' });
    const v2 = await buildRichPortableSet({ noteMarker: 'VERSION-TWO-MARKER', configTeamId: 'team-v2' });

    const sealedV1 = await sealSnapshot(v1.set, keyV1, { chunkSizeBytes: 512 });
    const sealedV2 = await sealSnapshot(v2.set, keyV1, { chunkSizeBytes: 512 });

    const vault = createSnapshotStore(storeDir);

    // 1. 首次提交合法快照 V1
    const rec1 = await vault.commitVerifiedSnapshot(sealedV1, keyV1);
    expect(rec1.activeSnapshotId).toBe(sealedV1.snapshotId);
    expect(rec1.previousSnapshotId).toBeUndefined();

    // 验证物理目录分离：meta.json、manifest.enc、chunks/content-*.enc、chunks/config-*.enc 与 active.json 各自独立且 0600
    const snapV1Dir = join(storeDir, 'snapshots', sealedV1.snapshotId);
    const chunkFiles = await readdir(join(snapV1Dir, 'chunks'));
    expect(chunkFiles.some(name => name.startsWith('content-'))).toBe(true);
    expect(chunkFiles.some(name => name.startsWith('config-'))).toBe(true);
    for (const filePath of [
      join(storeDir, 'active.json'),
      join(snapV1Dir, 'meta.json'),
      join(snapV1Dir, 'manifest.enc'),
      join(snapV1Dir, 'chunks', chunkFiles[0]!),
    ]) {
      const info = await lstat(filePath);
      expect(info.mode & 0o777).toBe(0o600);
    }

    const loadedV1 = await vault.loadActiveSnapshot(keyV1);
    expect(loadedV1.manifest).toEqual(v1.set.manifest);

    // 2. 错密钥、篡改、缺块、重排、超限提交 V2 均失败，磁盘上无任何 V2 文件落地，且 V1 完好
    const rejectedAttempts: Array<{ name: string; blob: SealedSnapshot; key: KeyRef; opts?: { maxChunks?: number } }> = [
      { name: '错密钥', blob: sealedV2, key: wrongKey },
      {
        name: '篡改分块',
        blob: {
          ...sealedV2,
          chunks: sealedV2.chunks.map((c, idx) =>
            idx === 0 ? { ...c, ciphertextBase64: flipBase64Byte(c.ciphertextBase64) } : c,
          ),
        },
        key: keyV1,
      },
      {
        name: '缺块',
        blob: { ...sealedV2, chunks: sealedV2.chunks.slice(1) },
        key: keyV1,
      },
      {
        name: '重排',
        blob: { ...sealedV2, chunks: [sealedV2.chunks[1]!, sealedV2.chunks[0]!, ...sealedV2.chunks.slice(2)] },
        key: keyV1,
      },
      {
        name: '超解包上限',
        blob: sealedV2,
        key: keyV1,
        opts: { maxChunks: 1 },
      },
    ];

    for (const attempt of rejectedAttempts) {
      await expect(
        vault.commitVerifiedSnapshot(attempt.blob, attempt.key, attempt.opts),
        `失败场景不应提交：${attempt.name}`,
      ).rejects.toBeInstanceOf(SnapshotError);
      // 篡改无落地：snapshots 目录里仍只有 V1，没有任何 V2 或残留 .stage-* 目录
      const dirsAfter = await readdir(join(storeDir, 'snapshots'));
      expect(dirsAfter).toEqual([sealedV1.snapshotId]);
      // 旧可用版本完好无损
      const stillV1 = await vault.loadActiveSnapshot(keyV1);
      expect(stillV1.manifest).toEqual(v1.set.manifest);
    }

    // 3. 提交合法 V2：活跃切换至 V2，V1 作为上一份有效快照独立保留
    const rec2 = await vault.commitVerifiedSnapshot(sealedV2, keyV1);
    expect(rec2.activeSnapshotId).toBe(sealedV2.snapshotId);
    expect(rec2.previousSnapshotId).toBe(sealedV1.snapshotId);
    const bothDirs = (await readdir(join(storeDir, 'snapshots'))).sort();
    expect(bothDirs).toEqual([sealedV1.snapshotId, sealedV2.snapshotId].sort());

    const activeNow = await vault.loadActiveSnapshot(keyV1);
    expect(activeNow.manifest).toEqual(v2.set.manifest);
    const prevNow = await vault.loadPreviousSnapshot(keyV1);
    expect(prevNow?.manifest).toEqual(v1.set.manifest);

    // 4. 模拟 V2 磁盘分块被外部破坏：读取当前快照报错，但上一份有效快照 V1 依然可完整恢复
    const v2Chunks = await readdir(join(storeDir, 'snapshots', sealedV2.snapshotId, 'chunks'));
    const v2ChunkPath = join(storeDir, 'snapshots', sealedV2.snapshotId, 'chunks', v2Chunks[0]!);
    const v2ChunkJson = JSON.parse(await readFile(v2ChunkPath, 'utf8')) as { ciphertextBase64: string };
    v2ChunkJson.ciphertextBase64 = flipBase64Byte(v2ChunkJson.ciphertextBase64);
    await writeFile(v2ChunkPath, JSON.stringify(v2ChunkJson), { mode: 0o600 });

    await expect(vault.loadActiveSnapshot(keyV1)).rejects.toBeInstanceOf(SnapshotError);
    const recoveredPrev = await vault.loadPreviousSnapshot(keyV1);
    expect(recoveredPrev).not.toBeNull();
    expect(recoveredPrev!.manifest).toEqual(v1.set.manifest);

    // 5. 拒绝软链存储目录、祖先目录软链、宽权限目录、多余分块文件与历史快照目录替换
    const realTarget = join(dir, 'real-dir');
    await mkdir(realTarget, { mode: 0o700 });
    const symlinkStore = join(dir, 'symlink-store');
    await symlink(realTarget, symlinkStore);
    await expect(createSnapshotStore(symlinkStore).commitVerifiedSnapshot(sealedV1, keyV1)).rejects.toBeInstanceOf(
      SnapshotError,
    );

    const realAncestor = join(dir, 'real-ancestor');
    await mkdir(join(realAncestor, 'nested-store'), { recursive: true, mode: 0o700 });
    await chmod(realAncestor, 0o700);
    await chmod(join(realAncestor, 'nested-store'), 0o700);
    const symlinkAncestor = join(dir, 'symlink-ancestor');
    await symlink(realAncestor, symlinkAncestor);
    await expect(
      createSnapshotStore(join(symlinkAncestor, 'nested-store')).commitVerifiedSnapshot(sealedV1, keyV1),
    ).rejects.toMatchObject({ code: 'unsafe-storage-directory' });

    const wideStore = join(dir, 'wide-store');
    await mkdir(wideStore, { mode: 0o755 });
    await chmod(wideStore, 0o755);
    await expect(createSnapshotStore(wideStore).commitVerifiedSnapshot(sealedV1, keyV1)).rejects.toBeInstanceOf(
      SnapshotError,
    );

    // 历史快照 V1 的加密清单若被替换为另一份同密钥快照内容，loadPreviousSnapshot 必须因清单摘要不匹配而拒绝
    const v3 = await buildRichPortableSet({ noteMarker: 'VERSION-THREE-SPOOF', configTeamId: 'team-v3' });
    const sealedV3 = await sealSnapshot(v3.set, keyV1, { chunkSizeBytes: 512 });
    const spoofedV1ManifestPath = join(storeDir, 'snapshots', sealedV1.snapshotId, 'manifest.enc');
    await writeFile(spoofedV1ManifestPath, JSON.stringify(sealedV3.encryptedManifest), { mode: 0o600 });
    await expect(vault.loadPreviousSnapshot(keyV1)).rejects.toMatchObject({ code: 'integrity-mismatch' });

    // 多塞垃圾分块文件到快照目录必须被拒绝
    const cleanStoreDir = join(dir, 'vault-extra-chunk');
    await mkdir(cleanStoreDir, { mode: 0o700 });
    const cleanVault = createSnapshotStore(cleanStoreDir);
    await cleanVault.commitVerifiedSnapshot(sealedV1, keyV1);
    await writeFile(
      join(cleanStoreDir, 'snapshots', sealedV1.snapshotId, 'chunks', 'content-999999.enc'),
      '{}',
      { mode: 0o600 },
    );
    await expect(cleanVault.loadActiveSnapshot(keyV1)).rejects.toBeInstanceOf(SnapshotError);
  });
});
