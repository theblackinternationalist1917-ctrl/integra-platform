'use strict';
// User-curated facts, private to this computer. Source facts never cross vault boundaries.
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const appFiles = require('./appFiles');

class MemoryStore {
  constructor(tasks, read) {
    this.tasks = tasks; this.read = read;
    this.file = path.join(tasks.base, 'memory.json'); this.queue = Promise.resolve();
  }
  async key(root) {
    await this.tasks.identity.resolve(root);
    return path.basename(this.tasks.file(root), '.json');
  }
  async raw() {
    let data;
    const text = await appFiles.readText(this.file);
    if (text === undefined) return { schema: 1, revision: 0, facts: [] };
    data = JSON.parse(text);
    if (data.schema !== 1 || !Number.isSafeInteger(data.revision) || data.revision < 0 || !Array.isArray(data.facts)
      || data.facts.some(r => !r || typeof r.id !== 'string' || !['app', 'vault'].includes(r.scope)
        || (r.scope === 'app' ? r.vault !== null || r.source !== null : typeof r.vault !== 'string')
        || typeof r.text !== 'string' || !r.text.trim() || r.text.length > 2000
        || (r.source && (typeof r.source.path !== 'string' || typeof r.source.revision !== 'string'
          || typeof r.source.quote !== 'string' || !r.source.quote || r.source.quote.length > 2000))))
      throw new Error('Invalid memory store');
    return data;
  }
  visible(row, key) { return row.scope === 'app' || row.vault === key; }
  async view(data, key, guard) {
    const sources = new Map();
    const facts = [];
    for (const row of data.facts.filter(r => this.visible(r, key))) {
      let status = 'personal';
      if (row.source) {
        const p = row.source.path;
        if (!sources.has(p)) {
          try { sources.set(p, await this.read(p)); }
          catch { sources.set(p, null); }
          guard();
        }
        const note = sources.get(p);
        status = !note?.exists ? 'missing' : note.revision !== row.source.revision
          || note.editor_revision && note.editor_revision !== note.revision ? 'stale' : 'current';
      }
      const { vault, ...fact } = row;
      facts.push({ ...fact, status });
    }
    return { revision: data.revision, facts };
  }
  async list(root, guard = () => {}) {
    const key = await this.key(root); await this.queue; guard();
    const data = await this.raw(); guard(); return this.view(data, key, guard);
  }
  change(root, revision, transform, guard = () => {}) {
    const run = this.queue.then(async () => {
      const key = await this.key(root), data = await this.raw(); guard();
      if (revision !== data.revision) throw new Error('Memory changed; reload before editing');
      await transform(data, key); guard();
      const rows = data.facts.filter(r => this.visible(r, key));
      if (rows.length > 100 || rows.reduce((n, r) => n + r.text.length, 0) > 32000 || JSON.stringify(data).length > 4000000)
        throw new Error('Memory is full; forget an old fact first');
      data.revision++; await appFiles.writeText(this.file, JSON.stringify(data), { guard });
      return this.view(data, key, guard);
    });
    this.queue = run.catch(() => {}); return run;
  }
  save(root, change, guard) {
    if (!change || typeof change.text !== 'string' || !change.text.trim() || change.text.length > 2000)
      throw new Error('Give a fact of 1–2000 characters');
    if (!['app', 'vault'].includes(change.scope)) throw new Error('Choose a memory scope');
    if (change.scope === 'app' && change.path) throw new Error('Facts from notes belong to this vault');
    return this.change(root, change.expected_revision, async (data, key) => {
      const old = change.id && data.facts.find(r => r.id === change.id && this.visible(r, key));
      if (change.id && !old) throw new Error('Fact not found');
      let source = null;
      if (change.path) {
        if (typeof change.path !== 'string' || typeof change.quote !== 'string' || !change.quote.trim() || change.quote.length > 2000)
          throw new Error('Include an exact source excerpt of 1–2000 characters');
        const note = await this.read(change.path);
        if (!note.exists || !note.content.includes(change.quote)) throw new Error('That excerpt is absent from the current note');
        if (note.editor_revision && note.editor_revision !== note.revision) throw new Error('Save the source note before remembering it');
        source = { path: note.path || change.path, revision: note.revision, quote: change.quote };
      }
      // A stale source is refreshed only by this explicit save with a current exact excerpt.
      data.facts = data.facts.filter(r => r.id !== old?.id);
      data.facts.push({ id: old?.id || randomUUID(), text: change.text.trim(), scope: change.scope,
        vault: change.scope === 'vault' ? key : null, source, updated: Date.now() });
    }, guard);
  }
  remove(root, id, revision, guard) {
    return this.change(root, revision, (data, key) => {
      if (!data.facts.some(r => r.id === id && this.visible(r, key))) throw new Error('Fact not found');
      data.facts = data.facts.filter(r => r.id !== id);
    }, guard);
  }
}
module.exports = { MemoryStore };
