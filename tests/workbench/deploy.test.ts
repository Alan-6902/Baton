// deploy/deploy.sh 离线回归测试。
//
// 运行方式：
//   - 默认（含 `pnpm test`）：仅运行语法、参数、红线与安全护栏/回退等轻量用例，不触发真实 App 编译：
//       pnpm exec vitest run tests/workbench/deploy.test.ts
//   - 完整 E2E（额外运行真实离线打包安装、未提交源码新鲜度、二次更新与构建中断清理）：
//       BATON_DEPLOY_E2E=1 pnpm exec vitest run tests/workbench/deploy.test.ts
//
// 隔离约定：
//   - 全部临时产物收在 TMPDIR 下同一个临时根目录，并在测试结束时统一清理，不写入也不残留到用户真实 ~/.Trash。
//   - 调用 deploy/deploy.sh 时注入带 .Trash 的沙箱 HOME（只读透传 GOMODCACHE），使脚本废纸篓动作全部落入沙箱。
import { execFileSync, spawn, spawnSync, type ChildProcess, type SpawnSyncReturns } from 'node:child_process';
import { constants, promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parsePackageArgs } from '../../scripts/workbench/package.mjs';
import { createDefaultLocalEvidence, verifyRelease } from '../../scripts/workbench/release-check.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEPLOY_SCRIPT = join(ROOT, 'deploy', 'deploy.sh');
const REAL_HOME = homedir();
const BASE_TMP = (process.env.TMPDIR?.trim() || '/tmp').replace(/\/+$/, '') || '/tmp';
const RUN_E2E = process.env.BATON_DEPLOY_E2E === '1';
const BUNDLE_ID = 'local.baton.workbench';
// 复用打包使用的独立 Node；运行 Vitest 的 Homebrew Node 移动后可能找不到 libnode。
const BUNDLE_NODE = '/usr/local/bin/node';
const REAL_GOMODCACHE = (() => {
  try {
    return execFileSync('go', ['env', 'GOMODCACHE'], {
      encoding: 'utf8',
      env: { ...process.env, GOTOOLCHAIN: 'local' },
    }).trim();
  } catch {
    return '';
  }
})();

const VALID_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>Baton</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.0.9</string>
  <key>CFBundleVersion</key>
  <string>0.0.9</string>
</dict>
</plist>
`;

let suiteRoot = '';
let suiteRootReal = '';
let sandboxHome = '';
let sandboxTrash = '';
let sandboxTrashReal = '';
let casesRoot = '';
let defaultSandboxTmp = '';
const chmodRestoreList: string[] = [];

async function makeCaseDir(prefix: string) {
  return fs.mkdtemp(join(casesRoot, prefix));
}

function buildSandboxEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: sandboxHome,
    TMPDIR: defaultSandboxTmp,
    ...extra,
  };
  if (REAL_GOMODCACHE) {
    env.GOMODCACHE = REAL_GOMODCACHE;
  }
  return env;
}

async function createFakeValidBatonBundle(targetDir: string, markerText = 'old-marker') {
  const appDir = join(targetDir, 'Baton.app');
  const macosDir = join(appDir, 'Contents', 'MacOS');
  const helpersDir = join(appDir, 'Contents', 'Helpers');
  await fs.mkdir(macosDir, { recursive: true });
  await fs.mkdir(helpersDir, { recursive: true });
  await fs.writeFile(join(appDir, 'Contents', 'Info.plist'), VALID_PLIST, 'utf8');
  await fs.writeFile(join(macosDir, 'Baton'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await fs.writeFile(join(helpersDir, 'node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await fs.writeFile(join(appDir, 'Contents', 'marker.txt'), markerText, 'utf8');
  return appDir;
}

// 真正启动沙箱中的独立二进制，验证进程身份、信号及退出顺序，不接触在用的 Baton。
async function startTestProcess(executable: string, entry: string, log: string, role: string, extraArgs: string[] = []) {
  await fs.mkdir(resolve(entry, '..'), { recursive: true });
  await fs.writeFile(entry, `
    const fs = require('node:fs');
    process.on('SIGTERM', () => {
      fs.appendFileSync(process.env.TEST_QUIT_LOG, process.env.TEST_ROLE + '\\n');
      if (process.env.TEST_ROLE !== 'busy') process.exit(0);
    });
    setTimeout(() => process.exit(1), 30000);
    console.log('ready');
  `);
  const child = spawn(executable, [entry, ...extraArgs], {
    env: buildSandboxEnv({ TEST_QUIT_LOG: log, TEST_ROLE: role }), stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((ready, reject) => {
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`测试进程提前退出：${code}`)));
    child.stdout.once('data', () => ready());
  });
  return child;
}

// 仅替代耗时的构建与新包校验，旧包身份、部署锁、进程退出、安装和清理走真实脚本。
async function deployPreparedBundle(targetDir: string) {
  const prepared = await createFakeValidBatonBundle(await makeCaseDir('prepared-'), 'new-version');
  return spawnSync('/bin/bash', ['-c', `
    source "$1"
    prepared="$2"
    build_isolated_bundle() { BUILT_APP="$prepared"; }
    verify_built_bundle() { NEW_APP_VERSION=test; log_info '测试新包校验完成'; }
    main --target-dir "$3"
  `, '--', DEPLOY_SCRIPT, prepared, targetDir], { env: buildSandboxEnv(), encoding: 'utf8', timeout: 20000 });
}

async function createLightweightRepoCopy(prefix: string) {
  const copyRoot = await makeCaseDir(prefix);
  await fs.copyFile(join(ROOT, 'package.json'), join(copyRoot, 'package.json'));
  await fs.cp(join(ROOT, 'desktop'), join(copyRoot, 'desktop'), { recursive: true });
  await fs.cp(join(ROOT, 'scripts'), join(copyRoot, 'scripts'), { recursive: true });
  await fs.cp(join(ROOT, 'deploy'), join(copyRoot, 'deploy'), { recursive: true });
  await fs.mkdir(join(copyRoot, 'src'), { recursive: true });
  await fs.cp(join(ROOT, 'src', 'workbench'), join(copyRoot, 'src', 'workbench'), { recursive: true });
  await fs.symlink(join(ROOT, 'node_modules'), join(copyRoot, 'node_modules'));
  return copyRoot;
}

function runDeploy(
  scriptPath: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {},
): SpawnSyncReturns<string> {
  return spawnSync(scriptPath, args, {
    cwd: options.cwd ?? casesRoot,
    env: options.env ?? buildSandboxEnv(),
    encoding: 'utf8',
    timeout: options.timeout ?? 240_000,
  });
}

function extractTrashDestinations(output: string): string[] {
  const paths: string[] = [];
  for (const line of output.split('\n')) {
    const match = line.match(/->\s*(\/\S+)/);
    if (match) paths.push(match[1]);
  }
  return paths;
}

async function expectAllInSandboxTrash(paths: string[]) {
  expect(paths.length).toBeGreaterThanOrEqual(1);
  for (const trashed of paths) {
    const stat = await fs.lstat(trashed).catch(() => undefined);
    expect(stat, `期望沙箱废纸篓条目存在: ${trashed}`).toBeTruthy();
    const realParent = await fs.realpath(resolve(trashed, '..'));
    expect(realParent).toBe(sandboxTrashReal);
  }
}

beforeAll(async () => {
  await fs.mkdir(BASE_TMP, { recursive: true });
  suiteRoot = await fs.mkdtemp(join(BASE_TMP, 'baton-deploy-suite-'));
  suiteRootReal = await fs.realpath(suiteRoot);
  sandboxHome = join(suiteRoot, 'home');
  sandboxTrash = join(sandboxHome, '.Trash');
  casesRoot = join(suiteRoot, 'cases');
  defaultSandboxTmp = join(suiteRoot, 'tmp');
  await fs.mkdir(sandboxTrash, { recursive: true, mode: 0o700 });
  await fs.mkdir(casesRoot, { recursive: true });
  await fs.mkdir(defaultSandboxTmp, { recursive: true });
  sandboxTrashReal = await fs.realpath(sandboxTrash);
});

afterAll(async () => {
  for (const dir of chmodRestoreList.splice(0)) {
    await fs.chmod(dir, 0o755).catch(() => undefined);
  }
  if (suiteRoot && suiteRootReal && basename(suiteRootReal).startsWith('baton-deploy-suite-')) {
    await fs.rm(suiteRoot, { recursive: true, force: true });
  }
});

describe('package.mjs CLI 参数最小兼容扩展', () => {
  it('无参数保持默认行为，支持 --out-dir 并拒绝非法与重复参数', () => {
    expect(parsePackageArgs([])).toEqual({});
    expect(parsePackageArgs(['--out-dir', 'tmp/custom-out'])).toEqual({
      outDir: resolve('tmp/custom-out'),
    });
    expect(parsePackageArgs(['--out-dir=/tmp/baton-out'])).toEqual({
      outDir: resolve('/tmp/baton-out'),
    });
    expect(() => parsePackageArgs(['--out-dir'])).toThrow(/invalid-cli-arg/);
    expect(() => parsePackageArgs(['--out-dir='])).toThrow(/invalid-cli-arg/);
    expect(() => parsePackageArgs(['--out-dir', '/tmp/a', '--out-dir', '/tmp/b'])).toThrow(/duplicate/);
    expect(() => parsePackageArgs(['--unknown'])).toThrow(/invalid-cli-arg/);
  });
});

describe('deploy/deploy.sh 语法、权限与红线校验', () => {
  it('具备可执行权限、通过系统 Bash 3.2 语法检查、无禁用命令并输出中文帮助', async () => {
    await expect(fs.access(DEPLOY_SCRIPT, constants.X_OK)).resolves.toBeUndefined();

    const syntax = spawnSync('/bin/bash', ['-n', DEPLOY_SCRIPT], { encoding: 'utf8' });
    expect(syntax.status, syntax.stderr).toBe(0);

    const help = runDeploy(DEPLOY_SCRIPT, ['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('--target-dir');
    expect(help.stdout).toContain('/Applications/Baton.app');

    const badArg = runDeploy(DEPLOY_SCRIPT, ['--invalid-flag']);
    expect(badArg.status).toBe(2);
    expect(badArg.stderr).toContain('不支持的参数');

    const scriptContent = await fs.readFile(DEPLOY_SCRIPT, 'utf8');
    // 剔除注释行与双引号提示文本后再校验可执行语句，防止误伤报错提示文案
    const executableCode = scriptContent
      .split('\n')
      .filter(line => !/^\s*#/.test(line))
      .map(line => line.replace(/"(?:\\.|[^"\\])*"/g, '""'))
      .join('\n');

    // 严禁在可执行逻辑中使用 rm、自动提权、强退应用、签名/公证/绕过安全策略、启动 App 或联网拉取
    expect(executableCode).not.toMatch(/(^|[;&|(\s])(?:\/bin\/)?rm(\s|$)/m);
    expect(executableCode).not.toMatch(/\bsudo\b/);
    expect(executableCode).not.toMatch(/\bosascript\b/);
    expect(executableCode).not.toMatch(/\bopen\s+-a\b/);
    expect(executableCode).not.toMatch(/\b(?:killall|pkill)\b/);
    expect(executableCode).not.toMatch(/\bxattr\b/);
    expect(executableCode).not.toMatch(/\bnotarytool\b|\bstapler\b/);
    expect(executableCode).not.toMatch(/\bcodesign\b[^\n]*\s-s\b/);
    expect(executableCode).not.toMatch(/\bgit\s+(?:pull|fetch)\b|\bpnpm\s+install\b/);
  });
});

describe('deploy/deploy.sh 安全护栏、并发锁、故障与回退保护（轻量默认）', () => {
  it('拒绝软链目标目录、软链父目录、不安全系统/仓库/废纸篓路径、软链旧包、普通文件占位与错身份旧包', async () => {
    const realDir = await makeCaseDir('guard-real-');
    const linkHost = await makeCaseDir('guard-link-');
    const symlinkTarget = join(linkHost, 'apps-link');
    await fs.symlink(realDir, symlinkTarget);

    // 1. 目标目录本身是软链
    const resSymDir = runDeploy(DEPLOY_SCRIPT, ['--target-dir', symlinkTarget]);
    expect(resSymDir.status).not.toBe(0);
    expect(resSymDir.stderr).toContain('符号链接');

    // 2. 目标目录父级包含自定义软链
    const subInsideReal = join(realDir, 'sub');
    await fs.mkdir(subInsideReal);
    const resSymParent = runDeploy(DEPLOY_SCRIPT, ['--target-dir', join(symlinkTarget, 'sub')]);
    expect(resSymParent.status).not.toBe(0);
    expect(resSymParent.stderr).toContain('符号链接');

    // 3. 不安全路径：根目录、系统目录、废纸篓、仓库根与受保护子目录、.app 内部
    const fakeOuterApp = join(realDir, 'Other.app');
    await fs.mkdir(join(fakeOuterApp, 'Contents'), { recursive: true });
    const unsafeTargets = [
      '/',
      '/System',
      '/usr',
      sandboxTrash,
      ROOT,
      join(ROOT, 'build'),
      join(ROOT, 'src'),
      join(fakeOuterApp, 'Contents'),
    ];
    for (const unsafe of unsafeTargets) {
      const res = runDeploy(DEPLOY_SCRIPT, ['--target-dir', unsafe]);
      expect(res.status, `期望拒绝不安全路径: ${unsafe}`).not.toBe(0);
      expect(res.stderr).toMatch(/拒绝.*安装|受保护/);
    }

    // 4. 目标 Baton.app 是软链（含断链）
    const symAppDir = await makeCaseDir('guard-symapp-');
    const danglingApp = join(symAppDir, 'Baton.app');
    await fs.symlink(join(casesRoot, 'nonexistent-baton-target'), danglingApp);
    const resDangling = runDeploy(DEPLOY_SCRIPT, ['--target-dir', symAppDir]);
    expect(resDangling.status).not.toBe(0);
    expect(resDangling.stderr).toContain('符号链接');
    expect((await fs.lstat(danglingApp)).isSymbolicLink()).toBe(true);

    // 5. 目标 Baton.app 是普通文件
    const fileAppDir = await makeCaseDir('guard-fileapp-');
    await fs.writeFile(join(fileAppDir, 'Baton.app'), 'keep-me', 'utf8');
    const resFile = runDeploy(DEPLOY_SCRIPT, ['--target-dir', fileAppDir]);
    expect(resFile.status).not.toBe(0);
    expect(resFile.stderr).toContain('不是 .app 目录');
    expect(await fs.readFile(join(fileAppDir, 'Baton.app'), 'utf8')).toBe('keep-me');

    // 6. 目标 Baton.app 是错身份应用包
    const wrongIdDir = await makeCaseDir('guard-wrongid-');
    const wrongApp = join(wrongIdDir, 'Baton.app');
    await fs.mkdir(join(wrongApp, 'Contents'), { recursive: true });
    await fs.writeFile(
      join(wrongApp, 'Contents', 'Info.plist'),
      VALID_PLIST.replace(BUNDLE_ID, 'com.example.other.app'),
      'utf8',
    );
    const resWrongId = runDeploy(DEPLOY_SCRIPT, ['--target-dir', wrongIdDir]);
    expect(resWrongId.status).not.toBe(0);
    expect(resWrongId.stderr).toContain('其他身份');
    expect(await fs.readFile(join(wrongApp, 'Contents', 'Info.plist'), 'utf8')).toContain('com.example.other.app');
  });

  it('目标目录无写权限时仅中文提示用户，不自动提权', async () => {
    const roDir = await makeCaseDir('guard-ro-');
    chmodRestoreList.push(roDir);
    await fs.chmod(roDir, 0o555);

    const res = runDeploy(DEPLOY_SCRIPT, ['--target-dir', roDir]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('写权限');
    expect(res.stderr).toContain('不会自动提权');
  });

  it.each([true, false])('新包就绪后自动退出目标 Baton 再更新，不误停仅参数带路径的进程（主程序在运行：%s）', async withMain => {
    const target = await makeCaseDir('running app-');
    const app = await createFakeValidBatonBundle(target);
    const main = join(app, 'Contents', 'MacOS', 'Baton');
    const node = join(app, 'Contents', 'Helpers', 'node');
    const entry = join(app, 'Contents', 'Resources', 'service', 'service.js');
    const log = join(target, 'quit.log');
    const children: ChildProcess[] = [];
    try {
      if (withMain) {
        await fs.copyFile(BUNDLE_NODE, main);
        children.push(await startTestProcess(main, join(target, 'main.cjs'), log, 'main'));
      }
      await fs.copyFile(BUNDLE_NODE, node);
      children.push(await startTestProcess(node, entry, log, 'service', [join(target, 'Application Support'), '--bootstrap-fd3']));
      const other = await startTestProcess(process.execPath, join(target, 'other.cjs'), log, 'other', [main, entry]);
      children.push(other);

      const result = await deployPreparedBundle(target);
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
      expect(result.stdout).toMatch(/测试新包校验完成[\s\S]+请求退出[\s\S]+更新完成/);
      expect(await fs.readFile(log, 'utf8')).toBe(withMain ? 'main\nservice\n' : 'service\n');
      expect(() => process.kill(other.pid!, 0)).not.toThrow();
      expect(await fs.readFile(join(app, 'Contents', 'marker.txt'), 'utf8')).toBe('new-version');
    } finally {
      for (const child of children) child.kill('SIGINT');
    }
  }, 25000);

  it('目标服务拒绝退出时只请求一次，超时中止且保留旧包', async () => {
    const target = await makeCaseDir('busy-');
    const app = await createFakeValidBatonBundle(target);
    const node = join(app, 'Contents', 'Helpers', 'node');
    const entry = join(app, 'Contents', 'Resources', 'service', 'service.js');
    const log = join(target, 'quit.log');
    await fs.copyFile(BUNDLE_NODE, node);
    const service = await startTestProcess(node, entry, log, 'busy', [target, '--bootstrap-fd3']);
    try {
      const result = await deployPreparedBundle(target);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('退出超时');
      expect(await fs.readFile(log, 'utf8')).toBe('busy\n');
      expect(() => process.kill(service.pid!, 0)).not.toThrow();
      expect(await fs.readFile(join(app, 'Contents', 'marker.txt'), 'utf8')).toBe('old-marker');
      expect((await fs.readdir(target)).filter(name => name.includes('.deploy-'))).toEqual([]);
    } finally {
      service.kill('SIGINT');
    }
  }, 25000);

  it('包内 Node 正执行其他脚本时不向它发信号，即便参数包含服务入口', async () => {
    const target = await makeCaseDir('other-script-');
    const app = await createFakeValidBatonBundle(target);
    const node = join(app, 'Contents', 'Helpers', 'node');
    const log = join(target, 'quit.log');
    await fs.copyFile(BUNDLE_NODE, node);
    const other = await startTestProcess(node, join(target, 'other.cjs'), log, 'other', [
      join(app, 'Contents', 'Resources', 'service', 'service.js'), '--bootstrap-fd3',
    ]);
    try {
      const result = await deployPreparedBundle(target);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('无法确认身份或归属');
      await expect(fs.lstat(log)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(() => process.kill(other.pid!, 0)).not.toThrow();
      expect(await fs.readFile(join(app, 'Contents', 'marker.txt'), 'utf8')).toBe('old-marker');
    } finally {
      other.kill('SIGINT');
    }
  }, 15000);

  it('包外解释器执行目标脚本时拒绝误停且不替换旧包', async () => {
    const runningTarget = await makeCaseDir('guard-running-');
    const appDir = await createFakeValidBatonBundle(runningTarget, 'running-old-version');
    const fakeExec = join(appDir, 'Contents', 'MacOS', 'Baton');
    // 不用 exec，保持命令行包含 Baton.app/Contents/MacOS/Baton（真实二进制同样如此）
    await fs.writeFile(fakeExec, '#!/bin/sh\n/bin/sleep 30\n', { mode: 0o755 });

    const mainProc = spawn(fakeExec, [], { stdio: 'ignore' });
    try {
      expect(mainProc.pid).toBeTruthy();
      await new Promise(resolveDelay => setTimeout(resolveDelay, 150));

      const resMain = runDeploy(DEPLOY_SCRIPT, ['--target-dir', runningTarget]);
      expect(resMain.status, `${resMain.stdout}\n${resMain.stderr}`).not.toBe(0);
      expect(resMain.stderr).toContain('正在运行');
      expect(resMain.stderr).toContain('不会强制结束进程');

      // 确认脚本没有强杀运行中的主程序进程，且旧包原封不动
      expect(() => process.kill(mainProc.pid!, 0)).not.toThrow();
      expect(await fs.readFile(join(appDir, 'Contents', 'marker.txt'), 'utf8')).toBe('running-old-version');
    } finally {
      if (mainProc.pid) {
        try {
          process.kill(mainProc.pid, 'SIGTERM');
        } catch {
          // 进程已结束
        }
      }
    }

    // 再验证窗口已关闭但包内后台 Node 服务仍在运行时的拦截与不强退
    const serviceDir = join(appDir, 'Contents', 'Resources', 'service');
    await fs.mkdir(serviceDir, { recursive: true });
    const fakeServiceScript = join(serviceDir, 'service.js');
    await fs.writeFile(fakeServiceScript, 'setTimeout(() => {}, 30000);\n', 'utf8');
    const serviceProc = spawn(BUNDLE_NODE, [fakeServiceScript], { stdio: 'ignore' });
    try {
      expect(serviceProc.pid).toBeTruthy();
      await new Promise(resolveDelay => setTimeout(resolveDelay, 150));

      const resService = runDeploy(DEPLOY_SCRIPT, ['--target-dir', runningTarget]);
      expect(resService.status, `${resService.stdout}\n${resService.stderr}`).not.toBe(0);
      expect(resService.stderr).toContain('正在运行');
      expect(resService.stderr).toContain('不会强制结束进程');
      expect(() => process.kill(serviceProc.pid!, 0)).not.toThrow();
      expect(await fs.readFile(join(appDir, 'Contents', 'marker.txt'), 'utf8')).toBe('running-old-version');
    } finally {
      if (serviceProc.pid) {
        try {
          process.kill(serviceProc.pid, 'SIGTERM');
        } catch {
          // 进程已结束
        }
      }
    }
  });

  it('并发访问同一目标目录时由独占锁拦截，防止并发互踩', async () => {
    const lockTarget = await makeCaseDir('guard-lock-');
    const locker = spawn('/usr/bin/perl', [
      '-MFcntl=:flock',
      '-e',
      'open(my $fh, "<", $ARGV[0]) or die $!; flock($fh, LOCK_EX) or die $!; $|=1; print "LOCKED\n"; sleep 30;',
      lockTarget,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    try {
      await new Promise<void>((resolveReady, rejectReady) => {
        const timer = setTimeout(() => rejectReady(new Error('等待测试锁超时')), 5000);
        locker.stdout.on('data', chunk => {
          if (String(chunk).includes('LOCKED')) {
            clearTimeout(timer);
            resolveReady();
          }
        });
        locker.once('exit', code => {
          clearTimeout(timer);
          rejectReady(new Error(`测试持锁进程提前退出: ${code}`));
        });
      });

      const res = runDeploy(DEPLOY_SCRIPT, ['--target-dir', lockTarget]);
      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('并发互踩');
    } finally {
      if (locker.pid) {
        try {
          process.kill(locker.pid, 'SIGTERM');
        } catch {
          // ignore
        }
      }
    }
  });

  it('构建失败时保留原有旧版，且把本次中间产物移入沙箱废纸篓并报告去向', async () => {
    const copyRoot = await createLightweightRepoCopy('fail-repo-');
    const targetDir = await makeCaseDir('fail-target-');
    const isolatedTmp = await makeCaseDir('fail-tmp-');
    await createFakeValidBatonBundle(targetDir, 'keep-old-on-build-fail');

    // 破坏副本 NOTICE.md 触发打包器在编译前快速 fail-closed
    await fs.writeFile(join(copyRoot, 'desktop', 'NOTICE.md'), 'broken-notice\n', 'utf8');

    const res = runDeploy(join(copyRoot, 'deploy', 'deploy.sh'), ['--target-dir', targetDir], {
      cwd: casesRoot,
      env: buildSandboxEnv({ TMPDIR: isolatedTmp }),
    });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('打包失败');
    expect(res.stdout).toContain('废纸篓清理去向');

    await expectAllInSandboxTrash(extractTrashDestinations(res.stdout));
    // 旧版完整保留，隔离 TMPDIR 无残留
    expect(await fs.readFile(join(targetDir, 'Baton.app', 'Contents', 'marker.txt'), 'utf8')).toBe('keep-old-on-build-fail');
    expect(await fs.readdir(isolatedTmp)).toEqual([]);
  });

  it('原子替换第二步失败与落盘复核失败均自动回退保留旧版', async () => {
    const rollbackDir = await makeCaseDir('rollback-');
    const targetApp = await createFakeValidBatonBundle(rollbackDir, 'precious-old-version');
    const backupApp = join(rollbackDir, '.Baton.app.backup-test');

    // 场景 1：新包暂存路径缺失导致第二步 mv 失败 → 旧版被自动回退
    const failMove = spawnSync(
      '/bin/bash',
      [
        '-c',
        'source "$1"; atomic_install_bundle "$2" "$3" "$4" 1 "$5"',
        '--',
        DEPLOY_SCRIPT,
        join(rollbackDir, '.missing-staged.app'),
        targetApp,
        backupApp,
        BUNDLE_ID,
      ],
      { encoding: 'utf8', env: buildSandboxEnv() },
    );
    expect(failMove.status).not.toBe(0);
    expect(failMove.stderr).toContain('自动回退旧版');
    expect(failMove.stderr).toContain('已成功回退并保留原有 Baton.app');
    expect(await fs.readFile(join(targetApp, 'Contents', 'marker.txt'), 'utf8')).toBe('precious-old-version');
    expect(await fs.lstat(backupApp).then(() => true, () => false)).toBe(false);

    // 场景 2：新包缺少可执行主程序导致落盘复核失败 → 异常新包移出，旧版自动回退
    const brokenStaged = join(rollbackDir, '.broken-staged.app');
    await fs.mkdir(join(brokenStaged, 'Contents'), { recursive: true });
    await fs.writeFile(join(brokenStaged, 'Contents', 'Info.plist'), VALID_PLIST, 'utf8');

    const failVerify = spawnSync(
      '/bin/bash',
      [
        '-c',
        'source "$1"; atomic_install_bundle "$2" "$3" "$4" 1 "$5"',
        '--',
        DEPLOY_SCRIPT,
        brokenStaged,
        targetApp,
        backupApp,
        BUNDLE_ID,
      ],
      { encoding: 'utf8', env: buildSandboxEnv() },
    );
    expect(failVerify.status).not.toBe(0);
    expect(failVerify.stderr).toContain('落盘复核未通过');
    expect(failVerify.stderr).toContain('已成功回退并保留原有 Baton.app');
    expect(await fs.readFile(join(targetApp, 'Contents', 'marker.txt'), 'utf8')).toBe('precious-old-version');
    expect(await fs.lstat(backupApp).then(() => true, () => false)).toBe(false);
    // 异常新包已移回暂存路径等待清理，未污染目标路径
    expect(await fs.lstat(brokenStaged).then(s => s.isDirectory(), () => false)).toBe(true);
  });
});

describe.runIf(RUN_E2E)('deploy/deploy.sh 重型离线 E2E（需设置 BATON_DEPLOY_E2E=1）', () => {
  it('从外部目录与软链启动均能离线打包安装到受控临时目录，保持已有 build/workbench 不变，并完成二次更新与沙箱废纸篓清理', async () => {
    const targetDir = await makeCaseDir('e2e-target-');
    const isolatedTmp = await makeCaseDir('e2e-tmp-');

    const existingAppPath = join(ROOT, 'build', 'workbench', 'Baton.app');
    const existingManifestPath = join(ROOT, 'build', 'workbench', 'Baton.app.manifest.json');
    const beforeAppStat = await fs.lstat(existingAppPath).catch(() => undefined);
    const beforeManifestStat = await fs.lstat(existingManifestPath).catch(() => undefined);

    // 注入干扰环境变量（模拟宿主机含凭据、Magpie 标记和冲突 NODE_OPTIONS/GOFLAGS/PERL5OPT），验证被隔离剥离
    const pollutedEnv = buildSandboxEnv({
      TMPDIR: isolatedTmp,
      NODE_OPTIONS: '--disallow-code-generation-from-strings --invalid-baton-test-option',
      GOFLAGS: '-invalid-baton-goflag',
      PERL5OPT: '-MNonExistentBatonTestModule',
      FAKE_API_TOKEN: 'sk-baton-test-secret-should-never-leak-999999',
      MAGPIE_URI: 'magpie://should-never-enter-bundle',
    });

    // 1. 首次从外部目录启动安装
    const first = runDeploy(DEPLOY_SCRIPT, ['--target-dir', targetDir], {
      cwd: casesRoot,
      env: pollutedEnv,
    });
    expect(first.status, `${first.stdout}\n${first.stderr}`).toBe(0);
    expect(first.stdout).toContain('前置检查通过：Node 26.5.0（/usr/local/bin/node）');
    expect(first.stdout).toContain('新包验证通过');
    expect(first.stdout).toContain('安装完成');
    expect(first.stdout).toContain('未自动启动应用');
    expect(first.stdout).toContain('废纸篓清理去向');

    const installedApp = join(targetDir, 'Baton.app');
    const firstStat = await fs.lstat(installedApp);
    expect(firstStat.isDirectory() && !firstStat.isSymbolicLink()).toBe(true);

    // 确认无残留暂存文件或清单在目标目录中，仅保留 Baton.app
    expect(await fs.readdir(targetDir)).toEqual(['Baton.app']);
    // 确认隔离 TMPDIR 中本次构建中间产物已全部清理
    expect(await fs.readdir(isolatedTmp)).toEqual([]);

    // 确认废纸篓产物全部落入沙箱 ~/.Trash，未写入用户真实废纸篓
    await expectAllInSandboxTrash(extractTrashDestinations(first.stdout));

    const binaryRaw = await fs.readFile(join(installedApp, 'Contents', 'MacOS', 'Baton'));
    expect(binaryRaw.includes('sk-baton-test-secret-should-never-leak-999999')).toBe(false);
    expect(binaryRaw.includes(REAL_HOME)).toBe(false);
    expect(binaryRaw.includes(sandboxHome)).toBe(false);
    expect(binaryRaw.includes('magpie://')).toBe(false);

    // 确认已有 build/workbench/Baton.app 与清单未被改动
    if (beforeAppStat) {
      const afterAppStat = await fs.lstat(existingAppPath);
      expect(afterAppStat.ino).toBe(beforeAppStat.ino);
      expect(afterAppStat.mtimeMs).toBe(beforeAppStat.mtimeMs);
    }
    if (beforeManifestStat) {
      const afterManifestStat = await fs.lstat(existingManifestPath);
      expect(afterManifestStat.ino).toBe(beforeManifestStat.ino);
      expect(afterManifestStat.mtimeMs).toBe(beforeManifestStat.mtimeMs);
    }

    // 2. 通过符号链接从外部目录二次运行，验证更新同身份旧包与旧版入沙箱废纸篓
    const linkDir = await makeCaseDir('e2e-link-');
    const symlinkScript = join(linkDir, 'run-baton-deploy.sh');
    await fs.symlink(DEPLOY_SCRIPT, symlinkScript);

    // 模拟窗口已关闭、包内服务独立存活。只等启动管道就绪，不打印或持久化管道内容。
    const serviceHome = join(suiteRoot, 'svc');
    const socketPath = join(serviceHome, 'workbench.sock');
    const service = spawn(join(installedApp, 'Contents', 'Helpers', 'node'), [
      join(installedApp, 'Contents', 'Resources', 'service', 'service.js'), serviceHome, '--bootstrap-fd3',
    ], { env: buildSandboxEnv(), stdio: ['ignore', 'ignore', 'inherit', 'pipe'] });
    let second: SpawnSyncReturns<string>;
    try {
      await new Promise<void>((ready, reject) => {
        service.once('error', reject);
        service.once('exit', code => reject(new Error(`包内服务提前退出：${code}`)));
        service.stdio[3]!.once('data', () => ready());
      });
      expect((await fs.lstat(socketPath)).isSocket()).toBe(true);
      second = runDeploy(symlinkScript, [`--target-dir=${targetDir}`], {
        cwd: linkDir,
        env: pollutedEnv,
      });
      expect(second.status, `${second.stdout}\n${second.stderr}`).toBe(0);
      expect(second.stdout).toContain(`请求退出 Baton 后台服务（PID ${service.pid}）`);
      await expect(fs.lstat(socketPath)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      if (service.exitCode === null && service.signalCode === null) service.kill('SIGINT');
    }
    expect(second.stdout).toContain('更新完成');
    expect(second.stdout).toContain('旧版 Baton.app');
    expect(second.stdout).toContain('废纸篓清理去向');

    const secondStat = await fs.lstat(installedApp);
    expect(secondStat.isDirectory() && !secondStat.isSymbolicLink()).toBe(true);
    expect(secondStat.ino).not.toBe(firstStat.ino);
    expect(await fs.readdir(targetDir)).toEqual(['Baton.app']);
    expect(await fs.readdir(isolatedTmp)).toEqual([]);

    const secondTrashPaths = extractTrashDestinations(second.stdout);
    expect(secondTrashPaths.length).toBeGreaterThanOrEqual(2);
    await expectAllInSandboxTrash(secondTrashPaths);
    const trashedOldApp = secondTrashPaths.find(p => basename(p).startsWith('Baton.app.old.'));
    expect(trashedOldApp).toBeTruthy();
    const trashedOldPlist = join(trashedOldApp!, 'Contents', 'Info.plist');
    expect(await fs.lstat(trashedOldPlist).then(s => s.isFile(), () => false)).toBe(true);

    // 独立离线复核已安装包的本地可运行属性（除不拷贝 manifest 到目标目录产生的 manifest-missing 外无其他 local blocker）
    const verifyInstalled = await verifyRelease(installedApp, createDefaultLocalEvidence());
    const unexpectedLocalBlockers = verifyInstalled.blockers.filter(
      item => item.category === 'local' && item.code !== 'manifest-missing',
    );
    expect(unexpectedLocalBlockers).toEqual([]);
  }, 300_000);

  it('每次使用当前本地最新未提交源码构建，不拿已有 build/workbench 旧包充新', async () => {
    const copyRoot = await createLightweightRepoCopy('e2e-fresh-repo-');
    const copyTarget = await makeCaseDir('e2e-fresh-target-');
    const isolatedTmp = await makeCaseDir('e2e-fresh-tmp-');

    // 在副本的 build/workbench/Baton.app 放一个陈旧占位包，验证不会被复用也不会被删除
    const staleBuildDir = join(copyRoot, 'build', 'workbench');
    await fs.mkdir(staleBuildDir, { recursive: true });
    await createFakeValidBatonBundle(staleBuildDir, 'stale-build-bundle');
    const staleMarkerPath = join(staleBuildDir, 'Baton.app', 'Contents', 'marker.txt');

    // 修改未提交源码（无害注释，不改变服务文件锁和依赖锁）
    const marker = `BATON_UNCOMMITTED_FRESHNESS_${Date.now()}`;
    const serviceTs = join(copyRoot, 'src', 'workbench', 'service.ts');
    const originalService = await fs.readFile(serviceTs, 'utf8');
    await fs.writeFile(serviceTs, `// ${marker}\n${originalService}`, 'utf8');

    const res = runDeploy(join(copyRoot, 'deploy', 'deploy.sh'), ['--target-dir', copyTarget], {
      cwd: casesRoot,
      env: buildSandboxEnv({ TMPDIR: isolatedTmp }),
    });
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    await expectAllInSandboxTrash(extractTrashDestinations(res.stdout));

    const compiledService = await fs.readFile(
      join(copyTarget, 'Baton.app', 'Contents', 'Resources', 'service', 'service.js'),
      'utf8',
    );
    expect(compiledService).toContain(marker);
    // 已有 build/workbench/Baton.app 保持原样未被删改
    expect(await fs.readFile(staleMarkerPath, 'utf8')).toBe('stale-build-bundle');
    expect(await fs.readdir(isolatedTmp)).toEqual([]);
  }, 240_000);

  it('构建途中收到 SIGTERM 中断时立即停止、保留旧版并把本次中间产物移入沙箱废纸篓', async () => {
    const targetDir = await makeCaseDir('e2e-sigterm-target-');
    const isolatedTmp = await makeCaseDir('e2e-sigterm-tmp-');
    await createFakeValidBatonBundle(targetDir, 'keep-old-on-sigterm');

    const child = spawn(DEPLOY_SCRIPT, ['--target-dir', targetDir], {
      cwd: casesRoot,
      env: buildSandboxEnv({ TMPDIR: isolatedTmp }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let sentTerm = false;

    const exitResult = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit, rejectExit) => {
      const timeout = setTimeout(() => {
        try {
          if (child.pid) process.kill(child.pid, 'SIGKILL');
        } catch {
          // ignore
        }
        rejectExit(new Error(`中断测试超时\nstdout=${stdout}\nstderr=${stderr}`));
      }, 30_000);

      child.stdout.on('data', chunk => {
        stdout += String(chunk);
        if (!sentTerm && stdout.includes('重新打包 Baton.app')) {
          sentTerm = true;
          setTimeout(() => {
            if (child.pid) process.kill(child.pid, 'SIGTERM');
          }, 200);
        }
      });
      child.stderr.on('data', chunk => {
        stderr += String(chunk);
      });
      child.once('exit', (code, signal) => {
        clearTimeout(timeout);
        resolveExit({ code, signal });
      });
    });

    expect(sentTerm).toBe(true);
    expect(exitResult.code === 143 || exitResult.signal === 'SIGTERM').toBe(true);
    expect(stderr).toContain('收到中断信号 TERM');
    expect(stdout).toContain('废纸篓清理去向');
    await expectAllInSandboxTrash(extractTrashDestinations(stdout));
    expect(await fs.readFile(join(targetDir, 'Baton.app', 'Contents', 'marker.txt'), 'utf8')).toBe('keep-old-on-sigterm');
    expect(await fs.readdir(targetDir)).toEqual(['Baton.app']);
    expect(await fs.readdir(isolatedTmp)).toEqual([]);
  }, 60_000);
});
