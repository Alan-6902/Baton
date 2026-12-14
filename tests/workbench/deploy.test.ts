import { spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { constants, promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parsePackageArgs } from '../../scripts/workbench/package.mjs';
import { createDefaultLocalEvidence, verifyRelease } from '../../scripts/workbench/release-check.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEPLOY_SCRIPT = join(ROOT, 'deploy', 'deploy.sh');
const WORKSPACE_TMP_BASE = join(ROOT, '.tmp');
const BUNDLE_ID = 'local.baton.workbench';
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

const trashList: string[] = [];
const chmodRestoreList: string[] = [];
let trashSeq = 0;

async function movePathToTrash(targetPath: string) {
  const exists = await fs.lstat(targetPath).then(() => true, () => false);
  if (!exists) return;
  trashSeq += 1;
  const dest = join(homedir(), '.Trash', `baton-deploy-test-${Date.now()}-${process.pid}-${trashSeq}-${basename(targetPath)}`);
  try {
    await fs.rename(targetPath, dest);
  } catch (error: any) {
    if (error?.code === 'EXDEV') {
      spawnSync('/usr/bin/trash', [targetPath], { encoding: 'utf8' });
    }
  }
}

async function makeWorkspaceTempDir(prefix: string) {
  await fs.mkdir(WORKSPACE_TMP_BASE, { recursive: true });
  const dir = await fs.mkdtemp(join(WORKSPACE_TMP_BASE, prefix));
  trashList.push(dir);
  return dir;
}

async function makeSystemTempDir(prefix: string) {
  const dir = await fs.mkdtemp(join('/tmp', prefix));
  trashList.push(dir);
  return dir;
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

async function createLightweightRepoCopy(prefix: string) {
  const copyRoot = await makeSystemTempDir(prefix);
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
    cwd: options.cwd ?? '/tmp',
    env: options.env ?? process.env,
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

afterAll(async () => {
  for (const dir of chmodRestoreList.splice(0)) {
    await fs.chmod(dir, 0o755).catch(() => undefined);
  }
  for (const target of trashList.splice(0).reverse()) {
    await movePathToTrash(target);
  }
  const leftover = await fs.readdir(WORKSPACE_TMP_BASE).catch(() => null);
  if (leftover && leftover.length === 0) {
    await movePathToTrash(WORKSPACE_TMP_BASE);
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

describe('deploy/deploy.sh 真实离线隔离打包、二次更新与清理', () => {
  it('从外部目录与软链启动均能离线打包安装到工作区内受控目录，保持已有 build/workbench 不变，并完成二次更新与废纸篓清理', async () => {
    const targetDir = await makeWorkspaceTempDir('deploy-target-');
    const isolatedTmp = await makeSystemTempDir('baton-deploy-tmp-');

    const existingAppPath = join(ROOT, 'build', 'workbench', 'Baton.app');
    const existingManifestPath = join(ROOT, 'build', 'workbench', 'Baton.app.manifest.json');
    const beforeAppStat = await fs.lstat(existingAppPath).catch(() => undefined);
    const beforeManifestStat = await fs.lstat(existingManifestPath).catch(() => undefined);

    // 注入干扰环境变量（模拟宿主机含凭据、Magpie 标记和冲突 NODE_OPTIONS/GOFLAGS/PERL5OPT），验证被隔离剥离
    const pollutedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      TMPDIR: isolatedTmp,
      NODE_OPTIONS: '--disallow-code-generation-from-strings --invalid-baton-test-option',
      GOFLAGS: '-invalid-baton-goflag',
      PERL5OPT: '-MNonExistentBatonTestModule',
      FAKE_API_TOKEN: 'sk-baton-test-secret-should-never-leak-999999',
      MAGPIE_URI: 'magpie://should-never-enter-bundle',
    };

    // 1. 首次从任意外部目录 /tmp 启动安装
    const first = runDeploy(DEPLOY_SCRIPT, ['--target-dir', targetDir], {
      cwd: '/tmp',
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

    // 确认报告的废纸篓路径真实存在
    const firstTrashPaths = extractTrashDestinations(first.stdout);
    expect(firstTrashPaths.length).toBeGreaterThanOrEqual(1);
    for (const trashed of firstTrashPaths) {
      expect(await fs.lstat(trashed).then(() => true, () => false)).toBe(true);
    }

    // 使用 release-check.mjs 独立离线复核已安装的 Baton.app（无需清单时核验结构、版本、许可、Go 元数据、嵌套 Node 与零泄漏）
    const binaryRaw = await fs.readFile(join(installedApp, 'Contents', 'MacOS', 'Baton'));
    expect(binaryRaw.includes('sk-baton-test-secret-should-never-leak-999999')).toBe(false);
    expect(binaryRaw.includes(homedir())).toBe(false);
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

    // 2. 通过符号链接从外部目录二次运行，验证更新同身份旧包与旧版入废纸篓
    const linkDir = await makeSystemTempDir('baton-deploy-link-');
    const symlinkScript = join(linkDir, 'run-baton-deploy.sh');
    await fs.symlink(DEPLOY_SCRIPT, symlinkScript);

    const second = runDeploy(symlinkScript, [`--target-dir=${targetDir}`], {
      cwd: linkDir,
      env: pollutedEnv,
    });
    expect(second.status, `${second.stdout}\n${second.stderr}`).toBe(0);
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
    const trashedOldApp = secondTrashPaths.find(p => basename(p).startsWith('Baton.app.old.'));
    expect(trashedOldApp).toBeTruthy();
    const trashedOldPlist = join(trashedOldApp!, 'Contents', 'Info.plist');
    expect(await fs.lstat(trashedOldPlist).then(s => s.isFile(), () => false)).toBe(true);

    // 用独立构建清单检查已安装包的本地可运行属性（除因不拷贝 manifest 到 Applications 产生的 manifest-missing 外无其他 local blocker）
    const verifyInstalled = await verifyRelease(installedApp, createDefaultLocalEvidence());
    const unexpectedLocalBlockers = verifyInstalled.blockers.filter(
      item => item.category === 'local' && item.code !== 'manifest-missing',
    );
    expect(unexpectedLocalBlockers).toEqual([]);
  }, 300_000);

  it('每次使用当前本地最新未提交源码构建，不拿已有 build/workbench 旧包充新', async () => {
    const copyRoot = await createLightweightRepoCopy('baton-fresh-repo-');
    const copyTarget = await makeSystemTempDir('baton-fresh-target-');
    const isolatedTmp = await makeSystemTempDir('baton-fresh-tmp-');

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
      cwd: '/tmp',
      env: { ...process.env, TMPDIR: isolatedTmp },
    });
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);

    const compiledService = await fs.readFile(
      join(copyTarget, 'Baton.app', 'Contents', 'Resources', 'service', 'service.js'),
      'utf8',
    );
    expect(compiledService).toContain(marker);
    // 已有 build/workbench/Baton.app 保持原样未被删改
    expect(await fs.readFile(staleMarkerPath, 'utf8')).toBe('stale-build-bundle');
    expect(await fs.readdir(isolatedTmp)).toEqual([]);
  }, 240_000);
});

describe('deploy/deploy.sh 安全护栏、并发锁、故障与中断保护', () => {
  it('拒绝软链目标目录、软链父目录、不安全系统/仓库路径、软链旧包、普通文件占位与错身份旧包', async () => {
    const realDir = await makeSystemTempDir('baton-guard-real-');
    const linkHost = await makeSystemTempDir('baton-guard-link-');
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
      join(homedir(), '.Trash'),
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
    const symAppDir = await makeSystemTempDir('baton-guard-symapp-');
    const danglingApp = join(symAppDir, 'Baton.app');
    await fs.symlink('/tmp/nonexistent-baton-target', danglingApp);
    const resDangling = runDeploy(DEPLOY_SCRIPT, ['--target-dir', symAppDir]);
    expect(resDangling.status).not.toBe(0);
    expect(resDangling.stderr).toContain('符号链接');
    expect((await fs.lstat(danglingApp)).isSymbolicLink()).toBe(true);

    // 5. 目标 Baton.app 是普通文件
    const fileAppDir = await makeSystemTempDir('baton-guard-fileapp-');
    await fs.writeFile(join(fileAppDir, 'Baton.app'), 'keep-me', 'utf8');
    const resFile = runDeploy(DEPLOY_SCRIPT, ['--target-dir', fileAppDir]);
    expect(resFile.status).not.toBe(0);
    expect(resFile.stderr).toContain('不是 .app 目录');
    expect(await fs.readFile(join(fileAppDir, 'Baton.app'), 'utf8')).toBe('keep-me');

    // 6. 目标 Baton.app 是错身份应用包
    const wrongIdDir = await makeSystemTempDir('baton-guard-wrongid-');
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
    const roDir = await makeSystemTempDir('baton-guard-ro-');
    chmodRestoreList.push(roDir);
    await fs.chmod(roDir, 0o555);

    const res = runDeploy(DEPLOY_SCRIPT, ['--target-dir', roDir]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('写权限');
    expect(res.stderr).toContain('不会自动提权');
  });

  it('应用主程序或包内后台服务运行中仅提示手动退出，绝不强退也不替换旧包', async () => {
    const runningTarget = await makeSystemTempDir('baton-guard-running-');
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
    const serviceProc = spawn('/usr/local/bin/node', [fakeServiceScript], { stdio: 'ignore' });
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
    const lockTarget = await makeSystemTempDir('baton-guard-lock-');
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

  it('构建失败时保留原有旧版，且把本次中间产物移入废纸篓并报告去向', async () => {
    const copyRoot = await createLightweightRepoCopy('baton-fail-repo-');
    const targetDir = await makeSystemTempDir('baton-fail-target-');
    const isolatedTmp = await makeSystemTempDir('baton-fail-tmp-');
    await createFakeValidBatonBundle(targetDir, 'keep-old-on-build-fail');

    // 破坏副本 NOTICE.md 触发打包器 fail-closed
    await fs.writeFile(join(copyRoot, 'desktop', 'NOTICE.md'), 'broken-notice\n', 'utf8');

    const res = runDeploy(join(copyRoot, 'deploy', 'deploy.sh'), ['--target-dir', targetDir], {
      cwd: '/tmp',
      env: { ...process.env, TMPDIR: isolatedTmp },
    });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('打包失败');
    expect(res.stdout).toContain('废纸篓清理去向');

    // 旧版完整保留，隔离 TMPDIR 无残留
    expect(await fs.readFile(join(targetDir, 'Baton.app', 'Contents', 'marker.txt'), 'utf8')).toBe('keep-old-on-build-fail');
    expect(await fs.readdir(isolatedTmp)).toEqual([]);
  });

  it('构建途中收到 SIGTERM 中断时立即停止、保留旧版并把本次中间产物移入废纸篓', async () => {
    const targetDir = await makeSystemTempDir('baton-sigterm-target-');
    const isolatedTmp = await makeSystemTempDir('baton-sigterm-tmp-');
    await createFakeValidBatonBundle(targetDir, 'keep-old-on-sigterm');

    const child = spawn(DEPLOY_SCRIPT, ['--target-dir', targetDir], {
      cwd: '/tmp',
      env: { ...process.env, TMPDIR: isolatedTmp },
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
    expect(await fs.readFile(join(targetDir, 'Baton.app', 'Contents', 'marker.txt'), 'utf8')).toBe('keep-old-on-sigterm');
    expect(await fs.readdir(targetDir)).toEqual(['Baton.app']);
    expect(await fs.readdir(isolatedTmp)).toEqual([]);
  }, 60_000);

  it('原子替换第二步失败与落盘复核失败均自动回退保留旧版', async () => {
    const rollbackDir = await makeSystemTempDir('baton-rollback-');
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
      { encoding: 'utf8' },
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
      { encoding: 'utf8' },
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
