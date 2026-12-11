'use strict';
// Explicit personal instructions live privately in app data, bound to stable vault identities.
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const appFiles = require('./appFiles');
const fingerprint = text => createHash('sha256').update(text).digest('hex').slice(0, 24);
const STANDING = /^(?:from now on\b|always\b|remember (?:to|that)\b)/i;
const LOCAL = /^for the rest of (?:this|our|the) (?:conversation|chat|session)\b/i;
const scopeOf = value => {
  if (!['app', 'vault'].includes(value)) throw new Error('Instruction scope must be app or vault');
  return value;
};
function textOf(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 8000) throw new Error('Give an instruction of 1–8000 characters');
  return value.trim();
}
class InstructionStore {
  constructor(tasks) { this.tasks = tasks; this.file = path.join(tasks.base, 'instructions.json'); this.queue = Promise.resolve(); }
  async key(root) {
    await this.tasks.identity.resolve(root); // A replaced directory at the same path is a new vault.
    return path.basename(this.tasks.file(root), '.json');
  }
  async raw() {
    let value;
    const text = await appFiles.readText(this.file);
    if (text === undefined) return { schema: 1, revision: 0, rules: [], forgotten: [] };
    value = JSON.parse(text);
    if (value.schema !== 1 || !Number.isInteger(value.revision) || !Array.isArray(value.rules) || !Array.isArray(value.forgotten))
      throw new Error('Unsupported instruction store');
    const validScope = r => r && ['app', 'vault'].includes(r.scope) && (r.scope === 'app' ? r.vault === null : typeof r.vault === 'string');
    if (value.revision < 0 || value.rules.some(r => !validScope(r) || typeof r.id !== 'string' || !r.id || r.source !== 'direct_user'
      || typeof r.text !== 'string' || !r.text.trim() || r.text.length > 8000)
      || value.forgotten.some(r => !validScope(r) || typeof r.id !== 'string' || !/^[a-f0-9]{24}$/.test(r.id)))
      throw new Error('Invalid saved instructions');
    return value;
  }
  visible(row, key) { return row.scope === 'app' || row.scope === 'vault' && row.vault === key; }
  view(data, key) {
    return { revision: data.revision, rules: data.rules.filter(r => this.visible(r, key)).map(({ vault, ...r }) => r),
      forgotten: data.forgotten.filter(r => this.visible(r, key)).map(r => r.id) };
  }
  async list(root, guard = () => {}) {
    const key = await this.key(root); await this.queue; guard();
    const data = await this.raw(); guard(); return this.view(data, key);
  }
  change(root, transform, guard = () => {}) {
    const run = this.queue.then(async () => {
      const key = await this.key(root), data = await this.raw(); guard();
      transform(data, key);
      for (const scope of ['app', 'vault']) {
        const rows = data.rules.filter(r => r.scope === scope && (scope === 'app' || r.vault === key));
        if (rows.length > 100 || rows.reduce((n, r) => n + r.text.length, 0) > 16000) throw new Error('Saved instructions are full for this scope');
      }
      if (JSON.stringify(data).length > 4000000) throw new Error('Instruction store is full');
      data.revision++; await appFiles.writeText(this.file, JSON.stringify(data), { guard });
      return this.view(data, key);
    });
    this.queue = run.catch(() => {}); return run;
  }
  save(root, change, guard) {
    if (!change || typeof change !== 'object') throw new Error('Give an instruction');
    const text = textOf(change.text), requestedScope = change.scope === undefined ? null : scopeOf(change.scope);
    return this.change(root, (data, key) => {
      if (change.expected_revision !== data.revision) throw new Error('Instructions changed; reload before editing');
      const old = change.id && data.rules.find(r => r.id === change.id && this.visible(r, key));
      if (change.id && !old) throw new Error('Instruction not found');
      const scope = requestedScope || old?.scope || 'vault';
      if (old) { this.forgetText(data, old); data.rules = data.rules.filter(r => r.id !== old.id); }
      data.rules.push({ id: old?.id || randomUUID(), scope, vault: scope === 'vault' ? key : null,
        text, source: 'direct_user', updated: Date.now() });
      data.forgotten = data.forgotten.filter(r => !(r.id === fingerprint(text) && r.scope === scope && r.vault === (scope === 'vault' ? key : null)));
    }, guard);
  }
  forgetText(data, rule) {
    data.forgotten.push({ id: fingerprint(rule.text), scope: rule.scope, vault: rule.vault });
    data.forgotten = data.forgotten.slice(-2000);
  }
  remove(root, id, revision, guard) {
    return this.change(root, (data, key) => {
      if (revision !== data.revision) throw new Error('Instructions changed; reload before editing');
      const old = data.rules.find(r => r.id === id && this.visible(r, key));
      if (!old) throw new Error('Instruction not found');
      this.forgetText(data, old); data.rules = data.rules.filter(r => r.id !== id);
    }, guard);
  }
  remember(root, message, guard) {
    if (typeof message !== 'string' || !STANDING.test(message.trim()) || LOCAL.test(message.trim())) return Promise.resolve();
    const text = textOf(message);
    return this.change(root, (data, key) => {
      if (data.rules.some(r => r.scope === 'vault' && r.vault === key && r.text === text)) return;
      data.rules.push({ id: randomUUID(), scope: 'vault', vault: key, text, source: 'direct_user', updated: Date.now() });
      data.forgotten = data.forgotten.filter(r => !(r.id === fingerprint(text) && r.scope === 'vault' && r.vault === key));
    }, guard);
  }
}
module.exports = { InstructionStore };
