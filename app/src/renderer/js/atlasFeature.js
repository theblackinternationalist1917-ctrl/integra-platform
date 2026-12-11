/*
 * A feature's card and the atlas's right-click menus (plan 02 §5.4). The card edits title and note in place and
 * saves when a field is left; the menus offer everything else (Connect, Move to layer, Copy link, Add to quick
 * note, Delete). References use the wikilink form plan 07 defines for atlases:
 *   [[<title>.atlas#feature=<layer>:<id>|<label>]]   and   [[<title>.atlas#view=<lon>,<lat>,<zoom>]]
 */
import { el } from './explorerItems.js';
import { menu } from './contextMenu.js';
import { addToQuickNote } from './refsMake.js';

const label = (f) => String(f.properties?.title || '').trim() || (f.properties?.kind === 'connection' ? 'Connection' : f.geometry.type === 'Point' ? 'Point' : f.geometry.type === 'LineString' ? 'Line' : 'Area');
const clean = (s) => String(s).replace(/[[\]|]/g, '').slice(0, 120);
export const featureLink = (atlas, layer, f) => `[[${atlas.path.split('/').pop()}#feature=${layer.id}:${f.id}|${clean(label(f))}]]`;
export const viewLink = (atlas, v) => `[[${atlas.path.split('/').pop()}#view=${v.center[0].toFixed(4)},${v.center[1].toFixed(4)},${v.zoom.toFixed(1)}|${clean(atlas.title)}]]`;

export function atlasFeature({ api, atlasMap, draw, getAtlas, setStatus, refreshPanel }) {
  let popup = null;

  function close() { popup?.remove(); popup = null; }

  /** The card for `target` beside where it was clicked. */
  function open(target, lngLat) {
    close();
    if (!target) return;
    const { layer, feature } = target;
    const editable = true; // drawn features change directly; imported ones through annotations
    const box = el('div', 'atlas-card');
    const title = el('input', 'atlas-card-title'); title.value = feature.properties?.title || ''; title.placeholder = label(feature); title.maxLength = 200; title.readOnly = !editable;
    const note = el('textarea', 'atlas-card-note'); note.value = feature.properties?.note || ''; note.placeholder = editable ? 'Note' : ''; note.rows = 3; note.maxLength = 4000; note.readOnly = !editable;
    const where = el('div', 'atlas-card-where', layer.name);
    box.append(title, note, where);
    const chips = entityChips(feature);
    if (chips) box.append(chips);
    if (layer.kind === 'data') where.textContent = `${layer.name}${feature.properties?.precision ? ` · ${feature.properties.precision} level` : ''}`;
    const save = async () => {
      const next = { ...feature, properties: { ...feature.properties, title: title.value.trim(), note: note.value } };
      if (next.properties.title === (feature.properties?.title || '') && next.properties.note === (feature.properties?.note || '')) return;
      if (!next.properties.note) delete next.properties.note;
      Object.assign(feature, next);
      if (layer.kind === 'data') {
        await api.atlas.annotate({ path: getAtlas().path, key: `${layer.id}:${feature.id}`, fields: { title: next.properties.title, note: next.properties.note || '' } }).catch((e) => setStatus(String(e.message || e)));
        atlasMap.refreshData(); return;
      }
      await draw.commit(layer, { put: [next] }).catch((e) => setStatus(String(e.message || e)));
    };
    title.addEventListener('change', save); note.addEventListener('change', save);
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); title.blur(); } });
    box.addEventListener('contextmenu', (e) => { e.preventDefault(); featureMenu(target, e.clientX, e.clientY); });
    popup = new atlasMap.lib.Popup({ closeButton: false, closeOnClick: true, maxWidth: '260px', className: 'atlas-popup', offset: 10 })
      .setLngLat(lngLat || feature.geometry.coordinates).setDOMContent(box).addTo(atlasMap.map);
    popup.on('close', () => { save(); atlasMap.select(null); });
    if (editable && !feature.properties?.title) setTimeout(() => title.focus(), 0);
  }

  // Same rule as main's entities.js keyOf: one bank spelled two ways across datasets is one entity.
  const keyOf = (name) => String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(plc|ltd|limited|llc|inc|incorporated|corp|corporation|co|company|sa|s a|ag|nv|bv|se|spa|s p a|gmbh|ab|asa|oyj|group|holdings?|the|bank of)\b/g, ' ').replace(/\s+/g, ' ').trim();
  function entityChips(feature) {
    const pairs = Object.entries(feature.properties || {}).filter(([k]) => k.startsWith('entities:')).flatMap(([k, v]) => (Array.isArray(v) ? v : String(v).split(';')).filter(Boolean).map((n) => [k, String(n).trim()]));
    if (!pairs.length) return null;
    const box = el('div', 'atlas-card-entities');
    for (const [prop, name] of pairs.slice(0, 12)) {
      const chip = el('span', 'atlas-chip', name);
      chip.title = `${prop.slice(9)} · show everywhere it appears`;
      chip.addEventListener('click', () => {
        const key = keyOf(name), hits = [];
        for (const layer of getAtlas().layers) for (const f of layer.features) {
          const list = f.properties?.[prop];
          if ((Array.isArray(list) ? list : String(list || '').split(';')).some((n) => keyOf(n) === key)) hits.push({ layer: layer.id, id: f.id });
        }
        atlasMap.highlight(hits);
        setStatus(`${name}: ${hits.length} across ${new Set(hits.map((h) => h.layer)).size} layers`);
      });
      box.append(chip);
    }
    return box;
  }

  function featureMenu(target, x, y, quickNote = null) {
    const { layer, feature } = target;
    const atlas = getAtlas();
    const drawn = atlas.layers.filter((l) => l.kind === 'drawn' && l.id !== layer.id);
    menu(x, y, [
      ...(quickNote ? [{ label: 'Pin a quick note here…', run: quickNote }] : []),
      { label: 'Edit', run: () => open(target) },
      { label: 'Connect to…', run: () => { close(); draw.startConnect(target); }, disabled: feature.geometry.type !== 'Point' },
      ...drawn.map((to) => ({ label: `Move to ${to.name}`, disabled: layer.kind !== 'drawn', run: async () => {
        await draw.commit(to, { put: [feature] }); await draw.commit(layer, { remove: [feature] }); refreshPanel();
      } })),
      '-',
      { label: 'Copy link', run: () => { navigator.clipboard.writeText(featureLink(atlas, layer, feature)); setStatus('Link copied'); } },
      { label: 'Add to quick note…', run: () => addToQuickNote({ api, setStatus }, [`- ${featureLink(atlas, layer, feature)}`], x, y) },
      '-',
      layer.kind === 'drawn'
        ? { label: 'Delete', danger: true, run: () => { close(); draw.remove(target); } }
        : { label: 'Hide', run: async () => { close(); await api.atlas.annotate({ path: atlas.path, key: `${layer.id}:${feature.id}`, fields: { hidden: true } }); layer.features = layer.features.filter((f) => f.id !== feature.id); atlasMap.refreshData(); refreshPanel(); } },
    ]);
  }

  function mapMenu(event, quickNote) {
    const atlas = getAtlas();
    const at = [Number(event.lngLat.lng.toFixed(6)), Number(event.lngLat.lat.toFixed(6))];
    const { x, y } = event.originalEvent;
    const target = atlasMap.hit(event.point);
    if (target) { atlasMap.select(target); featureMenu(target, x, y, quickNote); return; }
    const c = atlasMap.map.getCenter();
    const view = { center: [c.lng, c.lat], zoom: atlasMap.map.getZoom() };
    menu(x, y, [
      ...(quickNote ? [{ label: 'Pin a quick note here…', run: quickNote }, '-'] : []),
      { label: 'Add point here', run: async () => { draw.setTool('point'); atlasMap.map.fire('click', { point: event.point, lngLat: event.lngLat }); draw.setTool('select'); } },
      { label: 'Add label here', run: async () => { draw.setTool('label'); atlasMap.map.fire('click', { point: event.point, lngLat: event.lngLat }); draw.setTool('select'); } },
      '-',
      { label: 'Copy coordinates', run: () => { navigator.clipboard.writeText(`${at[1]}, ${at[0]}`); setStatus('Coordinates copied'); } },
      { label: 'Copy link to this view', run: () => { navigator.clipboard.writeText(viewLink(atlas, view)); setStatus('Link copied'); } },
      { label: 'Add this view to a quick note…', run: () => addToQuickNote({ api, setStatus }, [`- ${viewLink(atlas, view)}`], x, y) },
    ]);
  }

  return { open, close, featureMenu, mapMenu };
}
