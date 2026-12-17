import { createHash, createHmac, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { mount } from '../../desktop/ui/app.js';
import { BUILTIN_APP_ICONS, DEFAULT_APP_ICON_ID } from '../../desktop/ui/appearance.js';
import { dispatchAction } from '../../desktop/ui/commands.js';
import { BUILTIN_APP_ICON_IDS, IPC_VERSION } from '../../src/workbench/ipc.js';
import { serveWorkbench, type DesktopActionDataMap, type ServiceHandle } from '../../src/workbench/service.js';
import { createTestTempSandbox } from '../helpers/temp-sandbox.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const temp = createTestTempSandbox();

afterAll(() => temp.cleanupRoot());

// 极简内存 DOM（与 desktop.test.ts 一致，零第三方 DOM 依赖）
class LightEvent {
  readonly type: string;
  readonly key?: string;
  defaultPrevented = false;
  constructor(type: string, opts: { key?: string } = {}) {
    this.type = type;
    this.key = opts.key;
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

class LightElement {
  readonly tagName: string;
  readonly ownerDocument: LightDocument;
  parentNode: LightElement | null = null;
  children: LightElement[] = [];
  attrs = new Map<string, string>();
  attrOrder: string[] = [];
  dataset: Record<string, string> = {};
  disabled = false;
  scrollTop = 0;
  private text = '';
  private listeners = new Map<string, Array<(e: any) => void>>();

  constructor(doc: LightDocument, tag: string) {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
  }
  get className(): string {
    return this.attrs.get('class') ?? '';
  }
  set className(val: string) {
    this.attrs.set('class', val);
  }
  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  set id(val: string) {
    this.attrs.set('id', val);
  }
  get textContent(): string {
    if (this.children.length === 0) return this.text;
    return this.text + this.children.map(c => c.textContent).join('');
  }
  set textContent(val: string) {
    this.children = [];
    this.text = String(val ?? '');
  }
  setAttribute(name: string, val: string): void {
    this.attrs.set(name, String(val));
    this.attrOrder.push(name);
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      this.dataset[camel] = String(val);
    }
  }
  getAttribute(name: string): string | null {
    if (name === 'disabled') return this.disabled ? '' : null;
    return this.attrs.get(name) ?? null;
  }
  appendChild(child: LightElement | { nodeType: 3; textContent: string }): void {
    if ('nodeType' in child && child.nodeType === 3) {
      this.text += child.textContent;
      return;
    }
    const el = child as LightElement;
    el.parentNode = this;
    this.children.push(el);
  }
  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  replaceChildren(...nodes: Array<LightElement | { nodeType: 3; textContent: string }>): void {
    this.children = [];
    this.text = '';
    for (const node of nodes) this.appendChild(node);
  }
  addEventListener(type: string, fn: (e: any) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatchEvent(ev: LightEvent): void {
    if (ev.type === 'click' && this.disabled) return;
    for (const fn of this.listeners.get(ev.type) ?? []) fn(ev);
  }
  click(): void {
    this.dispatchEvent(new LightEvent('click'));
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
  }
  matches(selector: string): boolean {
    const attrMatches = [...selector.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
    const withoutAttrs = selector.replace(/\[[^\]]+\]/g, '');
    const tagPart = withoutAttrs.replace(/#[^\s.#[]+/g, '').replace(/\.[^\s.#[]+/g, '').trim();
    const idMatch = withoutAttrs.match(/#([^\s.#[]+)/);
    const classMatches = [...withoutAttrs.matchAll(/\.([^\s.#[]+)/g)].map(m => m[1]);
    if (tagPart && this.tagName !== tagPart.toUpperCase()) return false;
    if (idMatch && this.id !== idMatch[1]) return false;
    const classes = this.className.split(/\s+/).filter(Boolean);
    for (const cls of classMatches) if (!classes.includes(cls)) return false;
    for (const [, name, expected] of attrMatches) {
      const val = this.getAttribute(name);
      if (expected === undefined ? val === null : val !== expected) return false;
    }
    return true;
  }
  querySelectorAll(selector: string): LightElement[] {
    const out: LightElement[] = [];
    const walk = (node: LightElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): LightElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class LightDocument {
  activeElement: LightElement | null = null;
  faviconLink: LightElement;
  constructor() {
    this.faviconLink = new LightElement(this, 'link');
    this.faviconLink.setAttribute('rel', 'icon');
    this.faviconLink.setAttribute('href', '/app-icon/current.png');
  }
  createElement(tag: string): LightElement {
    return new LightElement(this, tag);
  }
  createElementNS(_ns: string, tag: string): LightElement {
    return new LightElement(this, tag);
  }
  createTextNode(text: string): { nodeType: 3; textContent: string } {
    return { nodeType: 3, textContent: text };
  }
  querySelector(selector: string): LightElement | null {
    if (selector === 'link[rel="icon"]') return this.faviconLink;
    return null;
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
}

type AppIconState = DesktopActionDataMap['app.icon.state'];

function makeIconState(overrides: Partial<AppIconState> = {}): AppIconState {
  const mode = overrides.mode ?? 'builtin';
  const iconId = overrides.iconId ?? (mode === 'custom' ? 'custom' : DEFAULT_APP_ICON_ID);
  const isDefault = mode === 'builtin' && iconId === 'pixel-01';
  const hasCustom = overrides.hasCustom ?? (mode === 'custom');
  const customRevision = hasCustom ? (overrides.customRevision ?? 'abcdef0123456789') : undefined;
  const revision = overrides.revision ?? createHash('sha256').update(`${mode}:${iconId}:${customRevision ?? ''}`).digest('hex').slice(0, 16);
  const platform = overrides.platform ?? 'darwin';
  return {
    mode,
    iconId,
    defaultIconId: 'pixel-01',
    isDefault,
    hasCustom,
    revision,
    ...(hasCustom && customRevision ? { customRevision, customPreviewPath: `/app-icon/custom.png?v=${customRevision}` } : {}),
    previewPath: mode === 'custom' ? `/app-icon/custom.png?v=${customRevision}` : `/icons/${iconId}.png`,
    platform,
    supportsRuntimeDockIcon: overrides.supportsRuntimeDockIcon ?? (platform === 'darwin'),
    bundleIconReadOnly: overrides.bundleIconReadOnly ?? (platform !== 'darwin'),
    finderIcon: overrides.finderIcon ?? (platform !== 'darwin' ? 'unsupported' : (isDefault ? 'default' : 'applied')),
    platformNotice: overrides.platformNotice ?? '已应用到程序坞、切换器、关于窗口和访达，重启后保留；重新安装后首次启动会自动恢复。',
  };
}

async function createIconServiceStack(opts: {
  nextUpload?: () => Promise<
    | { ok: true; data: DesktopActionDataMap['app.icon.upload'] }
    | { ok: false; code: 'icon-invalid-format' | 'icon-too-large' | 'icon-invalid-dimensions' | 'icon-decode-failed' }
  >;
} = {}) {
  const home = await temp.makeDir('icon-svc-');
  let current = makeIconState();
  const calledActions: string[] = [];

  const service: ServiceHandle = await serveWorkbench(home, {}, {
    desktop: {
      async appIconState() {
        return { ok: true, data: current };
      },
      async appIconSelect(params) {
        if (params.iconId === 'custom') {
          if (!current.hasCustom || !current.customRevision) {
            return { ok: false, code: 'icon-decode-failed' };
          }
          current = makeIconState({ mode: 'custom', iconId: 'custom', hasCustom: true, customRevision: current.customRevision });
          return { ok: true, data: { outcome: 'applied', notice: '已切换为本机自定义应用图标，重启后保留。', state: current } };
        }
        current = makeIconState({
          mode: 'builtin',
          iconId: params.iconId,
          hasCustom: current.hasCustom,
          customRevision: current.customRevision,
        });
        return { ok: true, data: { outcome: 'applied', notice: `已切换为内置图标 ${params.iconId}，重启后保留。`, state: current } };
      },
      async appIconUpload() {
        if (opts.nextUpload) {
          const res = await opts.nextUpload();
          if (res.ok && res.data.outcome === 'applied') {
            current = res.data.state;
          }
          return res;
        }
        current = makeIconState({ mode: 'custom', iconId: 'custom', hasCustom: true, customRevision: '1122334455667788' });
        return {
          ok: true,
          data: {
            outcome: 'applied',
            notice: '已保存并应用自定义图标（不依赖原文件，重启保留）。',
            state: current,
          },
        };
      },
      async appIconReset() {
        current = makeIconState({
          mode: 'builtin',
          iconId: 'pixel-01',
          hasCustom: current.hasCustom,
          customRevision: current.customRevision,
        });
        return { ok: true, data: { outcome: 'reset', notice: '已恢复默认原图（像素指挥官 01），重启后保留。', state: current } };
      },
    },
  });

  const key = await fs.readFile(join(home, 'workbench.key'));
  const bridge = async (encodedPayload: string): Promise<string> => {
    const reqObj = JSON.parse(Buffer.from(encodedPayload, 'base64').toString('utf8')) as { action: string };
    calledActions.push(reqObj.action);
    const socket: Socket = connect(service.socketPath);
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
    try {
      const challengeMsg = JSON.parse((await lines.next()).value as string) as { challenge: string };
      const proof = createHmac('sha256', key).update(`baton:${IPC_VERSION}:${challengeMsg.challenge}`).digest('hex');
      socket.write(`${JSON.stringify({ version: IPC_VERSION, action: 'hello', proof })}\n`);
      const authMsg = JSON.parse((await lines.next()).value as string) as { ok: boolean };
      expect(authMsg.ok).toBe(true);
      socket.write(`${Buffer.from(encodedPayload, 'base64').toString('utf8')}\n`);
      const replyLine = (await lines.next()).value as string;
      return Buffer.from(replyLine, 'utf8').toString('base64');
    } finally {
      socket.destroy();
    }
  };

  return {
    bridge,
    calledActions,
    getCurrent: () => current,
    close: () => service.close(),
  };
}

describe('appIconFeature', () => {
  it('内置 20 张图标随包分发且尺寸合规，原素材与 UI 代码零桌面路径硬编码与零前端持久化', async () => {
    expect(BUILTIN_APP_ICONS).toHaveLength(20);
    expect(BUILTIN_APP_ICONS.filter(i => i.group === 'pixel')).toHaveLength(11);
    expect(BUILTIN_APP_ICONS.filter(i => i.group === 'tech')).toHaveLength(9);
    expect(BUILTIN_APP_ICONS.map(i => i.id)).toEqual([...BUILTIN_APP_ICON_IDS]);

    for (const item of BUILTIN_APP_ICONS) {
      const pngPath = join(ROOT, 'desktop', 'ui', 'icons', `${item.id}.png`);
      const buf = await fs.readFile(pngPath);
      expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      expect(width).toBe(512);
      expect(height).toBe(512);
    }

    const icnsBuf = await fs.readFile(join(ROOT, 'desktop', 'AppIcon.icns'));
    expect(icnsBuf.subarray(0, 4).toString('ascii')).toBe('icns');
    expect(icnsBuf.length).toBeGreaterThan(10_000);

    const appearanceSrc = await fs.readFile(join(ROOT, 'desktop', 'ui', 'appearance.js'), 'utf8');
    expect(appearanceSrc).not.toMatch(/\.innerHTML\b|outerHTML\b|insertAdjacentHTML\b/);
    expect(appearanceSrc).not.toMatch(/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|document\.cookie/);
    expect(appearanceSrc).not.toMatch(/\/Users\/|Desktop|pixel-ascend-hd-icons/);
  });

  it('首屏挂载仅发一次 health；通过顶栏入口或导航页展示全部 20 张分组图标、切换、上传、取消/失败回退及恢复原图', async () => {
    let uploadBehavior: 'apply' | 'cancel' | 'invalid-format' | 'too-large' | 'invalid-dims' = 'apply';
    const stack = await createIconServiceStack({
      async nextUpload() {
        if (uploadBehavior === 'cancel') {
          return {
            ok: true,
            data: { outcome: 'cancelled', notice: '已取消选择图片，保留当前应用图标。', state: stack.getCurrent() },
          };
        }
        if (uploadBehavior === 'invalid-format') return { ok: false, code: 'icon-invalid-format' };
        if (uploadBehavior === 'too-large') return { ok: false, code: 'icon-too-large' };
        if (uploadBehavior === 'invalid-dims') return { ok: false, code: 'icon-invalid-dimensions' };
        const next = makeIconState({ mode: 'custom', iconId: 'custom', hasCustom: true, customRevision: 'fedcba9876543210' });
        return {
          ok: true,
          data: { outcome: 'applied', notice: '已保存并应用自定义图标（不依赖原文件，重启保留）。', state: next },
        };
      },
    });

    try {
      const doc = new LightDocument();
      const root = doc.createElement('div');
      await mount(root as never, stack.bridge);

      // 首次挂载严格只发送 1 次 health 且状态变为 connected
      expect(stack.calledActions).toEqual(['health']);
      expect(root.dataset.state).toBe('connected');

      // 顶栏提供显式品牌图标快捷入口，点击直达应用图标页
      const quickBtn = root.querySelector('button[data-open-appearance="true"]');
      expect(quickBtn).not.toBeNull();
      quickBtn!.click();
      await vi.waitFor(() => {
        expect(stack.calledActions).toEqual(['health', 'app.icon.state']);
        expect(root.querySelector('button[data-icon-id="pixel-01"]')?.disabled).toBe(false);
      });

      expect(root.dataset.view).toBe('appearance');

      // 全部 20 张内置图标完整呈现（pixel 11 张、tech 9 张）且默认选中 pixel-01
      const allTiles = root.querySelectorAll('button[data-icon-group-item]');
      expect(allTiles).toHaveLength(20);
      expect(root.querySelectorAll('button[data-icon-group-item="pixel"]')).toHaveLength(11);
      expect(root.querySelectorAll('button[data-icon-group-item="tech"]')).toHaveLength(9);
      const pixel01Tile = root.querySelector('button[data-icon-id="pixel-01"]');
      expect(pixel01Tile?.getAttribute('aria-pressed')).toBe('true');
      expect(root.querySelector('button[data-action="app.icon.reset"]')?.disabled).toBe(true);

      // 分组筛选切换：只看科技风 9 张
      root.querySelector('button[data-icon-filter="tech"]')?.click();
      await flushMicrotasks();
      expect(root.querySelectorAll('button[data-icon-group-item]')).toHaveLength(9);

      // 点击切换内置科技图标 tech-09，顶栏与 favicon 同步更新
      root.querySelector('button[data-icon-id="tech-09"]')?.click();
      await vi.waitFor(() => {
        const msg = `called=${JSON.stringify(stack.calledActions)} banner=${root.querySelector('[data-toast="true"]')?.textContent ?? ''}`;
        expect(root.querySelector('button[data-icon-id="tech-09"]')?.getAttribute('aria-pressed'), msg).toBe('true');
      });
      expect(root.querySelector('img.brand-icon-img')?.getAttribute('src')).toBe('/icons/tech-09.png');
      expect(doc.faviconLink.getAttribute('href')).toBe('/icons/tech-09.png');
      expect(root.querySelector('button[data-action="app.icon.reset"]')?.disabled).toBe(false);

      // 取消上传：保留当前选中 tech-09
      uploadBehavior = 'cancel';
      root.querySelector('button[data-action="app.icon.upload"]')?.click();
      await vi.waitFor(() => {
        expect(root.textContent).toContain('已取消选择图片');
      });
      expect(root.querySelector('button[data-icon-id="tech-09"]')?.getAttribute('aria-pressed')).toBe('true');

      // 校验失败（格式错误 / 超大体积 / 分辨率不合法）：全部保留当前选中 tech-09 并展示中文错误
      for (const [behavior, expectedMsg] of [
        ['invalid-format', '仅支持 PNG、JPEG、WebP'],
        ['too-large', '超过 10 MB'],
        ['invalid-dims', '32×32 至 8192×8192'],
      ] as const) {
        uploadBehavior = behavior;
        root.querySelector('button[data-action="app.icon.upload"]')?.click();
        await vi.waitFor(() => {
          expect(root.textContent).toContain(expectedMsg);
        });
        expect(root.querySelector('button[data-icon-id="tech-09"]')?.getAttribute('aria-pressed')).toBe('true');
      }

      // 上传成功：切换至本机自定义图标，展示专属自定义卡片并同步顶栏与 favicon
      uploadBehavior = 'apply';
      root.querySelector('button[data-action="app.icon.upload"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('img.brand-icon-img')?.getAttribute('src')).toBe('/app-icon/custom.png?v=fedcba9876543210');
      });
      expect(doc.faviconLink.getAttribute('href')).toBe('/app-icon/custom.png?v=fedcba9876543210');
      expect(root.textContent).toContain('已保存的本机自定义图标');
      expect(root.textContent).toContain('当前使用中');

      // 恢复默认原图：切回 pixel-01 且保留自定义图标一键切回按钮
      root.querySelector('button[data-action="app.icon.reset"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('img.brand-icon-img')?.getAttribute('src')).toBe('/icons/pixel-01.png');
      });
      expect(root.querySelector('button[data-action="app.icon.reset"]')?.disabled).toBe(true);
      const customSwitchBtn = root.querySelector('button[data-icon-id="custom"]');
      expect(customSwitchBtn).not.toBeNull();

      // 切回自定义图标
      customSwitchBtn!.click();
      await vi.waitFor(() => {
        expect(root.querySelector('img.brand-icon-img')?.getAttribute('src')).toBe('/app-icon/custom.png?v=fedcba9876543210');
      });
    } finally {
      await stack.close();
    }
  });

  it('隔离演练模式可在零真实 Bridge 调用下预览切换 20 张内置图标，且禁用本机文件上传', async () => {
    const called: string[] = [];
    const doc = new LightDocument();
    const root = doc.createElement('div');
    await mount(root as never, async (payload: string) => {
      const req = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as { action: string; requestId: string };
      called.push(req.action);
      return Buffer.from(JSON.stringify({ version: 1, requestId: req.requestId, ok: true }), 'utf8').toString('base64');
    });

    // 切入演练模式并前往应用图标页
    root.querySelector('button[data-action="toggle-demo"]')?.click();
    await flushMicrotasks();
    root.querySelector('button[data-view="appearance"]')?.click();
    await flushMicrotasks();

    expect(called).toEqual(['health']); // 零真实 app.icon.* 调用
    expect(root.querySelectorAll('button[data-icon-group-item]')).toHaveLength(20);
    expect(root.querySelector('button[data-action="app.icon.upload"]')?.disabled).toBe(true);

    // 演练模式切换与恢复
    root.querySelector('button[data-icon-id="pixel-12"]')?.click();
    await flushMicrotasks();
    expect(root.querySelector('button[data-icon-id="pixel-12"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('img.brand-icon-img')?.getAttribute('src')).toBe('/icons/pixel-12.png');

    root.querySelector('button[data-action="app.icon.reset"]')?.click();
    await flushMicrotasks();
    expect(root.querySelector('button[data-icon-id="pixel-01"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(called).toEqual(['health']);
  });

  it('commands.js 拒绝非法 iconId 与路径泄露响应', async () => {
    const badIcon = await dispatchAction('app.icon.select', { iconId: '../pixel-01' }, {
      bridge: async () => {
        throw new Error('should-not-call');
      },
    });
    expect(badIcon.ok).toBe(false);
    if (!badIcon.ok) expect(badIcon.code).toBe('bridge-rejected');

    const leaked = await dispatchAction('app.icon.state', {}, {
      bridge: async (payload: string) => {
        const req = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as { requestId: string };
        return Buffer.from(JSON.stringify({
          version: 1,
          requestId: req.requestId,
          ok: true,
          data: makeIconState({ platformNotice: '读取自 /Users/ma/Desktop/图标/pixel-01.png' }),
        }), 'utf8').toString('base64');
      },
    });
    expect(leaked.ok).toBe(false);
    if (!leaked.ok) expect(leaked.code).toBe('invalid-response');

    // 验证随机请求号、bundleIconReadOnly 布尔值、四类 finderIcon 状态合法通过，非法 finderIcon 被拒
    for (const [bundleIconReadOnly, finderIcon] of [
      [false, 'applied'],
      [false, 'default'],
      [false, 'failed'],
      [true, 'unsupported'],
    ] as const) {
      const okRes = await dispatchAction('app.icon.select', { iconId: 'pixel-02' }, {
        bridge: async (payload: string) => {
          const req = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as { requestId: string };
          return Buffer.from(JSON.stringify({
            version: 1,
            requestId: req.requestId,
            ok: true,
            data: {
              outcome: 'applied',
              notice: finderIcon === 'failed' ? '已切换为像素旗手 02，但访达图标写入失败。' : '已切换为像素旗手 02。',
              state: makeIconState({
                iconId: 'pixel-02',
                platform: bundleIconReadOnly ? 'linux' : 'darwin',
                bundleIconReadOnly,
                finderIcon,
              }),
            },
          }), 'utf8').toString('base64');
        },
      });
      expect(okRes.ok).toBe(true);
    }

    const badFinderStatus = await dispatchAction('app.icon.state', {}, {
      bridge: async (payload: string) => {
        const req = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as { requestId: string };
        return Buffer.from(JSON.stringify({
          version: 1,
          requestId: req.requestId,
          ok: true,
          data: { ...makeIconState(), finderIcon: 'unknown' },
        }), 'utf8').toString('base64');
      },
    });
    expect(badFinderStatus.ok).toBe(false);
    if (!badFinderStatus.ok) expect(badFinderStatus.code).toBe('invalid-response');

    expect(randomUUID()).toBeTruthy();
  });

  it('访达图标写入失败时前端仍应用选中图标并展示失败提示，文案不再含旧只读说法', async () => {
    const failedState = makeIconState({ iconId: 'tech-02', finderIcon: 'failed' });
    const home = await temp.makeDir('icon-finder-fail-');
    let current = makeIconState();
    const service = await serveWorkbench(home, {}, {
      desktop: {
        async appIconState() {
          return { ok: true, data: current };
        },
        async appIconSelect() {
          current = failedState;
          return {
            ok: true,
            data: {
              outcome: 'applied',
              notice: '已切换为内置图标「科技脉冲 02」，但访达图标写入失败，重启后会自动重试。',
              state: current,
            },
          };
        },
      },
    });
    const key = await fs.readFile(join(home, 'workbench.key'));
    const bridge = async (encodedPayload: string): Promise<string> => {
      const socket: Socket = connect(service.socketPath);
      const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
      try {
        const challengeMsg = JSON.parse((await lines.next()).value as string) as { challenge: string };
        const proof = createHmac('sha256', key).update(`baton:${IPC_VERSION}:${challengeMsg.challenge}`).digest('hex');
        socket.write(`${JSON.stringify({ version: IPC_VERSION, action: 'hello', proof })}\n`);
        await lines.next();
        socket.write(`${Buffer.from(encodedPayload, 'base64').toString('utf8')}\n`);
        const replyLine = (await lines.next()).value as string;
        return Buffer.from(replyLine, 'utf8').toString('base64');
      } finally {
        socket.destroy();
      }
    };
    try {
      const doc = new LightDocument();
      const root = doc.createElement('div');
      await mount(root as never, bridge);
      root.querySelector('button[data-open-appearance="true"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('button[data-icon-id="tech-02"]')?.disabled).toBe(false);
      });
      expect(root.textContent).toContain('访达');
      expect(root.textContent).not.toContain('不改动应用包');
      expect(root.textContent).not.toContain('访达显示默认原图');

      root.querySelector('button[data-icon-id="tech-02"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('button[data-icon-id="tech-02"]')?.getAttribute('aria-pressed')).toBe('true');
      });
      expect(root.querySelector('img.brand-icon-img')?.getAttribute('src')).toBe('/icons/tech-02.png');
      expect(root.textContent).toContain('访达图标写入失败');
    } finally {
      await service.close();
    }
  });

  it('图标缩略图禁用懒加载并显式同步解码，首次打开/分类切换/选图重绘/自定义预览均保持 20 张完整且不复位滚动', async () => {
    const stack = await createIconServiceStack();
    const assertImgSyncEager = (img: LightElement | null, expectedSrc: string) => {
      expect(img).not.toBeNull();
      expect(img!.getAttribute('src')).toBe(expectedSrc);
      expect(img!.getAttribute('loading')).toBe('eager');
      expect(img!.getAttribute('decoding')).toBe('sync');
      const loadingIdx = img!.attrOrder.indexOf('loading');
      const decodingIdx = img!.attrOrder.indexOf('decoding');
      const srcIdx = img!.attrOrder.indexOf('src');
      expect(loadingIdx).toBeGreaterThanOrEqual(0);
      expect(decodingIdx).toBeGreaterThanOrEqual(0);
      expect(srcIdx).toBeGreaterThan(loadingIdx);
      expect(srcIdx).toBeGreaterThan(decodingIdx);
    };

    try {
      const doc = new LightDocument();
      const root = doc.createElement('div');
      await mount(root as never, stack.bridge);

      // 1. 首次打开应用图标页：全部 20 张缩略图、hero 预览与侧栏图标均使用 eager + sync 解码
      root.querySelector('button[data-open-appearance="true"]')?.click();
      await vi.waitFor(() => {
        expect(stack.calledActions).toEqual(['health', 'app.icon.state']);
        expect(root.querySelector('img.icon-preview-img')?.getAttribute('src')).toBe('/icons/pixel-01.png');
        expect(root.querySelector('button[data-icon-id="pixel-01"]')?.disabled).toBe(false);
      });

      const firstOpenImgs = root.querySelectorAll('img.icon-tile-img');
      expect(firstOpenImgs).toHaveLength(20);
      for (let i = 0; i < BUILTIN_APP_ICONS.length; i += 1) {
        assertImgSyncEager(firstOpenImgs[i], BUILTIN_APP_ICONS[i].assetPath);
      }
      assertImgSyncEager(root.querySelector('img.icon-preview-img'), '/icons/pixel-01.png');
      assertImgSyncEager(root.querySelector('img.brand-icon-img'), '/icons/pixel-01.png');

      // 2. 切换分类 pixel -> tech -> 切回 all，均完整渲染且不回退为 lazy
      root.querySelector('button[data-icon-filter="pixel"]')?.click();
      await flushMicrotasks();
      const pixelImgs = root.querySelectorAll('img.icon-tile-img');
      expect(pixelImgs).toHaveLength(11);
      for (const img of pixelImgs) {
        expect(img.getAttribute('loading')).toBe('eager');
        expect(img.getAttribute('decoding')).toBe('sync');
        expect(img.getAttribute('src')).toMatch(/^\/icons\/pixel-\d+\.png$/);
      }

      root.querySelector('button[data-icon-filter="tech"]')?.click();
      await flushMicrotasks();
      const techImgs = root.querySelectorAll('img.icon-tile-img');
      expect(techImgs).toHaveLength(9);
      for (const img of techImgs) {
        expect(img.getAttribute('loading')).toBe('eager');
        expect(img.getAttribute('decoding')).toBe('sync');
        expect(img.getAttribute('src')).toMatch(/^\/icons\/tech-\d+\.png$/);
      }

      root.querySelector('button[data-icon-filter="all"]')?.click();
      await flushMicrotasks();
      const backAllImgs = root.querySelectorAll('img.icon-tile-img');
      expect(backAllImgs).toHaveLength(20);
      expect(backAllImgs.map(img => img.getAttribute('src'))).toEqual(BUILTIN_APP_ICONS.map(i => i.assetPath));
      for (const img of backAllImgs) {
        expect(img.getAttribute('loading')).toBe('eager');
        expect(img.getAttribute('decoding')).toBe('sync');
      }

      // 3. 模拟用户向下滚动后点选 tech-03，重绘后保留 scrollTop，全部 20 张与 hero/侧栏同步正确
      const viewBeforeSelect = root.querySelector('.view');
      expect(viewBeforeSelect).not.toBeNull();
      viewBeforeSelect!.scrollTop = 320;

      root.querySelector('button[data-icon-id="tech-03"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('button[data-icon-id="tech-03"]')?.getAttribute('aria-pressed')).toBe('true');
      });

      const viewAfterSelect = root.querySelector('.view');
      expect(viewAfterSelect?.scrollTop).toBe(320);
      assertImgSyncEager(root.querySelector('img.icon-preview-img'), '/icons/tech-03.png');
      assertImgSyncEager(root.querySelector('img.brand-icon-img'), '/icons/tech-03.png');
      const imgsAfterSelect = root.querySelectorAll('img.icon-tile-img');
      expect(imgsAfterSelect).toHaveLength(20);
      for (let i = 0; i < BUILTIN_APP_ICONS.length; i += 1) {
        assertImgSyncEager(imgsAfterSelect[i], BUILTIN_APP_ICONS[i].assetPath);
      }

      // 4. 上传自定义图标后，自定义预览图同样使用 eager + sync 且不复位滚动
      root.querySelector('button[data-action="app.icon.upload"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('img.brand-icon-img')?.getAttribute('src')).toBe('/app-icon/custom.png?v=1122334455667788');
      });
      expect(root.querySelector('.view')?.scrollTop).toBe(320);
      const previewImgs = root.querySelectorAll('img.icon-preview-img');
      expect(previewImgs).toHaveLength(2);
      for (const pImg of previewImgs) {
        assertImgSyncEager(pImg, '/app-icon/custom.png?v=1122334455667788');
      }

      // 5. 恢复默认原图后，滚动位置继续保留，20 张图和默认状态无回退
      root.querySelector('button[data-action="app.icon.reset"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('button[data-icon-id="pixel-01"]')?.getAttribute('aria-pressed')).toBe('true');
      });
      expect(root.querySelector('.view')?.scrollTop).toBe(320);
      assertImgSyncEager(root.querySelector('img.icon-preview-img'), '/icons/pixel-01.png');
      expect(root.querySelectorAll('img.icon-tile-img')).toHaveLength(20);

      // 6. 跨视图切换（切去概览）应归零滚动位置，不把旧视图 scrollTop 带入新视图
      root.querySelector('button[data-view="setup"]')?.click();
      await flushMicrotasks();
      expect(root.dataset.view).toBe('setup');
      expect(root.querySelector('.view')?.scrollTop).toBe(0);
    } finally {
      await stack.close();
    }
  });

  it('Toast 自动到期消失时仅原地移除提示节点，不整树销毁重建 20 张图标或重置滚动位置', async () => {
    vi.useFakeTimers();
    try {
      const doc = new LightDocument();
      const root = doc.createElement('div');
      await mount(root as never, async (payload: string) => {
        const req = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as { action: string; requestId: string };
        return Buffer.from(JSON.stringify({ version: 1, requestId: req.requestId, ok: true }), 'utf8').toString('base64');
      });

      // 切入演练模式打开应用图标页（无需真实 socket，便于 fake timers 精确推进）
      root.querySelector('button[data-action="toggle-demo"]')?.click();
      root.querySelector('button[data-view="appearance"]')?.click();
      const viewEl = root.querySelector('.view');
      expect(viewEl).not.toBeNull();
      viewEl!.scrollTop = 260;

      // 点击 tech-03 触发 3500ms 自动消失的 Toast
      root.querySelector('button[data-icon-id="tech-03"]')?.click();
      expect(root.querySelector('[data-toast="true"]')).not.toBeNull();

      const viewBeforeDismiss = root.querySelector('.view');
      const imgsBeforeDismiss = root.querySelectorAll('img.icon-tile-img');
      expect(viewBeforeDismiss?.scrollTop).toBe(260);
      expect(imgsBeforeDismiss).toHaveLength(20);

      // 推进 3600ms，Toast 自动消失
      await vi.advanceTimersByTimeAsync(3600);

      expect(root.querySelector('[data-toast="true"]')).toBeNull();
      // 验证整棵视图与全部 20 个 img 节点未被销毁重建，滚动位置纹丝不动
      expect(root.querySelector('.view')).toBe(viewBeforeDismiss);
      expect(root.querySelector('.view')?.scrollTop).toBe(260);
      const imgsAfterDismiss = root.querySelectorAll('img.icon-tile-img');
      expect(imgsAfterDismiss).toHaveLength(20);
      for (let i = 0; i < 20; i += 1) {
        expect(imgsAfterDismiss[i]).toBe(imgsBeforeDismiss[i]);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
