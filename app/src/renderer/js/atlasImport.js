/*
 * Import a file into the atlas (plan 02 §5.7): the file is chosen in main's dialog; a table gets a short mapping
 * sheet — which column is the name, the place (latitude and longitude, or country and city), the date — chosen from
 * menus of its own headers, with a live count of how many rows will land on the map and how many cannot.
 * Map files (GeoJSON, KML, GPX) need no mapping.
 */
import { el } from './explorerItems.js';
import { plainError as plain } from './dom.js';

const FIELDS = [['title', 'Name'], ['lat', 'Latitude'], ['lon', 'Longitude'], ['country', 'Country'], ['place', 'City or place'], ['when', 'Date or year']];

export async function importIntoAtlas({ api, atlasPath, setStatus }) {
  let picked;
  try { picked = await api.atlas.pickImport(); } catch (e) { setStatus(plain(e)); return null; }
  if (!picked) return null;
  return new Promise((resolve) => {
    const dialog = el('dialog', 'settings-dialog atlas-import');
    const head = el('header', 'settings-head');
    const shut = el('button', 'settings-icon settings-close', '×'); shut.type = 'button'; shut.setAttribute('aria-label', 'Close');
    head.append(el('h3', null, `Import “${picked.name}”`), shut);
    const form = el('form', 'settings-scroll atlas-import-form'); form.noValidate = true;
    const nameLabel = el('label', null, 'Layer name'); const name = el('input'); name.value = picked.name.replace(/\.[^.]+$/, ''); name.maxLength = 120; nameLabel.append(name);
    form.append(nameLabel);
    const selects = {};
    let sheet = picked.sheets?.[0]?.name;
    const grid = el('div', 'atlas-import-grid');
    const sheetLabel = el('label', null, 'Sheet'); const sheetSelect = el('select');
    if (picked.kind === 'table') {
      for (const s of picked.sheets) { const o = el('option', null, `${s.name} · ${s.count} rows`); o.value = s.name; sheetSelect.append(o); }
      sheetLabel.append(sheetSelect); if (picked.sheets.length > 1) form.append(sheetLabel);
      for (const [key, label] of FIELDS) { const l = el('label', null, label); const s = el('select'); selects[key] = s; l.append(s); grid.append(l); }
      form.append(grid);
    }
    const count = el('p', 'atlas-import-count'); count.setAttribute('role', 'status');
    const unplaced = el('p', 'atlas-import-unplaced');
    const actions = el('div', 'join-vault-actions');
    const cancel = el('button', null, 'Cancel'); cancel.type = 'button';
    const ok = el('button', 'settings-save', 'Import'); ok.type = 'submit';
    actions.append(cancel, ok);
    form.append(count, unplaced, actions);
    dialog.append(head, form); document.body.append(dialog);

    const headers = () => picked.sheets.find((s) => s.name === sheet)?.headers || [];
    const fill = (suggestion) => {
      for (const [key] of FIELDS) {
        const s = selects[key]; s.replaceChildren(el('option', null, '—'));
        s.firstChild.value = '';
        for (const h of headers()) { const o = el('option', null, h); o.value = h; s.append(o); }
        s.value = suggestion?.[key] || '';
      }
    };
    const mapping = () => ({ ...Object.fromEntries(FIELDS.map(([k]) => [k, selects[k].value || null])), properties: headers() });
    let ticket = 0;
    const preview = async () => {
      if (picked.kind === 'geo') { count.textContent = `${picked.count} features${picked.faults.length ? ` · ${picked.faults.length} could not be read` : ''}`; return; }
      const mine = ++ticket;
      try {
        const r = await api.atlas.importPreview({ token: picked.token, sheet, mapping: mapping() });
        if (mine !== ticket) return;
        const parts = [`${r.placed} on the map`];
        if (r.counts.city) parts.push(`${r.counts.city} at city level`);
        if (r.counts.country) parts.push(`${r.counts.country} at country level`);
        count.textContent = parts.join(' · ');
        unplaced.textContent = r.unplacedCount ? `${r.unplacedCount} not placed${r.unplaced.length ? `: ${r.unplaced.slice(0, 5).map((u) => `row ${u.row}${u.title ? ` (${u.title})` : ''}`).join(', ')}${r.unplacedCount > 5 ? '…' : ''}` : ''}` : '';
        ok.disabled = r.placed === 0;
      } catch (e) { if (mine === ticket) { count.textContent = plain(e); unplaced.textContent = ''; ok.disabled = true; } }
    };
    if (picked.kind === 'table') { fill(picked.suggestion); for (const s of Object.values(selects)) s.addEventListener('change', preview); }
    sheetSelect.addEventListener('change', () => { sheet = sheetSelect.value; fill(null); preview(); });
    preview();

    let result = null;
    const close = () => dialog.close();
    shut.addEventListener('click', close); cancel.addEventListener('click', close);
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); ok.disabled = true;
      try {
        result = await api.atlas.importCommit({ token: picked.token, path: atlasPath, sheet, mapping: picked.kind === 'table' ? mapping() : null, name: name.value.trim() });
        setStatus(`${result.layer.features.length} placed${result.unplaced ? ` · ${result.unplaced} could not be placed` : ''}`);
        close();
      } catch (err) { count.textContent = plain(err); ok.disabled = false; }
    });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result?.layer || null); });
    dialog.showModal(); name.focus();
  });
}
