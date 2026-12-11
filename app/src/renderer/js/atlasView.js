/*
 * The Atlas view (plan 02 §5.4): the list of the vault's atlases, and one atlas as a map that fills the centre.
 *
 *   ‹  Atlas title  View ▾
 *   layers panel on the left (atlasLayers.js), feature cards on the map (atlasFeature.js)
 *
 * Tap Shift to switch between browsing and freehand drawing. Older drawing tools are in View.
 */
import { bookmarkButton } from './bookmarks.js';
import { atlasLibrary } from './atlasLibrary.js';
import { el } from './explorerItems.js';
import { iconButton } from './goalsKit.js';
import { menu } from './contextMenu.js';
import { createAtlasMap } from './atlasMap.js';
import { atlasDraw, DEFAULT_PEN, isInkTool, TOOLS } from './atlasDraw.js';
import { atlasLayers } from './atlasLayers.js';
import { atlasFeature } from './atlasFeature.js';
import { atlasPins } from './atlasPins.js';
import { atlasTable } from './atlasTable.js';
import { importIntoAtlas } from './atlasImport.js';
import { plainError as plain } from './dom.js';

const LAST = 'integra:atlas:last';

/** A one-field prompt anchored in the view: resolves to the trimmed text, or '' if cancelled. */
function askIn(host) {
  return (title, value = '') => new Promise((resolve) => {
    const form = el('form', 'atlas-ask'); const label = el('label', null, title); const input = el('input'); input.value = value; input.maxLength = 120;
    label.append(input); form.append(label); host.append(form);
    let done = false; const finish = (v) => { if (done) return; done = true; form.remove(); resolve(v.trim()); };
    form.addEventListener('submit', (e) => { e.preventDefault(); finish(input.value); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(''); } });
    const actions = el('div', 'atlas-ask-actions');
    const cancel = el('button', null, 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', () => finish(''));
    const save = el('button', 'atlas-confirm', /^New /i.test(title) ? 'Create' : 'Save'); save.type = 'submit';
    actions.append(cancel, save); form.append(actions);
    input.focus(); input.select();
  });
}

export function atlasView({ api, section, setStatus, pinNotes = Boolean(api.quickNotes) }) {
  const listPage = el('div', 'atlas-list');
  const stage = el('div', 'atlas-stage'); stage.hidden = true;
  const bar = el('div', 'atlas-bar');
  const back = el('button', 'atlas-back', '‹'); back.type = 'button'; back.title = 'All atlases'; back.setAttribute('aria-label', 'All atlases');
  const done = el('button', 'atlas-view-menu atlas-done', 'Done drawing'); done.type = 'button'; done.hidden = true;
  done.title = 'Return to browsing (Shift)';
  done.addEventListener('click', () => changeTool('select'));
  const viewButton = el('button', 'atlas-view-menu', 'View'); viewButton.type = 'button';
  const titleEl = el('span', 'atlas-title');
  const left = el('div', 'atlas-bar-side'); left.append(back, titleEl);
  let bookmarkTarget = null;
  const bookmark = bookmarkButton(() => bookmarkTarget);
  const right = el('div', 'atlas-bar-side is-end'); right.append(done, bookmark, viewButton);
  bar.append(left, right);
  const setCrumb = (text) => { titleEl.textContent = text; };
  const mapHost = el('div', 'atlas-map'); mapHost.tabIndex = 0;
  const frame = el('div', 'atlas-frame'); frame.append(mapHost);
  const ink = el('div', 'atlas-ink'); ink.hidden = true; ink.setAttribute('role', 'group'); ink.setAttribute('aria-label', 'Drawing controls');
  const penButton = iconButton('pen', 'Pen (B) · Hold Space to pan', 'atlas-ink-button');
  const erase = iconButton('eraser', 'Erase stroke (E)', 'atlas-ink-button');
  const undo = iconButton('undo', 'Undo', 'atlas-ink-button');
  const redo = iconButton('redo', 'Redo', 'atlas-ink-button');
  undo.title = api.platform === 'darwin' ? 'Undo (⌘Z)' : 'Undo (Ctrl+Z)';
  redo.title = api.platform === 'darwin' ? 'Redo (⇧⌘Z)' : 'Redo (Ctrl+Y)';
  undo.setAttribute('aria-keyshortcuts', 'Control+Z Meta+Z');
  redo.setAttribute('aria-keyshortcuts', 'Control+Y Control+Shift+Z Meta+Shift+Z');
  const color = el('input', 'atlas-ink-color'); color.type = 'color'; color.value = DEFAULT_PEN.color;
  color.title = 'Pen color'; color.setAttribute('aria-label', color.title);
  const widthLabel = el('label', 'atlas-ink-width', 'Width');
  const width = el('input'); width.type = 'range'; width.min = '1'; width.max = '16'; width.step = '1'; width.value = DEFAULT_PEN.width;
  const readout = el('span', 'atlas-ink-size'); readout.setAttribute('aria-hidden', 'true');
  widthLabel.append(width, readout);
  const tools = el('div', 'atlas-ink-tools'); tools.append(penButton, erase);
  const brush = el('div', 'atlas-ink-brush'); brush.append(color, widthLabel);
  const history = el('div', 'atlas-ink-history'); history.append(undo, redo);
  ink.append(tools, brush, history);
  stage.append(bar, ink, frame);
  section.append(listPage, stage);
  const askText = askIn(stage);
  let atlas = null, atlasMap = null, draw = null, layersPanel = null, features = null, pins = null, table = null;
  let saveTimer = null, opening = 0, layersVisible = false, shiftTap = false;
  const focusMap = () => mapHost.focus();
  const readPen = () => ({ color: color.value, width: Number(width.value) });
  const updatePen = () => {
    readout.textContent = `${width.value} px`;
    width.setAttribute('aria-valuetext', `${width.value} pixels`);
    draw?.setPen(readPen());
  };
  function paintTools() {
    done.hidden = !draw || draw.tool === 'select';
    ink.hidden = !draw || !isInkTool(draw.tool);
    const penActive = draw?.tool === 'freehand';
    penButton.setAttribute('aria-pressed', String(penActive));
    erase.setAttribute('aria-pressed', String(draw?.tool === 'eraser'));
    color.disabled = width.disabled = !penActive;
    undo.disabled = !draw?.canUndo;
    redo.disabled = !draw?.canRedo;
  }
  function changeTool(id) {
    pins?.cancel(); draw?.setTool(id); paintTools(); focusMap();
  }
  penButton.addEventListener('click', () => changeTool('freehand'));
  erase.addEventListener('click', () => changeTool('eraser'));
  undo.addEventListener('click', () => { draw?.undo(); focusMap(); });
  redo.addEventListener('click', () => { draw?.redo(); focusMap(); });
  color.addEventListener('input', updatePen);
  width.addEventListener('input', updatePen);
  updatePen();

  async function showList() {
    const ticket = ++opening;
    teardown();
    atlas = null; bookmarkTarget = null; bookmark.refreshBookmark(); stage.hidden = true; listPage.hidden = false;
    const all = await api.atlas.list().catch(() => []);
    if (ticket !== opening) return;
    listPage.replaceChildren(atlasLibrary({
      all,
      onCreate: async () => {
        const title = await askIn(listPage)('New atlas', '');
        if (!title) return;
        try { const made = await api.atlas.create({ title }); await open(made.path); } catch (e) { setStatus(plain(e)); }
      },
      onImport: async () => { try { const rel = await api.atlas.importAtlas(); if (rel) await open(rel); } catch (e) { setStatus(plain(e)); } },
      onOpen: path => open(path),
    }));
  }

  function teardown() {
    clearTimeout(saveTimer);
    shiftTap = false;
    pins?.destroy(); features?.close(); draw?.destroy(); atlasMap?.destroy();
    layersPanel?.element.remove(); table?.element.remove();
    pins = features = draw = atlasMap = layersPanel = table = null;
    paintTools();
  }

  /** Open the atlas at `path` (vault-relative folder); `focus` may name a feature, layer or view to show. */
  async function open(path, focus = null) {
    if (focus && atlas?.path === path && draw) return reveal(focus);
    const ticket = ++opening;
    try {
      const loaded = await api.atlas.open(path);
      if (ticket !== opening) return;
      teardown();
      atlas = loaded; bookmarkTarget = { path: atlas.path, title: atlas.title }; bookmark.refreshBookmark();
      try { localStorage.setItem(LAST, path); } catch { /* this session only */ }
      listPage.hidden = true; stage.hidden = false; setCrumb(atlas.title);
      const map = await createAtlasMap(mapHost, { api, view: loaded.manifest.view, doubleClickZoom: !pinNotes, onMove: (view) => { clearTimeout(saveTimer); saveTimer = setTimeout(() => api.atlas.saveManifest({ path: loaded.path, view }).catch(() => {}), 800); } });
      if (ticket !== opening) { map.destroy(); return; }
      atlasMap = map;
      atlasMap.setLayers(atlas.layers);
      layersPanel = atlasLayers({ host: frame, api, getAtlas: () => loaded, atlasMap, askText, setStatus, onActive: () => {},
        onImport: async () => {
          const layer = await importIntoAtlas({ api, atlasPath: loaded.path, setStatus });
          if (layer && ticket === opening) { loaded.layers.unshift(layer); atlasMap.setLayers(loaded.layers); layersPanel.render(); }
        },
        onTable: (layer) => table.open(layer), onRefreshed: () => { if (ticket === opening) open(loaded.path); } });
      const panel = layersPanel;
      panel.element.hidden = !layersVisible;
      const freehandLayer = async () => {
        const active = panel.active();
        const layer = active?.kind === 'drawn' && active.visible ? active : loaded.layers.find(item => item.kind === 'drawn' && item.visible);
        if (layer) return layer;
        const added = { ...await api.atlas.addLayer({ path: loaded.path, name: 'Drawn' }), features: [] };
        loaded.layers.push(added);
        if (ticket === opening) map.setLayers(loaded.layers);
        return added;
      };
      const drawer = await atlasDraw({ api, view: stage, atlasMap, getAtlas: () => loaded, activeLayer: () => panel.active(), freehandLayer,
        onChange: () => { panel.render(); paintTools(); }, askText, setStatus, pen: readPen(),
        onSelect: (target, event) => (target ? features.open(target, event?.lngLat) : features.close()) });
      if (ticket !== opening) { drawer.destroy(); return; }
      draw = drawer;
      features = atlasFeature({ api, atlasMap, draw, getAtlas: () => atlas, setStatus, refreshPanel: () => layersPanel.render() });
      table = atlasTable({ host: stage, api, getAtlas: () => atlas, atlasMap, draw, setStatus, reveal: (anchor) => reveal(anchor) });
      if (pinNotes) {
        pins = atlasPins({ api, atlasMap, path: loaded.path, stage, focusMap, setStatus });
        await pins.refresh();
        if (ticket !== opening) return;
        map.map.on('dblclick', event => {
          if (['select', 'freehand'].includes(draw.tool)) { features.close(); pins.place(event.lngLat); }
        });
      }
      map.map.on('contextmenu', event => features.mapMenu(event, pins ? () => { features.close(); pins.place(event.lngLat); } : null));
      layersPanel.render(); paintTools();
      if (atlas.faults.length) setStatus(atlas.faults[0]);
      if (focus) await reveal(focus);
      if (!section.hidden) focusMap();
    } catch (e) { if (ticket === opening) { setStatus(plain(e)); await showList(); } }
  }

  /** `#feature=<layer>:<id>`, `#layer=<id>` or `#view=<lon>,<lat>,<zoom>`: fly there and pulse it. */
  function reveal(anchor) {
    const [kind, value = ''] = String(anchor).split('=');
    if (kind === 'pin') return pins?.reveal(value);
    if (kind === 'view') { const [lon, lat, zoom] = value.split(',').map(Number); if ([lon, lat].every(Number.isFinite)) atlasMap.flyTo({ center: [lon, lat], zoom: Number.isFinite(zoom) ? zoom : undefined }); return; }
    if (kind === 'feature') {
      const [layerId, id] = value.split(':');
      const layer = atlas.layers.find((l) => l.id === layerId), feature = layer?.features.find((f) => f.id === id);
      if (!feature) { setStatus('That feature is no longer in this atlas'); return; }
      const at = feature.geometry.type === 'Point' ? feature.geometry.coordinates : feature.geometry.coordinates.flat(3).slice(0, 2);
      atlasMap.flyTo({ center: at, zoom: Math.max(atlasMap.map.getZoom(), 5) });
      atlasMap.select({ layer, feature }); setTimeout(() => features.open({ layer, feature }), 600);
    }
  }

  mapHost.addEventListener('keydown', (e) => {
    if (!draw || !mapHost.contains(e.target) || e.target.closest('input, textarea, .maplibregl-popup')) return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.code === 'Space' && isInkTool(draw.tool) && !e.target.closest('button')) { e.preventDefault(); draw.pan(true); return; }
    const key = e.key.toUpperCase();
    const inkTool = isInkTool(draw.tool) ? { B: 'freehand', E: 'eraser' }[key] : null;
    const tool = inkTool || (key === 'V' ? 'select' : TOOLS.find(([, , shortcut]) => shortcut === key)?.[0]);
    if (tool) { e.preventDefault(); changeTool(tool); }
  });
  const events = new AbortController();
  const capture = { capture: true, signal: events.signal };
  const mapHasAttention = event => draw && stage.checkVisibility()
    && !event.target.closest?.('input, textarea, [contenteditable]')
    && (mapHost.contains(event.target) || mapHost.matches(':hover'));
  window.addEventListener('keydown', event => {
    if (event.key === 'Shift') {
      if (!event.repeat) shiftTap = Boolean(mapHasAttention(event) && !event.ctrlKey && !event.metaKey && !event.altKey);
      return;
    }
    shiftTap = false;
    const key = event.key.toLowerCase();
    if (!draw || !stage.checkVisibility() || !(event.ctrlKey || event.metaKey) || event.altKey || (key !== 'z' && key !== 'y')) return;
    const target = event.target;
    if (!stage.contains(target) && !(isInkTool(draw.tool) && target === document.body)) return;
    if (target.closest?.('textarea, select, input:not([type="range"]):not([type="color"]), [contenteditable]:not([contenteditable="false"])')) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === 'y' || event.shiftKey) draw.redo(); else draw.undo();
  }, capture);
  window.addEventListener('keyup', event => {
    if (event.code === 'Space') draw?.pan(false);
    if (event.key !== 'Shift' || !shiftTap) return;
    shiftTap = false;
    if (mapHasAttention(event)) changeTool(isInkTool(draw.tool) ? 'select' : 'freehand');
  }, capture);
  window.addEventListener('blur', () => draw?.pan(false), { signal: events.signal });
  mapHost.addEventListener('pointerdown', () => { shiftTap = false; });

  async function exportAtlas(includeData) {
    try { const done = await api.atlas.exportAtlas({ path: atlas.path, includeData }); if (done) setStatus(done.withoutData ? 'Exported without imported data (their sources travel instead)' : `Exported ${done.files} files`); }
    catch (e) { setStatus(plain(e)); }
  }
  back.addEventListener('click', () => showList());
  viewButton.addEventListener('click', (e) => {
    const r = viewButton.getBoundingClientRect();
    const globe = atlasMap?.map.getProjection()?.type === 'globe';
    menu(r.left, r.bottom + 4, [
      { label: 'Free draw (Shift)', checked: isInkTool(draw?.tool), run: () => changeTool(isInkTool(draw?.tool) ? 'select' : 'freehand') },
      ...(pins ? [{ label: 'Quick note at map center…', run: () => pins.place(atlasMap.map.getCenter()) }] : []),
      { label: 'Layers', checked: layersVisible, run: () => { layersVisible = !layersVisible; layersPanel.element.hidden = !layersVisible; } },
      ...TOOLS.map(([id, label, key]) => ({ label: key ? `${label} (${key})` : label, checked: draw?.tool === id, run: () => changeTool(id) })),
      '-',
      { label: 'Flat', checked: !globe, run: () => { atlasMap.setProjection('mercator'); } },
      { label: 'Globe', checked: globe, run: () => { atlasMap.setProjection('globe'); } },
      '-',
      { label: 'Export atlas…', run: () => exportAtlas(false) },
      ...(atlas?.layers.some((l) => l.kind === 'data') ? [{ label: 'Export atlas with its imported data…', run: () => exportAtlas(true) }] : []),
    ]);
  });
  const theme = new MutationObserver(() => atlasMap?.retheme());
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-palette'] });
  const resize = new ResizeObserver(() => { if (mapHost.clientWidth && mapHost.clientHeight) atlasMap?.map.resize(); });
  resize.observe(mapHost);

  return {
    async show(path = null, focus = null) {
      let last = null; try { last = localStorage.getItem(LAST); } catch { /* none */ }
      if (path) return open(path, focus);
      if (atlas) { focusMap(); return; }
      const all = await api.atlas.list().catch(() => []);
      if (last && all.some((a) => a.path === last)) return open(last);
      return all.length === 1 ? open(all[0].path) : showList(); // one atlas: straight to it; ‹ still lists
    },
    cancel() {
      if (pins?.cancel()) { focusMap(); return true; }
      if (draw && draw.tool !== 'select') { draw.cancel(); paintTools(); return true; }
      return false;
    },
    hide() { shiftTap = false; draw?.pan(false); pins?.cancel(); pins?.closePreview(); features?.close(); },
    resize() { atlasMap?.map.resize(); },
    reset() { ++opening; teardown(); atlas = null; },
    destroy() { ++opening; teardown(); theme.disconnect(); resize.disconnect(); events.abort(); },
  };
}
