// 装配本地 arm64 测试包：只放入版本锁登记过的组件并逐项核对；不签名、不公证、不发布。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const APP = 'Baton.app';
export const EXECUTABLE = 'Baton';
export const APP_ICON = 'AppIcon.icns';
export const MANIFEST = 'Baton.app.manifest.json';
export const NOTICE_SECTION = /<!-- notice:([a-z-]+) sha256=([0-9a-f]{64}) -->\n~~~~text\n([\s\S]*?)~~~~\n/g;
export const SYSTEM_ENTRY_KEYS = /URLTypes|^SM|LSUIElement|LSBackgroundOnly/;
export const TOOLS = Object.freeze({
  codesign: '/usr/bin/codesign',
  lipo: '/usr/bin/lipo',
  plutil: '/usr/bin/plutil',
  spctl: '/usr/sbin/spctl',
  trash: '/usr/bin/trash',
});
const USER_PATH_PATTERN = /\/(?:Users|home)\/[A-Za-z0-9._-]+\//;

function fail(code) {
  throw new Error(code);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim().split('\n').slice(-5).join(' | ');
    fail(`${basename(command)}-failed: ${detail || result.error?.message || result.status}`);
  }
  return result.stdout;
}

async function sha256(path) {
  return createHash('sha256').update(await fs.readFile(path)).digest('hex');
}

function goEnv(lock) {
  const minimum = `-mmacosx-version-min=${lock.minimumSystemVersion}`;
  return {
    ...process.env, GOTOOLCHAIN: 'local', GOWORK: 'off', GOPROXY: 'off', GOFLAGS: '-mod=readonly', CGO_ENABLED: '1',
    GOOS: 'darwin', GOARCH: lock.architecture, MACOSX_DEPLOYMENT_TARGET: lock.minimumSystemVersion, CGO_CFLAGS: minimum, CGO_LDFLAGS: minimum,
  };
}

// 嵌入的 Node 只核对、不改动：散列、架构与原签名团队都要和版本锁一致，不重新签名。
export async function verifyNode(node, path) {
  if (await sha256(path) !== node.sha256) fail('node-sha256-mismatch');
  if (run(TOOLS.lipo, ['-archs', path]).trim() !== node.architecture) fail('node-arch-mismatch');
  run(TOOLS.codesign, ['--verify', '--strict', path]);
  const detail = spawnSync(TOOLS.codesign, ['-dv', path], { encoding: 'utf8' }).stderr ?? '';
  if (!detail.includes(`TeamIdentifier=${node.signature.teamIdentifier}`)) fail('node-signature-mismatch');
}

// 每节许可原文的散列都要与标注一致，且与版本锁登记的组件一一对应。
export function verifyNotices(text, lock) {
  const sections = new Map();
  for (const [, id, digest, body] of text.matchAll(NOTICE_SECTION)) {
    if (createHash('sha256').update(body, 'utf8').digest('hex') !== digest) fail(`notice-altered: ${id}`);
    sections.set(id, digest);
  }
  const expected = [lock.go.license, lock.node.license,
    ...lock.goModules.flatMap(module => [module.license, ...(module.bundledNotices ?? [])]),
    ...lock.npmPackages.map(pkg => pkg.license)];
  for (const { notice, sha256: digest } of expected) {
    if (sections.get(notice) !== digest) fail(`notice-missing: ${notice}`);
  }
  if (sections.size !== expected.length) fail('notice-unlisted');
}

async function stagePlist(root, lock, path) {
  await fs.copyFile(join(root, 'desktop', 'Info.plist'), path);
  run(TOOLS.plutil, ['-lint', '-s', path]);
  const info = JSON.parse(run(TOOLS.plutil, ['-convert', 'json', '-o', '-', path]));
  const project = JSON.parse(await fs.readFile(join(root, 'package.json'), 'utf8'));
  const plistRaw = await fs.readFile(path, 'utf8');
  if (plistRaw.includes(homedir()) || USER_PATH_PATTERN.test(plistRaw) || plistRaw.includes('magpie://')) fail('plist-embeds-sensitive-path');
  if (info.CFBundleIdentifier !== lock.bundleId || info.CFBundleExecutable !== EXECUTABLE
    || info.LSMinimumSystemVersion !== lock.minimumSystemVersion || info.CFBundleShortVersionString !== project.version
    || !info.CFBundleVersion) fail('plist-mismatch');
  if (Object.keys(info).some(key => SYSTEM_ENTRY_KEYS.test(key))) fail('plist-claims-system-entry');
  return project;
}

// 生产标签构建，离线且只读 go.sum；链接进来的模块必须与版本锁逐条相同，二进制不得带本机用户路径。
async function buildExecutable(root, lock, env, output) {
  if (run('go', ['env', 'GOVERSION'], { env }).trim() !== lock.go.version) fail('go-version-mismatch');
  run('go', ['-C', join(root, 'desktop'), 'build', '-tags', 'production', '-trimpath', '-buildvcs=false', '-o', output, '.'], { env });
  const info = run('go', ['version', '-m', output], { env });
  const linked = [...info.matchAll(/^\tdep\t(\S+)\t(\S+)\t(\S+)$/gm)].map(([, path, version, sum]) => `${path}@${version} ${sum}`);
  const locked = lock.goModules.map(({ path, version, sum }) => `${path}@${version} ${sum}`);
  if (linked.join('\n') !== locked.join('\n')) fail('go-modules-mismatch');
  if (!/^\tbuild\t-tags=production$/m.test(info)) fail('go-build-tags-mismatch');
  if (run(TOOLS.lipo, ['-archs', output]).trim() !== lock.architecture) fail('executable-arch-mismatch');
  if ((await fs.readFile(output)).includes(homedir())) fail('executable-embeds-home');
}

// 只编译服务入口及其依赖；产出文件、相对导入和外部包都必须在版本锁里，再按锁定版本放入 zod 等依赖。
async function stageService(root, lock, dir) {
  const source = join(root, 'src', 'workbench');
  run(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '--pretty', 'false', '--target', 'ES2023',
    '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--strict', '--esModuleInterop', '--skipLibCheck',
    '--rootDir', source, '--outDir', dir, join(root, lock.service.source)], { cwd: root });
  const files = (await fs.readdir(dir)).sort();
  if (files.join('\n') !== [...lock.service.files].sort().join('\n')) fail('service-files-mismatch');
  const packages = new Set(lock.npmPackages.map(({ name }) => name));
  for (const file of files) {
    const code = await fs.readFile(join(dir, file), 'utf8');
    for (const [, specifier] of code.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
      const relative = specifier.startsWith('./') && files.includes(specifier.slice(2));
      if (!specifier.startsWith('node:') && !relative && !packages.has(specifier)) fail(`service-import-unlocked: ${specifier}`);
    }
  }
  await fs.writeFile(join(dir, 'package.json'), `${JSON.stringify({ name: 'baton-workbench-service', private: true, type: 'module' }, null, 2)}\n`);
  for (const pkg of lock.npmPackages) {
    const from = await fs.realpath(join(root, 'node_modules', pkg.name));
    const manifest = JSON.parse(await fs.readFile(join(from, 'package.json'), 'utf8'));
    if (manifest.version !== pkg.version) fail(`npm-version-mismatch: ${pkg.name}`);
    if (await sha256(join(from, 'LICENSE')) !== pkg.license.sha256) fail(`npm-license-mismatch: ${pkg.name}`);
    await fs.cp(from, join(dir, 'node_modules', pkg.name), { recursive: true, dereference: true });
  }
}

// 输出位置已有旧包时，只在确认是 Baton 自己的产物后移入废纸篓，绝不覆盖其他内容。
async function replaceBundle(target, staged, lock, trashDir) {
  const existing = await fs.lstat(target).catch(() => undefined);
  if (existing) {
    const plist = spawnSync(TOOLS.plutil, ['-convert', 'json', '-o', '-', join(target, 'Contents', 'Info.plist')], { encoding: 'utf8' });
    const info = plist.status === 0 ? JSON.parse(plist.stdout) : {};
    if (!existing.isDirectory() || info.CFBundleIdentifier !== lock.bundleId) fail('output-occupied');
    const targetTrashDir = trashDir ?? join(homedir(), '.Trash');
    if (trashDir) await fs.mkdir(trashDir, { recursive: true });
    const trashed = join(targetTrashDir, `${APP}.${new Date().toISOString().replace(/[:.]/g, '')}`);
    await fs.rename(target, trashed).catch(error => {
      if (error.code !== 'EXDEV') throw error;
      run(TOOLS.trash, [target]);
    });
  }
  await fs.rename(staged, target);
}

async function writeFingerprintsManifest(outDir, app, lock, project) {
  const relativeFiles = [
    'Contents/Info.plist',
    `Contents/MacOS/${EXECUTABLE}`,
    `Contents/${lock.node.bundlePath}`,
    `Contents/Resources/${APP_ICON}`,
    'Contents/Resources/NOTICE.md',
    'Contents/Resources/runtime.lock.json',
    'Contents/Resources/service/package.json',
    ...[...lock.service.files].sort().map(file => `Contents/Resources/service/${file}`),
    ...lock.npmPackages.flatMap(pkg => [
      `Contents/Resources/service/node_modules/${pkg.name}/package.json`,
      `Contents/Resources/service/node_modules/${pkg.name}/LICENSE`,
    ]),
  ];
  /** @type {Record<string, { sha256: string, bytes: number }>} */
  const artifacts = {};
  for (const rel of relativeFiles) {
    const raw = await fs.readFile(join(app, rel));
    artifacts[rel] = {
      sha256: createHash('sha256').update(raw).digest('hex'),
      bytes: raw.length,
    };
  }
  const fingerprints = {
    schemaVersion: 1,
    kind: lock.distribution.kind,
    distributable: false,
    bundleId: lock.bundleId,
    version: project.version,
    architecture: lock.architecture,
    minimumSystemVersion: lock.minimumSystemVersion,
    buildInputs: {
      goVersion: lock.go.version,
      goBuildTags: ['production'],
      trimpath: true,
      buildvcs: false,
      goModules: lock.goModules.map(({ path, version, sum }) => ({ path, version, sum })),
      node: {
        version: lock.node.version,
        architecture: lock.node.architecture,
        sha256: lock.node.sha256,
        teamIdentifier: lock.node.signature.teamIdentifier,
        authority: lock.node.signature.authority,
        bundlePath: lock.node.bundlePath,
      },
      npmPackages: lock.npmPackages.map(({ name, version, license }) => ({
        name,
        version,
        licenseSpdx: license.spdx,
        licenseSha256: license.sha256,
      })),
      serviceFiles: [...lock.service.files].sort(),
    },
    artifacts,
    signatures: {
      nestedNode: {
        path: `Contents/${lock.node.bundlePath}`,
        verified: true,
        teamIdentifier: lock.node.signature.teamIdentifier,
        authority: lock.node.signature.authority,
      },
      appDeveloperIdSigned: false,
      hardenedRuntime: false,
      notarized: false,
      stapled: false,
    },
  };
  const serialized = `${JSON.stringify(fingerprints, null, 2)}\n`;
  if (serialized.includes(homedir()) || USER_PATH_PATTERN.test(serialized) || serialized.includes('magpie://')) {
    fail('manifest-embeds-sensitive-path');
  }
  const manifest = join(outDir, MANIFEST);
  const tmp = join(outDir, `.${MANIFEST}.${process.pid}.tmp`);
  await fs.writeFile(tmp, serialized, 'utf8');
  await fs.rename(tmp, manifest);
  return { manifest, fingerprints };
}

/**
 * 生成 `<outDir>/Baton.app` 与同级指纹清单 `Baton.app.manifest.json`：主程序、包内 Node、服务资源、声明与版本锁都按固定布局放置。
 * @param {{ root?: string, outDir?: string, trashDir?: string }} [options]
 * @returns {Promise<{ app: string, executable: string, node: string, entry: string, manifest: string, fingerprints: Record<string, any>, distributable: false }>}
 */
export async function packageLocal({ root = ROOT, outDir = join(root, 'build', 'workbench'), trashDir } = {}) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') fail('package-requires-darwin-arm64');
  const lock = JSON.parse(await fs.readFile(join(root, 'desktop', 'runtime.lock.json'), 'utf8'));
  const notice = await fs.readFile(join(root, 'desktop', 'NOTICE.md'), 'utf8');
  verifyNotices(notice, lock);
  await verifyNode(lock.node, lock.node.source);

  await fs.mkdir(outDir, { recursive: true });
  const staging = await fs.mkdtemp(join(outDir, '.staging-'));
  const contents = join(staging, APP, 'Contents');
  const executable = join(contents, 'MacOS', EXECUTABLE);
  const node = join(contents, lock.node.bundlePath);
  const service = dirname(join(contents, lock.service.bundlePath));
  for (const dir of [dirname(executable), dirname(node), service]) await fs.mkdir(dir, { recursive: true });

  const project = await stagePlist(root, lock, join(contents, 'Info.plist'));
  await buildExecutable(root, lock, goEnv(lock), executable);
  await fs.copyFile(lock.node.source, node, constants.COPYFILE_FICLONE);
  await fs.chmod(node, 0o755);
  await verifyNode(lock.node, node);
  await stageService(root, lock, service);
  const iconRaw = await fs.readFile(join(root, 'desktop', APP_ICON));
  if (iconRaw.length < 8 || iconRaw.subarray(0, 4).toString('ascii') !== 'icns') fail('app-icon-invalid');
  await fs.writeFile(join(contents, 'Resources', APP_ICON), iconRaw);
  await fs.writeFile(join(contents, 'Resources', 'NOTICE.md'), notice);
  await fs.copyFile(join(root, 'desktop', 'runtime.lock.json'), join(contents, 'Resources', 'runtime.lock.json'));

  const app = join(outDir, APP);
  await replaceBundle(app, join(staging, APP), lock, trashDir);
  await fs.rmdir(staging);
  const { manifest, fingerprints } = await writeFingerprintsManifest(outDir, app, lock, project);
  const final = join(app, 'Contents');
  return {
    app,
    executable: join(final, 'MacOS', EXECUTABLE),
    node: join(final, lock.node.bundlePath),
    entry: join(final, lock.service.bundlePath),
    manifest,
    fingerprints,
    distributable: false,
  };
}

export function parsePackageArgs(argv = []) {
  let outDir;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) fail('invalid-cli-arg: --out-dir requires a value');
      if (outDir !== undefined) fail('invalid-cli-arg: duplicate --out-dir');
      outDir = resolve(value);
      i++;
    } else if (arg.startsWith('--out-dir=')) {
      const value = arg.slice('--out-dir='.length);
      if (!value) fail('invalid-cli-arg: --out-dir requires a value');
      if (outDir !== undefined) fail('invalid-cli-arg: duplicate --out-dir');
      outDir = resolve(value);
    } else {
      fail(`invalid-cli-arg: ${arg}`);
    }
  }
  return outDir ? { outDir } : {};
}

if (import.meta.main) {
  Promise.resolve()
    .then(() => packageLocal(parsePackageArgs(process.argv.slice(2))))
    .then(result => {
      console.log(JSON.stringify({ ...result, note: '本地测试包：未签名、未公证，不可分发' }, null, 2));
    }, error => {
      console.error(`workbench-package-failed: ${error.message}`);
      process.exitCode = 1;
    });
}
