import { el, button, choose, plainError } from './settingRows.js';

/** Native, labelled note menus. Missing saved paths remain visible until explicitly removed. */
export function noteChoices(vault, initial = [], { multiple = false, label = 'Source note' } = {}) {
  const element = el('fieldset', 'note-choices'), list = el('div'), status = el('small'); status.setAttribute('role', 'status');
  let paths = [...new Set(initial.filter(Boolean))], available = [], loaded = false;
  const menu = choose([['', 'Loading notes…']], '', () => {}); menu.setAttribute('aria-label', label);
  const wrap = el('label'); wrap.append(el('span', null, label), menu);
  const add = button('Add source note', () => {
    if (menu.value && !paths.includes(menu.value)) { paths.push(menu.value); render(); menu.focus(); }
  });
  const retry = button('Reload notes', load);
  function render() {
    const current = multiple ? menu.value : paths[0] || '';
    const options = multiple ? available.filter(p => !paths.includes(p)) : [...new Set([...available, ...paths])];
    menu.replaceChildren();
    for (const [value, text] of [['', multiple ? 'Choose a note…' : 'No source note'], ...options.map(p => [p, available.includes(p) ? p : `${p} (unavailable)`])]) {
      const option = el('option', null, text); option.value = value; menu.append(option);
    }
    menu.value = options.includes(current) ? current : '';
    menu.disabled = !loaded; add.disabled = !loaded || !menu.value;
    list.replaceChildren();
    if (multiple) for (const p of paths) {
      const row = el('div', 'instruction-actions');
      const remove = button('Remove', () => { paths = paths.filter(path => path !== p); render(); menu.focus(); });
      remove.setAttribute('aria-label', `Remove source ${p}`);
      row.append(el('span', null, available.includes(p) || !loaded ? p : `${p} (unavailable)`), remove); list.append(row);
    }
  }
  menu.addEventListener('change', () => {
    if (multiple) add.disabled = !menu.value;
    else { paths = menu.value ? [menu.value] : []; element.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  async function load() {
    status.textContent = 'Loading notes…'; retry.disabled = true;
    try {
      const found = [];
      const walk = nodes => { for (const node of nodes || []) {
        if (node.kind === 'dir') walk(node.children);
        else if (/\.(md|markdown)$/i.test(node.path)) found.push(node.path);
      } };
      if (!vault?.tree) throw new Error('Note picker unavailable');
      walk(await vault.tree()); available = found.sort((a, b) => a.localeCompare(b)); loaded = true;
      status.textContent = available.length ? '' : 'No markdown notes in this vault.'; render();
    } catch (error) { status.textContent = `Could not load notes: ${plainError(error)}. Saved sources are kept.`; }
    finally { retry.disabled = false; }
  }
  element.append(list, wrap); if (multiple) element.append(add); element.append(status, retry);
  render(); load();
  return { element, value: () => [...paths] };
}
