/*
 * Browse or draw freehand, with individual shape tools in the atlas menu.
 *
 * Point, Connect and Label are single clicks handled here. Line and Area use terra-draw while the shape is being
 * drawn; when it finishes the shape becomes an ordinary feature of the active layer and leaves terra-draw. A
 * connection is a line tied to two features (`from`/`to` = "<layer>:<id>"): dragging either end moves it too.
 * Every change goes through `commit`, which writes whole lines (atlas:edit) and records the step for undo.
 */
const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
const ref = (layer, feature) => `${layer.id}:${feature.id}`;
const centreOf = (f) => {
  const g = f.geometry;
  if (g.type === 'Point') return g.coordinates;
  const flat = g.type === 'LineString' ? g.coordinates : g.coordinates[0];
  const [x, y] = flat.reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]);
  return [x / flat.length, y / flat.length];
};

export const TOOLS = [['point', 'Point', 'P'], ['line', 'Line', 'L'], ['connect', 'Connect', 'C'], ['area', 'Area', 'A'], ['label', 'Label', 'T'], ['move', 'Move points']];
export const DEFAULT_PEN = { color: '#bd2636', width: 2 };
export const isInkTool = tool => tool === 'freehand' || tool === 'eraser';
const DRAW_MODES = { freehand: 'freehand-linestring', line: 'linestring', area: 'polygon' };
const penStyle = ({ color, width }) => ({ lineStringColor: color, lineStringWidth: width });
const canErase = ({ layer, feature }) => layer.kind === 'drawn' && feature.geometry.type === 'LineString'
  && (!feature.properties?.kind || feature.properties.kind === 'stroke');

export async function atlasDraw({ api, view, atlasMap, getAtlas, activeLayer, freehandLayer, onChange, askText, onSelect, setStatus, pen: initialPen }) {
  const { map } = atlasMap;
  const { TerraDraw, TerraDrawFreehandLineStringMode, TerraDrawLineStringMode, TerraDrawPolygonMode } = await import('terra-draw');
  const { TerraDrawMapLibreGLAdapter } = await import('terra-draw-maplibre-gl-adapter');
  let pen = initialPen;
  const draw = new TerraDraw({ adapter: new TerraDrawMapLibreGLAdapter({ map }), modes: [
    new TerraDrawFreehandLineStringMode({ drawInteraction: 'click-drag', minDistance: 1.5, styles: penStyle(pen) }),
    new TerraDrawLineStringMode(), new TerraDrawPolygonMode(),
  ] });
  draw.start();
  let tool = 'select', connectFrom = null, drag = null, destroyed = false, panning = false;
  let pending = Promise.resolve();
  const undo = [], redo = [];
  const enqueue = action => { pending = pending.then(() => { if (!destroyed) return action(); }).catch(error => setStatus(error.message)); return pending; };

  async function commit(layer, { put = [], remove = [] }, { record = true, previous = [] } = {}) {
    // `previous`: versions as they were before a change already shown on screen (a drag), for undo.
    const before = new Map(layer.features.map((f) => [f.id, f]));
    for (const f of previous) before.set(f.id, f);
    await api.atlas.edit({ path: getAtlas().path, layer: layer.id, put, remove: remove.map((f) => f.id ?? f) });
    const gone = new Set(remove.map((f) => f.id ?? f));
    const putIds = new Map(put.map((f) => [f.id, f]));
    layer.features = layer.features.filter((f) => !gone.has(f.id)).map((f) => putIds.get(f.id) || f);
    for (const f of put) if (!before.has(f.id)) layer.features.push(f);
    if (record) {
      undo.push({ layer: layer.id, put: put.map((f) => before.get(f.id) || null).map((f, i) => f || { gone: put[i].id }), remove: remove.map((f) => before.get(f.id ?? f)).filter(Boolean) });
      redo.length = 0;
    }
    if (!destroyed) { atlasMap.refreshData(); onChange(); }
  }

  async function step(from, to) {
    const entry = from.at(-1); if (!entry) return;
    const layer = getAtlas().layers.find((l) => l.id === entry.layer); if (!layer) return;
    const now = new Map(layer.features.map((f) => [f.id, f]));
    const restore = [...entry.put.filter((f) => !f.gone), ...entry.remove];
    const drop = entry.put.filter((f) => f.gone).map((f) => f.gone);
    const inverse = { layer: entry.layer, put: restore.map((f) => now.get(f.id) || { gone: f.id }), remove: drop.map((id) => now.get(id)).filter(Boolean) };
    await commit(layer, { put: restore, remove: drop }, { record: false });
    from.pop(); to.push(inverse);
    if (!destroyed) onChange();
    // A point put back by undo or redo takes its connections with it.
    for (const f of restore) if (f.geometry?.type === 'Point') await retie({ layer, feature: f }, f.geometry.coordinates);
  }

  async function retie(target, coords) {
    const byLayer = new Map();
    for (const [l, f] of followers(target, coords)) { if (!byLayer.has(l)) byLayer.set(l, []); byLayer.get(l).push(f); }
    for (const [l, put] of byLayer) await commit(l, { put }, { record: false });
  }

  function updateMode() {
    draw.setMode((!panning && DRAW_MODES[tool]) || 'static');
    map.getCanvas().style.cursor = panning ? 'grab' : ['select', 'move'].includes(tool) ? '' : 'crosshair';
  }

  function setTool(next) {
    tool = next; connectFrom = null; panning = false; view.dataset.tool = next;
    updateMode();
  }

  function pan(on) {
    if (!isInkTool(tool) || panning === on || (on && tool === 'freehand' && draw.getSnapshot().length)) return;
    if (!on && map.dragPan.isActive()) {
      map.once('dragend', () => pan(false));
      return;
    }
    panning = on;
    updateMode();
  }

  const layerFor = () => {
    const layer = activeLayer();
    if (!layer || layer.kind !== 'drawn') { setStatus('Choose a drawn layer to draw on'); return null; }
    return layer;
  };

  draw.on('finish', id => {
    const shape = draw.getSnapshot().find((f) => f.id === id);
    draw.removeFeatures([id]);
    if (!shape) return;
    const freehand = tool === 'freehand';
    const layer = freehand ? null : layerFor();
    const properties = freehand ? { kind: 'stroke', inkColor: pen.color, inkWidth: pen.width, title: '' } : { title: '' };
    enqueue(async () => {
      const target = freehand ? await freehandLayer() : layer;
      if (target && !destroyed) await commit(target, { put: [{ type: 'Feature', id: newId(), geometry: shape.geometry, properties }] });
    });
  });

  /** Connections touching a moved feature follow it. */
  function followers(target, coords) {
    const key = ref(target.layer, target.feature);
    const out = [];
    for (const layer of getAtlas().layers) {
      for (const f of layer.features) {
        if (f.properties?.kind !== 'connection') continue;
        if (f.properties.from !== key && f.properties.to !== key) continue;
        const line = f.geometry.coordinates.slice();
        if (f.properties.from === key) line[0] = coords; else line[line.length - 1] = coords;
        out.push([layer, { ...f, geometry: { type: 'LineString', coordinates: line } }]);
      }
    }
    return out;
  }

  map.on('click', async (event) => {
    if (panning || tool === 'freehand') return;
    if (tool === 'eraser') {
      const target = atlasMap.hit(event.point, 0, canErase) || atlasMap.hit(event.point, 4, canErase);
      if (target) enqueue(() => {
        if (target.layer.features.includes(target.feature)) return commit(target.layer, { remove: [target.feature] });
      });
      return;
    }
    const at = [Number(event.lngLat.lng.toFixed(6)), Number(event.lngLat.lat.toFixed(6))];
    const target = atlasMap.hit(event.point);
    if (tool === 'select' || tool === 'move') { atlasMap.select(target); onSelect(target, event); return; }
    if (tool === 'point' || tool === 'label') {
      const layer = layerFor(); if (!layer) return;
      const title = tool === 'label' ? await askText('Label', '') : '';
      if (tool === 'label' && !title) return;
      const feature = { type: 'Feature', id: newId(), geometry: { type: 'Point', coordinates: at }, properties: tool === 'label' ? { kind: 'label', title } : { title: '' } };
      await commit(layer, { put: [feature] });
      if (tool === 'point') { const made = { layer, feature }; atlasMap.select(made); onSelect(made, event); }
      return;
    }
    if (tool === 'connect') {
      if (!target) { setStatus('Click a feature to connect'); return; }
      if (!connectFrom) { connectFrom = target; atlasMap.select(target); setStatus('Now click the feature to connect it to'); return; }
      if (connectFrom.feature.id === target.feature.id) return;
      const layer = layerFor(); if (!layer) return;
      const line = { type: 'Feature', id: newId(), geometry: { type: 'LineString', coordinates: [centreOf(connectFrom.feature), centreOf(target.feature)] },
        properties: { kind: 'connection', from: ref(connectFrom.layer, connectFrom.feature), to: ref(target.layer, target.feature), title: '' } };
      connectFrom = null; atlasMap.select(null);
      await commit(layer, { put: [line] });
      const made = { layer, feature: line }; onSelect(made, event);
    }
  });

  // The Move points tool moves the point and its connections.
  map.on('mousedown', (event) => {
    if (tool !== 'move') return;
    const target = atlasMap.hit(event.point);
    if (!target || target.layer.kind !== 'drawn' || target.feature.geometry.type !== 'Point') return;
    event.preventDefault();
    drag = { target, moved: false, original: structuredClone(target.feature) };
    map.getCanvas().style.cursor = 'grabbing';
  });
  map.on('mousemove', (event) => {
    if (!drag) return;
    drag.moved = true;
    const coords = [Number(event.lngLat.lng.toFixed(6)), Number(event.lngLat.lat.toFixed(6))];
    drag.coords = coords;
    drag.target.feature.geometry = { type: 'Point', coordinates: coords };
    for (const [, f] of followers(drag.target, coords)) { const layer = getAtlas().layers.find((l) => l.features.some((x) => x.id === f.id)); const i = layer.features.findIndex((x) => x.id === f.id); layer.features[i] = f; }
    atlasMap.refreshData();
  });
  map.on('mouseup', async () => {
    if (!drag) return;
    const { target, moved, coords, original } = drag; drag = null;
    map.getCanvas().style.cursor = '';
    if (!moved) return;
    const moving = { ...target.feature, geometry: { type: 'Point', coordinates: coords } };
    await commit(target.layer, { put: [moving] }, { previous: [original] });
    await retie(target, coords);
  });

  /** Remove a feature and the connections that point at it. */
  async function remove(target) {
    const key = ref(target.layer, target.feature);
    await commit(target.layer, { remove: [target.feature] });
    for (const layer of getAtlas().layers) {
      const tied = layer.features.filter((f) => f.properties?.from === key || f.properties?.to === key);
      if (tied.length && layer.kind === 'drawn') await commit(layer, { remove: tied }, { record: false });
    }
  }

  setTool('select');
  return {
    setTool, get tool() { return tool; }, commit, remove, pan,
    setPen(options) { pen = options; draw.updateModeOptions(DRAW_MODES.freehand, { styles: penStyle(pen) }); },
    startConnect: (target) => { setTool('connect'); connectFrom = target; atlasMap.select(target); setStatus('Now click the feature to connect it to'); },
    get canUndo() { return undo.length > 0; }, get canRedo() { return redo.length > 0; },
    undo: () => enqueue(() => step(undo, redo)), redo: () => enqueue(() => step(redo, undo)),
    cancel: () => { connectFrom = null; atlasMap.select(null); if (tool !== 'select') setTool('select'); },
    destroy() { destroyed = true; try { draw.stop(); } catch { /* map already gone */ } },
  };
}
