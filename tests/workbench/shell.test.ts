import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { mount } from '../../desktop/ui/app.js';
import { packageLocal } from '../../scripts/workbench/package.mjs';
import { IPC_VERSION } from '../../src/workbench/ipc.js';
import { createTestTempSandbox } from '../helpers/temp-sandbox.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const lock = JSON.parse(await fs.readFile(join(root, 'desktop', 'runtime.lock.json'), 'utf8'));
const goBinary = execFileSync('/bin/sh', ['-c', 'command -v go'], { encoding: 'utf8' }).trim();
const NO_NODE_PATH = '/usr/bin:/bin';
const DETACHED_CASES = ['两次启动只有一个窗口管理者', '窗口关闭后服务存续且重开复用同一服务', '系统PATH中没有Node仍能握手', '残留地址不删除也不另起服务'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const temp = createTestTempSandbox();

afterAll(() => temp.cleanupRoot());

async function scratch(prefix: string) {
  return temp.makeDir(prefix);
}

async function sha256(path: string) {
  return createHash('sha256').update(await fs.readFile(path)).digest('hex');
}

// 与 App 包相同的相对布局：Node 取自版本锁并核对散列，服务入口现场编译，主程序只提供推导位置用的路径。
async function devLayout() {
  const contents = join(await scratch('bt-dev-'), 'Baton.app', 'Contents');
  const node = join(contents, lock.node.bundlePath);
  const service = join(contents, 'Resources', 'service');
  await fs.mkdir(join(contents, 'Helpers'), { recursive: true });
  await fs.mkdir(join(service, 'node_modules'), { recursive: true });
  expect(await sha256(lock.node.source)).toBe(lock.node.sha256);
  await fs.copyFile(lock.node.source, node, constants.COPYFILE_FICLONE);
  await fs.chmod(node, 0o755);
  const tsc = spawnSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '--pretty', 'false',
    '--target', 'ES2023', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--strict', '--skipLibCheck',
    '--rootDir', join(root, 'src', 'workbench'), '--outDir', service, join(root, 'src', 'workbench', 'service.ts')], { encoding: 'utf8' });
  expect(tsc.status, tsc.stdout + tsc.stderr).toBe(0);
  await fs.writeFile(join(service, 'package.json'), '{"type":"module"}\n');
  await fs.symlink(await fs.realpath(join(root, 'node_modules', 'zod')), join(service, 'node_modules', 'zod'));
  return join(contents, 'MacOS', 'Baton');
}

// 真实运行 desktop 下的 Go 测试；PATH 只留系统目录，确认不靠系统 Node。
function runGoTests(executable: string) {
  const minimum = `-mmacosx-version-min=${lock.minimumSystemVersion}`;
  const result = spawnSync(goBinary, ['-C', join(root, 'desktop'), 'test', '-count=1', '-v', './...'], {
    encoding: 'utf8',
    timeout: 280_000,
    env: {
      HOME: homedir(), PATH: NO_NODE_PATH, GOTOOLCHAIN: 'local', GOWORK: 'off', GOPROXY: 'off', GOFLAGS: '-mod=readonly',
      MACOSX_DEPLOYMENT_TARGET: lock.minimumSystemVersion, CGO_CFLAGS: minimum, CGO_LDFLAGS: minimum,
      BATON_TEST_EXECUTABLE: executable,
    },
  });
  console.log(`go test（BATON_TEST_EXECUTABLE=${executable}）exit=${result.status}\n${result.stdout}${result.stderr}`);
  return result;
}

function expectGoPass(result: SpawnSyncReturns<string>) {
  expect(result.status, result.stdout + result.stderr).toBe(0);
  for (const name of DETACHED_CASES) expect(result.stdout).toContain(`--- PASS: TestDetached/${name} (`);
  expect(result.stdout).toContain('--- PASS: TestWindowBoundary (');
  expect(result.stdout).not.toMatch(/--- (FAIL|SKIP):/);
  expect(result.stdout).toMatch(/^ok\s+\S+\s/m);
}

function plist(path: string) {
  return JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path], { encoding: 'utf8' }));
}

describe('separateApp', () => {
  it('真实 Go 测试：两次启动只有一个窗口管理者，窗口重开复用同一服务，系统 PATH 无 Node 仍能握手', async () => {
    expectGoPass(runGoTests(await devLayout()));
  }, 300_000);

  it('本地测试包与 Magpie 隔离：独立标识与布局、锁定依赖，包内 Node 在无系统 Node 时完成握手', async () => {
    const outDir = await scratch('pkg-');
    const pkg = await packageLocal({ outDir, trashDir: await temp.ensureTrashDir() });
    const contents = join(outDir, 'Baton.app', 'Contents');
    expect(pkg).toMatchObject({ app: join(outDir, 'Baton.app'), executable: join(contents, 'MacOS', 'Baton'), distributable: false });
    expect((await fs.readdir(contents)).sort()).toEqual(['Helpers', 'Info.plist', 'MacOS', 'Resources']);

    const info = plist(join(contents, 'Info.plist'));
    const project = JSON.parse(await fs.readFile(join(root, 'package.json'), 'utf8'));
    expect(info).toMatchObject({
      CFBundleIdentifier: lock.bundleId, CFBundleExecutable: 'Baton', CFBundleIconFile: 'AppIcon', CFBundlePackageType: 'APPL',
      CFBundleShortVersionString: project.version, LSMinimumSystemVersion: lock.minimumSystemVersion,
    });
    expect(lock.bundleId).not.toMatch(/magpie/i);
    expect(Object.keys(info).filter(key => /URLTypes|^SM|LSUIElement|LSBackgroundOnly/.test(key))).toEqual([]);
    expect(lock.protocol.ipcVersion).toBe(IPC_VERSION);

    const modules = execFileSync(goBinary, ['version', '-m', pkg.executable], { encoding: 'utf8' });
    const deps = [...modules.matchAll(/^\tdep\t(\S+)\t(\S+)\t(\S+)$/gm)].map(([, path, version, sum]) => ({ path, version, sum }));
    expect(deps).toEqual(lock.goModules.map(({ path, version, sum }: { path: string; version: string; sum: string }) => ({ path, version, sum })));
    expect(modules).toMatch(/^\tbuild\t-tags=production$/m);
    expect(execFileSync('/usr/bin/lipo', ['-archs', pkg.executable], { encoding: 'utf8' }).trim()).toBe(lock.architecture);
    const binary = await fs.readFile(pkg.executable);
    expect(binary.includes(homedir())).toBe(false);
    expect(binary.includes('magpie://')).toBe(false);

    const node = join(contents, lock.node.bundlePath);
    expect(await sha256(node)).toBe(lock.node.sha256);
    const signature = spawnSync('/usr/bin/codesign', ['--verify', '--strict', node], { encoding: 'utf8' });
    expect(signature.status, signature.stderr).toBe(0);

    const service = join(contents, 'Resources', 'service');
    expect((await fs.readdir(join(contents, 'Resources'))).sort()).toEqual(['AppIcon.icns', 'NOTICE.md', 'runtime.lock.json', 'service']);
    expect(await fs.readFile(join(contents, 'Resources', 'AppIcon.icns')))
      .toEqual(await fs.readFile(join(root, 'desktop', 'AppIcon.icns')));
    expect((await fs.readdir(service)).sort()).toEqual(['contracts.js', 'ipc.js', 'node_modules', 'package.json', 'service.js', 'storage.js', 'workspaces.js']);
    expect(await fs.readdir(join(service, 'node_modules'))).toEqual(['zod']);
    expect((await fs.lstat(join(service, 'node_modules', 'zod'))).isDirectory()).toBe(true);
    const zod = JSON.parse(await fs.readFile(join(service, 'node_modules', 'zod', 'package.json'), 'utf8'));
    expect(lock.npmPackages).toEqual([expect.objectContaining({ name: 'zod', version: zod.version })]);

    const notice = await fs.readFile(join(contents, 'Resources', 'NOTICE.md'), 'utf8');
    for (const name of ['github.com/wailsapp/wails/v3', 'github.com/adrg/xdg', 'Node.js', 'zod', 'nanoid', 'is-callable', 'htmx', 'BSD-3-Clause']) {
      expect(notice).toContain(name);
    }
    expect(notice).toContain('复用文件数：0');
    expect(await fs.readFile(join(contents, 'Resources', 'runtime.lock.json'), 'utf8'))
      .toBe(await fs.readFile(join(root, 'desktop', 'runtime.lock.json'), 'utf8'));

    expectGoPass(runGoTests(pkg.executable));
  }, 600_000);

  it('窗口脚本只经受限 Bridge 发送一次固定的健康请求，失败时不显示原始错误', async () => {
    const payloads: string[] = [];
    const connected = { textContent: '', dataset: {} as Record<string, string> };
    await mount(connected, async (payload: string) => {
      payloads.push(payload);
      const request = JSON.parse(atob(payload));
      return btoa(JSON.stringify({ version: 1, requestId: request.requestId, ok: true }));
    });
    expect(payloads).toHaveLength(1);
    const sent = JSON.parse(atob(payloads[0]));
    expect(Object.keys(sent).sort()).toEqual(['action', 'params', 'requestId', 'version']);
    expect(sent).toEqual({ version: 1, requestId: expect.stringMatching(UUID), action: 'health', params: {} });
    expect(connected.dataset.state).toBe('connected');

    const mismatched = { textContent: '', dataset: {} as Record<string, string> };
    await mount(mismatched, async () => btoa(JSON.stringify({ version: 1, requestId: '00000000-0000-4000-8000-000000000000', ok: true })));
    expect(mismatched.dataset.state).toBe('unavailable');

    const failed = { textContent: '', dataset: {} as Record<string, string> };
    await mount(failed, async () => { throw new Error('service-unavailable /Users/secret/workbench.key'); });
    expect(failed.dataset.state).toBe('unavailable');
    expect(failed.textContent).not.toContain('/Users/secret');
    expect(failed.textContent).not.toContain('service-unavailable');
  });
});
