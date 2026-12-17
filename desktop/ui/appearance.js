// 应用图标设置页：展示全部 20 张内置图标（像素风 11 张、科技风 9 张）、本机自定义上传、切换与恢复默认原图（零 innerHTML / 零前端持久化）。
import { el, statusBadge } from './commands.js';

export const DEFAULT_APP_ICON_ID = 'pixel-01';

export const BUILTIN_APP_ICONS = Object.freeze([
  Object.freeze({ id: 'pixel-01', group: 'pixel', label: '像素指挥官 01', isDefault: true, assetPath: '/icons/pixel-01.png' }),
  Object.freeze({ id: 'pixel-02', group: 'pixel', label: '像素旗手 02', isDefault: false, assetPath: '/icons/pixel-02.png' }),
  Object.freeze({ id: 'pixel-03', group: 'pixel', label: '像素背影 03', isDefault: false, assetPath: '/icons/pixel-03.png' }),
  Object.freeze({ id: 'pixel-04', group: 'pixel', label: '像素金翼 04', isDefault: false, assetPath: '/icons/pixel-04.png' }),
  Object.freeze({ id: 'pixel-05', group: 'pixel', label: '像素晴空 05', isDefault: false, assetPath: '/icons/pixel-05.png' }),
  Object.freeze({ id: 'pixel-06', group: 'pixel', label: '像素极光 06', isDefault: false, assetPath: '/icons/pixel-06.png' }),
  Object.freeze({ id: 'pixel-07', group: 'pixel', label: '像素彗星 07', isDefault: false, assetPath: '/icons/pixel-07.png' }),
  Object.freeze({ id: 'pixel-08', group: 'pixel', label: '像素飞船 08', isDefault: false, assetPath: '/icons/pixel-08.png' }),
  Object.freeze({ id: 'pixel-09', group: 'pixel', label: '像素天梯 09', isDefault: false, assetPath: '/icons/pixel-09.png' }),
  Object.freeze({ id: 'pixel-11', group: 'pixel', label: '像素星涡 11', isDefault: false, assetPath: '/icons/pixel-11.png' }),
  Object.freeze({ id: 'pixel-12', group: 'pixel', label: '像素机甲 12', isDefault: false, assetPath: '/icons/pixel-12.png' }),
  Object.freeze({ id: 'tech-01', group: 'tech', label: '科技升格 01', isDefault: false, assetPath: '/icons/tech-01.png' }),
  Object.freeze({ id: 'tech-02', group: 'tech', label: '科技核心 02', isDefault: false, assetPath: '/icons/tech-02.png' }),
  Object.freeze({ id: 'tech-03', group: 'tech', label: '科技脉冲 03', isDefault: false, assetPath: '/icons/tech-03.png' }),
  Object.freeze({ id: 'tech-04', group: 'tech', label: '科技光翼 04', isDefault: false, assetPath: '/icons/tech-04.png' }),
  Object.freeze({ id: 'tech-05', group: 'tech', label: '科技跃迁 05', isDefault: false, assetPath: '/icons/tech-05.png' }),
  Object.freeze({ id: 'tech-09', group: 'tech', label: '科技领航 09', isDefault: false, assetPath: '/icons/tech-09.png' }),
  Object.freeze({ id: 'tech-10', group: 'tech', label: '科技引力 10', isDefault: false, assetPath: '/icons/tech-10.png' }),
  Object.freeze({ id: 'tech-11', group: 'tech', label: '科技王座 11', isDefault: false, assetPath: '/icons/tech-11.png' }),
  Object.freeze({ id: 'tech-12', group: 'tech', label: '科技信标 12', isDefault: false, assetPath: '/icons/tech-12.png' }),
]);

const ICON_BY_ID = new Map(BUILTIN_APP_ICONS.map(item => [item.id, item]));

const ICON_GROUPS = Object.freeze([
  Object.freeze({ id: 'pixel', title: '像素风 Pixel', count: 11, subtitle: '高对比像素艺术指挥官与飞升主题（11 张）' }),
  Object.freeze({ id: 'tech', title: '科技风 Tech', count: 9, subtitle: '霓虹全息与能量跃迁科技主题（9 张）' }),
]);

const FILTER_OPTIONS = Object.freeze([
  Object.freeze({ id: 'all', label: '全部图标 (20)' }),
  Object.freeze({ id: 'pixel', label: '像素风 Pixel (11)' }),
  Object.freeze({ id: 'tech', label: '科技风 Tech (9)' }),
]);

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * 构造清晰矢量小图标（无 emoji、零 innerHTML）。
 * @param {any} doc
 * @param {'upload' | 'reset' | 'check'} kind
 * @returns {any}
 */
function actionSvg(doc, kind) {
  const create = typeof doc.createElementNS === 'function'
    ? (/** @type {string} */ tag) => doc.createElementNS(SVG_NS, tag)
    : (/** @type {string} */ tag) => doc.createElement(tag);
  const svg = create('svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'btn-icon-svg');

  const addPath = (/** @type {string} */ d) => {
    const p = create('path');
    p.setAttribute('d', d);
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '1.8');
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(p);
  };

  if (kind === 'upload') {
    addPath('M8 10.5V3.5');
    addPath('M5 6.2L8 3.2L11 6.2');
    addPath('M3 11.5v1.5h10v-1.5');
  } else if (kind === 'reset') {
    addPath('M4 6.5A4.5 4.5 0 1 1 4.8 11');
    addPath('M4 3.5v3h3');
  } else {
    addPath('M3.8 8.3l2.7 2.8 5.7-6');
  }
  return svg;
}

/**
 * 返回默认应用图标前端初始状态（首次挂载前用于展示默认原图，真实环境进入本页后再同步持久化状态）。
 * @param {boolean} [isDemo]
 */
export function createDefaultAppIconState(isDemo = false) {
  return {
    mode: 'builtin',
    iconId: DEFAULT_APP_ICON_ID,
    defaultIconId: DEFAULT_APP_ICON_ID,
    isDefault: true,
    hasCustom: false,
    revision: '0000000000000000',
    previewPath: isDemo ? '/icons/pixel-01.png' : '/app-icon/current.png',
    customPreviewPath: undefined,
    platform: 'darwin',
    supportsRuntimeDockIcon: true,
    bundleIconReadOnly: false,
    finderIcon: 'default',
    platformNotice: '已应用到程序坞、切换器、关于窗口和访达，重启后保留；重新安装后首次启动会自动恢复。',
    loaded: false,
  };
}

/**
 * 根据当前状态计算人类可读名称与来源标签。
 * @param {any} iconState
 * @returns {{ title: string, sourceLabel: string, badgeStatus: string }}
 */
export function describeAppIcon(iconState) {
  if (iconState?.mode === 'custom') {
    return {
      title: '本机自定义图标',
      sourceLabel: '已保存至本机应用私有目录，不依赖原始图片文件',
      badgeStatus: 'connected',
    };
  }
  const meta = ICON_BY_ID.get(iconState?.iconId) ?? ICON_BY_ID.get(DEFAULT_APP_ICON_ID);
  const groupText = meta?.group === 'tech' ? '内置科技风 Tech' : '内置像素风 Pixel';
  const defaultSuffix = meta?.isDefault ? '（默认原图）' : '';
  return {
    title: `${meta?.label ?? '像素指挥官 01'}${defaultSuffix}`,
    sourceLabel: `${groupText} · ${meta?.id ?? DEFAULT_APP_ICON_ID}`,
    badgeStatus: meta?.isDefault ? 'succeeded' : 'connected',
  };
}

/**
 * 渲染「应用图标」外观设置页。
 * @param {any} container
 * @param {any} state
 * @param {any} handlers
 */
export function renderAppearance(container, state, handlers) {
  const doc = container.ownerDocument;
  const isDemo = state.mode === 'demo';
  const iconState = isDemo ? state.demoAppIcon : state.appIcon;
  const activeFilter = state.appIconFilter || 'all';
  const busy = state.isBusy('app.icon.state')
    || state.isBusy('app.icon.select')
    || state.isBusy('app.icon.upload')
    || state.isBusy('app.icon.reset');
  const uploading = state.isBusy('app.icon.upload');
  const info = describeAppIcon(iconState);

  const heroPreviewImg = el(doc, 'img', {
    className: 'icon-preview-img',
    loading: 'eager',
    decoding: 'sync',
    src: iconState.previewPath || '/icons/pixel-01.png',
    alt: `当前 Baton 应用图标：${info.title}`,
    width: '80',
    height: '80',
  });

  const uploadBtn = el(doc, 'button', {
    type: 'button',
    className: 'text primary btn-with-icon',
    'data-action': 'app.icon.upload',
    disabled: busy || isDemo,
    title: isDemo ? '隔离演练模式不读取本机文件，请退出演练后上传' : '从本机选择图片上传为自定义应用图标',
    onClick: () => void handlers.uploadCustomIcon(),
  }, [
    actionSvg(doc, 'upload'),
    el(doc, 'span', { text: uploading ? '正在选择图片…' : '上传自定义图片' }),
  ]);

  const resetBtn = el(doc, 'button', {
    type: 'button',
    className: 'text action btn-with-icon',
    'data-action': 'app.icon.reset',
    disabled: busy || Boolean(iconState.isDefault),
    onClick: () => void handlers.resetAppIcon(),
  }, [
    actionSvg(doc, 'reset'),
    el(doc, 'span', { text: iconState.isDefault ? '已是默认原图' : '恢复默认原图' }),
  ]);

  const heroSection = el(doc, 'section', { className: 'card icon-hero-card', 'aria-labelledby': 'appearance-heading' }, [
    el(doc, 'div', { className: 'section-head' }, [
      el(doc, 'div', {}, [
        el(doc, 'h2', { id: 'appearance-heading', text: '应用图标' }),
        el(doc, 'p', {
          className: 'muted',
          text: '内置 20 张高清应用图标（像素风 11 张、科技风 9 张），同时支持上传本机自定义图片并保留透明通道。',
        }),
      ]),
      statusBadge(doc, iconState.mode === 'custom' ? 'connected' : 'succeeded', iconState.mode === 'custom' ? '自定义生效中' : (iconState.isDefault ? '默认原图' : '内置图标生效中')),
    ]),
    el(doc, 'div', { className: 'icon-hero-row' }, [
      el(doc, 'div', { className: 'icon-current-summary' }, [
        el(doc, 'div', { className: 'icon-checker-frame icon-checker-lg' }, [heroPreviewImg]),
        el(doc, 'div', { className: 'icon-current-meta' }, [
          el(doc, 'div', { className: 'icon-current-title', text: info.title }),
          el(doc, 'div', { className: 'muted small-note', text: info.sourceLabel }),
          el(doc, 'div', {
            className: 'muted small-note',
            text: isDemo
              ? '隔离演练模式：当前仅在预览态切换内置图标，不会读写本机文件或修改系统程序坞图标。'
              : '支持 PNG、JPEG、WebP、GIF、TIFF、ICNS、BMP，文件上限 10 MB，分辨率 32–8192 px，自动保留透明通道。',
          }),
        ]),
      ]),
      el(doc, 'div', { className: 'icon-hero-actions' }, [uploadBtn, resetBtn]),
    ]),
    el(doc, 'div', { className: 'icon-platform-note', role: 'note' }, [
      el(doc, 'strong', { text: '生效范围与平台说明：' }),
      el(doc, 'span', {
        text: !isDemo && iconState.finderIcon === 'failed'
          ? `${iconState.platformNotice}（当前访达图标写入失败，程序坞与窗口图标仍已生效，重启后会自动重试。）`
          : iconState.platformNotice,
      }),
    ]),
  ]);

  const customSection = iconState.hasCustom && iconState.customPreviewPath
    ? el(doc, 'section', { className: 'card icon-custom-card', 'aria-label': '已保存的本机自定义图标' }, [
        el(doc, 'div', { className: 'icon-custom-row' }, [
          el(doc, 'div', { className: 'icon-current-summary' }, [
            el(doc, 'div', { className: 'icon-checker-frame icon-checker-md' }, [
              el(doc, 'img', {
                className: 'icon-preview-img',
                loading: 'eager',
                decoding: 'sync',
                src: iconState.customPreviewPath,
                alt: '已保存的本机自定义图标预览',
                width: '56',
                height: '56',
              }),
            ]),
            el(doc, 'div', { className: 'icon-current-meta' }, [
              el(doc, 'div', { className: 'icon-current-title', text: '已保存的本机自定义图标' }),
              el(doc, 'div', { className: 'muted small-note', text: '仅保存在本机应用私有目录，删除或移动原始图片后仍可正常显示。' }),
            ]),
          ]),
          el(doc, 'div', { className: 'icon-custom-actions' }, [
            iconState.mode === 'custom'
              ? el(doc, 'span', { className: 'icon-selected-pill' }, [
                  actionSvg(doc, 'check'),
                  el(doc, 'span', { text: '当前使用中' }),
                ])
              : el(doc, 'button', {
                  type: 'button',
                  className: 'text action',
                  'data-icon-id': 'custom',
                  'aria-pressed': 'false',
                  disabled: busy,
                  onClick: () => void handlers.selectAppIcon('custom'),
                }, ['使用此自定义图标']),
            el(doc, 'button', {
              type: 'button',
              className: 'text',
              'data-action': 'app.icon.upload-replace',
              disabled: busy || isDemo,
              onClick: () => void handlers.uploadCustomIcon(),
            }, ['重新上传替换']),
          ]),
        ]),
      ])
    : null;

  const filterBar = el(doc, 'div', {
    className: 'icon-filter-bar',
    role: 'group',
    'aria-label': '内置图标风格筛选',
  }, FILTER_OPTIONS.map(opt => {
    const selected = activeFilter === opt.id;
    return el(doc, 'button', {
      type: 'button',
      className: selected ? 'chip chip-active' : 'chip',
      'data-icon-filter': opt.id,
      'aria-pressed': selected ? 'true' : 'false',
      onClick: () => handlers.setAppIconFilter(opt.id),
    }, [opt.label]);
  }));

  const visibleGroups = activeFilter === 'all'
    ? ICON_GROUPS
    : ICON_GROUPS.filter(group => group.id === activeFilter);

  const groupNodes = visibleGroups.map(group => {
    const items = BUILTIN_APP_ICONS.filter(item => item.group === group.id);
    const grid = el(doc, 'div', {
      className: 'icon-grid',
      'data-icon-group': group.id,
    }, items.map(item => {
      const selected = iconState.mode === 'builtin' && iconState.iconId === item.id;
      return el(doc, 'button', {
        type: 'button',
        className: selected ? 'icon-tile icon-tile-active' : 'icon-tile',
        'data-icon-id': item.id,
        'data-icon-group-item': item.group,
        'aria-pressed': selected ? 'true' : 'false',
        'aria-label': `${item.label}${item.isDefault ? '（默认原图）' : ''}${selected ? '，当前使用中' : ''}`,
        disabled: busy,
        onClick: () => void handlers.selectAppIcon(item.id),
      }, [
        selected
          ? el(doc, 'span', { className: 'icon-tile-check', 'aria-hidden': 'true' }, [
              actionSvg(doc, 'check'),
              el(doc, 'span', { text: '使用中' }),
            ])
          : null,
        el(doc, 'div', { className: 'icon-checker-frame icon-checker-tile' }, [
          el(doc, 'img', {
            className: 'icon-tile-img',
            loading: 'eager',
            decoding: 'sync',
            src: item.assetPath,
            alt: item.label,
            width: '72',
            height: '72',
          }),
        ]),
        el(doc, 'span', { className: 'icon-tile-label', text: item.label }),
        el(doc, 'span', { className: 'icon-tile-id mono' }, [
          item.id,
          item.isDefault ? el(doc, 'span', { className: 'icon-default-tag', text: '默认' }) : null,
        ]),
      ]);
    }));

    return el(doc, 'div', { className: 'icon-group-block' }, [
      el(doc, 'div', { className: 'icon-group-head' }, [
        el(doc, 'h3', { className: 'icon-group-title', text: group.title }),
        el(doc, 'span', { className: 'muted small-note', text: group.subtitle }),
      ]),
      grid,
    ]);
  });

  const gallerySection = el(doc, 'section', { className: 'card', 'aria-label': '全部 20 张内置图标' }, [
    el(doc, 'div', { className: 'section-head' }, [
      el(doc, 'div', {}, [
        el(doc, 'h3', { text: '内置默认图标库（20 张）' }),
        el(doc, 'p', { className: 'muted small-note', text: '点击任意图标立即应用，选中状态带勾选徽标与高亮边框，切换后重启自动保留。' }),
      ]),
      filterBar,
    ]),
    ...groupNodes,
  ]);

  container.replaceChildren(...[heroSection, customSection, gallerySection].filter(Boolean));
}
