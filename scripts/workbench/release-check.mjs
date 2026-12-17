// 独立核验本地测试包与新手发行条件：默认仅做离线只读检查，失败即阻断，绝不签名、公证、装订或自动发布。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP,
  APP_ICON,
  EXECUTABLE,
  MANIFEST,
  SYSTEM_ENTRY_KEYS,
  TOOLS,
  verifyNotices,
} from './package.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

export const RELEASE_STATUS = Object.freeze({
  BLOCKED: 'blocked',
  LOCAL_RUNNABLE: 'local-runnable',
  REAL_DEVICE_UNVERIFIED: 'real-device-unverified',
  DISTRIBUTABLE: 'distributable',
});

export const RELEASE_SUMMARY = Object.freeze({
  [RELEASE_STATUS.BLOCKED]: '不可分发：本地包核验失败',
  [RELEASE_STATUS.LOCAL_RUNNABLE]: '本地可运行、真机验收未完成',
  [RELEASE_STATUS.REAL_DEVICE_UNVERIFIED]: '本地可运行、真机验收未完成',
  [RELEASE_STATUS.DISTRIBUTABLE]: '可分发',
});

export const REQUIRED_REAL_DEVICE_CHECKS = Object.freeze([
  'appleSiliconCleanMac',
  'existingConfiguredMac',
  'legacyServiceStopAndRelogin',
  'fourClis',
  'noOrcaDualReviewAndDirectOrca',
  'knowledgeRestore',
  'legacyCliTuiCompat',
]);

const EXPECTED_CONTENTS_ENTRIES = Object.freeze(['Helpers', 'Info.plist', 'MacOS', 'Resources']);
const EXPECTED_RESOURCES_ENTRIES = Object.freeze([APP_ICON, 'NOTICE.md', 'runtime.lock.json', 'service']);
const SIMULATED_MODES = new Set(['simulated', 'mock', 'drill', 'isolated', 'stub', 'synthetic', 'fake']);
const SIMULATED_TEXT_PATTERN = /\b(simulated|mock|fake|drill|stub|synthetic|isolated-test-double|fakerunner|isolated-only)\b/i;
const USER_PATH_PATTERN = /\/(?:Users|home)\/[A-Za-z0-9._-]+\//;
const SECRET_PATTERN = /(?:ghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|sk-[A-Za-z0-9]{10,}|BEGIN [A-Z ]*PRIVATE KEY)/;
const DEBUG_PLIST_KEY_PATTERN = /WebKitDeveloperExtras|Debug|DevServer/i;
const DEBUG_TAG_PATTERN = /(?:^|,)(?:debug|dev|devserver)(?:$|,)/i;
const HARDENED_RUNTIME_PATTERN = /flags=0x[0-9a-f]+\([^)]*\bruntime\b[^)]*\)/i;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const NESTED_COMPONENT_DIRS = Object.freeze(['Helpers', 'Frameworks', 'PlugIns']);

// 仅允许白名单内的只读检查命令，物理阻断签名、公证、装订、安装、打开或发布命令。
function assertReadOnlyCommand(command, args, allowStaplerCheck) {
  if (command === TOOLS.codesign) {
    const forbidden = args.some(arg => arg === '--sign' || arg === '-s' || arg === '--remove-signature' || arg === '--force');
    const allowed = args.includes('--verify') || args.includes('-dv');
    if (forbidden || !allowed) throw new Error('readonly-command-policy-violation:codesign');
    return;
  }
  if (command === TOOLS.spctl) {
    if (!args.includes('--assess')) throw new Error('readonly-command-policy-violation:spctl');
    return;
  }
  if (command === TOOLS.lipo) {
    if (args[0] !== '-archs') throw new Error('readonly-command-policy-violation:lipo');
    return;
  }
  if (command === TOOLS.plutil) {
    if (args[0] !== '-lint' && args[0] !== '-convert') throw new Error('readonly-command-policy-violation:plutil');
    return;
  }
  if (command === 'go') {
    if (args[0] !== 'version' || args[1] !== '-m') throw new Error('readonly-command-policy-violation:go');
    return;
  }
  if (allowStaplerCheck && command === '/usr/bin/xcrun') {
    if (args[0] === 'stapler' && args[1] === 'validate') return;
  }
  throw new Error(`readonly-command-policy-violation:${basename(command)}`);
}

function runReadOnlyTool(command, args, allowStaplerCheck) {
  assertReadOnlyCommand(command, args, allowStaplerCheck);
  const result = spawnSync(command, args, { encoding: 'utf8' });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function sanitizeOutput(text, appPath, sensitiveRoots) {
  let cleaned = String(text ?? '');
  if (appPath) cleaned = cleaned.split(appPath).join(APP);
  for (const root of sensitiveRoots) {
    if (root) cleaned = cleaned.split(root).join('<redacted-path>');
  }
  return cleaned.replace(USER_PATH_PATTERN, '<redacted-path>/').trim();
}

async function readJsonSafe(filePath) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return undefined;
  }
}

async function fileFingerprint(filePath) {
  const data = await fs.readFile(filePath);
  return {
    sha256: createHash('sha256').update(data).digest('hex'),
    bytes: data.length,
  };
}

async function collectNestedFiles(dirPath, appRoot, found) {
  const stat = await fs.lstat(dirPath).catch(() => undefined);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return;
  const entries = (await fs.readdir(dirPath)).sort();
  for (const name of entries) {
    const full = join(dirPath, name);
    const entryStat = await fs.lstat(full).catch(() => undefined);
    if (!entryStat || entryStat.isSymbolicLink()) continue;
    if (entryStat.isDirectory()) {
      await collectNestedFiles(full, appRoot, found);
    } else if (entryStat.isFile()) {
      const isExecutable = (entryStat.mode & 0o111) !== 0 || name.endsWith('.dylib') || name.endsWith('.so');
      if (isExecutable) found.add(relative(appRoot, full));
    }
  }
}

function readPlistInfo(plistPath) {
  const lint = runReadOnlyTool(TOOLS.plutil, ['-lint', '-s', plistPath], false);
  if (lint.status !== 0) return { ok: false, error: lint.stderr || 'plutil lint 失败', info: undefined };
  const converted = runReadOnlyTool(TOOLS.plutil, ['-convert', 'json', '-o', '-', plistPath], false);
  if (converted.status !== 0) return { ok: false, error: converted.stderr || 'plutil 转换失败', info: undefined };
  try {
    return { ok: true, error: '', info: JSON.parse(converted.stdout) };
  } catch {
    return { ok: false, error: 'Info.plist JSON 转换失败', info: undefined };
  }
}

function finalizeVerdict(blockerMap, checks, fingerprints) {
  const blockers = [...blockerMap.values()];
  const localRunnable = blockers.every(item => item.category !== 'local');
  const releaseSigningVerified = blockers.every(item => item.category !== 'signing' && item.category !== 'notarization');
  const tasksComplete = blockers.every(item => item.category !== 'prerequisites');
  const realDeviceVerified = blockers.every(item => item.category !== 'real-device');
  const distributable = localRunnable && releaseSigningVerified && tasksComplete && realDeviceVerified && blockers.length === 0;

  const base = {
    schemaVersion: 1,
    localRunnable,
    releaseSigningVerified,
    tasksComplete,
    realDeviceVerified,
    distributable,
    autoPublished: false,
    checks,
    blockers,
    fingerprints,
  };
  if (!localRunnable) {
    return { ...base, status: RELEASE_STATUS.BLOCKED, summary: RELEASE_SUMMARY[RELEASE_STATUS.BLOCKED] };
  }
  if (distributable) {
    return { ...base, status: RELEASE_STATUS.DISTRIBUTABLE, summary: RELEASE_SUMMARY[RELEASE_STATUS.DISTRIBUTABLE] };
  }
  if (releaseSigningVerified && tasksComplete && !realDeviceVerified) {
    return { ...base, status: RELEASE_STATUS.REAL_DEVICE_UNVERIFIED, summary: RELEASE_SUMMARY[RELEASE_STATUS.REAL_DEVICE_UNVERIFIED] };
  }
  return {
    ...base,
    status: RELEASE_STATUS.LOCAL_RUNNABLE,
    summary: realDeviceVerified ? '本地可运行（发行条件未满足，不可分发）' : RELEASE_SUMMARY[RELEASE_STATUS.LOCAL_RUNNABLE],
  };
}

/**
 * 构造当前工作区诚实的默认只读证据（Task 4/17 未完成、未公证、7 项实机全待验）。
 * @param {{ manifestPath?: string, projectVersion?: string }} [options]
 */
export function createDefaultLocalEvidence({ manifestPath = '', projectVersion = '' } = {}) {
  const realDevice = Object.fromEntries(
    REQUIRED_REAL_DEVICE_CHECKS.map(key => [key, { status: 'pending', mode: 'unverified' }]),
  );
  return {
    manifestPath: manifestPath || undefined,
    projectVersion: projectVersion || undefined,
    build: { debug: false, tags: ['production'] },
    tasks: {
      task4Completed: false,
      task17Completed: false,
      incompleteTasks: ['Task 4', 'Task 17'],
    },
    notarization: {
      notarized: false,
      stapled: false,
      staplerValidated: false,
      submissionId: '',
      notarizedAt: '',
    },
    realDevice,
  };
}

function defaultExec(command, args) {
  return runReadOnlyTool(command, args, false);
}

function defaultVerifyPrerequisites() {
  return {
    verified: false,
    task4Completed: false,
    task17Completed: false,
    detail: '未提供独立前置任务核验器，无法核实 Task 4 与 Task 17 完成状态',
  };
}

/**
 * 独立核验本地包与发行条件：区分本地可运行、真机验收未完成、可分发；缺项即阻断，绝不自动发布。
 * 原则：外部证据只能增加阻断，不能解除工具未核实的项。
 * @param {string} app
 * @param {Record<string, any>} evidence
 * @param {{ exec?: (command: string, args: string[]) => { status: number | null, stdout: string, stderr: string, error?: Error }, authorPaths?: string[], allowStaplerCheck?: boolean, verifyPrerequisites?: (ctx: { app: string, root: string, lock: any, evidence: Record<string, any> }) => any, root?: string }} [options]
 */
export async function verifyRelease(app, evidence, { exec = defaultExec, authorPaths = [''].slice(1), allowStaplerCheck = false, verifyPrerequisites = defaultVerifyPrerequisites, root = ROOT } = {}) {
  const execTool = (command, args) => {
    assertReadOnlyCommand(command, args, allowStaplerCheck);
    return exec === defaultExec ? runReadOnlyTool(command, args, allowStaplerCheck) : exec(command, args);
  };

  const sensitiveRoots = [homedir(), ...authorPaths].filter(Boolean);
  const blockerMap = new Map();
  const addBlocker = (code, category, detail) => {
    if (!blockerMap.has(code)) {
      blockerMap.set(code, { code, category, detail: sanitizeOutput(detail, app, sensitiveRoots) });
    }
  };
  const hasCategoryBlocker = category => [...blockerMap.values()].some(item => item.category === category);

  const checks = {
    bundleStructure: { passed: false, detail: '' },
    version: { passed: false, detail: '' },
    licenses: { passed: false, detail: '' },
    debugFlags: { passed: false, detail: '' },
    authorPaths: { passed: false, detail: '' },
    architecture: { passed: false, detail: '' },
    goBuildMetadata: { passed: false, detail: '' },
    serviceLock: { passed: false, detail: '' },
    manifestFingerprints: { passed: false, detail: '' },
    nestedComponents: { passed: false, detail: '' },
    appSignature: { passed: false, detail: '' },
    gatekeeper: { passed: false, detail: '' },
    notarization: { passed: false, detail: '' },
    prerequisites: { passed: false, detail: '' },
    realDevice: { passed: false, detail: '', items: {} },
  };
  const fingerprints = {};

  if (!evidence || typeof evidence !== 'object') {
    addBlocker('evidence-missing', 'prerequisites', '缺少验收证据对象');
  }

  const appStat = typeof app === 'string' && app.length > 0 ? await fs.lstat(app).catch(() => undefined) : undefined;
  if (!appStat || appStat.isSymbolicLink() || !appStat.isDirectory()) {
    addBlocker('app-missing', 'local', '目标 .app 目录不存在或为软链');
    return finalizeVerdict(blockerMap, checks, fingerprints);
  }

  const contents = join(app, 'Contents');
  const contentsStat = await fs.lstat(contents).catch(() => undefined);
  if (!contentsStat || contentsStat.isSymbolicLink() || !contentsStat.isDirectory()) {
    addBlocker('bundle-contents-missing', 'local', '缺少 Contents 目录');
    return finalizeVerdict(blockerMap, checks, fingerprints);
  }

  // 1. 包目录结构校验
  const contentsEntries = (await fs.readdir(contents)).sort();
  const extraContents = contentsEntries.filter(name => !EXPECTED_CONTENTS_ENTRIES.includes(name));
  const missingContents = EXPECTED_CONTENTS_ENTRIES.filter(name => !contentsEntries.includes(name));
  if (extraContents.length > 0 || missingContents.length > 0) {
    addBlocker('bundle-structure-invalid', 'local', `Contents 条目异常: missing=${missingContents.join(',') || 'none'} extra=${extraContents.join(',') || 'none'}`);
  } else {
    checks.bundleStructure = { passed: true, detail: 'Contents 四段目录符合 TN2206 固定布局' };
  }

  const resourcesDir = join(contents, 'Resources');
  const resourcesEntries = (await fs.readdir(resourcesDir).catch(() => [])).sort();
  const extraResources = resourcesEntries.filter(name => !EXPECTED_RESOURCES_ENTRIES.includes(name));
  if (extraResources.length > 0) {
    addBlocker('unexpected-bundle-entry', 'local', `Resources 存在未登记条目: ${extraResources.join(', ')}`);
    checks.bundleStructure = { passed: false, detail: `Resources 含未登记条目: ${extraResources.join(', ')}` };
  }

  const plistPath = join(contents, 'Info.plist');
  const executablePath = join(contents, 'MacOS', EXECUTABLE);
  const nodePath = join(contents, 'Helpers', 'node');
  const noticePath = join(resourcesDir, 'NOTICE.md');
  const lockPath = join(resourcesDir, 'runtime.lock.json');
  const serviceDir = join(resourcesDir, 'service');

  // 2. 读取版本锁与项目版本
  const lock = await readJsonSafe(lockPath);
  if (!lock) {
    addBlocker('runtime-lock-missing', 'local', '缺少或无法解析 Contents/Resources/runtime.lock.json');
  }
  const projectMeta = await readJsonSafe(join(root, 'package.json'));
  const expectedVersion = typeof projectMeta?.version === 'string' ? projectMeta.version.trim() : '';
  const evidenceVersion = typeof evidence?.projectVersion === 'string' ? evidence.projectVersion.trim() : '';
  const evidenceVersionMismatch = Boolean(evidenceVersion && evidenceVersion !== expectedVersion);
  if (evidenceVersionMismatch) {
    addBlocker('version-mismatch', 'local', `证据声明版本与 package.json 不一致: evidence=${evidenceVersion} expected=${expectedVersion || 'missing'}`);
  }

  // 3. Info.plist 与版本校验（直接用本机只读 plutil 解析 XML）
  const plistResult = readPlistInfo(plistPath);
  const plistInfo = plistResult.info;
  if (!plistResult.ok || !plistInfo) {
    addBlocker('plist-invalid', 'local', `Info.plist 无效: ${plistResult.error}`);
  } else {
    const shortVer = typeof plistInfo.CFBundleShortVersionString === 'string' ? plistInfo.CFBundleShortVersionString.trim() : '';
    const bundleVer = typeof plistInfo.CFBundleVersion === 'string' ? plistInfo.CFBundleVersion.trim() : '';
    const bundleId = typeof plistInfo.CFBundleIdentifier === 'string' ? plistInfo.CFBundleIdentifier.trim() : '';

    if (!shortVer || !bundleVer || !SEMVER_PATTERN.test(shortVer) || shortVer === '0.0.0') {
      addBlocker('missing-version', 'local', 'Info.plist 缺少合法版本号');
    } else if (expectedVersion && shortVer !== expectedVersion) {
      addBlocker('version-mismatch', 'local', `版本不匹配: plist=${shortVer} expected=${expectedVersion}`);
    } else if (evidenceVersionMismatch) {
      checks.version = { passed: false, detail: `证据版本与 package.json 不一致: ${evidenceVersion}` };
    } else if (lock && (bundleId !== lock.bundleId || plistInfo.CFBundleExecutable !== EXECUTABLE || plistInfo.CFBundlePackageType !== 'APPL' || plistInfo.LSMinimumSystemVersion !== lock.minimumSystemVersion)) {
      addBlocker('plist-mismatch', 'local', 'Info.plist 标识、可执行名或最低系统版本与版本锁不一致');
    } else {
      checks.version = { passed: true, detail: `version=${shortVer} bundleId=${bundleId}` };
    }

    if (Object.keys(plistInfo).some(key => SYSTEM_ENTRY_KEYS.test(key))) {
      addBlocker('plist-system-entry', 'local', 'Info.plist 不得声明 URLTypes、登录项或后台代理键');
    }
    if (/magpie/i.test(bundleId)) {
      addBlocker('magpie-claim-detected', 'local', 'Bundle ID 不得引用 Magpie 标识');
    }
    if (/(?:debug|dev)/i.test(shortVer) || /(?:^|\.)(?:debug|dev)(?:\.|$)/i.test(bundleId) || Object.keys(plistInfo).some(key => DEBUG_PLIST_KEY_PATTERN.test(key))) {
      addBlocker('debug-flag-detected', 'local', 'Info.plist 含调试标识');
    }
  }

  // 4. 许可证与 NOTICE.md 核验
  const noticeText = await fs.readFile(noticePath, 'utf8').catch(() => undefined);
  if (!noticeText) {
    addBlocker('license-missing', 'local', '缺少 Contents/Resources/NOTICE.md');
  } else if (lock) {
    try {
      verifyNotices(noticeText, lock);
      let npmLicenseOk = true;
      for (const pkg of lock.npmPackages ?? []) {
        const licPath = join(serviceDir, 'node_modules', pkg.name, 'LICENSE');
        const licFp = await fileFingerprint(licPath).catch(() => undefined);
        if (!licFp) {
          addBlocker('license-missing', 'local', `缺少 npm 包许可文件: ${pkg.name}`);
          npmLicenseOk = false;
        } else if (licFp.sha256 !== pkg.license?.sha256) {
          addBlocker('license-altered', 'local', `npm 包许可散列不匹配: ${pkg.name}`);
          npmLicenseOk = false;
        }
      }
      if (npmLicenseOk) {
        checks.licenses = { passed: true, detail: '8 节许可原文与 npm 许可散列全部一致' };
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.startsWith('notice-altered')) {
        addBlocker('license-altered', 'local', `许可原文已被篡改: ${msg}`);
      } else {
        addBlocker('license-missing', 'local', `许可声明不完整: ${msg}`);
      }
    }
  }

  // 5. 服务四文件锁与导入核验
  if (lock) {
    const serviceEntries = (await fs.readdir(serviceDir).catch(() => [])).sort();
    const expectedServiceEntries = [...(lock.service?.files ?? []), 'node_modules', 'package.json'].sort();
    if (serviceEntries.join('\n') !== expectedServiceEntries.join('\n')) {
      addBlocker('service-files-mismatch', 'local', `服务目录文件与锁定清单不符: ${serviceEntries.join(',')}`);
    } else {
      let serviceValid = true;
      const lockedFiles = new Set(lock.service.files);
      const lockedPackages = new Set((lock.npmPackages ?? []).map(item => item.name));
      for (const file of lock.service.files) {
        const code = await fs.readFile(join(serviceDir, file), 'utf8').catch(() => '');
        for (const [, specifier] of code.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
          const isRel = specifier.startsWith('./') && lockedFiles.has(specifier.slice(2));
          if (!specifier.startsWith('node:') && !isRel && !lockedPackages.has(specifier)) {
            addBlocker('service-import-unlocked', 'local', `服务导入未锁定模块: ${specifier}`);
            serviceValid = false;
          }
        }
      }
      const nmEntries = (await fs.readdir(join(serviceDir, 'node_modules')).catch(() => [])).sort();
      const expectedNm = (lock.npmPackages ?? []).map(item => item.name).sort();
      if (nmEntries.join('\n') !== expectedNm.join('\n')) {
        addBlocker('service-deps-mismatch', 'local', `服务依赖清单不符: ${nmEntries.join(',')}`);
        serviceValid = false;
      }
      if (serviceValid) {
        checks.serviceLock = { passed: true, detail: `服务 ${lock.service.files.length} 文件锁与 ${expectedNm.join(',')} 完好` };
      }
    }
  }

  // 6. 架构、Go 生产编译元数据与调试标识校验
  const execStat = await fs.lstat(executablePath).catch(() => undefined);
  if (!execStat || execStat.isSymbolicLink() || !execStat.isFile()) {
    addBlocker('executable-missing', 'local', '缺少主程序 Contents/MacOS/Baton');
  } else {
    const lipoExec = execTool(TOOLS.lipo, ['-archs', executablePath]);
    const lipoNode = execTool(TOOLS.lipo, ['-archs', nodePath]);
    const expectedArch = lock?.architecture ?? 'arm64';
    if (lipoExec.status !== 0 || lipoExec.stdout.trim() !== expectedArch) {
      addBlocker('executable-arch-mismatch', 'local', `主程序架构不匹配: ${lipoExec.stdout.trim() || lipoExec.stderr}`);
    } else if (lipoNode.status !== 0 || lipoNode.stdout.trim() !== expectedArch) {
      addBlocker('node-arch-mismatch', 'local', `嵌套 Node 架构不匹配: ${lipoNode.stdout.trim() || lipoNode.stderr}`);
    } else {
      checks.architecture = { passed: true, detail: `主程序与嵌套 Node 均为 ${expectedArch}` };
    }

    const goMeta = execTool('go', ['version', '-m', executablePath]);
    if (goMeta.status !== 0) {
      addBlocker('go-build-metadata-unreadable', 'local', `无法读取主程序构建信息: ${goMeta.stderr}`);
    } else {
      const metaText = goMeta.stdout;
      const firstLine = metaText.split('\n')[0] ?? '';
      const hasProductionTag = /^\tbuild\t-tags=production$/m.test(metaText);
      const hasTrimpath = /^\tbuild\t-trimpath=true$/m.test(metaText);
      const hasRace = /^\tbuild\t-race=true$/m.test(metaText);
      const hasVcs = /^\tbuild\t-buildvcs=true$/m.test(metaText);
      const tagsMatch = metaText.match(/^\tbuild\t-tags=(.+)$/m);
      const hasDebugTag = Boolean(tagsMatch && DEBUG_TAG_PATTERN.test(tagsMatch[1]));

      if (!hasProductionTag || hasDebugTag || hasRace || hasVcs || !hasTrimpath) {
        addBlocker('debug-flag-detected', 'local', '主程序缺少 -tags=production/-trimpath 或包含调试/竞态标识');
      }
      if (lock && !firstLine.includes(lock.go.version)) {
        addBlocker('go-version-mismatch', 'local', `Go 构建版本与版本锁不一致: ${firstLine}`);
      }
      if (lock) {
        const linked = [...metaText.matchAll(/^\tdep\t(\S+)\t(\S+)\t(\S+)$/gm)].map(([, modPath, ver, sum]) => `${modPath}@${ver} ${sum}`);
        const locked = (lock.goModules ?? []).map(item => `${item.path}@${item.version} ${item.sum}`);
        if (linked.join('\n') !== locked.join('\n')) {
          addBlocker('go-modules-mismatch', 'local', '主程序链接 Go 模块与版本锁不一致');
        } else if (hasProductionTag && hasTrimpath && !hasRace) {
          checks.goBuildMetadata = { passed: true, detail: `${lock.go.version} -tags=production 依赖锁一致` };
        }
      }
    }
  }

  if (evidence?.build?.debug === true || (Array.isArray(evidence?.build?.tags) && evidence.build.tags.some(tag => DEBUG_TAG_PATTERN.test(String(tag))))) {
    addBlocker('debug-flag-detected', 'local', '构建证据包含调试标记');
  }
  if (!blockerMap.has('debug-flag-detected')) {
    checks.debugFlags = { passed: true, detail: '未检出调试标识、devserver 或竞态标记' };
  }

  // 7. 扫描作者路径、magpie:// 与敏感凭据（排除官方签名 Helpers/node 的上游构建路径，仅核其不含当前宿主路径）
  const scanTargets = [
    plistPath,
    executablePath,
    noticePath,
    lockPath,
    join(serviceDir, 'package.json'),
    ...(lock?.service?.files ?? []).map(file => join(serviceDir, file)),
  ];
  // 清单路径固定为应用包同级 MANIFEST，绝不接受证据重定向到别处清单。
  const expectedManifestPath = join(dirname(app), MANIFEST);
  const manifestExists = await fs.lstat(expectedManifestPath).then(stat => stat.isFile() && !stat.isSymbolicLink(), () => false);
  let manifestPathBlocked = false;
  if (evidence?.manifestPath !== undefined && String(evidence.manifestPath).trim() !== '') {
    const rawEvidenceManifest = String(evidence.manifestPath).trim();
    const evidenceReal = await fs.realpath(rawEvidenceManifest).catch(() => undefined);
    const expectedReal = manifestExists ? await fs.realpath(expectedManifestPath).catch(() => undefined) : undefined;
    if (!evidenceReal) {
      addBlocker('manifest-missing', 'local', '证据指定的产物清单不存在或无法解析');
      manifestPathBlocked = true;
    } else if (!expectedReal || evidenceReal !== expectedReal) {
      addBlocker('manifest-mismatch', 'local', '证据指定的清单路径与本次应用包固定清单不是同一真实路径');
      manifestPathBlocked = true;
    }
  }
  const manifestRaw = manifestExists ? await fs.readFile(expectedManifestPath).catch(() => undefined) : undefined;

  let leakDetected = false;
  for (const target of scanTargets) {
    const raw = await fs.readFile(target).catch(() => undefined);
    if (!raw) continue;
    const text = raw.toString('latin1');
    const hasHome = sensitiveRoots.some(homeRoot => homeRoot.length > 1 && raw.includes(homeRoot));
    if (hasHome || USER_PATH_PATTERN.test(text)) {
      addBlocker('author-path-bundled', 'local', `产物包含作者或用户路径: ${basename(target)}`);
      leakDetected = true;
    }
    if (raw.includes('magpie://')) {
      addBlocker('magpie-claim-detected', 'local', `产物包含 magpie:// 声明: ${basename(target)}`);
      leakDetected = true;
    }
    if (SECRET_PATTERN.test(text)) {
      addBlocker('secret-bundled', 'local', `产物包含疑似凭据片段: ${basename(target)}`);
      leakDetected = true;
    }
  }
  if (manifestRaw) {
    const text = manifestRaw.toString('latin1');
    const hasHome = sensitiveRoots.some(homeRoot => homeRoot.length > 1 && manifestRaw.includes(homeRoot));
    if (hasHome || USER_PATH_PATTERN.test(text)) {
      addBlocker('author-path-bundled', 'local', `产物包含作者或用户路径: ${MANIFEST}`);
      leakDetected = true;
    }
    if (manifestRaw.includes('magpie://')) {
      addBlocker('magpie-claim-detected', 'local', `产物包含 magpie:// 声明: ${MANIFEST}`);
      leakDetected = true;
    }
    if (SECRET_PATTERN.test(text)) {
      addBlocker('secret-bundled', 'local', `产物包含疑似凭据片段: ${MANIFEST}`);
      leakDetected = true;
    }
  }
  const nodeRaw = await fs.readFile(nodePath).catch(() => undefined);
  if (nodeRaw && sensitiveRoots.some(homeRoot => homeRoot.length > 1 && nodeRaw.includes(homeRoot))) {
    addBlocker('author-path-bundled', 'local', '嵌套 Node 包含当前宿主用户路径');
    leakDetected = true;
  }
  if (!leakDetected) {
    checks.authorPaths = { passed: true, detail: '主程序、配置、服务与清单均无作者路径、magpie:// 或凭据' };
  }

  // 8. 产物指纹实时计算与清单核对
  const trackedRelFiles = [
    'Contents/Info.plist',
    'Contents/MacOS/Baton',
    'Contents/Helpers/node',
    `Contents/Resources/${APP_ICON}`,
    'Contents/Resources/NOTICE.md',
    'Contents/Resources/runtime.lock.json',
    'Contents/Resources/service/package.json',
    ...(lock?.service?.files ?? []).map(file => `Contents/Resources/service/${file}`),
    ...(lock?.npmPackages ?? []).flatMap(pkg => [
      `Contents/Resources/service/node_modules/${pkg.name}/package.json`,
      `Contents/Resources/service/node_modules/${pkg.name}/LICENSE`,
    ]),
  ];
  for (const rel of trackedRelFiles) {
    const fp = await fileFingerprint(join(app, rel)).catch(() => undefined);
    if (fp) fingerprints[rel] = fp;
  }

  let verifiedManifestDigest = '';
  if (manifestRaw) {
    let manifestData;
    try {
      manifestData = JSON.parse(manifestRaw.toString('utf8'));
    } catch {
      manifestData = undefined;
    }
    const entries = manifestData?.artifacts;
    if (!entries || typeof entries !== 'object') {
      addBlocker('manifest-mismatch', 'local', '产物清单损坏或缺少 artifacts 字段');
    } else {
      let mismatch = false;
      for (const rel of Object.keys(entries)) {
        const expected = entries[rel];
        const actual = fingerprints[rel] ?? (await fileFingerprint(join(app, rel)).catch(() => undefined));
        if (!actual || actual.sha256 !== expected?.sha256 || actual.bytes !== expected?.bytes) {
          addBlocker('manifest-mismatch', 'local', `产物指纹漂移: ${rel}`);
          mismatch = true;
        }
      }
      if (!mismatch && !manifestPathBlocked) {
        verifiedManifestDigest = createHash('sha256').update(manifestRaw).digest('hex');
        checks.manifestFingerprints = { passed: true, detail: `已核对 ${Object.keys(entries).length} 项产物 SHA-256 指纹` };
      }
    }
  } else {
    addBlocker('manifest-missing', 'local', '缺少产物指纹清单 Baton.app.manifest.json');
  }

  // 9. 嵌套子组件签名与散列核验（覆盖 Helpers/node 及所有嵌套可执行组件）
  const nestedSet = new Set();
  for (const dirName of NESTED_COMPONENT_DIRS) {
    await collectNestedFiles(join(contents, dirName), app, nestedSet);
  }
  const extraMacos = (await fs.readdir(join(contents, 'MacOS')).catch(() => [])).filter(name => name !== EXECUTABLE);
  for (const name of extraMacos) nestedSet.add(`Contents/MacOS/${name}`);

  if (!nestedSet.has('Contents/Helpers/node')) {
    addBlocker('nested-component-unsigned', 'local', '缺少嵌套运行时 Contents/Helpers/node');
  } else {
    let nestedAllOk = true;
    const nodeFp = fingerprints['Contents/Helpers/node'];
    if (lock && (!nodeFp || nodeFp.sha256 !== lock.node.sha256)) {
      addBlocker('nested-component-signature-invalid', 'local', '嵌套 Node SHA-256 与版本锁不匹配');
      nestedAllOk = false;
    }

    for (const rawRel of nestedSet) {
      const rel = String(rawRel);
      const target = join(app, rel);
      const verify = execTool(TOOLS.codesign, ['--verify', '--strict', target]);
      const detail = execTool(TOOLS.codesign, ['-dv', target]);
      const dvText = `${detail.stderr}\n${detail.stdout}`;
      const isAdhoc = /Signature=adhoc/i.test(dvText) || /TeamIdentifier=not set/i.test(dvText);
      if (verify.status !== 0 || detail.status !== 0 || isAdhoc) {
        addBlocker('nested-component-unsigned', 'local', `嵌套子组件未签名或签名无效: ${rel}`);
        nestedAllOk = false;
        continue;
      }
      if (rel === 'Contents/Helpers/node' && lock?.node?.signature?.teamIdentifier) {
        if (!dvText.includes(`TeamIdentifier=${lock.node.signature.teamIdentifier}`)) {
          addBlocker('nested-component-signature-invalid', 'local', '嵌套 Node 签名团队标识与版本锁不一致');
          nestedAllOk = false;
        }
      }
    }
    if (nestedAllOk) {
      checks.nestedComponents = { passed: true, detail: `已核验 ${nestedSet.size} 个嵌套子组件签名与散列` };
    }
  }

  // 10. 发行身份、主包只读签名与 Gatekeeper 核验（严禁签发或修改）
  if (lock?.distribution?.kind === 'local-test-package' || lock?.distribution?.signed !== true || (plistInfo?.CFBundleIdentifier ?? '').startsWith('local.')) {
    addBlocker('local-test-package-only', 'signing', '当前包为本地测试包（local.* / local-test-package），非正式发行包');
  }

  const appVerify = execTool(TOOLS.codesign, ['--verify', '--deep', '--strict', app]);
  const appDv = execTool(TOOLS.codesign, ['-dv', '--verbose=2', app]);
  const appDvText = `${appDv.stderr}\n${appDv.stdout}`;
  const isAppAdhoc = /Signature=adhoc/i.test(appDvText) || /TeamIdentifier=not set/i.test(appDvText) || !/Authority=Developer ID Application:/i.test(appDvText);
  const hasHardenedRuntime = HARDENED_RUNTIME_PATTERN.test(appDvText);

  if (appVerify.status !== 0) {
    addBlocker('app-signature-verify-failed', 'signing', `codesign --verify --deep --strict 未通过: ${appVerify.stderr || appVerify.stdout}`);
  }
  if (isAppAdhoc) {
    addBlocker('app-unsigned-or-adhoc', 'signing', '主程序未具备正式 Developer ID Application 签名（仅 ad-hoc 或未签）');
  } else if (!hasHardenedRuntime) {
    addBlocker('missing-hardened-runtime', 'signing', '主程序未启用 Hardened Runtime');
  }
  if (appVerify.status === 0 && !isAppAdhoc && hasHardenedRuntime && !blockerMap.has('local-test-package-only')) {
    checks.appSignature = { passed: true, detail: 'Developer ID Application 签名、Hardened Runtime 与整包 deep verify 均通过' };
  } else {
    checks.appSignature = { passed: false, detail: sanitizeOutput(appVerify.stderr || appDvText, app, sensitiveRoots).split('\n')[0] || '未正式签名' };
  }

  const spctl = execTool(TOOLS.spctl, ['--assess', '--type', 'execute', '--verbose=2', app]);
  if (spctl.status !== 0) {
    addBlocker('gatekeeper-rejected', 'signing', `spctl --assess 未通过: ${spctl.stderr || spctl.stdout}`);
    checks.gatekeeper = { passed: false, detail: sanitizeOutput(spctl.stderr || spctl.stdout, app, sensitiveRoots).split('\n')[0] || 'rejected' };
  } else {
    checks.gatekeeper = { passed: true, detail: 'spctl --assess --type execute 通过' };
  }

  // 11. 公证与装订核验（只有真实运行 xcrun stapler validate 退出码 0 才通过；未实测一律加 stapler-unvalidated）
  const notary = evidence?.notarization;
  if (!notary || typeof notary !== 'object') {
    addBlocker('notarization-missing', 'notarization', '缺少公证记录');
  } else {
    const notarySim = notary.simulated === true
      || SIMULATED_MODES.has(String(notary.mode ?? '').toLowerCase())
      || SIMULATED_TEXT_PATTERN.test(`${notary.submissionId ?? ''} ${notary.mode ?? ''}`);
    if (notarySim) {
      addBlocker('simulated-notarization-rejected', 'notarization', '拒绝以模拟数据顶替 Apple 公证记录');
    } else if (notary.notarized !== true || !String(notary.submissionId ?? '').trim() || !String(notary.notarizedAt ?? '').trim()) {
      addBlocker('notarization-missing', 'notarization', '应用尚未完成 Apple 公证');
    } else if (notary.stapled !== true) {
      addBlocker('notarization-not-stapled', 'notarization', '公证票据尚未装订到应用包');
    } else if (notary.staplerValidated !== true) {
      addBlocker('stapler-unvalidated', 'notarization', '尚未通过授权正式产物的 xcrun stapler validate 核验');
    } else if (allowStaplerCheck) {
      const stapler = execTool('/usr/bin/xcrun', ['stapler', 'validate', app]);
      if (stapler.status !== 0) {
        addBlocker('stapler-unvalidated', 'notarization', `xcrun stapler validate 未通过: ${stapler.stderr || stapler.stdout}`);
      } else {
        checks.notarization = { passed: true, detail: `已公证并装订 (${notary.submissionId})` };
      }
    } else {
      addBlocker('stapler-unvalidated', 'notarization', '未执行 xcrun stapler validate 实测，拒绝凭证据自报放行公证装订');
    }
  }

  // 12. 前置计划任务完成度核验（不再接受证据自报解除阻断；默认无法核实即阻断 Task 4、Task 17）
  let prereqResult;
  try {
    prereqResult = typeof verifyPrerequisites === 'function'
      ? await verifyPrerequisites({ app, root, lock, evidence })
      : undefined;
  } catch {
    prereqResult = undefined;
  }
  const task4Verified = prereqResult?.verified === true && prereqResult?.task4Completed === true;
  const task17Verified = prereqResult?.verified === true && prereqResult?.task17Completed === true;
  if (!task4Verified) {
    addBlocker('task4-incomplete', 'prerequisites', '未经独立核验确认 Task 4（获准内置 Super-X 资产）已完成');
  }
  if (!task17Verified) {
    addBlocker('task17-incomplete', 'prerequisites', '未经独立核验确认 Task 17（Super-X 入口与审批接线）已完成');
  }

  const tasks = evidence?.tasks;
  if (!tasks || typeof tasks !== 'object') {
    addBlocker('task4-incomplete', 'prerequisites', '缺少前置任务状态，默认阻断 Task 4');
    addBlocker('task17-incomplete', 'prerequisites', '缺少前置任务状态，默认阻断 Task 17');
  } else {
    if (tasks.task4Completed !== true) {
      addBlocker('task4-incomplete', 'prerequisites', 'Task 4（获准内置 Super-X 资产）未完成');
    }
    if (tasks.task17Completed !== true) {
      addBlocker('task17-incomplete', 'prerequisites', 'Task 17（Super-X 入口与审批接线）未完成');
    }
    if (Array.isArray(tasks.incompleteTasks) && tasks.incompleteTasks.length > 0) {
      addBlocker('prerequisite-tasks-incomplete', 'prerequisites', `存在未完成前置任务: ${tasks.incompleteTasks.join(', ')}`);
    }
  }
  if (!hasCategoryBlocker('prerequisites')) {
    checks.prerequisites = { passed: true, detail: '前置计划任务（含 Task 4、Task 17）均已经独立核验完成' };
  }

  // 13. 独立实机验收矩阵核验（7 项全须为真实实机通过，且 artifactDigest 绑定本次核对清单 SHA-256）
  const realDevice = evidence?.realDevice;
  const deviceSummary = {};
  for (const key of REQUIRED_REAL_DEVICE_CHECKS) {
    const item = realDevice && typeof realDevice === 'object' ? realDevice[key] : undefined;
    if (!item || typeof item !== 'object') {
      addBlocker(`real-device-evidence-missing:${key}`, 'real-device', `缺少实机验收项: ${key}`);
      deviceSummary[key] = 'missing';
      continue;
    }
    const mode = String(item.mode ?? '').trim().toLowerCase();
    const rawMeta = `${item.mode ?? ''} ${item.evidenceRef ?? ''} ${item.note ?? ''} ${item.osVersion ?? ''} ${item.artifactDigest ?? ''}`;
    if (sensitiveRoots.some(homeRoot => homeRoot.length > 1 && rawMeta.includes(homeRoot)) || USER_PATH_PATTERN.test(rawMeta) || SECRET_PATTERN.test(rawMeta)) {
      addBlocker(`evidence-contains-sensitive-data:${key}`, 'real-device', `实机证据包含敏感路径或凭据: ${key}`);
      deviceSummary[key] = 'sensitive-rejected';
      continue;
    }
    if (item.simulated === true || SIMULATED_MODES.has(mode) || SIMULATED_TEXT_PATTERN.test(rawMeta)) {
      addBlocker(`simulated-evidence-rejected:${key}`, 'real-device', `禁止使用模拟数据顶替实机验收: ${key}`);
      deviceSummary[key] = 'simulated-rejected';
      continue;
    }
    if (item.status !== 'passed' || mode !== 'real-device') {
      addBlocker(`real-device-unverified:${key}`, 'real-device', `实机验收未完成: ${key} (status=${String(item.status ?? 'missing')})`);
      deviceSummary[key] = 'pending';
      continue;
    }
    if (item.arch !== 'arm64' || !String(item.osVersion ?? '').trim() || !String(item.verifiedAt ?? '').trim() || !String(item.evidenceRef ?? '').trim()) {
      addBlocker(`real-device-evidence-incomplete:${key}`, 'real-device', `实机证据缺少架构、系统版本、时间或脱敏引用: ${key}`);
      deviceSummary[key] = 'incomplete';
      continue;
    }
    const itemDigest = typeof item.artifactDigest === 'string' ? item.artifactDigest.trim() : '';
    if (!itemDigest) {
      addBlocker(`real-device-evidence-incomplete:${key}`, 'real-device', `实机证据缺少产物清单摘要 artifactDigest: ${key}`);
      deviceSummary[key] = 'incomplete';
      continue;
    }
    if (!verifiedManifestDigest || itemDigest !== verifiedManifestDigest) {
      addBlocker(`real-device-artifact-mismatch:${key}`, 'real-device', `实机证据 artifactDigest 与本次核对清单 SHA-256 不一致: ${key}`);
      deviceSummary[key] = 'artifact-mismatch';
      continue;
    }
    deviceSummary[key] = 'passed';
  }
  if (!hasCategoryBlocker('real-device')) {
    checks.realDevice = { passed: true, detail: `全部 ${REQUIRED_REAL_DEVICE_CHECKS.length} 项实机验收均已通过`, items: deviceSummary };
  } else {
    checks.realDevice = { passed: false, detail: '实机验收尚未全部完成', items: deviceSummary };
  }

  return finalizeVerdict(blockerMap, checks, fingerprints);
}

function parseArgs(argv) {
  let appPath = join(ROOT, 'build', 'workbench', APP);
  let evidencePath = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--app' && argv[i + 1]) {
      appPath = argv[++i];
    } else if (argv[i] === '--evidence' && argv[i + 1]) {
      evidencePath = argv[++i];
    }
  }
  return { appPath, evidencePath };
}

if (import.meta.main) {
  const { appPath, evidencePath } = parseArgs(process.argv.slice(2));
  const loadEvidence = evidencePath
    ? fs.readFile(evidencePath, 'utf8').then(raw => JSON.parse(raw))
    : Promise.resolve(createDefaultLocalEvidence({ manifestPath: join(dirname(appPath), MANIFEST) }));

  loadEvidence
    .then(evidence => verifyRelease(appPath, evidence))
    .then(verdict => {
      console.log(JSON.stringify(verdict, null, 2));
      if (!verdict.distributable) {
        process.exitCode = 2;
      }
    })
    .catch(error => {
      console.error(`workbench-release-check-failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    });
}
