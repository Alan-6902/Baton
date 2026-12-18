import { el } from './commands.js';

// 仅保存组名、折叠状态和不含路径的稳定键，不保存项目快照或会话内容。
const LAYOUT_KEY = 'baton.workspace-layout.v1';
const UNGROUPED = '未分组';
const newGroup = name => ({ name, collapsed: false, keys: [] });

function readLayout() {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(LAYOUT_KEY) ?? 'null');
    const groups = Array.isArray(saved) ? saved : saved?.groups;
    if (Array.isArray(groups) && groups.at(-1)?.name === UNGROUPED &&
        groups.every(g => typeof g?.name === 'string' && typeof g.collapsed === 'boolean' &&
          Array.isArray(g.keys) && g.keys.every(key => typeof key === 'string'))) {
      const seen = new Set();
      return {
        groups: groups.map(({ name, collapsed, keys }) => ({ name, collapsed,
          keys: keys.filter(key => !seen.has(key) && seen.add(key)) })),
        folded: new Set(Array.isArray(saved.folded) ? saved.folded.filter(k => typeof k === 'string') : []),
      };
    }
  } catch { /* 本机存储不可用时仍可在当前窗口整理。 */ }
  return { groups: [newGroup(UNGROUPED)], folded: new Set() };
}

export function createSidebar(redraw, warn) {
  const { groups, folded } = readLayout();
  const root = groups.at(-1);
  let menu = null;
  let editor = null;
  let dragging = null;

  function save() {
    menu = null;
    try { globalThis.localStorage.setItem(LAYOUT_KEY, JSON.stringify({ groups, folded: [...folded] })); }
    catch { warn('无法保存分组，本次整理仅在当前窗口有效。'); }
    redraw();
  }

  function outsideClick(e) {
    if (menu && !e.target.closest?.('.ws-menu, .ws-more, .nav-group-acts')) open(null);
  }

  function open(target) {
    menu = menu === target ? null : target;
    editor = null;
    redraw();
    if (menu) globalThis.document?.querySelector('.ws-menu button:not(:disabled)')?.focus();
  }

  function edit(doc, group = null) {
    menu = null;
    editor = { group, value: group?.name ?? '' };
    redraw();
    doc.querySelector?.('.ws-editor input')?.select();
  }

  function actions(doc, icon, handlers, disabled) {
    const action = (text, id, invoke) => el(doc, 'button', {
      type: 'button', text, disabled, 'data-action': id, 'data-workspace-entry': 'sidebar',
      onClick: () => { menu = null; invoke(); },
    });
    return el(doc, 'div', { className: 'nav-group-acts' }, [
      el(doc, 'button', { type: 'button', className: 'icon', title: '添加项目或分组',
        'aria-label': '添加项目或分组', 'aria-expanded': String(menu === root), onClick: () => open(root),
      }, [icon(doc, 'plus')]),
      menu === root ? el(doc, 'div', { className: 'ws-menu ws-add-menu', onKeyDown: e => {
        if (e.key === 'Escape') open(null);
      } }, [
        action('添加本地项目', 'workspace.add', handlers.addWorkspace),
        el(doc, 'button', { type: 'button', text: '新建分组', 'data-new-group': 'true', onClick: () => edit(doc) }),
        action('从 Orca 同步', 'workspace.orca.preview', handlers.previewOrcaWorkspaces),
      ]) : null,
    ]);
  }

  function move(key, target, before) {
    const from = groups.find(g => g.keys.includes(key));
    if (!from || key === before) return;
    from.keys.splice(from.keys.indexOf(key), 1);
    target.keys.splice(before ? target.keys.indexOf(before) : target.keys.length, 0, key);
    target.collapsed = false;
    save();
  }

  function draggable(value) {
    return { draggable: 'true', onDragStart(e) {
      dragging = value;
      e.dataTransfer.setData('text/plain', 'project');
    }, onDragEnd() { dragging = null; } };
  }

  function dropTarget(group, before) {
    const accepts = () => dragging && (typeof dragging === 'string' || (!before && dragging !== group));
    return {
      onDragOver(e) {
        if (!accepts()) return;
        e.preventDefault();
        e.currentTarget.classList.add('ws-drop');
      },
      onDragLeave(e) { e.currentTarget.classList.remove('ws-drop'); },
      onDrop(e) {
        if (!accepts()) return;
        e.preventDefault();
        e.currentTarget.classList.remove('ws-drop');
        const source = dragging;
        dragging = null;
        if (typeof source === 'string') return move(source, group, before);
        groups.splice(groups.indexOf(source), 1);
        groups.splice(groups.indexOf(group), 0, source);
        save();
      },
    };
  }

  function list(doc, projects, row, icon) {
    const repos = new Map();
    for (const project of projects) {
      const key = project.repoKey ?? project.rootBindingId;
      if (!repos.has(key)) repos.set(key, []);
      repos.get(key).push(project);
    }
    // 从旧的分支级布局迁移。若分支分散，优先采用第一个自定义组的位置。
    const roots = new Map(projects.map(p => [p.rootBindingId, p.repoKey ?? p.rootBindingId]));
    const known = new Set();
    for (const group of groups) {
      group.keys = group.keys.map(k => roots.get(k) ?? k).filter(k => !known.has(k) && known.add(k));
    }
    for (const key of repos.keys()) if (!known.has(key)) root.keys.push(key);
    const children = [];
    const button = (text, title, onClick, disabled = false) => el(doc, 'button', {
      type: 'button', text, title, 'aria-label': title, onClick, disabled,
    });
    if (editor) {
      const input = el(doc, 'input', { 'aria-label': '分组名称', placeholder: '分组名称', maxlength: '32', value: editor.value,
        onInput: () => { editor.value = input.value; }, onKeyDown: e => {
          if (e.key === 'Enter' && !e.isComposing) submit();
          if (e.key === 'Escape') open(null);
        },
      });
      function submit() {
        const name = input.value.trim();
        if (!name || groups.some(g => g !== editor.group && g.name === name)) {
          warn('请输入不重复的分组名称。');
          redraw();
          return;
        }
        if (editor.group) editor.group.name = name;
        else groups.splice(groups.length - 1, 0, newGroup(name));
        editor = null;
        save();
      }
      children.push(el(doc, 'div', { className: 'ws-editor' }, [input,
        button('保存', '保存分组', submit), button('取消', '取消编辑', () => open(null))]));
    }

    function header(target, title, badge, collapsed, toggle, drop) {
      const more = button('•••', `管理 ${title}`, () => open(target));
      more.className = 'ws-more';
      more.setAttribute('aria-expanded', String(menu === target));
      return el(doc, 'div', { className: 'ws-heading', ...draggable(target), ...drop,
        onContextMenu: e => { e.preventDefault(); open(target); },
      }, [el(doc, 'button', { type: 'button', title, className: 'ws-toggle', 'aria-expanded': String(!collapsed),
        onClick: toggle }, [badge, el(doc, 'span', { text: title })]), more]);
    }

    function orderButtons(items, item) {
      const index = items.indexOf(item);
      const swap = delta => {
        const next = items[index + delta];
        const parent = typeof item === 'string' ? groups.find(g => g.keys.includes(item)).keys : groups;
        const a = parent.indexOf(item), b = parent.indexOf(next);
        [parent[a], parent[b]] = [parent[b], parent[a]];
        save();
      };
      return [button('上移', '上移', () => swap(-1), index === 0), button('下移', '下移', () => swap(1), index === items.length - 1)];
    }

    function renderProjects(group) {
      const visible = group.keys.filter(key => repos.has(key));
      for (const key of visible) {
        const branches = repos.get(key);
        const main = branches.find(p => p.rootBindingId === key) ?? branches[0];
        const name = main.repoName || main.label;
        const badge = el(doc, 'span', { className: 'ws-avatar', 'aria-hidden': 'true',
          text: Array.from(name).slice(0, 2).join('').toUpperCase() });
        const nodes = [header(key, name, badge, folded.has(key), () => {
          if (folded.has(key)) folded.delete(key); else folded.add(key);
          save();
        }, dropTarget(group, key))];
        if (menu === key) {
          nodes.push(el(doc, 'div', { className: 'ws-menu' }, [
            ...orderButtons(visible, key),
            ...groups.filter(g => g !== group).map(g => button(g === root ? '移到顶层' : `移到 ${g.name}`,
              `移到 ${g.name}`, () => move(key, g))),
            button('新建分组', '新建分组', () => edit(doc)),
          ]));
        }
        if (!folded.has(key)) nodes.push(...branches.map(row));
        children.push(el(doc, 'div', { className: group === root ? 'ws-project' : 'ws-project ws-nested',
          'data-repository': key }, nodes));
      }
    }
    renderProjects(root);
    for (const group of groups.slice(0, -1)) {
      children.push(header(group, group.name, icon(doc, 'group'), group.collapsed, () => {
        group.collapsed = !group.collapsed;
        save();
      }, dropTarget(group)));
      if (menu === group) children.push(el(doc, 'div', { className: 'ws-menu' }, [
        ...orderButtons(groups.slice(0, -1), group),
        button('重命名', '重命名分组', () => edit(doc, group)),
        button('解散分组', '项目移到顶层', () => {
          root.keys.push(...group.keys);
          groups.splice(groups.indexOf(group), 1);
          save();
        }),
      ]));
      if (!group.collapsed) renderProjects(group);
    }
    if (!projects.length) children.push(el(doc, 'p', { className: 'side-ws-empty', text: '暂无工作区' }));
    return el(doc, 'div', { className: 'side-ws-list', 'data-sidebar-workspaces': projects.length ? 'true' : 'empty',
      onKeyDown: e => { if (e.key === 'Escape' && menu) open(null); },
    }, children);
  }
  return { actions, list, outsideClick, rootDrop: dropTarget(root) };
}
