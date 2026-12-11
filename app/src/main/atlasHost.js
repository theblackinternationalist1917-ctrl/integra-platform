'use strict';
/*
 * The assistant's atlas tools (plan 02 §5.6), answered as engine host calls:
 *
 *   atlas.list      the atlases in the vault
 *   atlas.read      one atlas's layers and features as plain rows (filter, bounding box, limit)
 *   atlas.focus     move the map and highlight — a view change only, like scrolling, so no approval
 *   atlas.dryRun    run a recipe without writing: real counts, samples, faults
 *   atlas.check     check extracted rows against their sources (quotes, values, places), without writing
 *   atlas.propose   a review in the Atlas view; nothing is written until the person presses Add
 *
 * Text that came from web pages is marked untrusted in what the assistant reads back.
 */
const crypto = require('node:crypto');
const { run } = require('./atlas/recipes');
const { checkRows } = require('./atlas/extract');

const REVIEW_MS = 15 * 60 * 1000;
const short = (r) => ({ features: r.features.length, counts: r.counts, unplaced: r.unplaced.slice(0, 10), unplacedCount: r.unplaced.length, skipped: (r.skipped || []).slice(0, 10), total: r.total,
  sample: r.features.slice(0, 5).map((f) => ({ id: f.id, ...Object.fromEntries(Object.entries(f.properties).slice(0, 8)) })) });

function atlasHost({ store, vault, getWindow, ipcMain, pdfText = null }) {
  const pending = new Map(); // review id -> resolve
  const send = (channel, payload) => { const w = getWindow(); if (w && !w.isDestroyed()) w.webContents.send(channel, payload); };
  ipcMain.handle('atlas:decide', async (_e, { id, accept } = {}) => { const p = pending.get(id); if (!p) return false; pending.delete(id); await p(Boolean(accept)); return true; });

  const hostCalls = {
    async 'atlas.list'() { return { atlases: vault.isOpen ? await store.list() : [] }; },

    async 'atlas.read'({ atlas, layer, filter = '', bbox = null, limit = 200 } = {}) {
      const a = await store.open(atlas);
      const q = String(filter).toLowerCase();
      const inBox = (f) => { if (!Array.isArray(bbox)) return true; const [x, y] = f.geometry.type === 'Point' ? f.geometry.coordinates : f.geometry.coordinates.flat(3); return x >= bbox[0] && y >= bbox[1] && x <= bbox[2] && y <= bbox[3]; };
      const layers = a.layers.filter((l) => !layer || l.id === layer).map((l) => {
        const rows = l.features.filter((f) => inBox(f) && (!q || JSON.stringify(f.properties).toLowerCase().includes(q)));
        return { id: l.id, name: l.name, kind: l.kind, source: l.source || null, count: l.features.length, matching: rows.length,
          rows: rows.slice(0, Math.min(Number(limit) || 200, 500)).map((f) => ({ id: f.id, at: f.geometry.type === 'Point' ? f.geometry.coordinates : null, ...f.properties })) };
      });
      return { title: a.title, description: a.description.slice(0, 4000), layers, entities: (await store.entities(a.path)).slice(0, 300), untrusted: layers.some((l) => l.kind === 'data') };
    },

    async 'atlas.focus'({ atlas, view, feature, layer } = {}) {
      const anchor = feature ? `feature=${feature}` : view ? `view=${view.center?.[0]},${view.center?.[1]},${view.zoom ?? 4}` : layer ? `layer=${layer}` : null;
      send('atlas:opened', { path: store.atlasPath(atlas), anchor });
      return { shown: true };
    },

    async 'atlas.dryRun'({ recipe } = {}) { return short(await run(recipe)); },

    async 'atlas.check'({ rows } = {}) {
      const r = await checkRows(rows, { pdfToText: pdfText ? (bytes) => pdfText.fromBytes?.(bytes) : null });
      return { accepted: r.features.length, rejected: r.rejected.slice(0, 50), sample: r.features.slice(0, 5).map((f) => f.properties) };
    },

    async 'atlas.propose'({ atlas = null, create = null, description = '', recipes = [], extracted = [] } = {}) {
      if (!atlas && !create) throw new Error('Name an atlas to add to, or a title to create');
      const layers = [];
      for (const { name, recipe } of (recipes || []).slice(0, 12)) {
        try { const r = await run(recipe); layers.push({ name: String(name || recipe.source?.title || 'Layer').slice(0, 120), recipe, result: r, source: recipe.source }); }
        catch (e) { layers.push({ name, recipe, error: e.message }); }
      }
      for (const { name, rows, source } of (extracted || []).slice(0, 6)) {
        const r = await checkRows(rows);
        layers.push({ name: String(name || 'Extracted').slice(0, 120), extracted: true, result: { features: r.features, unplaced: r.rejected, counts: { exact: 0, city: 0, country: 0 } }, source: { ...(source || {}), kind: 'extracted' } });
      }
      const id = crypto.randomBytes(12).toString('hex');
      const review = { id, atlas, create, description: String(description).slice(0, 4000),
        layers: layers.map((l) => ({ name: l.name, error: l.error || null, extracted: Boolean(l.extracted), count: l.result?.features.length || 0, unplaced: l.result?.unplaced?.length || 0,
          licence: l.source?.licence || 'unknown', redistributable: Boolean(l.source?.redistributable), url: l.source?.url || null, sample: (l.result?.features || []).slice(0, 4).map((f) => f.properties.title || f.id),
          preview: (l.result?.features || []).slice(0, 300).map((f) => ({ type: 'Feature', id: f.id, geometry: f.geometry, properties: { title: f.properties.title || '', precision: f.properties.precision || '', extracted: Boolean(f.properties.extracted) } })) })) };
      send('atlas:review', review);
      // The person decides in the Atlas view; the assistant's turn does not wait for it.
      pending.set(id, async (accept) => {
        if (!accept) return;
        const path = atlas ? store.atlasPath(atlas) : (await store.create('', create)).path;
        if (description && create) await vault.writeBytes(`${path}/atlas.md`, Buffer.from(`---\nintegra: atlas\nversion: 1\ntitle: ${JSON.stringify(create)}\n---\n\n# ${create}\n\n${description}\n`));
        for (const l of layers) {
          if (l.error || !l.result?.features.length) continue;
          await store.addDataLayer(path, { name: l.name, features: l.result.features, source: { ...l.source, retrieved: new Date().toISOString().slice(0, 10) }, recipe: l.recipe || null });
        }
        await store.rebuildEntities(path).catch(() => {});
        send('atlas:opened', { path, anchor: null });
      });
      setTimeout(() => pending.delete(id), REVIEW_MS).unref?.();
      return { shownForReview: true, note: 'The person will Add or Decline in the Atlas view; nothing is written until they press Add.', layers: review.layers.map(({ preview, ...l }) => l) };
    },
  };
  return { hostCalls };
}

module.exports = { atlasHost };
