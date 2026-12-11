/*
 * The atlas's layers panel (plan 02 §5.4): one row per layer — eye, colour, name, count — top first, as the map
 * draws them. Click a row to draw on that layer; drag rows to reorder; `+` adds a layer; right-click for Rename,
 * Show/Hide, Copy link and Add to quick note. Order, names and visibility are saved to atlas.json.
 */
import { el } from './explorerItems.js';
import { menu } from './contextMenu.js';
import { addToQuickNote } from './refsMake.js';
import { LAYER_COLOURS } from './atlasStyle.js';
import { plainError } from './dom.js';

const EYE = 'M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z M12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z';
const EYE_OFF = 'M3 3l18 18 M10.6 6.1A9.8 9.8 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-2.6 3.3 M6.2 7.6A16 16 0 0 0 2.5 12s3.5 6 9.5 6a9.5 9.5 0 0 0 3.9-.8';
const svg = (d) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); s.append(p); return s; };

export function atlasLayers({ host, api, getAtlas, atlasMap, askText, setStatus, onActive, onImport = () => {}, onTable = () => {}, onRefreshed = null }) {
  const box = el('aside', 'atlas-layers');
  const head = el('div', 'atlas-layers-head');
  const heading = el('span', 'atlas-layers-label', 'Layers');
  const add = el('button', 'atlas-layers-add', '+'); add.type = 'button'; add.title = 'New layer'; add.setAttribute('aria-label', 'New layer');
  head.append(heading, add);
  const list = el('div', 'atlas-layers-list'); list.setAttribute('role', 'list');
  box.append(head, list);
  host.append(box);
  let active = null, dragging = null;

  const save = () => api.atlas.saveManifest({ path: getAtlas().path, layers: getAtlas().layers.map((l) => ({ id: l.id, name: l.name, visible: l.visible, color: l.color })) })
    .catch((e) => setStatus(String(e.message || e)));

  function render() {
    const atlas = getAtlas();
    if (!active || !atlas.layers.some((l) => l.id === active)) active = atlas.layers.find((l) => l.kind === 'drawn')?.id || null;
    list.replaceChildren(...atlas.layers.map((layer, i) => {
      const row = el('div', 'atlas-layer'); row.setAttribute('role', 'listitem'); row.draggable = true;
      row.dataset.active = String(layer.id === active); row.dataset.hidden = String(!layer.visible);
      const eye = el('button', 'atlas-layer-eye'); eye.type = 'button'; eye.title = layer.visible ? 'Hide' : 'Show'; eye.append(svg(layer.visible ? EYE : EYE_OFF));
      const swatch = el('span', 'atlas-layer-swatch'); swatch.style.background = layer.color || LAYER_COLOURS[i % LAYER_COLOURS.length];
      const name = el('span', 'atlas-layer-name', layer.name);
      const count = el('span', 'atlas-layer-count', String(layer.features.length));
      row.append(eye, swatch, name, count);
      if (layer.doubles?.length || layer.faults?.length) row.append(el('span', 'atlas-layer-flag', '!'));
      row.title = [layer.doubles?.length ? `${layer.doubles.length} edited by two people — open the feature to choose` : '', layer.faults?.length ? `${layer.faults.length} lines not understood (kept as they are)` : ''].filter(Boolean).join('\n') || layer.name;
      eye.addEventListener('click', (e) => { e.stopPropagation(); layer.visible = !layer.visible; atlasMap.setVisible(layer.id, layer.visible); render(); save(); });
      row.addEventListener('click', () => { active = layer.id; render(); onActive(layer); });
      row.addEventListener('dblclick', () => rename(layer));
      row.addEventListener('contextmenu', (e) => { e.preventDefault(); layerMenu(layer, e.clientX, e.clientY); });
      row.addEventListener('dragstart', () => { dragging = layer.id; row.classList.add('is-dragging'); });
      row.addEventListener('dragend', () => { dragging = null; row.classList.remove('is-dragging'); });
      row.addEventListener('dragover', (e) => { if (dragging && dragging !== layer.id) { e.preventDefault(); row.classList.add('is-drop'); } });
      row.addEventListener('dragleave', () => row.classList.remove('is-drop'));
      row.addEventListener('drop', (e) => {
        e.preventDefault(); row.classList.remove('is-drop');
        const layers = getAtlas().layers, from = layers.findIndex((l) => l.id === dragging), to = layers.findIndex((l) => l.id === layer.id);
        if (from < 0 || to < 0) return;
        layers.splice(to, 0, layers.splice(from, 1)[0]);
        atlasMap.setLayers(layers); render(); save();
      });
      return row;
    }));
  }

  async function rename(layer) {
    const name = await askText('Layer name', layer.name);
    if (!name || name === layer.name) return;
    layer.name = name; render(); save();
  }

  function layerMenu(layer, x, y) {
    const link = `[[${getAtlas().path.split('/').pop()}#layer=${layer.id}|${layer.name.replace(/[[\]|]/g, '')}]]`;
    menu(x, y, [
      { label: 'Draw on this layer', disabled: layer.kind !== 'drawn', run: () => { active = layer.id; render(); onActive(layer); } },
      { label: 'Rename…', run: () => rename(layer) },
      { label: 'Table', run: () => onTable(layer) },
      ...(layer.kind === 'data' ? [{ label: 'Refresh from source…', run: () => refresh(layer) }] : []),
      { label: 'Export as GeoJSON…', run: () => exportAs(layer, 'geojson') },
      { label: 'Export as CSV…', run: () => exportAs(layer, 'csv') },
      { label: 'Export as KML…', run: () => exportAs(layer, 'kml') },
      { label: layer.visible ? 'Hide' : 'Show', run: () => { layer.visible = !layer.visible; atlasMap.setVisible(layer.id, layer.visible); render(); save(); } },
      '-',
      { label: 'Copy link', run: () => { navigator.clipboard.writeText(link); setStatus('Link copied'); } },
      { label: 'Add to quick note…', run: () => addToQuickNote({ api, setStatus }, [`- ${link}`], x, y) },
    ]);
  }

  async function refresh(layer) {
    const plain = plainError;
    try {
      setStatus(`Checking ${layer.name}…`);
      const diff = await api.atlas.refresh({ path: getAtlas().path, layer: layer.id });
      const summary = `${diff.added} new, ${diff.changed} changed, ${diff.gone} gone`;
      if (!diff.added && !diff.changed && !diff.gone) { setStatus(`${layer.name} is up to date`); return; }
      const answer = await askText(`${summary} — type yes to update`, '');
      if (!/^y(es)?$/i.test(answer)) { setStatus('Left as it was'); return; }
      await api.atlas.refresh({ path: getAtlas().path, layer: layer.id, apply: true });
      onRefreshed?.();
      setStatus(`${layer.name}: ${summary}`);
    } catch (e) { setStatus(plain(e)); }
  }

  async function exportAs(layer, fmt) {
    try { const done = await api.atlas.exportLayer({ path: getAtlas().path, layer: layer.id, format: fmt }); if (done) setStatus(`Exported ${done.count} features`); }
    catch (e) { setStatus(plainError(e)); }
  }

  add.addEventListener('click', () => {
    const r = add.getBoundingClientRect();
    menu(r.left, r.bottom + 4, [{ label: 'New layer…', run: () => newLayer() }, { label: 'Import a file…', run: () => onImport() }]);
  });
  async function newLayer() {
    const name = await askText('New layer', '');
    if (!name) return;
    try {
      const layer = await api.atlas.addLayer({ path: getAtlas().path, name });
      getAtlas().layers.unshift({ ...layer, features: [], faults: [], doubles: [] });
      active = layer.id; atlasMap.setLayers(getAtlas().layers); render(); onActive(getAtlas().layers[0]);
      api.atlas.saveManifest({ path: getAtlas().path, layers: getAtlas().layers.map((l) => ({ id: l.id })) }).catch(() => {});
    } catch (e) { setStatus(String(e.message || e)); }
  }

  return { render, element: box, active: () => getAtlas().layers.find((l) => l.id === active) || null };
}
