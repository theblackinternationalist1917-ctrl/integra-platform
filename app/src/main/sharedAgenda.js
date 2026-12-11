'use strict';
/*
 * Plans and reminders shared through shared vaults (collab/agenda.js), for goals/store.js and
 * reminders.js. Every shared vault running on this Mac counts — whichever vault the window has
 * open, or none — so a group plan's dates are reminded and a group reminder is sent either way.
 *
 * A change this Mac did not just make itself — a member's edit, a vault coming up or going, a lock
 * — is announced as `changed`, once for a burst and only when what is listed actually differs, so
 * a page being typed into is not refreshed by its own saves or by members merely connecting.
 * Writing needs the vault's verified permissions, and none of it is allowed in lockdown: the
 * same rule as its notes.
 */
const EventEmitter = require('node:events');
const crypto = require('node:crypto');
const agenda = require('./collab/agenda');
const { writeBlock } = require('./collab/writeBlock');

/** Why this Mac may not change a vault's plans and reminders right now, or ''. */
const blocked = (shared) => writeBlock(shared, 'This shared vault is locked, so its plans and reminders cannot change');

class SharedAgenda extends EventEmitter {
  constructor() {
    super();
    this.service = null;
    this.names = new Map();
    this.alias = '';
    this.wired = new WeakSet();
    this.timer = null;
    this.signature = '';
  }

  /** Once shared vaults are set up (collabIpc.js); until then there is nothing shared. */
  attach(service, ready = Promise.resolve()) {
    this.service = service;
    service.on('changed', (id) => { this.#wire(id); this.#names(); this.#changed(); });
    ready.then(() => { for (const id of service.open.keys()) this.#wire(id); return this.#names(); }).then(() => this.#changed(), () => {});
  }

  #wire(id) {
    const shared = this.service?.live(id);
    if (!shared || this.wired.has(shared)) return;
    this.wired.add(shared);
    shared.on('doc', (docId) => { if (docId === 'index') this.#changed(); });
  }

  async #names() {
    const { vaults, alias } = await this.service.registry.read();
    this.alias = alias || '';
    this.names = new Map(Object.entries(vaults).map(([id, v]) => [id, v.name]));
  }

  #changed() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const now = this.#sign();
      if (now !== this.signature) { this.signature = now; this.emit('changed'); }
    }, 150);
    this.timer.unref?.();
  }

  #sign() {
    try { return JSON.stringify([this.vaults(), this.plans(), this.reminders()]); } catch { return String(Date.now()); }
  }

  /** After this Mac's own write: what is listed now is already known. */
  #wrote() { this.signature = this.#sign(); }

  #live() {
    if (!this.service) return [];
    return [...this.service.open.values()].map((o) => o.shared).filter((s) => s && !s.disabled && s.docs?.index);
  }

  #vault(shared) {
    return { id: shared.id, name: this.names.get(shared.id) || 'Shared vault', root: shared.root, blocked: blocked(shared) };
  }

  #writable(vaultId) {
    const shared = this.service?.live(vaultId);
    if (!shared) throw new Error('That shared vault is not running on this Mac');
    return { shared, assert: () => { const why = blocked(shared); if (why) throw new Error(why); } };
  }

  /** Shared vaults running here: `{id, name, root, blocked}`. */
  vaults() { return this.#live().map((s) => this.#vault(s)); }

  /** The shared vault at a folder, if it is one running here. */
  async forRoot(root) {
    const id = root && this.service ? await this.service.forRoot(root) : null;
    const shared = id && this.#live().find((s) => s.id === id);
    return shared ? this.#vault(shared) : null;
  }

  // --- plans (goals/store.js) ---------------------------------------------------------------------

  plans() {
    return this.#live().flatMap((shared) => {
      const vault = this.#vault(shared);
      return agenda.readPlans(shared.docs.index, { root: shared.root }).map((plan) => ({ plan, vault }));
    });
  }

  /** A plan's shared parts written to its vault; `share` when it is being shared for the first time. */
  /** `base`: the plan as the page last saw it, so only what it changed is written (agenda.writePlan). */
  async save(vaultId, plan, { share = false, base = null } = {}) {
    const { shared, assert } = this.#writable(vaultId);
    if (share) assert();
    const sharedBy = agenda.stamp(shared.docs.index, plan, this.alias || 'Someone');
    agenda.writePlan(shared.docs.index, plan, { root: shared.root, sharedBy: share ? this.alias || 'Someone' : sharedBy, guard: assert, base });
    this.#wrote();
  }

  async remove(vaultId, planId) {
    const { shared, assert } = this.#writable(vaultId);
    assert();
    agenda.deletePlan(shared.docs.index, planId);
    this.#wrote();
  }

  // --- reminders (reminders.js) -------------------------------------------------------------------

  reminders() {
    return this.#live().flatMap((shared) => {
      const vault = this.#vault(shared);
      return agenda.readReminders(shared.docs.index).map((reminder) => ({ reminder, vault }));
    });
  }

  async addReminder(vaultId, { text, at }) {
    const { shared, assert } = this.#writable(vaultId);
    assert();
    const reminder = { id: crypto.randomUUID(), text, at, by: this.alias || 'Someone', createdAt: Date.now() };
    agenda.writeReminder(shared.docs.index, reminder);
    this.#wrote();
    return reminder;
  }

  async removeReminders(vaultId, ids) {
    const { shared, assert } = this.#writable(vaultId);
    assert();
    const gone = agenda.deleteReminders(shared.docs.index, ids);
    this.#wrote();
    return gone;
  }
}

module.exports = { SharedAgenda, blocked };
