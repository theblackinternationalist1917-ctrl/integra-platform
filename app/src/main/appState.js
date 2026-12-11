'use strict';
/*
 * state.json — recent vaults, prefs, pins, the assistant's settings, the PDF export folder.
 *
 * Many parts of the app read it, change their part and write it back, some with a native dialog
 * in between. Written whole, the slower writer would put back what the faster one had replaced
 * meanwhile (a pin made while Settings was saving, gone after a restart). So a save writes only
 * what its caller changed since its own read — per top-level key, and per key one level down
 * (`prefs.assistant` beside `prefs.theme`, one vault's pins beside another's) — onto the newest
 * state, one save at a time. A caller saves the object `load()` gave it.
 */
const { readJson, writeDurable } = require('./jsonFile');

const plain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/** `theirs` with what `mine` changed since `base` laid over it, to `depth` levels of keys. */
function merge(base, mine, theirs, depth = 2) {
  const out = { ...theirs };
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    if (same(base[key], mine[key])) continue;
    if (depth > 1 && plain(base[key]) && plain(mine[key]) && plain(theirs[key])) out[key] = merge(base[key], mine[key], theirs[key], depth - 1);
    else if (mine[key] === undefined) delete out[key];
    else out[key] = clone(mine[key]);
  }
  return out;
}

function createAppState(file) {
  const fresh = () => ({ recentVaults: [], prefs: {} });
  const read = () => readJson(file, fresh, { valid: plain });
  const given = new WeakMap(); // object handed out -> a copy of it as it was read
  let queue = Promise.resolve();
  const serial = (fn) => { const result = queue.then(fn, fn); queue = result.catch(() => {}); return result; };

  return {
    async load() {
      const state = await serial(read);
      given.set(state, clone(state));
      return state;
    },
    save(next) {
      return serial(async () => {
        const base = given.get(next);
        const out = base ? merge(base, next, await read()) : next;
        await writeDurable(file, JSON.stringify(out, null, 2));
        given.set(next, clone(next)); // a second save of the same object writes only what changed after this one
      });
    },
  };
}

module.exports = { createAppState, merge };
