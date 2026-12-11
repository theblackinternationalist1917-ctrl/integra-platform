'use strict';
// Private, revision-checked course work, using the same durable writes as assistant tasks.
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const appFiles = require('../appFiles');
const { courseJobs } = require('./courseOutline');
const validId = id => { if (typeof id !== 'string' || !/^[a-z0-9-]{4,40}$/i.test(id)) throw new Error('Invalid course draft'); return id; };
class CourseDrafts {
  constructor(base) { this.dir = path.join(base, 'course-drafts'); this.queue = Promise.resolve(); }
  file(id) { return path.join(this.dir, validId(id) + '.json'); }
  serial(work) { const run = this.queue.then(work, work); this.queue = run.catch(() => {}); return run; }
  async read(id, scope) {
    let r;
    try { r = JSON.parse(await appFiles.readText(this.file(id)) ?? (() => { throw Object.assign(new Error('none'), { code: 'ENOENT' }); })()); }
    catch (e) { if (e.code === 'ENOENT') throw new Error('Course draft no longer exists'); throw e; }
    if (r.schema !== 1 || r.id !== id || !Number.isSafeInteger(r.revision)) throw new Error('Unsupported course draft');
    if (r.scope !== scope) throw new Error('This course draft belongs to another vault');
    return r;
  }
  async save(record, guard = () => {}) {
    const raw = JSON.stringify(record);
    if (Buffer.byteLength(raw) > 8 * 1024 * 1024) throw new Error('Course draft exceeds 8 MB; use less source material');
    guard(); await appFiles.writeText(this.file(record.id), raw, { guard });
    return record;
  }
  create(scope, input, guard) {
    return this.serial(async () => {
      const names = await appFiles.list(this.dir);
      if (names.filter(n => n.endsWith('.json')).length >= 100) throw new Error('Discard an old course draft first');
      return this.save({ schema: 1, id: randomUUID(), scope, revision: 0, created: Date.now(),
        input, outline: null, approved: false, jobs: {}, reviews: {}, notes: [], status: 'outline', error: '', courseId: null }, guard);
    });
  }
  update(id, scope, revision, change, guard = () => {}) {
    return this.serial(async () => {
      const r = await this.read(id, scope); guard();
      if (r.revision !== revision) throw new Error('Course draft changed; reopen it');
      await change(r); r.revision++; r.updated = Date.now();
      return this.save(r, guard);
    });
  }
  async list(scope, active) {
    await this.queue;
    const names = await appFiles.list(this.dir);
    const rows = [];
    for (const name of names.filter(n => /^[a-z0-9-]{4,40}\.json$/i.test(n))) {
      let r;
      try { r = JSON.parse(await appFiles.readText(path.join(this.dir, name))); } catch { continue; }
      if (r.schema !== 1 || r.scope !== scope) continue;
      rows.push({ id: r.id, revision: r.revision, title: r.outline?.title || r.input.request, created: r.created,
        status: active.has(r.id) ? 'running' : r.courseId ? 'saved' : r.approved ? 'interrupted' : 'outline',
        completed: Object.keys(r.jobs).length, total: r.outline?.units.reduce((n, u, i) => n + courseJobs(u, i).length, 0) || 0,
        error: r.error, courseId: r.courseId });
    }
    return rows.sort((a, b) => b.created - a.created);
  }
  remove(id, scope) { return this.serial(async () => { await this.read(id, scope); await appFiles.remove(this.file(id)); }); }
}
module.exports = { CourseDrafts };
