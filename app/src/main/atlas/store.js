'use strict';
/*
 * Atlases in the open vault (plan 02 §5.1): found, created, read and edited only through `Vault`, so a sealed vault
 * keeps them encrypted and a shared vault carries them like any other files (writing permission and lockdown
 * included, via `vault.assertWritable`). Edits to one file run one at a time.
 */
const format = require('./format');

const MAX_FILE = 64 * 1024 * 1024;
const slug = (name) => String(name || '').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').slice(0, 48) || 'layer';

class AtlasStore {
  constructor(vault) { this.vault = vault; this.queues = new Map(); }

  serial(key, task) {
    const run = (this.queues.get(key) || Promise.resolve()).then(task, task);
    this.queues.set(key, run.catch(() => {}));
    return run;
  }

  atlasPath(rel) {
    const p = this.vault.checkPath(String(rel || '').replace(/\/+$/, ''));
    if (!format.isAtlasFolder(p)) throw new Error('That is not an atlas');
    return p;
  }

  async text(rel) {
    if (!(await this.vault.exists(rel))) return null;
    const bytes = await this.vault.readBytes(rel);
    if (bytes.length > MAX_FILE) throw new Error(`${rel} is too large`);
    return bytes.toString('utf8');
  }

  async write(rel, text, { create = false } = {}) {
    this.vault.assertWritable?.(rel);
    if (create) return this.vault.createBytes(rel, Buffer.from(text));
    return this.vault.writeBytes(rel, Buffer.from(text));
  }

  /** Every atlas in the vault: [{ path, title }], sorted by title. */
  async list() {
    const out = [];
    const walk = (nodes) => { for (const n of nodes || []) { if (n.kind !== 'dir') continue; if (format.isAtlasFolder(n.path)) out.push({ path: n.path, title: format.titleOf(n.path) }); else walk(n.children); } };
    walk(await this.vault.tree(''));
    return out.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
  }

  /** A new atlas in `folder`, numbered if the name is taken, with one empty drawn layer to draw on. */
  async create(folder, title) {
    const clean = String(title || 'Untitled atlas').replace(/[/\\:]/g, ' ').trim().slice(0, 100) || 'Untitled atlas';
    const base = folder ? `${this.vault.checkPath(folder)}/` : '';
    let rel = `${base}${clean}.atlas`, n = 2;
    while (await this.vault.exists(rel)) rel = `${base}${clean} (${n++}).atlas`;
    await this.vault.mkdirp(`${rel}/layers`);
    const manifest = format.defaultManifest();
    manifest.layers.push({ id: 'drawn', name: 'Drawn', kind: 'drawn', file: 'layers/drawn.geojsonl', visible: true, color: null });
    await this.write(`${rel}/atlas.md`, format.frontPage(format.titleOf(rel)), { create: true });
    await this.write(`${rel}/atlas.json`, `${JSON.stringify(manifest, null, 2)}\n`, { create: true });
    await this.write(`${rel}/layers/drawn.geojsonl`, '', { create: true });
    return { path: rel, title: format.titleOf(rel) };
  }

  async manifest(rel) {
    const text = await this.text(`${rel}/atlas.json`);
    return text == null ? { manifest: format.defaultManifest(), faults: ['atlas.json is missing'], missing: true } : format.readManifest(text);
  }

  /** The whole atlas for the view: manifest, every layer's features (with faults and doubles), and its description. */
  async open(relIn) {
    const rel = this.atlasPath(relIn);
    const { manifest, faults } = await this.manifest(rel);
    const layers = [];
    for (const layer of manifest.layers) {
      const text = await this.text(`${rel}/${layer.file}`).catch((e) => { faults.push(`${layer.name}: ${e.message}`); return ''; });
      if (layer.kind === 'drawn') {
        const read = format.readLines(text || '');
        layers.push({ ...layer, features: read.features, faults: read.faults, doubles: read.doubles });
      } else {
        let data = null;
        try { data = text ? JSON.parse(text) : { features: [] }; } catch { faults.push(`${layer.name} could not be read`); }
        const features = [];
        for (const f of data?.features || []) { const c = format.checkFeature(f); if (typeof c !== 'string') features.push(c); }
        layers.push({ ...layer, features, source: data?.integra?.source || null, faults: [], doubles: [] });
      }
    }
    const notes = await this.annotations(rel).catch(() => new Map());
    for (const layer of layers) {
      if (layer.kind !== 'data') continue;
      const ids = new Set(layer.features.map((f) => f.id));
      layer.orphans = [...notes.keys()].filter((k) => k.startsWith(`${layer.id}:`) && !ids.has(k.slice(layer.id.length + 1)));
      layer.features = layer.features.filter((f) => !notes.get(`${layer.id}:${f.id}`)?.hidden).map((f) => {
        const a = notes.get(`${layer.id}:${f.id}`);
        if (!a) return f;
        return { ...f, geometry: a.at ? { type: 'Point', coordinates: a.at } : f.geometry, properties: { ...f.properties, ...(a.title != null ? { title: a.title } : {}), ...(a.note ? { note: a.note } : {}), annotated: true } };
      });
    }
    const note = await this.text(`${rel}/atlas.md`).catch(() => '');
    return { path: rel, title: format.titleOf(rel), manifest, layers, faults, description: note || '' };
  }

  /** Change view, layer order, names, visibility or colours; unknown keys in atlas.json are kept. */
  saveManifest(relIn, patch) {
    const rel = this.atlasPath(relIn);
    return this.serial(`${rel}/atlas.json`, async () => {
      const { manifest } = await this.manifest(rel);
      const next = { ...manifest };
      if (patch.view) next.view = format.readManifest(JSON.stringify({ view: patch.view })).manifest.view;
      if (Array.isArray(patch.layers)) {
        const byId = new Map(manifest.layers.map((l) => [l.id, l]));
        next.layers = patch.layers.filter((l) => byId.has(l.id)).map((l) => ({ ...byId.get(l.id), name: String(l.name ?? byId.get(l.id).name).slice(0, 120), visible: l.visible !== false, color: l.color ?? byId.get(l.id).color }));
        for (const l of manifest.layers) if (!next.layers.some((x) => x.id === l.id)) next.layers.push(l); // never lose a layer by omission
      }
      await this.write(`${rel}/atlas.json`, `${JSON.stringify(next, null, 2)}\n`);
      return next;
    });
  }

  /** A new empty drawn layer. */
  addLayer(relIn, name) {
    const rel = this.atlasPath(relIn);
    return this.serial(`${rel}/atlas.json`, async () => {
      const { manifest } = await this.manifest(rel);
      let id = slug(name), n = 2;
      while (manifest.layers.some((l) => l.id === id)) id = `${slug(name)}-${n++}`;
      const layer = { id, name: String(name || 'Layer').slice(0, 120), kind: 'drawn', file: `layers/${id}.geojsonl`, visible: true, color: null };
      if (!(await this.vault.exists(`${rel}/${layer.file}`))) await this.write(`${rel}/${layer.file}`, '', { create: true });
      manifest.layers.push(layer);
      await this.write(`${rel}/atlas.json`, `${JSON.stringify(manifest, null, 2)}\n`);
      return layer;
    });
  }

  /**
   * A new data layer from imported features: written once as a GeoJSON snapshot with its source and fields in the
   * `integra` member, added on top of the layer list. Imported layers are never edited by drawing; notes and
   * corrections go to annotations (below), which survive a refresh of the snapshot.
   */
  addDataLayer(relIn, { name, features, source = null, fields = [], recipe = null }) {
    const rel = this.atlasPath(relIn);
    return this.serial(`${rel}/atlas.json`, async () => {
      const checked = features.map((f) => format.checkFeature(f));
      if (checked.some((f) => typeof f === 'string')) throw new Error('A feature in this import could not be used');
      const { manifest } = await this.manifest(rel);
      let id = slug(name), n = 2;
      while (manifest.layers.some((l) => l.id === id)) id = `${slug(name)}-${n++}`;
      const layer = { id, name: String(name || 'Imported').slice(0, 120), kind: 'data', file: `layers/${id}.geojson`, visible: true, color: null };
      const snapshot = { type: 'FeatureCollection', integra: { version: 1, name: layer.name, source, fields, retrieved: new Date().toISOString().slice(0, 10) }, features: checked };
      await this.write(`${rel}/${layer.file}`, JSON.stringify(snapshot), { create: true });
      if (recipe) await this.write(`${rel}/layers/${id}.recipe.json`, `${JSON.stringify(recipe, null, 2)}\n`, { create: true });
      manifest.layers.unshift(layer);
      await this.write(`${rel}/atlas.json`, `${JSON.stringify(manifest, null, 2)}\n`);
      return { ...layer, features: checked, source, faults: [], doubles: [] };
    });
  }

  /** Rebuild the entity index from every data layer's `entities:<kind>` properties; other entities are kept. */
  rebuildEntities(relIn) {
    const rel = this.atlasPath(relIn);
    return this.serial(`${rel}/entities.jsonl`, async () => {
      const ent = require('./entities');
      const atlas = await this.open(rel);
      const before = ent.readEntities((await this.text(`${rel}/entities.jsonl`)) || '');
      const list = ent.rebuild(before, atlas.layers.filter((l) => l.kind === 'data'));
      const exists = await this.vault.exists(`${rel}/entities.jsonl`);
      await this.write(`${rel}/entities.jsonl`, ent.writeEntities(list), { create: !exists });
      return { entities: list.length, suggestions: ent.suggestions(list) };
    });
  }

  async entities(relIn) {
    const rel = this.atlasPath(relIn);
    return require('./entities').readEntities((await this.text(`${rel}/entities.jsonl`)) || '');
  }

  /**
   * Refresh a data layer from its recipe: `preview` runs it and reports what would change; `apply` replaces the
   * snapshot (annotations are keyed by feature id, so they survive; ones whose feature left become orphans, kept).
   */
  async refreshLayer(relIn, layerId, { apply = false, runRecipe } = {}) {
    const rel = this.atlasPath(relIn);
    const recipeText = await this.text(`${rel}/layers/${layerId}.recipe.json`);
    if (!recipeText) throw new Error('This layer has no recipe to refresh from');
    const result = await runRecipe(JSON.parse(recipeText));
    const atlas = await this.open(rel);
    const layer = atlas.layers.find((l) => l.id === layerId);
    if (!layer || layer.kind !== 'data') throw new Error('Only imported layers refresh');
    const before = new Map(JSON.parse((await this.text(`${rel}/${layer.file}`)) || '{"features":[]}').features.map((f) => [f.id, JSON.stringify([f.geometry, f.properties])]));
    const after = new Map(result.features.map((f) => [f.id, JSON.stringify([f.geometry, f.properties])]));
    const diff = { added: [...after.keys()].filter((k) => !before.has(k)).length, gone: [...before.keys()].filter((k) => !after.has(k)).length,
      changed: [...after.keys()].filter((k) => before.has(k) && before.get(k) !== after.get(k)).length, unplaced: result.unplaced.length };
    if (!apply) return diff;
    if (!result.features.length) throw new Error('The source returned nothing; the layer was left as it was');
    await this.serial(`${rel}/${layer.file}`, async () => {
      const checked = result.features.map((f) => format.checkFeature(f)).filter((f) => typeof f !== 'string');
      const old = JSON.parse((await this.text(`${rel}/${layer.file}`)) || '{}');
      const snapshot = { type: 'FeatureCollection', integra: { ...(old.integra || {}), retrieved: new Date().toISOString().slice(0, 10) }, features: checked };
      await this.write(`${rel}/${layer.file}`, JSON.stringify(snapshot));
    });
    await this.rebuildEntities(rel).catch(() => {});
    return diff;
  }

  /** Notes and corrections on imported features: one JSON object per line, id "<layer>:<feature>". */
  async annotations(rel) {
    const text = (await this.text(`${rel}/annotations.jsonl`)) || '';
    const out = new Map();
    for (const line of text.split('\n')) {
      try { const a = JSON.parse(line); if (a && typeof a.id === 'string' && a.id.includes(':')) out.set(a.id, a); } catch { /* kept in the file as it is */ }
    }
    return out;
  }

  /** Set (or with `fields` null, clear) the annotation for `key` = "<layer>:<feature>". Whole-line edit. */
  annotate(relIn, key, fields) {
    const rel = this.atlasPath(relIn);
    if (!/^[0-9a-z-]+:[0-9A-Za-z][0-9A-Za-z:_.-]*$/.test(String(key))) throw new Error('Unusable feature reference');
    return this.serial(`${rel}/annotations.jsonl`, async () => {
      const before = (await this.text(`${rel}/annotations.jsonl`)) || '';
      const keep = before.split('\n').filter((line) => { if (!line.trim()) return false; try { return JSON.parse(line).id !== key; } catch { return true; } });
      if (fields) {
        const a = { id: key };
        if (typeof fields.title === 'string') a.title = fields.title.slice(0, 300);
        if (typeof fields.note === 'string' && fields.note) a.note = fields.note.slice(0, 4000);
        if (fields.hidden === true) a.hidden = true;
        if (Array.isArray(fields.at) && fields.at.length === 2 && fields.at.every(Number.isFinite)) a.at = fields.at;
        keep.push(JSON.stringify(a));
      }
      const exists = await this.vault.exists(`${rel}/annotations.jsonl`);
      await this.write(`${rel}/annotations.jsonl`, keep.length ? `${keep.join('\n')}\n` : '', { create: !exists });
      return { ok: true };
    });
  }

  /** Put or remove features in a drawn layer, by whole lines. Every put feature is checked first. */
  edit(relIn, layerId, { put = [], remove = [] }) {
    const rel = this.atlasPath(relIn);
    return this.serial(`${rel}/${layerId}`, async () => {
      const { manifest } = await this.manifest(rel);
      const layer = manifest.layers.find((l) => l.id === layerId);
      if (!layer) throw new Error('That layer is not in this atlas');
      if (layer.kind !== 'drawn') throw new Error('Imported layers are changed by notes and corrections, not by drawing');
      const checked = put.map((f) => format.checkFeature(f));
      const bad = checked.find((f) => typeof f === 'string');
      if (bad) throw new Error(`A feature was refused: ${bad}`);
      const before = (await this.text(`${rel}/${layer.file}`)) || '';
      await this.write(`${rel}/${layer.file}`, format.editLines(before, { put: checked, remove }));
      return { ok: true };
    });
  }
}

module.exports = { AtlasStore, slug };
