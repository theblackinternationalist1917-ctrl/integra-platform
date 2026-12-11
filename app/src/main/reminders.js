'use strict';
/*
 * Reminders: a line of text and a time. Set by the person on the assistant panel's Reminders page,
 * or by the assistant (its set_reminder tool, through the engine's `reminders.set` host call).
 *
 * App-wide, like goals: one file in Application Support, whatever vault is open. At its time each
 * becomes a system notification, sent once — the timer waits for the next one due, and looks
 * again at least every minute, since a sleeping Mac stops timers. One that came due while
 * Integra was closed is sent when it opens, saying how late it is. Shown reminders stay listed
 * (as "Earlier") for a month, or until removed.
 *
 * In a shared vault a reminder can be for everyone there instead (sharedAgenda.js): it lives in the
 * vault, and each member's Mac sends it at its time. Which of those this Mac has sent, and which it
 * has cleared from its list, are kept here — clearing is one person's; cancelling is for everyone.
 * One a member set that was already more than a day past when this Mac first saw it (someone who
 * joined later) is listed as shown, not sent.
 */
const path = require('node:path');
const crypto = require('node:crypto');
const appFiles = require('./appFiles');

const MINUTE = 60000;
const KEEP_SHOWN = 30 * 24 * 60 * MINUTE;
const MAX_TEXT = 500;
const MAX_COUNT = 500;
const MAX_AHEAD = 3653 * 24 * 60 * MINUTE;
const STALE = 24 * 60 * MINUTE;

class ReminderStore {
  constructor(base, { now = Date.now } = {}) {
    this.file = path.join(base, 'reminders.json');
    this.now = now;
    this.items = null;
    this.writes = Promise.resolve();
    this.source = null;
    this.sharedSent = {}; // shared reminder id -> when this Mac showed it
    this.cleared = {}; // shared reminder id -> when this person cleared it from their list
  }

  /** Where shared reminders come from: `{ reminders(), addReminder(vault, r), removeReminders(vault, ids) }`. */
  useShared(source) { this.source = source; }

  /** Shared reminders as this Mac sees them: the same shape as its own, with `shared` saying where. */
  shared() {
    if (!this.source) return [];
    return this.source.reminders().filter(({ reminder }) => !this.cleared[reminder.id]).map(({ reminder: r, vault }) => ({
      id: r.id, text: r.text, at: r.at, source: 'member', by: r.by, createdAt: r.createdAt,
      ...(this.sharedSent[r.id] ? { firedAt: this.sharedSent[r.id] } : {}),
      shared: { vault: vault.id, name: vault.name, writable: !vault.blocked, reason: vault.blocked },
    }));
  }

  async load() {
    if (this.items) return this.items;
    try {
      // Unreadable: kept aside (jsonFile.js) rather than saved over with an empty list.
      const data = await appFiles.readJson(this.file, () => ({}), { valid: (v) => Boolean(v) && typeof v === 'object' });
      this.items = (Array.isArray(data.reminders) ? data.reminders : []).filter((r) =>
        r && typeof r.id === 'string' && typeof r.text === 'string' && Number.isFinite(r.at));
      const times = (o) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([, t]) => Number.isFinite(t)));
      this.sharedSent = times(data.sharedSent);
      this.cleared = times(data.cleared);
    } catch (error) { if (error?.code === 'locked') throw error; this.items = []; }
    return this.items;
  }

  /** Written whole, through a temporary file, one write at a time. */
  save() {
    // A shared reminder's marks are forgotten a while after the vault stops listing it.
    const known = new Set(this.source ? this.source.reminders().map(({ reminder }) => reminder.id) : []);
    const keep = (o) => Object.fromEntries(Object.entries(o).filter(([id, t]) => known.has(id) || t > this.now() - 2 * KEEP_SHOWN));
    const body = JSON.stringify({ reminders: this.items, sharedSent: keep(this.sharedSent), cleared: keep(this.cleared) }, null, 2);
    this.writes = this.writes.catch(() => {}).then(() => appFiles.writeText(this.file, body));
    return this.writes;
  }

  /** Still to come first, soonest first; then those already shown, latest first. */
  async list() {
    const items = await this.load();
    const cutoff = this.now() - KEEP_SHOWN;
    if (items.some((r) => r.firedAt && r.firedAt < cutoff)) {
      this.items = items.filter((r) => !(r.firedAt && r.firedAt < cutoff));
      await this.save();
    }
    // Shared ones a month past are taken out of the vault by whichever member sees that first.
    const old = this.shared().filter((r) => r.at < cutoff && r.shared.writable);
    for (const vault of new Set(old.map((r) => r.shared.vault))) {
      this.source.removeReminders(vault, old.filter((r) => r.shared.vault === vault).map((r) => r.id)).catch(() => {});
    }
    const all = [...this.items, ...this.shared().filter((r) => !(r.firedAt && r.firedAt < cutoff))];
    const upcoming = all.filter((r) => !r.firedAt).sort((a, b) => a.at - b.at);
    const shown = all.filter((r) => r.firedAt).sort((a, b) => b.at - a.at);
    return [...upcoming, ...shown].map((r) => ({ ...r, fired: Boolean(r.firedAt) }));
  }

  /** `vault`: a shared vault's id, for a reminder everyone there gets. */
  async add({ text, at, source = 'you', vault = null }) {
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
    const when = Number(at);
    if (!clean) throw new Error('Write what the reminder is for');
    if (!Number.isFinite(when)) throw new Error('Choose a date and time');
    if (when <= this.now()) throw new Error('That time has passed — choose one in the future');
    if (when > this.now() + MAX_AHEAD) throw new Error('A reminder can be at most ten years ahead');
    if (vault) {
      if (!this.source) throw new Error('Shared vaults are not running yet');
      const saved = await this.source.addReminder(vault, { text: clean, at: Math.round(when) });
      return { ...saved, source: 'member', shared: { vault } };
    }
    const items = await this.load();
    if (items.filter((r) => !r.firedAt).length >= MAX_COUNT) throw new Error(`At most ${MAX_COUNT} reminders can wait at once`);
    const reminder = { id: crypto.randomUUID(), text: clean, at: Math.round(when), source: source === 'assistant' ? 'assistant' : 'you', createdAt: this.now() };
    items.push(reminder);
    await this.save();
    return reminder;
  }

  /** One of this person's, or a shared one — cancelled for everyone in its vault. */
  async remove(id) {
    const shared = this.shared().find((r) => r.id === id);
    if (shared) return (await this.source.removeReminders(shared.shared.vault, [id])) > 0;
    const items = await this.load();
    this.items = items.filter((r) => r.id !== id);
    if (this.items.length !== items.length) await this.save();
    return this.items.length !== items.length;
  }

  /** Forget every reminder already shown. */
  async clearShown() {
    const items = await this.load();
    this.items = items.filter((r) => !r.firedAt);
    const shown = this.shared().filter((r) => r.firedAt);
    for (const r of shown) this.cleared[r.id] = this.now();
    if (this.items.length !== items.length || shown.length) await this.save();
  }

  /** The reminders now due, marked shown. */
  async takeDue() {
    const items = await this.load();
    const now = this.now();
    const due = items.filter((r) => !r.firedAt && r.at <= now);
    for (const r of due) r.firedAt = now;
    const shared = this.shared().filter((r) => !r.firedAt && r.at <= now);
    for (const r of shared) this.sharedSent[r.id] = now;
    if (!due.length && !shared.length) return [];
    await this.save();
    return [...due, ...shared.filter((r) => now - r.at <= STALE)];
  }

  /** When the next reminder is due, or null. */
  async next() {
    const pending = [...await this.load(), ...this.shared()].filter((r) => !r.firedAt).map((r) => r.at);
    return pending.length ? Math.min(...pending) : null;
  }
}

/** "5 minutes late", "2 hours late" — for a reminder sent after its time (the app was closed). */
function lateness(at, now) {
  const late = now - at;
  if (late < 2 * MINUTE) return '';
  if (late < 90 * MINUTE) return `${Math.round(late / MINUTE)} minutes late`;
  if (late < 36 * 60 * MINUTE) return `${Math.round(late / (60 * MINUTE))} hours late`;
  return `${Math.round(late / (1440 * MINUTE))} days late`;
}

class ReminderClock {
  constructor({ store, notify, changed = () => {}, now = Date.now }) {
    Object.assign(this, { store, notify, changed, now, timer: null, checking: null, stopped: false });
  }

  start() { this.stopped = false; this.check().catch(() => { if (!this.stopped) this.timer = setTimeout(() => this.start(), 5000); }); } // locked at launch: try again once keys are ready

  stop() { this.stopped = true; clearTimeout(this.timer); this.timer = null; }

  /** Send what is due, then wait for the next one (a minute at most). */
  check() {
    this.checking ||= (async () => {
      try {
        const due = await this.store.takeDue();
        for (const r of due) {
          const late = lateness(r.at, this.now());
          this.notify({ id: r.id, title: r.shared ? `Reminder · ${r.shared.name}` : 'Reminder', body: late ? `${r.text} (${late})` : r.text });
        }
        if (due.length) this.changed();
      } finally {
        this.checking = null;
        this.schedule().catch(() => {});
      }
    })();
    return this.checking;
  }

  async schedule() {
    clearTimeout(this.timer);
    if (this.stopped) return;
    const next = await this.store.next();
    const wait = next == null ? MINUTE : Math.max(250, Math.min(MINUTE, next - this.now()));
    this.timer = setTimeout(() => this.check().catch(() => {}), wait);
    this.timer.unref?.();
  }
}

module.exports = { ReminderStore, ReminderClock, lateness };
