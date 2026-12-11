'use strict';
/*
 * Who may change the index records of a folder area's files (plan 03 §5.4 point 5): creating, renaming, moving or
 * deleting a file inside an area is a write to it, so only people who can write there may. Every member checks it on
 * the index update itself (validate, from the signer), and this computer checks it before it makes such a change
 * (why, from this device). Reads of the index are open: the records are sealed, not gated.
 */
const areas = require('./areas');
const areaSeal = require('./areaSeal');
const { personOf } = require('./groups');

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ctxOf = (shared, index) => areas.contextOf(shared.permissions, index, shared.roster.list(), (d) => shared.permissions.isAdmin(d));

/** The areas a record belongs to: a sealed record names its own, a plain one lies at its path. */
function areaIds(list, record) {
  if (areaSeal.isSealedRecord(record)) return [record.a];
  const area = record && typeof record === 'object' && typeof record.path === 'string' ? areas.areaFor(list, record.path) : null;
  return area ? [area.id] : [];
}

/** Throws unless `author` (a device, hex) may write every area whose file records changed between `before` and `after` (Y.Docs). */
function validate(shared, before, after, author) {
  const list = shared.permissions.areas || [];
  if (!list.length || typeof author !== 'string') return;
  const person = (() => { const e = shared.roster.entry(author); return e ? personOf(e) : null; })();
  const ctx = ctxOf(shared, after), every = areas.everyoneOf(shared.roster.list());
  const b = before.getMap('files'), a = after.getMap('files');
  for (const id of new Set([...b.keys(), ...a.keys()])) {
    const old = b.get(id), next = a.get(id);
    if (same(old, next)) continue;
    for (const areaId of new Set([...areaIds(list, old), ...areaIds(list, next)])) {
      const area = list.find((x) => x.id === areaId);
      if (area && (!person || areas.accessOf(area, person, ctx, every) !== 'write')) throw new Error(`Only people who can write in ${area.name} can change its files`);
    }
  }
}

/** The reason this computer may not change the index at `rel` (a path in the vault) now, or ''. */
function why(shared, rel, options = {}) {
  const list = shared.permissions.areas || [];
  if (!list.length || !(options.create || options.metadata || options.tree || options.move)) return '';
  const me = shared.device.publicKey.toString('hex'), e = shared.roster.entry(me), person = e ? personOf(e) : null;
  const ctx = ctxOf(shared, shared.docs.index), every = areas.everyoneOf(shared.roster.list());
  for (const path of [rel, options.sourcePath]) {
    const area = typeof path === 'string' ? areas.areaFor(list, path) : null;
    if (area && (!person || areas.accessOf(area, person, ctx, every) !== 'write')) return `You can only read ${area.name}`;
  }
  return '';
}

module.exports = { validate, why };
