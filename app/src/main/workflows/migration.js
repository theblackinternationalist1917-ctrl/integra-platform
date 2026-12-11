'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { writePrivateJson, readPrivateJson, serialQueue } = require('../collab/privateFile');
const { hash, seal, open, envelope, MAX_PACKET } = require('./crypto');
const { convert } = require('./legacy');
const { acceptRecord } = require('./records');
const CONSUMERS = ['goals-v1', 'curricula-v1', 'overview-v1'];
const LIMIT = 64 * 1024 * 1024;
const queues = new WeakMap();
async function immutable(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  let stored;
  try { stored = JSON.parse(await fs.readFile(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (stored) { if (hash(stored) !== hash(value)) throw new Error('Immutable migration backup mismatch'); return; }
  // Through the private-file path so Windows gets its owner-only ACL too (readPrivateJson checks it).
  await writePrivateJson(file, value, LIMIT);
}
class WorkflowMigration {
  constructor(runtime, { readSources, consumers = () => [], step = async () => {} }) {
    this.runtime = runtime; this.readSources = readSources; this.consumers = consumers; this.step = step;
    if (!queues.has(runtime)) queues.set(runtime, serialQueue()); this.serial = queues.get(runtime);
    this.dir = path.join(runtime.storage.dir, 'migrations');
  }
  async source() {
    const sources = await this.readSources();
    if (!Array.isArray(sources) || Buffer.byteLength(JSON.stringify(sources)) > LIMIT / 2) throw new Error('Legacy source capacity exceeded');
    const ordered = sources.toSorted((a, b) => `${a.kind}:${a.content.id}`.localeCompare(`${b.kind}:${b.content.id}`));
    const keys = ordered.map(s => `${s.kind}:${s.content.id}`);
    if (new Set(keys).size !== keys.length) throw new Error('Duplicate legacy source identity');
    return { sources: ordered, hash: hash(ordered) };
  }
  async preview() {
    const snapshot = await this.source(), converted = convert(snapshot.sources, this.runtime.shared.id);
    converted.targets.forEach(p => this.runtime.domain.workflow(p));
    return { generation: snapshot.hash, sourceCount: snapshot.sources.length, targetCount: converted.targets.length,
      mappings: converted.mappings, requires: CONSUMERS, active: false };
  }
  file(generation, name) {
    if (!/^[0-9a-f]{64}$/.test(generation)) throw new Error('Invalid migration generation');
    return path.join(this.dir, generation, name + '.json');
  }
  prepare() {
    return this.serial(async () => {
      const s = await this.source(), generation = s.hash, file = this.file(generation, 'manifest');
      let manifest = await readPrivateJson(file, 'migration manifest', LIMIT);
      if (manifest.schema && manifest.sourceHash !== s.hash) throw new Error('Migration source mismatch');
      manifest = { schema: 1, generation, sourceHash: s.hash, sources: s.sources.map(v => ({ kind: v.kind, id: v.content.id, hash: hash(v) })),
        steps: [], ...manifest };
      // Retrying does not encrypt a second backup with a different random sealed box.
      const backupFile = this.file(generation, 'backup');
      let backup = await readPrivateJson(backupFile, 'migration backup', LIMIT);
      if (!backup.boxes) { backup = { boxes: seal(s.sources, [this.runtime.shared.device.publicKey.toString('hex')]) }; await immutable(backupFile, backup); }
      if (hash(open(backup.boxes, this.runtime.shared.device, LIMIT)) !== s.hash) throw new Error('Migration backup verification failed');
      if (!manifest.steps.includes('backed-up')) manifest.steps.push('backed-up');
      await writePrivateJson(file, manifest, LIMIT); await this.step('backed-up');
      const converted = convert(s.sources, this.runtime.shared.id); converted.targets.forEach(p => this.runtime.domain.workflow(p));
      await immutable(this.file(generation, 'targets'), converted);
      manifest.targetHash = hash(converted); manifest.targetIds = converted.targets.map(p => p.id); manifest.mappings = converted.mappings;
      if (!manifest.steps.includes('converted')) manifest.steps.push('converted');
      await writePrivateJson(file, manifest, LIMIT); await this.step('converted');
      return { generation, prepared: true, targetIds: manifest.targetIds };
    });
  }
  async verify(generation) {
    const m = await readPrivateJson(this.file(generation, 'manifest'), 'migration manifest', LIMIT);
    const backup = await readPrivateJson(this.file(generation, 'backup'), 'migration backup', LIMIT);
    const targets = await readPrivateJson(this.file(generation, 'targets'), 'migration targets', LIMIT);
    const originals = open(backup.boxes, this.runtime.shared.device, LIMIT);
    if (m.schema !== 1 || m.generation !== generation || hash(originals) !== m.sourceHash || hash(targets) !== m.targetHash) throw new Error('Migration verification failed; originals remain active');
    if (m.sources.some((s, i) => hash(originals[i]) !== s.hash)) throw new Error('Migration source archive mismatch');
    targets.targets.forEach(p => this.runtime.domain.workflow(p));
    if (new Set(targets.targets.map(p => p.id)).size !== targets.targets.length) throw new Error('Duplicate migration target identities');
    if (hash(convert(originals, this.runtime.shared.id)) !== m.targetHash) throw new Error('Migration conversion verification failed');
    return { verified: true, generation, manifest: m, targets };
  }
  activate(generation, { directCreator = false } = {}) {
    return this.serial(() => this.runtime.storage.serial(async () => {
      const r = this.runtime, s = r.shared;
      if (!directCreator || !s.permissions.isCreator) throw new Error('Creator-controlled upgrade required');
      if (!CONSUMERS.every(c => this.consumers().includes(c))) throw new Error('Workflow consumers are not ready; originals remain active');
      const { manifest, targets } = await this.verify(generation);
      if ((await this.source()).hash !== manifest.sourceHash) throw new Error('Legacy data changed; prepare a fresh migration');
      if (r.checkpoint?.generation === generation) return { generation, active: true, duplicate: true };
      const records = targets.targets.map(plan => {
        if (r.head(plan.id)) throw new Error('Migration target already exists; no active work was overwritten');
        return envelope(s, 'manifest', { plan, previous: [], grants: [], boxes: [], operationId: `migration_${hash(plan).slice(0, 32)}` });
      });
      const checkpoint = envelope(s, 'checkpoint', { version: 1, generation,
        sequence: (r.checkpoint?.sequence ?? -1) + 1, previous: r.checkpoint ? [hash(r.checkpoint)] : [],
        sources: [...(r.checkpoint?.sources || []), ...manifest.sources.map(v => ({ kind: v.kind, id: v.id, hash: v.hash }))],
        accepted: [...Object.keys(r.storage.data.records), ...records.map(hash)].sort() });
      const policy = s.permissions.hash;
      for (const record of [...records, checkpoint]) {
        if (Buffer.byteLength(JSON.stringify(record)) > MAX_PACKET || !acceptRecord(r, record)) throw new Error('Migration packet validation failed');
      }
      await this.step('verified');
      const previous = r.storage.data.records;
      r.storage.data.records = { ...previous, ...Object.fromEntries([...records, checkpoint].map(p => [hash(p), p])) };
      try { await r.storage.save(() => { if (s.permissions.hash !== policy || s.permissions.locked) throw new Error('Migration policy changed'); }); }
      catch (e) { r.storage.data.records = previous; throw e; }
      // One durable journal replacement is the activation point. A crash before the following
      // in-memory notification recovers exactly this verified generation on restart.
      for (const record of [...records, checkpoint]) r.index(record);
      r.emit('record', checkpoint); for (const peer of s.peers) r.sync(peer);
      await this.step('activated'); return { generation, active: true };
    }));
  }
  recover(generation) {
    return this.serial(async () => {
      const result = await this.verify(generation), active = this.runtime.checkpoint?.generation === generation;
      // Never copy an old backup over active records. Recovery resumes staging, or verifies
      // the active generation while retaining its entire subsequent append-only journal.
      return { generation, verified: true, active, retainedEvents: this.runtime.events.size,
        action: active ? 'retained-active-writes' : 'resume-preparation', targetIds: result.manifest.targetIds };
    });
  }
}
module.exports = { WorkflowMigration, CONSUMERS };
