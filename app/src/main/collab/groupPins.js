'use strict';
/*
 * Notes pinned for everyone in a shared vault: one more map in its index document, so they travel
 * the way its plans, reminders and chat do — encrypted, relayed by whoever is online, checked by
 * every member, frozen in lockdown, and kept on each computer while Integra is closed.
 *
 *   pins   `<file id>`   { at, by }   when it was pinned, and by whom (as they go by in the vault)
 *          `title`       { name }     what the section is called in this vault ('' or absent: "General Pins")
 *
 * Keyed by the file's id, so a pin follows its note through renames and moves with nothing to do.
 * The creator and administrators pin and unpin; other members may pin too when an administrator
 * allows it (`memberPins`, part of the vault's signed permissions — permissions.js), but never
 * unpin, and only they rename the section. Every index update is signed by the device that made it (signedState.js), so each change
 * is checked against its author's role as it arrives. The one removal anyone may make is of a pin
 * whose note is gone — the pinner does that when the list is full, so deleted notes never keep a place.
 *
 * Pinning a note that is already pinned (two members at once, say) just replaces who pinned it:
 * accepting that, rather than refusing a changed entry, keeps every member's copy the same
 * whichever of the two updates reaches them first.
 */
const Y = require('yjs');
const { cleanName } = require('./keys');
const { FILE_ID } = require('./docs');

const PINS = 'pins';
const TITLE = 'title';
const MAX_PINS = 200;
const MAX_NAME = 60;

const entries = (doc) => (doc.share.has(PINS) ? [...doc.getMap(PINS).entries()] : []);
const wellFormed = (raw) => raw && typeof raw === 'object' && !Array.isArray(raw) && !(raw instanceof Y.AbstractType)
  && Object.keys(raw).length === 2 && Number.isSafeInteger(raw.at) && raw.at > 0
  && typeof raw.by === 'string' && raw.by === cleanName(raw.by);
const cleanTitle = (value) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) : '');
const wellFormedTitle = (raw) => raw && typeof raw === 'object' && !Array.isArray(raw) && !(raw instanceof Y.AbstractType)
  && Object.keys(raw).length === 1 && typeof raw.name === 'string' && raw.name === cleanTitle(raw.name);

/**
 * Bounds a staged index's pins. `canPin` says whether the update's author may pin, `isAdmin`
 * whether they may unpin; `live` is the set of file ids still in the vault after the update.
 * `historical` is replay: the records were admitted when they arrived, so authorship is not
 * re-litigated against the roster as it stands now (a past pinner may since have been demoted).
 */
function validatePins(before, after, { canPin = false, isAdmin = false, live = new Set(), locked = false, historical = false } = {}) {
  const was = new Map(entries(before)), is = new Map(entries(after));
  const wasTitle = was.get(TITLE), isTitle = is.get(TITLE);
  was.delete(TITLE); is.delete(TITLE);
  // Twice what a writer keeps (pin() refuses at MAX_PINS): two pins made at once on a full list must
  // still be taken by every member, or each would refuse the other's index changes from then on.
  if (is.size > 2 * MAX_PINS) throw new Error('The vault\'s pinned notes are full');
  for (const [id, value] of is) {
    if (!FILE_ID.test(id) || !wellFormed(value)) throw new Error('Invalid shared pin');
  }
  if (isTitle !== undefined && !wellFormedTitle(isTitle)) throw new Error('Invalid shared pin');
  if (JSON.stringify(wasTitle) !== JSON.stringify(isTitle)) {
    if (locked && !historical) throw new Error('The shared vault is locked');
    if (!isAdmin && !historical) throw new Error('Only the creator or an administrator can rename General Pins');
  }
  const changed = [...is].some(([id, v]) => JSON.stringify(was.get(id)) !== JSON.stringify(v));
  const gone = [...was.keys()].filter((id) => !is.has(id));
  if (locked && !historical && (changed || gone.length)) throw new Error('The shared vault is locked');
  if (changed && !canPin && !isAdmin && !historical) throw new Error('Only the creator or an administrator can pin a note for everyone');
  if (!isAdmin && !historical && gone.some((id) => live.has(id))) throw new Error('Only the creator or an administrator can unpin a note for everyone');
}

/** What General Pins is called in this vault, or '' for the usual name. */
function readTitle(doc) {
  const raw = doc.share.has(PINS) ? doc.getMap(PINS).get(TITLE) : undefined;
  return wellFormedTitle(raw) ? raw.name : '';
}

function rename(doc, name) {
  const clean = cleanTitle(name);
  doc.transact(() => { if (clean) doc.getMap(PINS).set(TITLE, { name: clean }); else doc.getMap(PINS).delete(TITLE); }, 'local');
}

/** Pinned file ids, most recently pinned last. */
function readPins(doc) {
  return entries(doc).filter(([id, raw]) => FILE_ID.test(id) && wellFormed(raw))
    .sort(([a, x], [b, y]) => (x.at - y.at) || (a < b ? -1 : 1))
    .map(([id, raw]) => ({ id, at: raw.at, by: raw.by }));
}

/** Pins `fileId` for everyone. When the list is full, pins of notes that are gone make room. */
function pin(doc, fileId, { by, live, at = Date.now() }) {
  if (!FILE_ID.test(fileId)) throw new Error('Invalid file id');
  const map = doc.getMap(PINS);
  const stale = [...map.keys()].filter((id) => id !== TITLE && !live.has(id));
  if (!map.has(fileId) && map.size - (map.has(TITLE) ? 1 : 0) - stale.length >= MAX_PINS) throw new Error(`At most ${MAX_PINS} notes can be pinned for everyone`);
  doc.transact(() => {
    if (map.size - (map.has(TITLE) ? 1 : 0) >= MAX_PINS) for (const id of stale) map.delete(id);
    map.set(fileId, { at, by: cleanName(by) || 'Someone' });
  }, 'local');
}

function unpin(doc, fileId) {
  if (doc.share.has(PINS) && doc.getMap(PINS).has(fileId)) doc.transact(() => doc.getMap(PINS).delete(fileId), 'local');
}

/** The pins into a fresh index (a permission checkpoint), so a policy change keeps them. */
function copyPins(from, to) {
  for (const [id, value] of entries(from)) {
    if ((FILE_ID.test(id) && wellFormed(value)) || (id === TITLE && wellFormedTitle(value))) to.getMap(PINS).set(id, { ...value });
  }
}

module.exports = { PINS, MAX_PINS, validatePins, readPins, readTitle, rename, pin, unpin, copyPins };
