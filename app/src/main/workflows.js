'use strict';
// Vault-scoped private research drafts. Notes and shared-vault metadata are never written here.
const path = require('node:path');
const { TaskIdentity } = require('./taskIdentity');
const appFiles = require('./appFiles');
async function readRecord(file) {
  const text = await appFiles.readText(file);
  return text === undefined ? null : JSON.parse(text);
}
const idOf = id => {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Error('Invalid workflow id');
  return id;
};
class WorkflowStore {
  constructor(base) { this.base = base; this.identity = new TaskIdentity(base); this.queue = Promise.resolve(); }
  mutate(work) { const run = this.queue.then(work, work); this.queue = run.catch(() => {}); return run; }
  async directory(root) {
    await this.identity.resolve(root);
    return path.join(this.base, 'records', path.basename(this.identity.file(root), '.json'));
  }
  handle(root, name, args, guard = () => {}) {
    return this.mutate(async () => {
      guard(); const dir = await this.directory(root); guard();
      const id = idOf(args.workflow_id), file = path.join(dir, id + '.json');
      const old = await readRecord(file); guard();
      if (old && (old.schema !== 1 || old.id !== id)) throw new Error('Unsupported workflow record');
      if (name === 'workflow.read') return { state: old };
      if (name !== 'workflow.write') throw new Error('Unknown workflow host call');
      if (!Number.isInteger(args.expected_revision) || args.expected_revision !== (old?.revision || 0)) throw new Error('Workflow changed; reload it');
      const state = structuredClone(args.state);
      if (!state || state.schema !== 1 || state.id !== id) throw new Error('Invalid workflow record');
      state.revision = (old?.revision || 0) + 1;
      const raw = JSON.stringify(state);
      if (Buffer.byteLength(raw) > 2000000) throw new Error('Workflow record is too large');
      await appFiles.writeText(file, raw, { guard }); return { revision: state.revision };
    });
  }
  async list(root, active = new Set()) {
    await this.queue;
    const dir = await this.directory(root);
    const files = await appFiles.list(dir);
    const rows = [];
    for (const file of files) {
      if (!/^[a-zA-Z0-9_-]{1,64}\.json$/.test(file)) continue;
      const record = await readRecord(path.join(dir, file));
      if (!record || record.schema !== 1) continue;
      // When it last changed, for AI activity's days: the record is rewritten on every step.
      const updated = (await appFiles.modified(path.join(dir, file))) || 0;
      rows.push({ id: record.id, objective: record.objective, updated,
        state: record.state === 'running' && !active.has(record.id) ? 'interrupted' : record.state,
        completed: record.orders.filter(o => o.state === 'completed').length, total: record.orders.length });
    }
    return rows;
  }
}
module.exports = { WorkflowStore };
