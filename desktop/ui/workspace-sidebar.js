import { el } from './commands.js';

// 仅保存界面偏好：组名、折叠状态和稳定的绑定键。绝不保存项目快照、目录或服务数据。
const LAYOUT_KEY = 'baton.workspace-layout.v1';
const UNGROUPED = '未分组';
const newGroup = name => ({ name, collapsed: false, keys: [] });

function readGroups() {
  try {
    const groups = JSON.parse(globalThis.localStorage?.getItem(LAYOUT_KEY) ?? 'null');
    if (Array.isArray(groups) && groups.at(-1)?.name === UNGROUPED &&
        groups.every(g => typeof g?.name === 'string' && typeof g.collapsed === 'boolean' &&
          Array.isArray(g.keys) && g.keys.every(key => typeof key === 'string'))) {
      const seen = new Set();
      return groups.map(({ name, collapsed, keys }) => ({ name, collapsed,
        keys: keys.filter(key => !seen.has(key) && seen.add(key)) }));
    }
  } catch { /* 存储不可用时仍允许在本次会话整理。 */ }
  return [newGroup(UNGROUPED)];
}

export function createSidebar(redraw, warn) {
  const groups = readGroups();
  const inbox = groups.at(-1);
  let editing = false;
  let dragging = null;
  let draft = '';
  let renaming = null;

  function save() {
    try { globalThis.localStorage.setItem(LAYOUT_KEY, JSON.stringify(groups)); }
    catch { warn('无法保存分组，本次整理仅在当前窗口有效。'); }
    redraw();
  }

  function move(key, target, before) {
    const from = groups.find(g => g.keys.includes(key));
    if (!from || key === before) return;
    from.keys.splice(from.keys.indexOf(key), 1);
    target.keys.splice(before ? target.keys.indexOf(before) : target.keys.length, 0, key);
    target.collapsed = false;
    save();
  }

  function dropTarget(group, before) {
    return {
      onDragOver(event) {
        if (!dragging) return;
        event.preventDefault();
        event.currentTarget.classList.add('ws-drop');
      },
      onDragLeave(event) { event.currentTarget.classList.remove('ws-drop'); },
      onDrop(event) {
        if (!dragging) return;
        event.preventDefault();
        event.currentTarget.classList.remove('ws-drop');
        const key = dragging;
        dragging = null;
        move(key, group, before);
      },
    };
  }

  function toggle(doc) {
    return el(doc, 'button', { type: 'button', className: 'ws-organize', text: editing ? '完成' : '整理',
      title: '整理工作区分组和顺序', 'aria-pressed': String(editing), onClick() {
        editing = !editing;
        draft = '';
        renaming = null;
        redraw();
      } });
  }

  function list(doc, projects, row) {
    const byKey = new Map(projects.map(p => [p.rootBindingId, p]));
    // 缺席的键保留在原位，重新出现时不受服务端列表顺序影响。
    const known = new Set(groups.flatMap(g => g.keys));
    for (const key of byKey.keys()) if (!known.has(key)) inbox.keys.push(key);
    const button = (text, title, onClick, disabled = false) => el(doc, 'button', {
      type: 'button', text, title, 'aria-label': title, onClick, disabled,
    });
    const children = [];
    if (editing) {
      const input = el(doc, 'input', { 'aria-label': '分组名称', placeholder: '分组名称', maxlength: '32', value: draft,
        onInput: () => { draft = input.value; },
        onKeyDown: e => { if (e.key === 'Enter' && !e.isComposing) submit(); },
      });
      function submit() {
        const name = input.value.trim();
        if (!name || groups.some(g => g !== renaming && g.name === name)) {
          warn('请输入不重复的分组名称。');
          redraw();
          return;
        }
        if (renaming) renaming.name = name;
        else groups.splice(groups.length - 1, 0, newGroup(name));
        draft = '';
        renaming = null;
        save();
      }
      children.push(el(doc, 'div', { className: 'ws-tools' }, [input,
        button(renaming ? '保存' : '新建', renaming ? '保存组名' : '新建分组', submit)]));
    }
    groups.forEach((group, i) => {
      const visible = group.keys.filter(key => byKey.has(key));
      if (group === inbox && !visible.length && !editing) return;
      const reorder = delta => {
        groups.splice(i, 1);
        groups.splice(i + delta, 0, group);
        save();
      };
      children.push(el(doc, 'div', { className: 'ws-heading', ...dropTarget(group) }, [
        el(doc, 'button', { type: 'button', title: group.name, 'aria-expanded': String(!group.collapsed),
          text: `${group.name} · ${visible.length}`, onClick: () => { group.collapsed = !group.collapsed; save(); } }),
      ]));
      if (editing && group !== inbox) {
        children.push(el(doc, 'div', { className: 'ws-tools' }, [
          button('上移', `上移分组 ${group.name}`, () => reorder(-1), i === 0),
          button('下移', `下移分组 ${group.name}`, () => reorder(1), i === groups.length - 2),
          button('改名', `重命名 ${group.name}`, () => { renaming = group; draft = group.name; redraw();
            doc.querySelector?.('.ws-tools input')?.select(); }),
          button('解散', '解散分组，工作区移到未分组', () => {
            inbox.keys.push(...group.keys);
            inbox.collapsed = false;
            groups.splice(i, 1);
            if (renaming === group) { renaming = null; draft = ''; }
            save();
          }),
        ]));
      }
      if (group.collapsed) return;
      visible.forEach((key, index) => {
        const project = byKey.get(key);
        const item = row(project);
        item.setAttribute('draggable', 'true');
        item.addEventListener('dragstart', e => { dragging = key; e.dataTransfer.setData('text/plain', 'workspace'); });
        item.addEventListener('dragend', () => { dragging = null; });
        for (const [name, fn] of Object.entries(dropTarget(group, key))) item.addEventListener(name.slice(2).toLowerCase(), fn);
        children.push(item);
        if (!editing) return;
        const select = el(doc, 'select', { 'aria-label': `移动 ${project.label} 到分组`,
          onChange: () => move(key, groups[select.selectedIndex]),
        }, groups.map(g => el(doc, 'option', { text: g.name, selected: g === group })));
        children.push(el(doc, 'div', { className: 'ws-tools' }, [select,
          button('上移', `上移 ${project.label}`, () => move(key, group, visible[index - 1]), index === 0),
          button('下移', `下移 ${project.label}`, () => move(key, group, visible[index + 2]), index === visible.length - 1),
        ]));
      });
    });
    if (!projects.length) children.push(el(doc, 'p', { className: 'side-ws-empty', text: '暂无工作区' }));
    return el(doc, 'div', { className: 'side-ws-list', 'data-sidebar-workspaces': projects.length ? 'true' : 'empty' }, children);
  }
  return { toggle, list };
}
