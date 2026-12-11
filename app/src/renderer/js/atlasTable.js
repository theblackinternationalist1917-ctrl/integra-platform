/*
 * A layer's table (plan 02 §5.4), in a split below the map: one row per feature, a column per property, sortable,
 * with a filter that also filters what the map shows. Click a row to fly there; edit a cell in place — a drawn
 * layer's feature changes directly, an imported one gets an annotation (its snapshot is never edited).
 */
import { el } from './explorerItems.js';

const MAX_ROWS = 2000;
const valueText = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

export function atlasTable({ host, api, getAtlas, atlasMap, draw, setStatus, reveal }) {
  const box = el('section', 'atlas-table'); box.hidden = true;
  const head = el('div', 'atlas-table-head');
  const title = el('span', 'atlas-table-title');
  const filter = el('input', 'atlas-table-filter'); filter.placeholder = 'Filter'; filter.setAttribute('aria-label', 'Filter rows');
  const shut = el('button', 'atlas-table-close', '×'); shut.type = 'button'; shut.setAttribute('aria-label', 'Close table');
  head.append(title, filter, shut);
  const scroller = el('div', 'atlas-table-scroll');
  const table = el('table'); scroller.append(table);
  box.append(head, scroller); host.append(box);
  let layer = null, sortKey = 'title', sortDir = 1;

  const columns = () => {
    const keys = new Set(['title']);
    for (const f of layer.features.slice(0, 500)) for (const k of Object.keys(f.properties || {})) if (!/^(fid|layer|kind|from|to|annotated)$/.test(k)) keys.add(k);
    return [...keys].slice(0, 30);
  };
  const matches = (f, q) => !q || Object.values(f.properties || {}).some((v) => valueText(v).toLowerCase().includes(q));

  let bases = new Map(); // map layer id -> its own filter, captured when the table opens
  function applyFilter() {
    if (!layer) return;
    const q = filter.value.trim().toLowerCase();
    const ids = q ? layer.features.filter((f) => matches(f, q)).map((f) => f.id) : null;
    for (const [id, base] of bases) {
      if (!atlasMap.map.getLayer(id)) continue;
      atlasMap.map.setFilter(id, ids ? ['all', ...(base ? [base] : []), ['in', ['get', 'fid'], ['literal', ids]]] : base || null);
    }
  }

  async function save(feature, key, value) {
    if (layer.kind === 'drawn') {
      const next = { ...feature, properties: { ...feature.properties, [key]: value } };
      await draw.commit(layer, { put: [next] });
    } else {
      if (key !== 'title' && key !== 'note') { setStatus('Imported values stay as the source gave them; add a note instead'); render(); return; }
      await api.atlas.annotate({ path: getAtlas().path, key: `${layer.id}:${feature.id}`, fields: { title: key === 'title' ? value : feature.properties.title, note: key === 'note' ? value : feature.properties.note } });
      feature.properties = { ...feature.properties, [key]: value, annotated: true };
      atlasMap.refreshData();
    }
  }

  function render() {
    if (!layer) return;
    const cols = columns();
    const q = filter.value.trim().toLowerCase();
    const rows = layer.features.filter((f) => matches(f, q)).sort((a, b) => valueText(a.properties?.[sortKey]).localeCompare(valueText(b.properties?.[sortKey]), undefined, { numeric: true }) * sortDir);
    title.textContent = `${layer.name} · ${rows.length}${rows.length !== layer.features.length ? ` of ${layer.features.length}` : ''}`;
    const thead = el('thead'); const hr = el('tr');
    for (const c of cols) {
      const th = el('th', null, c === 'title' ? 'Name' : c); th.dataset.sorted = c === sortKey ? (sortDir > 0 ? 'up' : 'down') : '';
      th.addEventListener('click', () => { sortDir = c === sortKey ? -sortDir : 1; sortKey = c; render(); });
      hr.append(th);
    }
    thead.append(hr);
    const tbody = el('tbody');
    for (const f of rows.slice(0, MAX_ROWS)) {
      const tr = el('tr'); tr.dataset.id = f.id;
      for (const c of cols) {
        const td = el('td', null, valueText(f.properties?.[c]));
        const editable = layer.kind === 'drawn' || c === 'title' || c === 'note';
        if (editable) {
          td.contentEditable = 'plaintext-only'; td.spellcheck = false;
          let sent = valueText(f.properties?.[c]); // what was last written; blur, focusout and change may all fire
          const commit = () => { const v = td.textContent; if (v === sent) return; sent = v; save(f, c, v).catch((e) => { sent = null; setStatus(String(e.message || e)); }); };
          for (const type of ['blur', 'focusout', 'change']) td.addEventListener(type, commit);
          td.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); td.blur(); } });
        }
        tr.append(td);
      }
      tr.addEventListener('click', (e) => { if (e.target.isContentEditable && document.activeElement === e.target) return; reveal(`feature=${layer.id}:${f.id}`); });
      tbody.append(tr);
    }
    table.replaceChildren(thead, tbody);
    if (rows.length > MAX_ROWS) scroller.append(el('p', 'atlas-table-more', `First ${MAX_ROWS} rows shown; filter to find the rest`));
  }

  filter.addEventListener('input', () => { render(); applyFilter(); });
  shut.addEventListener('click', () => close());
  function open(target) {
    if (layer) { filter.value = ''; applyFilter(); }
    layer = target; box.hidden = false;
    bases = new Map(['area', 'area-edge', 'line', 'line-label', 'point', 'point-label'].map((part) => `atlas:${target.id}:${part}`).filter((id) => atlasMap.map.getLayer(id)).map((id) => [id, atlasMap.map.getFilter(id)]));
    filter.value = ''; render(); applyFilter(); requestAnimationFrame(() => atlasMap.map.resize()); }
  function close() { if (layer) { filter.value = ''; applyFilter(); } layer = null; box.hidden = true; requestAnimationFrame(() => atlasMap?.map.resize()); }
  return { open, close, render: () => render(), get layerId() { return layer?.id || null; }, element: box };
}
