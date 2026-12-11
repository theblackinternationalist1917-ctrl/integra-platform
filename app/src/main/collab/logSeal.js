'use strict';
/*
 * A shared vault's note logs at rest (plan 06 §5.8, "At rest"; plan 03 §5.4). Once a vault has the Everyone scope, every
 * record written to a note's log in `collab/<vault>/docs` is sealed under that scope's key for its current epoch, with the
 * document id bound in (areaSeal.js), so a stolen disk or a synced copy of the app folder holds no words. The index log is
 * never sealed: a locked computer still reads it (it is only wrapped keys, roles and sealed path records), and it must
 * keep serving without a content key.
 *
 * A log may hold both kinds: records written before the scope existed stay plain until the log is next rewritten, which
 * store.js does as soon as a note is loaded while this seals. A sealed record whose key this computer does not hold (locked,
 * or access taken away) is left on disk untouched and reads as unavailable; it is never dropped or treated as empty.
 */
const areas = require('./areas');
const areaSeal = require('./areaSeal');
const serving = require('./sealedServing');

const context = (docId) => `log:${docId}`;

/** `{ active(), seal(docId, plain), open(docId, bytes) }` for one set of documents; `parts` are read lazily each call. */
function logSealer(parts) {
  const cache = new Map(); // epoch → key
  const area = () => areas.everyoneArea(parts.permissions());
  function key(epoch) {
    const scope = area();
    if (!scope || parts.locked() || epoch > scope.epoch) return null;
    if (!cache.has(epoch)) cache.set(epoch, parts.pathSeal()?.keyFor(scope.id, epoch) || null);
    return cache.get(epoch);
  }
  const keyOf = (scope) => (id, epoch) => (scope && id === scope.id ? key(epoch) : null);
  return {
    /** A small JSON value as a sealed record, or the value itself while this vault does not seal (store.js decides which). */
    sealValue(id, value) {
      const scope = area(), k = scope && key(scope.epoch);
      return k ? areaSeal.sealRecord(k, scope.id, scope.epoch, context(id), value) : value;
    },
    /** The value inside a sealed record; a plain value as it is; null for a sealed one this computer cannot open now. */
    openValue(id, raw) {
      if (!areaSeal.isSealedRecord(raw)) return raw;
      return areaSeal.openRecord(keyOf(area()), context(id), raw);
    },
    forget() { cache.clear(); },
    active() { const scope = area(); return Boolean(scope && key(scope.epoch)); },
    seal(docId, plain) {
      const scope = area(), k = scope && key(scope.epoch);
      if (!k) return null;
      return areaSeal.sealBytes(k, scope.id, scope.epoch, context(docId), plain);
    },
    /** The plain bytes of a sealed record, or null when this computer cannot open it. */
    open(docId, bytes) {
      const head = areaSeal.peek(bytes, areaSeal.MAX_SEALED);
      const scope = area();
      if (!head || !scope || head.area !== scope.id) return null;
      return areaSeal.openBytes(keyOf(scope), context(docId), bytes);
    },
  };
}

/** Gives a shared vault's store its sealer, and keeps the sealer's key cache in step with the policy and the index. */
function attach(shared) {
  const sealer = logSealer({ permissions: () => shared.permissions, pathSeal: () => shared.docs?.pathSeal, locked: () => serving.engaged(shared) });
  shared.store.sealer = sealer;
  shared.on('permission', () => sealer.forget());
  shared.on('doc', (id) => { if (id === 'index') sealer.forget(); });
  return sealer;
}

module.exports = { logSealer, attach };
