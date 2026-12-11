/*
 * The access sheet (plan 03 §5.4): right-click a folder in a shared vault → "Access…". Two lists of ticked groups and
 * people — who can read and write, who can only read — picked, never typed. Main signs the rule and seals
 * the folder's key to the readers (collabAccessIpc.js); everyone else never sees the folder (D8). The tree marks an
 * area folder with a small lock. Only the creator and administrators are offered the sheet.
 */
import { el } from './goalsKit.js';
import { plainError as plain } from './dom.js';


/** One line on the effect: the people named (plus the creator and administrators, who always can) and the groups. */
export function summary(state, read, write) {
  const always = new Set(state.people.filter((p) => p.administrator || p.you).map((p) => p.id));
  const named = (list, kind) => [...list].filter((w) => w.startsWith(`${kind}:`)).map((w) => w.slice(kind.length + 1));
  const people = (list) => new Set([...always, ...named(list, 'person')]).size;
  const groups = (list) => named(list, 'group').length;
  const part = (n, g) => `${n} ${n === 1 ? 'person' : 'people'}${g ? ` and ${g} ${g === 1 ? 'group' : 'groups'}` : ''}`;
  const all = new Set([...read, ...write]);
  return `${part(people(all), groups(all))} can read, ${part(people(write), groups(write))} can write.`;
}

const options = (state) => [
  ...state.groups.map((g) => ({ id: `group:${g.id}`, label: g.name, tag: 'group' })),
  ...state.people.map((p) => ({ id: `person:${p.id}`, label: p.name, tag: p.you ? 'you' : p.administrator ? 'administrator' : '', always: p.administrator || p.you })),
];

function listBox(title, opts, chosen, onChange) {
  const box = el('fieldset', 'acc-list');
  box.append(el('legend', null, title));
  for (const o of opts) {
    const row = el('label', 'acc-row');
    const tick = el('input'); tick.type = 'checkbox'; tick.checked = chosen.has(o.id) || (o.always && o.id.startsWith('person:'));
    tick.disabled = Boolean(o.always);
    tick.addEventListener('change', () => { if (tick.checked) chosen.add(o.id); else chosen.delete(o.id); onChange(); });
    row.append(tick, el('span', 'acc-name', o.label), el('span', 'acc-tag', o.tag));
    box.append(row);
  }
  if (!opts.length) box.append(el('p', 'acc-none', 'Nobody else yet'));
  return box;
}

/** Opens the sheet for `folder`. Resolves true when the rule changed (so the tree can redraw its locks). */
export async function openAccessSheet({ api, folder, setStatus }) {
  let state = await api.collab.access();
  if (!state?.canManage) { setStatus?.('Only the creator or an administrator can change who can open folders'); return false; }
  const area = state.areas.find((a) => a.folder === folder) || null;
  const name = folder.split('/').pop();
  const write = new Set(area?.write || []), read = new Set(area?.read || []);
  return new Promise((resolve) => {
    let changed = false;
    const dialog = el('dialog', 'settings-dialog acc-sheet');
    const head = el('header', 'settings-head');
    head.append(el('h3', null, `Access · ${name}`));
    const shut = el('button', 'settings-icon settings-close', '×'); shut.type = 'button'; shut.setAttribute('aria-label', 'Close');
    head.append(shut);
    const form = el('form', 'settings-scroll acc-form'); form.noValidate = true;
    const opts = options(state), line = el('p', 'acc-summary'), error = el('p', 'acc-error'); error.setAttribute('role', 'alert');
    const strict = el('input'); strict.type = 'checkbox'; strict.checked = Boolean(area?.strict);
    const strictRow = el('label', 'acc-row'); strictRow.append(strict, el('span', 'acc-name', 'Administrators need to be listed'));
    const sync = () => { line.textContent = summary(state, read, write); };
    form.append(listBox('Can read and write', opts, write, sync), listBox('Can read', opts, read, sync), strictRow,
      el('p', 'acc-else', 'Everyone else: no access. The folder is hidden from them.'), line, error);
    const actions = el('div', 'g-ask-actions');
    const cancel = el('button', 'g-secondary', 'Cancel'); cancel.type = 'button';
    const save = el('button', 'settings-save', 'Save'); save.type = 'submit';
    if (area) {
      const off = el('button', 'g-secondary', 'Remove access rule'); off.type = 'button';
      off.addEventListener('click', async () => { try { await api.collab.accessRemove(area.id); changed = true; close(); } catch (e) { error.textContent = plain(e); } });
      actions.append(off);
    }
    actions.append(cancel, save); form.append(actions); dialog.append(head, form); document.body.append(dialog);
    const close = () => { if (dialog.open) dialog.close(); dialog.remove(); resolve(changed); };
    shut.addEventListener('click', close); cancel.addEventListener('click', close); dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); save.disabled = true;
      try {
        await api.collab.accessSave({ id: area?.id ?? null, folder, name: area?.name || name, write: [...write], read: [...read].filter((r) => !write.has(r)), strict: strict.checked });
        changed = true; setStatus?.(`Access to “${name}” saved`); close();
      } catch (err) { error.textContent = plain(err); save.disabled = false; }
    });
    sync(); dialog.showModal();
  });
}

/** Marks the area folders in the tree with a lock; `refresh()` re-reads them (after a save, a vault change or focus). */
export function areaLocks({ tree, api }) {
  let folders = new Set(), canManage = false;
  const paint = () => {
    for (const row of tree.root.querySelectorAll('.row[data-kind="dir"]')) {
      const on = folders.has(row.dataset.path);
      if (on) { row.dataset.area = 'true'; row.title = `${row.dataset.path} · restricted`; } else { delete row.dataset.area; }
    }
  };
  const render = tree.render.bind(tree);
  tree.render = () => { render(); paint(); };
  const refresh = async () => {
    try { const s = await api.collab.access(); folders = new Set((s?.areas || []).map((a) => a.folder)); canManage = Boolean(s?.canManage); } catch { folders = new Set(); canManage = false; }
    paint();
  };
  window.addEventListener('focus', refresh);
  refresh();
  return { refresh, canManage: () => canManage, isArea: (p) => folders.has(p) };
}
