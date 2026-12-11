import { el } from './settingRows.js';

/** Settings → Plugins: each plugin with a switch, what it may ask of the app, and any error. */
export async function pluginsPage(plugins, { onChange }) {
  const page = el('div', 'plugins-page');
  const note = el('p', 'plugins-note', 'Manage installed plugins and review their permissions.');
  const list = el('div', 'plugins-list');
  page.append(note, list);
  const draw = (items) => {
    list.replaceChildren();
    if (!items.length) list.append(el('p', null, 'No plugins are installed.'));
    for (const p of items) {
      const row = el('label', 'plugin-row');
      const box = document.createElement('input'); box.type = 'checkbox'; box.checked = p.enabled; box.disabled = !!p.error && !p.enabled;
      const text = el('span', 'plugin-text');
      text.append(el('strong', null, `${p.name}${p.version ? ` ${p.version}` : ''}`), el('small', null, p.description || ''));
      if (p.permissions.length) text.append(el('small', 'plugin-permissions', `Permissions: ${p.permissions.map(x => x.text.toLowerCase()).join('; ')}`));
      if (p.error) text.append(el('small', 'plugin-error', p.error));
      box.addEventListener('change', async () => {
        box.disabled = true;
        try { const r = await plugins.setEnabled(p.id, box.checked); await onChange(r); const next = await plugins.list(); draw(next.plugins); }
        catch (e) { box.checked = !box.checked; text.append(el('small', 'plugin-error', String(e.message || e))); box.disabled = false; }
      });
      row.append(box, text); list.append(row);
    }
  };
  draw((await plugins.list()).plugins);
  return page;
}
