import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { packageLocal } from '../../scripts/workbench/package.mjs';
import {
  RELEASE_STATUS,
  REQUIRED_REAL_DEVICE_CHECKS,
  createDefaultLocalEvidence,
  verifyRelease,
} from '../../scripts/workbench/release-check.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const baseLock = JSON.parse(await fs.readFile(join(ROOT, 'desktop', 'runtime.lock.json'), 'utf8'));
const baseNotice = await fs.readFile(join(ROOT, 'desktop', 'NOTICE.md'), 'utf8');
const projectPackage = JSON.parse(await fs.readFile(join(ROOT, 'package.json'), 'utf8'));
const dirs: string[] = [];

afterAll(async () => {
  for (const dir of dirs.splice(0)) {
    await fs.rename(dir, join(homedir(), '.Trash', `baton-release-${Date.now()}-${basename(dir)}`)).catch(() => undefined);
  }
});

async function scratch(prefix: string) {
  const dir = await fs.mkdtemp(`/tmp/${prefix}`);
  dirs.push(dir);
  return dir;
}

function sha256Buffer(data: Buffer | string) {
  return createHash('sha256').update(data).digest('hex');
}

function makePlistXml(overrides: Record<string, string | boolean | string[]> = {}) {
  const fields: Record<string, string | boolean | string[]> = {
    CFBundleDevelopmentRegion: 'zh_CN',
    CFBundleDisplayName: 'Baton',
    CFBundleExecutable: 'Baton',
    CFBundleIdentifier: 'org.baton.workbench',
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundleName: 'Baton',
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: projectPackage.version,
    CFBundleVersion: projectPackage.version,
    LSApplicationCategoryType: 'public.app-category.developer-tools',
    LSMinimumSystemVersion: baseLock.minimumSystemVersion,
    NSHighResolutionCapable: true,
    NSHumanReadableCopyright: 'Baton 发行候选包测试夹具。',
    ...overrides,
  };
  const entries = Object.entries(fields)
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => {
      if (typeof value === 'boolean') {
        return `\t<key>${key}</key>\n\t<${value ? 'true' : 'false'}/>`;
      }
      if (Array.isArray(value)) {
        const items = value.map(item => `\t\t<string>${item}</string>`).join('\n');
        return `\t<key>${key}</key>\n\t<array>\n${items}\n\t</array>`;
      }
      return `\t<key>${key}</key>\n\t<string>${value}</string>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n${entries}\n</dict>\n</plist>\n`;
}

function makePassedRealDeviceEvidence() {
  const realDevice: Record<string, {
    status: string;
    mode: string;
    arch: string;
    osVersion: string;
    verifiedAt: string;
    evidenceRef: string;
  }> = {};
  for (const key of REQUIRED_REAL_DEVICE_CHECKS) {
    realDevice[key] = {
      status: 'passed',
      mode: 'real-device',
      arch: 'arm64',
      osVersion: '15.5',
      verifiedAt: '2026-12-14T10:00:00Z',
      evidenceRef: `acceptance-fixture:${key}`,
    };
  }
  return realDevice;
}

function makePassingEvidence(manifestPath: string) {
  return {
    manifestPath,
    projectVersion: projectPackage.version,
    build: { debug: false, tags: ['production'] },
    tasks: {
      task4Completed: true,
      task17Completed: true,
      incompleteTasks: [] as string[],
    },
    notarization: {
      notarized: true,
      stapled: true,
      staplerValidated: true,
      submissionId: 'notary-fixture-0001',
      notarizedAt: '2026-12-14T09:30:00Z',
    },
    realDevice: makePassedRealDeviceEvidence(),
  };
}

interface ExecResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface SyntheticFixtureOptions {
  plistOverrides?: Record<string, string | boolean | string[]>;
  omitVersion?: boolean;
  omitNotice?: boolean;
  corruptNotice?: boolean;
  executableContent?: Buffer | string;
  serviceContent?: string;
  extraNestedBinary?: string;
  lockDistribution?: { kind: string; signed: boolean; notarized: boolean };
  bundleId?: string;
  tamperManifest?: boolean;
}

async function createSyntheticReleaseBundle(opts: SyntheticFixtureOptions = {}) {
  const outDir = await scratch('bt27-syn-');
  const app = join(outDir, 'Baton.app');
  const contents = join(app, 'Contents');
  const macos = join(contents, 'MacOS');
  const helpers = join(contents, 'Helpers');
  const resources = join(contents, 'Resources');
  const service = join(resources, 'service');
  const zodDir = join(service, 'node_modules', 'zod');

  await fs.mkdir(macos, { recursive: true });
  await fs.mkdir(helpers, { recursive: true });
  await fs.mkdir(zodDir, { recursive: true });

  const executableData = Buffer.isBuffer(opts.executableContent)
    ? opts.executableContent
    : Buffer.from(opts.executableContent ?? 'SYNTHETIC_ARM64_MACHO_PRODUCTION_BINARY\n', 'utf8');
  const nodeData = Buffer.from('SYNTHETIC_NODE_26_5_0_ARM64_SIGNED_BINARY\n', 'utf8');
  const zodLicensePath = join(await fs.realpath(join(ROOT, 'node_modules', 'zod')), 'LICENSE');
  const zodLicense = await fs.readFile(zodLicensePath);

  const lock = structuredClone(baseLock);
  lock.bundleId = opts.bundleId ?? 'org.baton.workbench';
  lock.distribution = opts.lockDistribution ?? {
    kind: 'release-candidate',
    signed: true,
    notarized: true,
  };
  lock.node.sha256 = sha256Buffer(nodeData);

  const plistOverrides: Record<string, string | boolean | string[]> = {
    CFBundleIdentifier: lock.bundleId,
    ...(opts.plistOverrides ?? {}),
  };
  if (opts.omitVersion) {
    plistOverrides.CFBundleShortVersionString = '';
    plistOverrides.CFBundleVersion = '';
  }

  const plistXml = makePlistXml(plistOverrides);
  const noticeText = opts.corruptNotice
    ? baseNotice.replace('Copyright 2009 The Go Authors.', 'Copyright 2009 Tampered Authors.')
    : baseNotice;

  await fs.writeFile(join(contents, 'Info.plist'), plistXml, 'utf8');
  await fs.writeFile(join(macos, 'Baton'), executableData);
  await fs.chmod(join(macos, 'Baton'), 0o755);
  await fs.writeFile(join(helpers, 'node'), nodeData);
  await fs.chmod(join(helpers, 'node'), 0o755);
  if (opts.extraNestedBinary) {
    const extraPath = join(helpers, opts.extraNestedBinary);
    await fs.writeFile(extraPath, Buffer.from('EXTRA_UNSIGNED_HELPER\n', 'utf8'));
    await fs.chmod(extraPath, 0o755);
  }
  if (!opts.omitNotice) {
    await fs.writeFile(join(resources, 'NOTICE.md'), noticeText, 'utf8');
  }
  await fs.writeFile(join(resources, 'runtime.lock.json'), `${JSON.stringify(lock, null, 2)}\n`, 'utf8');

  const servicePkg = `${JSON.stringify({ name: 'baton-workbench-service', private: true, type: 'module' }, null, 2)}\n`;
  const contractsJs = 'export const IPC_VERSION = 1;\n';
  const ipcJs = "import { z } from 'zod';\nexport const schema = z.object({});\n";
  const storageJs = "import { promises as fs } from 'node:fs';\nexport const hasFs = Boolean(fs);\n";
  const serviceJs = opts.serviceContent ?? "import './contracts.js';\nimport './ipc.js';\nimport './storage.js';\nexport const ok = true;\n";
  const zodPkg = `${JSON.stringify({ name: 'zod', version: lock.npmPackages[0].version }, null, 2)}\n`;

  await fs.writeFile(join(service, 'package.json'), servicePkg, 'utf8');
  await fs.writeFile(join(service, 'contracts.js'), contractsJs, 'utf8');
  await fs.writeFile(join(service, 'ipc.js'), ipcJs, 'utf8');
  await fs.writeFile(join(service, 'storage.js'), storageJs, 'utf8');
  await fs.writeFile(join(service, 'service.js'), serviceJs, 'utf8');
  await fs.writeFile(join(zodDir, 'package.json'), zodPkg, 'utf8');
  await fs.writeFile(join(zodDir, 'LICENSE'), zodLicense);

  const relativeFiles = [
    'Contents/Info.plist',
    'Contents/MacOS/Baton',
    'Contents/Helpers/node',
    ...(!opts.omitNotice ? ['Contents/Resources/NOTICE.md'] : []),
    'Contents/Resources/runtime.lock.json',
    'Contents/Resources/service/package.json',
    'Contents/Resources/service/contracts.js',
    'Contents/Resources/service/ipc.js',
    'Contents/Resources/service/service.js',
    'Contents/Resources/service/storage.js',
    'Contents/Resources/service/node_modules/zod/package.json',
    'Contents/Resources/service/node_modules/zod/LICENSE',
  ];
  const artifacts: Record<string, { sha256: string; bytes: number }> = {};
  for (const rel of relativeFiles) {
    const raw = await fs.readFile(join(app, rel));
    artifacts[rel] = { sha256: sha256Buffer(raw), bytes: raw.length };
  }
  if (opts.tamperManifest) {
    artifacts['Contents/MacOS/Baton'].sha256 = '0'.repeat(64);
  }

  const manifestPath = join(outDir, 'Baton.app.manifest.json');
  await fs.writeFile(
    manifestPath,
    `${JSON.stringify({
      schemaVersion: 1,
      kind: lock.distribution.kind,
      distributable: false,
      bundleId: lock.bundleId,
      version: projectPackage.version,
      architecture: lock.architecture,
      minimumSystemVersion: lock.minimumSystemVersion,
      artifacts,
    }, null, 2)}\n`,
    'utf8',
  );

  return { outDir, app, manifestPath, lock };
}

function makeSyntheticExec(overrides: {
  goVersionM?: string;
  lipoArch?: string;
  nodeVerifyStatus?: number;
  nodeDvStderr?: string;
  extraHelperVerifyStatus?: number;
  appVerifyStatus?: number;
  appDvStderr?: string;
  spctlStatus?: number;
} = {}) {
  const calls: Array<{ command: string; args: string[] }> = [];
  const defaultGoModules = baseLock.goModules
    .map((mod: { path: string; version: string; sum: string }) => `\tdep\t${mod.path}\t${mod.version}\t${mod.sum}`)
    .join('\n');
  const defaultGoVersionM = [
    `Baton: ${baseLock.go.version}`,
    '\tpath\tbaton.local/desktop',
    '\tmod\tbaton.local/desktop\t(devel)\t',
    defaultGoModules,
    '\tbuild\t-buildmode=exe',
    '\tbuild\t-compiler=gc',
    '\tbuild\t-tags=production',
    '\tbuild\t-trimpath=true',
    '\tbuild\tCGO_ENABLED=1',
    '\tbuild\tGOARCH=arm64',
    '\tbuild\tGOOS=darwin',
  ].join('\n');

  const exec = (command: string, args: string[]): ExecResult => {
    calls.push({ command, args });
    if (command === '/usr/bin/lipo') {
      return { status: 0, stdout: `${overrides.lipoArch ?? 'arm64'}\n`, stderr: '' };
    }
    if (command === 'go' && args[0] === 'version' && args[1] === '-m') {
      return { status: 0, stdout: `${overrides.goVersionM ?? defaultGoVersionM}\n`, stderr: '' };
    }
    if (command === '/usr/bin/codesign') {
      const target = args[args.length - 1] ?? '';
      if (args.includes('--verify')) {
        if (target.endsWith('/Helpers/node')) {
          const status = overrides.nodeVerifyStatus ?? 0;
          return { status, stdout: '', stderr: status === 0 ? '' : `${target}: code object is not signed at all\n` };
        }
        if (target.includes('/Helpers/') && !target.endsWith('/Helpers/node')) {
          const status = overrides.extraHelperVerifyStatus ?? 1;
          return { status, stdout: '', stderr: status === 0 ? '' : `${target}: code object is not signed at all\n` };
        }
        const status = overrides.appVerifyStatus ?? 0;
        return { status, stdout: '', stderr: status === 0 ? '' : `${target}: code has no resources\n` };
      }
      if (args.includes('-dv')) {
        if (target.endsWith('/Helpers/node')) {
          return {
            status: 0,
            stdout: '',
            stderr: overrides.nodeDvStderr ?? [
              'Identifier=node',
              'CodeDirectory v=20500 flags=0x10000(runtime)',
              `Authority=${baseLock.node.signature.authority}`,
              `TeamIdentifier=${baseLock.node.signature.teamIdentifier}`,
            ].join('\n'),
          };
        }
        if (target.includes('/Helpers/') && !target.endsWith('/Helpers/node')) {
          return {
            status: overrides.extraHelperVerifyStatus ?? 1,
            stdout: '',
            stderr: 'Signature=adhoc\nTeamIdentifier=not set\n',
          };
        }
        return {
          status: 0,
          stdout: '',
          stderr: overrides.appDvStderr ?? [
            'Identifier=org.baton.workbench',
            'Format=app bundle with Mach-O thin (arm64)',
            'CodeDirectory v=20500 flags=0x10000(runtime)',
            'Authority=Developer ID Application: Baton Release Fixture (BATON99999)',
            'Authority=Developer ID Certification Authority',
            'Authority=Apple Root CA',
            'TeamIdentifier=BATON99999',
            'Sealed Resources version=2 rules=13 files=8',
          ].join('\n'),
        };
      }
    }
    if (command === '/usr/sbin/spctl') {
      const status = overrides.spctlStatus ?? 0;
      return {
        status,
        stdout: '',
        stderr: status === 0 ? 'Baton.app: accepted\nsource=Notarized Developer ID\n' : 'Baton.app: rejected\n',
      };
    }
    throw new Error(`unexpected-command: ${command} ${args.join(' ')}`);
  };

  return { exec, calls };
}

describe('failClosed', () => {
  it('完整正式发行夹具满足全部条件时才判可分发，且绝不自动发布', async () => {
    const fixture = await createSyntheticReleaseBundle();
    const { exec, calls } = makeSyntheticExec();
    const verdict = await verifyRelease(fixture.app, makePassingEvidence(fixture.manifestPath), { exec });

    expect(verdict.status).toBe(RELEASE_STATUS.DISTRIBUTABLE);
    expect(verdict.localRunnable).toBe(true);
    expect(verdict.releaseSigningVerified).toBe(true);
    expect(verdict.tasksComplete).toBe(true);
    expect(verdict.realDeviceVerified).toBe(true);
    expect(verdict.distributable).toBe(true);
    expect(verdict.autoPublished).toBe(false);
    expect(verdict.blockers).toEqual([]);
    expect(calls.some(call => call.args.includes('--sign') || call.command.includes('xcrun'))).toBe(false);
  });

  it('漏签嵌套子组件（Helpers/node 未签或混入未签辅助二进制）一律判不可分发', async () => {
    const fixtureNode = await createSyntheticReleaseBundle();
    const { exec: unsignedNodeExec } = makeSyntheticExec({ nodeVerifyStatus: 1 });
    const verdictNode = await verifyRelease(
      fixtureNode.app,
      makePassingEvidence(fixtureNode.manifestPath),
      { exec: unsignedNodeExec },
    );

    expect(verdictNode.distributable).toBe(false);
    expect(verdictNode.localRunnable).toBe(false);
    expect(verdictNode.status).toBe(RELEASE_STATUS.BLOCKED);
    expect(verdictNode.blockers.map(item => item.code)).toContain('nested-component-unsigned');

    const fixtureExtra = await createSyntheticReleaseBundle({ extraNestedBinary: 'extra-tool' });
    const { exec: extraUnsignedExec } = makeSyntheticExec({ extraHelperVerifyStatus: 1 });
    const verdictExtra = await verifyRelease(
      fixtureExtra.app,
      makePassingEvidence(fixtureExtra.manifestPath),
      { exec: extraUnsignedExec },
    );

    expect(verdictExtra.distributable).toBe(false);
    expect(verdictExtra.localRunnable).toBe(false);
    expect(verdictExtra.blockers.map(item => item.code)).toContain('nested-component-unsigned');
  });

  it('含调试标识（非 production 构建标签、-race 或调试配置）一律判不可分发', async () => {
    const fixture = await createSyntheticReleaseBundle();
    const debugGoM = [
      `Baton: ${baseLock.go.version}`,
      '\tpath\tbaton.local/desktop',
      ...baseLock.goModules.map((mod: { path: string; version: string; sum: string }) => `\tdep\t${mod.path}\t${mod.version}\t${mod.sum}`),
      '\tbuild\t-tags=debug',
      '\tbuild\t-race=true',
      '\tbuild\tGOARCH=arm64',
    ].join('\n');
    const { exec } = makeSyntheticExec({ goVersionM: debugGoM });
    const evidence = makePassingEvidence(fixture.manifestPath);
    evidence.build.debug = true;

    const verdict = await verifyRelease(fixture.app, evidence, { exec });

    expect(verdict.distributable).toBe(false);
    expect(verdict.localRunnable).toBe(false);
    expect(verdict.status).toBe(RELEASE_STATUS.BLOCKED);
    expect(verdict.blockers.map(item => item.code)).toContain('debug-flag-detected');

    const devBundle = await createSyntheticReleaseBundle({ bundleId: 'dev.baton.workbench' });
    const { exec: execDev } = makeSyntheticExec();
    const verdictDevBundle = await verifyRelease(
      devBundle.app,
      makePassingEvidence(devBundle.manifestPath),
      { exec: execDev },
    );
    expect(verdictDevBundle.distributable).toBe(false);
    expect(verdictDevBundle.blockers.map(item => item.code)).toContain('debug-flag-detected');
  });

  it('缺版本、缺许可证或篡改许可原文一律判不可分发', async () => {
    const noVersion = await createSyntheticReleaseBundle({ omitVersion: true });
    const { exec: exec1 } = makeSyntheticExec();
    const verdictNoVersion = await verifyRelease(noVersion.app, makePassingEvidence(noVersion.manifestPath), { exec: exec1 });
    expect(verdictNoVersion.distributable).toBe(false);
    expect(verdictNoVersion.localRunnable).toBe(false);
    expect(verdictNoVersion.blockers.map(item => item.code)).toContain('missing-version');

    const noNotice = await createSyntheticReleaseBundle({ omitNotice: true });
    const { exec: exec2 } = makeSyntheticExec();
    const verdictNoNotice = await verifyRelease(noNotice.app, makePassingEvidence(noNotice.manifestPath), { exec: exec2 });
    expect(verdictNoNotice.distributable).toBe(false);
    expect(verdictNoNotice.localRunnable).toBe(false);
    expect(verdictNoNotice.blockers.map(item => item.code)).toContain('license-missing');

    const corruptNotice = await createSyntheticReleaseBundle({ corruptNotice: true });
    const { exec: exec3 } = makeSyntheticExec();
    const verdictCorrupt = await verifyRelease(corruptNotice.app, makePassingEvidence(corruptNotice.manifestPath), { exec: exec3 });
    expect(verdictCorrupt.distributable).toBe(false);
    expect(verdictCorrupt.localRunnable).toBe(false);
    expect(verdictCorrupt.blockers.map(item => item.code)).toContain('license-altered');
  });

  it('二进制或服务脚本捆绑作者路径或 magpie:// 声明一律判不可分发', async () => {
    const withAuthorHome = await createSyntheticReleaseBundle({
      executableContent: `BINARY_WITH_LEAKED_PATH ${homedir()}/private/secret\n`,
    });
    const { exec: exec1 } = makeSyntheticExec();
    const verdictHome = await verifyRelease(withAuthorHome.app, makePassingEvidence(withAuthorHome.manifestPath), { exec: exec1 });
    expect(verdictHome.distributable).toBe(false);
    expect(verdictHome.localRunnable).toBe(false);
    expect(verdictHome.blockers.map(item => item.code)).toContain('author-path-bundled');

    const withUsersPath = await createSyntheticReleaseBundle({
      serviceContent: "export const leaked = '/Users/author-private/workspace';\n",
    });
    const { exec: exec2 } = makeSyntheticExec();
    const verdictUsers = await verifyRelease(withUsersPath.app, makePassingEvidence(withUsersPath.manifestPath), { exec: exec2 });
    expect(verdictUsers.distributable).toBe(false);
    expect(verdictUsers.localRunnable).toBe(false);
    expect(verdictUsers.blockers.map(item => item.code)).toContain('author-path-bundled');

    const withMagpieScheme = await createSyntheticReleaseBundle({
      executableContent: 'BINARY_CLAIMING magpie://open\n',
    });
    const { exec: exec3 } = makeSyntheticExec();
    const verdictMagpie = await verifyRelease(withMagpieScheme.app, makePassingEvidence(withMagpieScheme.manifestPath), { exec: exec3 });
    expect(verdictMagpie.distributable).toBe(false);
    expect(verdictMagpie.localRunnable).toBe(false);
    expect(verdictMagpie.blockers.map(item => item.code)).toContain('magpie-claim-detected');
  });

  it('缺公证、未装订或未通过 stapler 验证一律判不可分发', async () => {
    const fixture = await createSyntheticReleaseBundle();
    const { exec } = makeSyntheticExec();
    const evidence = makePassingEvidence(fixture.manifestPath);
    evidence.notarization = {
      notarized: false,
      stapled: false,
      staplerValidated: false,
      submissionId: '',
      notarizedAt: '',
    };

    const verdict = await verifyRelease(fixture.app, evidence, { exec });
    expect(verdict.distributable).toBe(false);
    expect(verdict.localRunnable).toBe(true);
    expect(verdict.releaseSigningVerified).toBe(false);
    expect(verdict.blockers.map(item => item.code)).toContain('notarization-missing');
  });

  it('用模拟数据顶替实测、缺实机项或实机证据夹带敏感路径一律判真机验收未完成且不可分发', async () => {
    const fixture = await createSyntheticReleaseBundle();
    const { exec: exec1 } = makeSyntheticExec();
    const simulatedEvidence = makePassingEvidence(fixture.manifestPath);
    simulatedEvidence.realDevice.noOrcaDualReviewAndDirectOrca = {
      status: 'passed',
      mode: 'simulated',
      arch: 'arm64',
      osVersion: '15.5',
      verifiedAt: '2026-12-14T10:00:00Z',
      evidenceRef: 'FakeRunner isolated-test-double',
    };

    const verdictSim = await verifyRelease(fixture.app, simulatedEvidence, { exec: exec1 });
    expect(verdictSim.distributable).toBe(false);
    expect(verdictSim.localRunnable).toBe(true);
    expect(verdictSim.realDeviceVerified).toBe(false);
    expect(verdictSim.status).toBe(RELEASE_STATUS.REAL_DEVICE_UNVERIFIED);
    expect(verdictSim.summary).toBe('本地可运行、真机验收未完成');
    expect(verdictSim.blockers.map(item => item.code)).toContain('simulated-evidence-rejected:noOrcaDualReviewAndDirectOrca');

    const { exec: exec2 } = makeSyntheticExec();
    const missingDevice = makePassingEvidence(fixture.manifestPath);
    delete missingDevice.realDevice.appleSiliconCleanMac;
    const verdictMissing = await verifyRelease(fixture.app, missingDevice, { exec: exec2 });
    expect(verdictMissing.distributable).toBe(false);
    expect(verdictMissing.status).toBe(RELEASE_STATUS.REAL_DEVICE_UNVERIFIED);
    expect(verdictMissing.blockers.map(item => item.code)).toContain('real-device-evidence-missing:appleSiliconCleanMac');

    const { exec: exec3 } = makeSyntheticExec();
    const leakyEvidence = makePassingEvidence(fixture.manifestPath);
    leakyEvidence.realDevice.knowledgeRestore.evidenceRef = '/Users/secret/private-vault';
    const verdictLeaky = await verifyRelease(fixture.app, leakyEvidence, { exec: exec3 });
    expect(verdictLeaky.distributable).toBe(false);
    expect(verdictLeaky.blockers.map(item => item.code)).toContain('evidence-contains-sensitive-data:knowledgeRestore');
  });

  it('任务 4 或任务 17 未完成，或产物清单指纹漂移一律判不可分发', async () => {
    const fixture = await createSyntheticReleaseBundle();
    const { exec: exec1 } = makeSyntheticExec();
    const incompleteTasks = makePassingEvidence(fixture.manifestPath);
    incompleteTasks.tasks = { task4Completed: false, task17Completed: false, incompleteTasks: ['Task 4', 'Task 17'] };

    const verdictTasks = await verifyRelease(fixture.app, incompleteTasks, { exec: exec1 });
    expect(verdictTasks.distributable).toBe(false);
    expect(verdictTasks.tasksComplete).toBe(false);
    expect(verdictTasks.blockers.map(item => item.code)).toEqual(
      expect.arrayContaining(['task4-incomplete', 'task17-incomplete']),
    );

    const tamperedManifest = await createSyntheticReleaseBundle({ tamperManifest: true });
    const { exec: exec2 } = makeSyntheticExec();
    const verdictTampered = await verifyRelease(
      tamperedManifest.app,
      makePassingEvidence(tamperedManifest.manifestPath),
      { exec: exec2 },
    );
    expect(verdictTampered.distributable).toBe(false);
    expect(verdictTampered.localRunnable).toBe(false);
    expect(verdictTampered.blockers.map(item => item.code)).toContain('manifest-mismatch');

    const missingManifest = await createSyntheticReleaseBundle();
    const { exec: exec3 } = makeSyntheticExec();
    const verdictMissingManifest = await verifyRelease(
      missingManifest.app,
      makePassingEvidence(join(missingManifest.outDir, 'not-exist.manifest.json')),
      { exec: exec3 },
    );
    expect(verdictMissingManifest.distributable).toBe(false);
    expect(verdictMissingManifest.localRunnable).toBe(false);
    expect(verdictMissingManifest.blockers.map(item => item.code)).toContain('manifest-missing');
  });

  it('真实离线本地测试包经只读核验只能判为「本地可运行、真机验收未完成」，绝不判可分发', async () => {
    const outDir = await scratch('bt27-real-pkg-');
    const pkg = await packageLocal({ outDir });

    expect(pkg.distributable).toBe(false);
    expect(pkg.manifest).toBe(join(outDir, 'Baton.app.manifest.json'));
    const manifestRaw = await fs.readFile(pkg.manifest, 'utf8');
    expect(manifestRaw).not.toContain(homedir());
    expect(manifestRaw).not.toMatch(/\/Users\/[A-Za-z0-9._-]+\//);
    expect(manifestRaw).not.toContain('magpie://');

    const evidence = createDefaultLocalEvidence({ manifestPath: pkg.manifest });
    const verdict = await verifyRelease(pkg.app, evidence);

    expect(verdict.localRunnable).toBe(true);
    expect(verdict.realDeviceVerified).toBe(false);
    expect(verdict.releaseSigningVerified).toBe(false);
    expect(verdict.tasksComplete).toBe(false);
    expect(verdict.distributable).toBe(false);
    expect(verdict.autoPublished).toBe(false);
    expect(verdict.status).toBe(RELEASE_STATUS.LOCAL_RUNNABLE);
    expect(verdict.summary).toBe('本地可运行、真机验收未完成');

    const blockerCodes = verdict.blockers.map(item => item.code);
    expect(blockerCodes).toEqual(
      expect.arrayContaining([
        'local-test-package-only',
        'app-unsigned-or-adhoc',
        'gatekeeper-rejected',
        'notarization-missing',
        'task4-incomplete',
        'task17-incomplete',
        ...REQUIRED_REAL_DEVICE_CHECKS.map(key => `real-device-unverified:${key}`),
      ]),
    );
    expect(verdict.checks.nestedComponents.passed).toBe(true);
    expect(verdict.checks.architecture.passed).toBe(true);
    expect(verdict.checks.licenses.passed).toBe(true);
    expect(verdict.checks.authorPaths.passed).toBe(true);
    expect(JSON.stringify(verdict)).not.toContain(homedir());
  }, 600_000);

  it('acceptance.md 验收矩阵实机项全部标待验且无敏感信息，NOTICE.md 来源节已追加且许可原文未改动', async () => {
    const acceptance = await fs.readFile(join(ROOT, 'docs', 'workbench', 'acceptance.md'), 'utf8');
    expect(acceptance).toContain('# 验收矩阵');
    expect(acceptance).toContain('本地可运行、真机验收未完成');
    for (const label of [
      'Apple Silicon 新机',
      '已有配置机',
      '原服务停用与重登',
      '四种 CLI',
      '无 Orca 双审和直接 Orca',
      '知识恢复',
      '旧 CLI/TUI 兼容',
    ]) {
      expect(acceptance).toContain(label);
      const row = acceptance.split('\n').find(line => line.includes(label)) ?? '';
      expect(row).toContain('待验');
    }
    expect(acceptance).toContain('Task 4');
    expect(acceptance).toContain('Task 17');
    expect(acceptance).not.toContain(homedir());
    expect(acceptance).not.toMatch(/\/Users\/[A-Za-z0-9._-]+\//);
    expect(acceptance).not.toMatch(/ghp_|github_pat_|sk-[A-Za-z0-9]|BEGIN PRIVATE KEY/);

    const notice = await fs.readFile(join(ROOT, 'desktop', 'NOTICE.md'), 'utf8');
    expect(notice).toContain('## 来源');
    const lines = notice.split('\n');
    expect(lines[604]).toBe('    \thttp://www.apache.org/licenses/LICENSE-2.0');
  });
});
