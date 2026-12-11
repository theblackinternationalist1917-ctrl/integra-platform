'use strict';
// Private, app-wide Goals drafts. The model can update state, never the host's installation receipt.
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const appFiles = require('./appFiles');
const LIMIT = 4000000;
const idOf = id => { if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{4,80}$/.test(id)) throw new Error('Invalid planning draft id'); return id; };
class PlanningStore {
  constructor(base) { this.dir = path.join(base, 'planning'); this.queue = Promise.resolve(); }
  file(id) { return path.join(this.dir, idOf(id) + '.json'); }
  mutate(work) { const result = this.queue.then(work, work); this.queue = result.catch(() => {}); return result; }
  async read(id) {
    try {
      const record = JSON.parse(await appFiles.readText(this.file(id)) ?? (() => { throw Object.assign(new Error('none'), { code: 'ENOENT' }); })());
      if (record.schema !== 1 || record.id !== id || !record.meta || (record.state && (record.state.schema !== 1 || record.state.id !== id))) throw new Error('Invalid planning draft');
      return record;
    } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }
  async write(record, guard = () => {}) {
    const raw = JSON.stringify(record);
    if (Buffer.byteLength(raw) > LIMIT) throw new Error('This saved draft is too large; use less source material');
    guard(); await appFiles.writeText(this.file(record.id), raw, { guard });
  }
  begin(input, options) {
    return this.mutate(async () => {
      const names = await appFiles.list(this.dir);
      if (names.filter(n => n.endsWith('.json')).length >= 200) throw new Error('Remove an old saved draft before creating another');
      const id = randomUUID();
      await this.write({ schema: 1, id, meta: { created: Date.now(), input, options }, state: null }); return id;
    });
  }
  handle(name, args, guard = () => {}) {
    return this.mutate(async () => {
      const id = idOf(args.checkpoint_id), record = await this.read(id); guard();
      if (name === 'planning.read') return { state: record?.state || null };
      if (name !== 'planning.write' || !record) throw new Error('Unknown planning draft');
      const revision = record.state?.revision || 0;
      if (!Number.isInteger(args.expected_revision) || args.expected_revision !== revision) throw new Error('Planning draft changed; reload it');
      const state = structuredClone(args.state);
      if (!state || state.schema !== 1 || state.id !== id || !state.inputs || !state.pipeline || !['running', 'interrupted', 'completed'].includes(state.status)) throw new Error('Invalid planning checkpoint');
      state.revision = revision + 1; record.state = state;
      // Once accepted by the engine, its immutable input snapshot replaces the pre-dispatch copy.
      delete record.meta.input;
      await this.write(record, guard); return { revision: state.revision };
    });
  }
  receipt(id, planId) { return this.mutate(async () => { const record = await this.read(id); if (!record) throw new Error('Draft no longer exists'); record.meta.planId = planId; await this.write(record); }); }
  async list(active = new Set()) {
    await this.queue;
    const names = await appFiles.list(this.dir);
    const rows = [];
    for (const name of names.filter(n => /^[a-zA-Z0-9_-]{4,80}\.json$/.test(n))) {
      const record = await this.read(name.slice(0, -5)), input = record.state?.inputs || record.meta.input, pipe = record.state?.pipeline || {};
      rows.push({ id: record.id, title: input?.request || 'Saved plan', created: record.meta.created,
        status: record.meta.planId ? 'saved' : active.has(record.id) ? 'running' : record.state?.status === 'completed' ? 'ready' : 'interrupted',
        completed: pipe.done?.length || 0, total: pipe.outline?.branches?.length || 0,
        error: record.state?.error || '', planId: record.meta.planId || null, coverage: record.state?.result?.coverage || null });
    }
    return rows.sort((a, b) => b.created - a.created);
  }
  remove(id) { return this.mutate(() => appFiles.remove(this.file(id))); }
}
module.exports = { PlanningStore };
