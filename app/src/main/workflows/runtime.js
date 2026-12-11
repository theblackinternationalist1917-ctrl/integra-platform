'use strict';
const EventEmitter = require('node:events');
const path = require('node:path');
const { WorkflowStorage } = require('./storage');
const c = require('./crypto');
const commands = require('./commands');
const { acceptRecord } = require('./records');
const domainPromise = Promise.all([import('../../renderer/js/workflows/contracts.js'), import('../../renderer/js/workflows/completion.js'), import('../../renderer/js/workflows/projection.js'), import('../../renderer/js/workflows/board.js'), import('../../renderer/js/courseFormat.js')])
  .then(([a, b, c, d, e]) => ({ ...a, ...b, ...c, ...d, checkCourse: e.checkCourse, publicCourse: e.publicCourse }));
class WorkflowRuntime extends EventEmitter {
  constructor(shared, dir = path.join(shared.dataDir, shared.id, 'workflows')) {
    super(); shared.authority ||= new (require('../collab/authority').Authority)(); this.shared = shared; this.storage = new WorkflowStorage(dir, shared.device);
    this.manifests = new Map(); this.grants = new Map(); this.events = new Map(); this.pending = new Map(); this.contents = new Map();
    this.checkpoint = null; this.history = new Set(); this.processed = new Set();
  }
  async open() {
    this.domain = await domainPromise; await this.storage.open();
    require('./transport').wire(this);
    const records = Object.values(this.storage.data.records);
    // Disk records were verified before the atomic journal write. Still verify signatures,
    // contracts and causal links on recovery, without invalidating accepted history on rotation.
    for (const raw of records) if (['checkpoint', 'fence'].includes(raw.kind)) {
      acceptRecord(this, raw, { historical: true }); this.index(raw);
    }
    for (const raw of records.filter(r => !['checkpoint', 'fence'].includes(r.kind))) this.pending.set(c.hash(raw), raw);
    await this.drain(true);
    if (this.pending.size) throw new Error('Incomplete workflow journal; recover the retained generation');
    for (const [id, raw] of Object.entries(this.storage.data.waiting)) this.pending.set(id, raw);
    await this.drain();
    this.shared.on('permission', this.onPermission = () => {
      this.storage.serial(async () => {
        if (this.checkpoint && this.shared.permissions.ready && !this.shared.permissions.locked && this.shared.permissions.isAdmin())
          await this.ingest(this.checkpointFor(this.checkpoint.generation, [], 'fence'));
        for (const peer of this.shared.peers) this.sync(peer);
      }).catch(() => this.emit('recovery', 'Workflow policy checkpoint requires recovery'));
    });
    this.membershipHash = this.membership();
    this.shared.on('doc', this.onIndex = doc => {
      if (doc !== 'index') return;
      const hash = this.membership(); if (hash === this.membershipHash) return; this.membershipHash = hash;
      this.storage.serial(async () => { await this.drain(); await this.processRequests(); })
        .catch(() => this.emit('recovery', 'Workflow membership catch-up requires recovery'));
    });
    if (this.checkpoint && this.checkpoint.policy !== this.shared.permissions.hash && this.shared.permissions.ready
      && !this.shared.permissions.locked && this.shared.permissions.isAdmin()
      && !records.some(r => r.kind === 'fence' && r.policy === this.shared.permissions.hash))
      await this.ingest(this.checkpointFor(this.checkpoint.generation, [], 'fence'));
    return this;
  }
  membership() {
    const { readGroups, personOf } = require('../collab/groups');
    return c.hash({ groups: readGroups(this.shared.docs.index).map(g => [g.id, g.epoch, g.people]),
      people: [...new Set(this.shared.roster.list().map(personOf))].sort() });
  }
  head(id, choice = null) {
    const all = [...this.manifests].filter(([, r]) => r.plan.id === id);
    if (!all.length) return null;
    const ancestors = new Set(all.flatMap(([, r]) => r.previous)), heads = all.filter(([h]) => !ancestors.has(h)).map(([h]) => h).sort();
    if (choice && !heads.includes(choice)) throw new Error('Choose a current workflow revision');
    const record = this.manifests.get(choice || heads[0]), ancestry = new Set(), stack = [...heads];
    while (stack.length) {
      const h = stack.pop(); if (ancestry.has(h)) continue; ancestry.add(h);
      stack.push(...(this.manifests.get(h)?.previous || []));
    }
    const group = record.plan.group && require('../collab/groups').readGroups(this.shared.docs.index).find(g => g.id === record.plan.group);
    const grants = [...this.grants.values()].filter(g => {
      if (g.workflow !== id || g.policy !== this.shared.permissions.hash || g.epoch !== this.shared.epoch
        || (group && g.groupEpoch < group.epoch)
        || (g.basis ? !ancestry.has(g.basis) : !record.grants.some(v => c.hash(v) === c.hash(g)))) return false;
      try { require('./records').grantScope(record.plan, g); return true; } catch { return false; }
    }).sort((a, b) => c.hash(a).localeCompare(c.hash(b)));
    return { heads, conflict: heads.length !== 1, record, grants };
  }
  index(raw) {
    const id = c.hash(raw);
    if (raw.kind === 'manifest') { this.manifests.set(id, raw); for (const g of raw.grants) this.grants.set(c.hash(g), g); }
    if (raw.kind === 'grant') { this.grants.set(id, raw); this.processed.add(raw.request); }
    if (raw.kind === 'receipt') this.events.set(raw.event.id, raw.event);
    if (raw.kind === 'content') {
      // The newest published content; equal sequences (two admins at once) settle on the hash.
      const old = this.contents.get(raw.workflow);
      if (!old || raw.sequence > old.sequence || (raw.sequence === old.sequence && id > c.hash(old))) this.contents.set(raw.workflow, raw);
    }
    if (raw.kind === 'checkpoint' && (!this.checkpoint || raw.sequence > this.checkpoint.sequence)) this.checkpoint = raw;
    if (raw.kind === 'checkpoint' || raw.kind === 'fence') for (const h of raw.accepted) this.history.add(h);
    if (raw.kind === 'manifest') this.processed.add(raw.operationId);
  }
  async ingest(raw, { historical = false, local = false, guard = this.commandGuard || (() => {}) } = {}) {
    guard();
    const id = c.hash(c.packet(raw));
    if (this.storage.data.records[id]) return { id, duplicate: true };
    if (Object.keys(this.storage.data.records).length + this.pending.size >= 20000) throw new Error('Workflow event capacity reached');
    try {
      if (!acceptRecord(this, raw, { historical: historical || this.history.has(id) })) {
        this.pending.set(id, raw); this.storage.data.waiting[id] = raw; await this.storage.save(); return { id, pending: true };
      }
    } catch (e) { return this.storage.reject(raw, e.message); }
    // Save first, publish second. Restart catch-up is also the durable outbox.
    const policy = this.shared.permissions.hash, epoch = this.shared.epoch, authority = this.shared.authority.revision;
    const past = historical || this.history.has(id);
    const participants = raw.kind === 'manifest' && local && !past ? c.hash(commands.people(this, raw.plan).sort()) : null;
    const fence = () => {
      guard();
      if (policy !== this.shared.permissions.hash || epoch !== this.shared.epoch || authority !== this.shared.authority.revision
        || !this.shared.permissions.ready || this.shared.permissions.busy || this.shared.disabled || this.shared.stopping || this.shared.permissions.locked
        || (participants && participants !== c.hash(commands.people(this, raw.plan).sort()))) {
        const e = new Error('Workflow authority changed during persistence'); e.code = 'WORKFLOW_FENCE'; throw e;
      }
      try {
        if (!acceptRecord(this, raw, { historical: past })) throw new Error('Workflow predecessors changed during persistence');
      } catch (e) { e.code = 'WORKFLOW_FENCE'; throw e; }
    };
    fence.commit = work => this.shared.authority.commit(work);
    try {
      await this.storage.keep(raw, fence, () => {
        this.index(raw); this.pending.delete(id);
        this.emit('record', raw); this.emit('changed', raw.kind);
        if (raw.kind === 'checkpoint') for (const peer of this.shared.peers) if (peer.workflowVersion !== 1) peer.close('Update Integra to use upgraded shared workflows');
      });
    } catch (e) {
      if (e.code === 'WORKFLOW_FENCE') return this.storage.reject(raw, e.message);
      throw e;
    }
    return { id };
  }
  async drain(historical = false) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const [id, raw] of this.pending) {
        try {
          if (acceptRecord(this, raw, { historical: historical || this.history.has(id) })) {
            if (!this.storage.data.records[id]) {
              const result = await this.ingest(raw, { historical });
              if (result.rejected) { this.pending.delete(id); delete this.storage.data.waiting[id]; await this.storage.save(); continue; }
            } else this.index(raw);
            this.pending.delete(id); changed = true;
          }
        } catch (e) {
          if (historical) throw e;
          await this.storage.reject(raw, e.message); this.pending.delete(id); delete this.storage.data.waiting[id]; await this.storage.save();
        }
      }
    }
  }
  async receive(raw) {
    return this.storage.serial(async () => {
      const result = await this.ingest(raw); await this.drain(); await this.processRequests(); return result;
    });
  }
  async processRequests() {
    if (!this.shared.permissions.isAdmin() || this.shared.permissions.locked) return;
    for (const raw of Object.values(this.storage.data.records)) if (raw.kind === 'request' && !this.processed.has(raw.id)) {
      if (raw.policy !== this.shared.permissions.hash) continue;
      try { const result = await commands.processRequest(this, raw); if (result?.deferred) continue; } catch (e) {
        // Payloads stay encrypted in recovery; errors must never log the decrypted request.
        await this.storage.reject(raw, e.code === 'WORKFLOW_CONFLICT' ? 'Request revision conflict' : 'Request authorization failed');
      }
      this.processed.add(raw.id);
    }
  }
  apply(command, guard = () => {}) {
    this.domain.exact(command, ['operationId', 'action', 'expectedRevision'],
      ['workflow', 'patch', 'item', 'requirement', 'expectedRequirementRevision', 'plan', 'expectedHeads', 'chooseHead', 'changes']);
    return this.storage.serial(() => this.storage.operation(command, async () => {
      guard(); const actor = commands.context(this);
      // Crash after publication but before operation result: recover the existing result.
      const publicOperation = c.hash({ workflowOperation: command.operationId });
      const old = [...this.manifests].find(([, r]) => r.operationId === publicOperation);
      if (old) return { id: old[1].plan.id, revision: old[1].plan.revision, record: old[0] };
      this.commandGuard = guard;
      try { const result = await commands.apply(this, { ...command, operationId: publicOperation }, actor); await this.processRequests(); guard(); return result; }
      finally { this.commandGuard = null; }
    }));
  }
  async inspect(id, { head = null } = {}) {
    const actor = commands.context(this), s = this.head(id, head);
    if (!s) return null;
    const plan = structuredClone(s.record.plan), mine = commands.ownership(this, s.record);
    const events = [...this.events.values()];
    const own = Object.entries(mine.slots).filter(([, slot]) => actor.admin || slot.person === actor.person)
      .map(([id, slot]) => {
        const local = this.storage.local.keys[id];
        const g = s.grants.find(g => g.slot === id && g.publicKey === local?.publicKey) || s.grants.find(g => g.slot === id);
        return { id, ...slot, provisioning: g ? local?.publicKey === g.publicKey ? 'ready' : 'paired-device-required' : 'pending',
          completion: this.domain.declaration(events.filter(e => e.workflow === plan.id && e.item === slot.item && e.requirement === slot.requirement
            && e.revision === slot.revision && (plan.items.find(i => i.id === slot.item)?.policy === 'any' || e.slot === id))) };
      });
    const progress = this.domain.completionState(plan, events.filter(e => e.workflow === id));
    progress.individual = Object.fromEntries(plan.items.filter(i => i.contribution === 'individual').map(i => {
      const slots = i.responsibility ? [i.responsibility] : s.grants.filter(g => g.item === i.id).map(g => g.slot);
      return [i.id, this.domain.declaration(events.filter(e => e.workflow === id && e.item === i.id && slots.includes(e.slot)))];
    }));
    if (s.conflict) for (const phase of Object.values(progress.phases)) { phase.ready = false; phase.conflict = true; }
    return this.domain.projection({ capabilities: this.domain.CAPABILITIES, plan, conflict: s.conflict, heads: s.heads,
      revisions: Object.fromEntries(s.heads.map(h => [h, this.manifests.get(h).plan.revision])), progress,
      private: { responsibilities: own, extensions: Object.fromEntries(Object.entries(mine.extensions).filter(([, p]) => actor.admin || p === actor.person)),
        nominations: mine.nominations.filter(n => actor.admin || n.person === actor.person),
        coordination: Object.entries(this.storage.local.pending).filter(([op, p]) => !this.processed.has(op)
          && (p.workflow === id || p.command?.workflow === id)
          && !(p.action === 'provision' && s.grants.some(g => g.slot === p.slot && g.publicKey === p.publicKey)))
          .map(([operationId, p]) => ({ operationId, action: p.action, status: p.command && p.command.expectedRevision !== plan.revision ? 'revision-conflict' : 'pending' })),
        learning: structuredClone(this.storage.local.learning[id] || {}) } }, actor);
  }
  /** The course a shared curriculum teaches, with its keys (marking happens in this process). */
  content(id) { return this.contents.get(id)?.course || null; }
  async list() {
    commands.context(this);
    return [...new Set([...this.manifests.values()].map(r => r.plan.id))].filter(id => !this.head(id).record.plan.archived).map(id => {
      const h = this.head(id); return { id, title: h.record.plan.title, type: h.record.plan.type, revision: h.record.plan.revision, conflict: h.conflict };
    });
  }
  declareCompletion(command, { directUser = false, guard = () => {} } = {}) {
    if (!directUser) return Promise.reject(new Error('A direct user completion command is required'));
    this.domain.exact(command, ['operationId', 'workflow', 'expectedRevision', 'slot', 'expectedRequirementRevision', 'value'], ['parents']);
    return this.storage.serial(() => this.storage.operation(command, async () => {
      guard(); const actor = commands.context(this), state = this.head(command.workflow);
      if (!state || state.conflict || command.expectedRevision !== state.record.plan.revision) commands.conflict();
      const mine = commands.ownership(this, state.record);
      const slot = mine.slots[command.slot];
      if (!slot || slot.person !== actor.person || slot.state !== 'required'
        || !commands.people(this, state.record.plan).includes(actor.person)) throw new Error('Only the responsible person can declare completion');
      if (command.expectedRequirementRevision !== slot.revision) commands.conflict('Requirement revision changed');
      if (!['complete', 'retract'].includes(command.value)) throw new Error('Choose completion or retraction');
      const local = this.storage.local.keys[command.slot];
      const g = state.grants.find(g => g.slot === command.slot && g.publicKey === local?.publicKey) || state.grants.find(g => g.slot === command.slot);
      if (!g) { await this.provision(command.workflow, command.slot); return { pending: true, reason: 'Responsibility credential is awaiting authorization' }; }
      if (!local) throw new Error('Pair a confirmed owner device or recover this responsibility credential');
      const pair = { publicKey: Buffer.from(local.publicKey, 'hex'), secretKey: Buffer.from(local.secretKey, 'hex') };
      if (local.publicKey !== g.publicKey) throw new Error('Responsibility credential was replaced');
      const eventId = c.hash({ workflowCompletion: command.operationId, grant: c.hash(g) });
      const prior = this.events.get(eventId);
      if (prior) return { event: prior.id };
      const relevant = [...this.events.values()].filter(e => e.workflow === g.workflow && e.item === g.item && e.requirement === g.requirement
        && e.revision === g.revision && (state.record.plan.items.find(i => i.id === g.item).policy === 'any' || e.slot === g.slot));
      const heads = this.domain.declaration(relevant).heads;
      if (command.parents && JSON.stringify([...command.parents].sort()) !== JSON.stringify([...heads].sort())) commands.conflict('Completion heads changed');
      const e = c.signed({ v: 1, id: eventId, vault: this.shared.id, workflow: g.workflow, item: g.item,
        requirement: g.requirement, revision: g.revision, slot: g.slot, value: command.value, parents: heads, grant: c.hash(g) }, pair);
      const record = { v: 1, kind: 'receipt', vault: this.shared.id, policy: this.shared.permissions.hash, event: e, signature: e.signature };
      guard(); const accepted = await this.ingest(record, { guard, local: true });
      if (accepted.rejected) throw new Error(accepted.reason);
      return { event: e.id };
    }));
  }
  async provision(workflow, slot) {
    if (!this.storage.local.keys[slot]) {
      const pair = c.keys.newSigningPair();
      this.storage.local.keys[slot] = { publicKey: pair.publicKey.toString('hex'), secretKey: pair.secretKey.toString('hex') };
      await this.storage.saveLocal();
    }
    return commands.request(this, { action: 'provision', workflow, slot, publicKey: this.storage.local.keys[slot].publicKey });
  }
  prepareCredentials(id) {
    return this.storage.serial(async () => {
      const actor = commands.context(this), state = this.head(id); if (!state || state.conflict) commands.conflict();
      const mine = commands.ownership(this, state.record), results = [];
      for (const [slot, info] of Object.entries(mine.slots)) if (info.person === actor.person && info.state === 'required'
        && !state.grants.some(g => g.slot === slot)) results.push(await this.provision(id, slot));
      await this.processRequests(); return results;
    });
  }
  saveLearning(id, record) {
    return this.storage.serial(async () => {
      commands.context(this); if (!this.head(id)) throw new Error('Unknown workflow');
      const json = JSON.stringify(record);
      if (!json || Buffer.byteLength(json) > 1024 * 1024 || !record || Object.getPrototypeOf(record) !== Object.prototype) throw new Error('Invalid learning record');
      this.storage.local.learning[id] = JSON.parse(json); await this.storage.saveLocal(); return { saved: true };
    });
  }
  async exported(id) {
    const view = await this.inspect(id); if (!view) throw new Error('Unknown workflow');
    let overviewContent;
    if (view.plan.overview.kind === 'note') {
      if (this.resolveOverview) return this.domain.portable(view.plan, { overviewContent: await this.resolveOverview(view.plan.overview.note) });
      const note = view.plan.overview.note, entry = this.shared.docs.entry?.(note);
      if (!entry || entry.deleted || entry.kind !== 'text') throw new Error('Restore the Overview note before exporting');
      overviewContent = (await this.shared.docs.text(note)).getText('body').toString();
    }
    return this.domain.portable(view.plan, { overviewContent });
  }
  checkpointFor(generation, sources = [], kind = 'checkpoint') {
    const combined = kind === 'checkpoint' ? [...(this.checkpoint?.sources || []), ...sources] : sources;
    return c.envelope(this.shared, kind, { version: 1, generation,
      sequence: kind === 'checkpoint' ? (this.checkpoint?.sequence ?? -1) + 1 : 0,
      previous: kind === 'checkpoint' && this.checkpoint ? [c.hash(this.checkpoint)] : [],
      sources: [...new Map(combined.map(s => [`${s.kind}:${s.id}`, s])).values()], accepted: Object.keys(this.storage.data.records).sort() });
  }
  async upgrade(generation, sources, { directCreator = false, consumers = [] } = {}) {
    if (!directCreator || !this.shared.permissions.isCreator) throw new Error('Creator-controlled upgrade required');
    if (!['goals-v1', 'curricula-v1', 'overview-v1'].every(c => consumers.includes(c))) throw new Error('Workflow consumers are not ready; legacy views remain active');
    return this.storage.serial(async () => {
      const result = await this.ingest(this.checkpointFor(generation, sources));
      if (result.rejected) throw new Error(result.reason); return result;
    });
  }
  sync(peer) { require('./transport').sync(this, peer); }
  async close() { this.shared.off('permission', this.onPermission); this.shared.off('doc', this.onIndex); await this.storage.serial(async () => {}); }
}
module.exports = { WorkflowRuntime, domainPromise };
