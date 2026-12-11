'use strict';
/*
 * One vault's small JSON file kept beside it in the app's folder (quick notes, and the like).
 * A plain vault's sits at <base>/<dir>/<hash of its root>.json as always. A sealed vault's is sealed
 * under the vault's key (sealed/store.js), so its text never rests on disk in the clear. A file a
 * vault left in the old plain place before it was encrypted is moved in on first read: sealed, read
 * back and compared, and only then removed — never dropped on a failed or differing write.
 */
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { readJson, writeDurable } = require('./jsonFile');
const { createStore } = require('./sealed/store');

const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
const KEY = 'data';

/** → { read(fallback, valid), write(value) } for the vault open at `root` right now. */
function vaultJson({ vault, base, dir, root }) {
  const plainFile = path.join(base, dir, `${hash(root)}.json`);
  const sealed = vault.sealed;
  if (!sealed) {
    return {
      read: (fallback, valid) => readJson(plainFile, fallback, { valid }),
      write: (value) => writeDurable(plainFile, JSON.stringify(value)),
    };
  }
  const store = createStore({ root: path.join(base, 'sealed', hash(vault.scopeId()), dir), getKey: () => sealed.vbk });
  return {
    async read(fallback, valid) {
      const value = await store.readJson(KEY);
      if (value !== undefined && valid(value)) return value;
      if (!(await fs.stat(plainFile).then(() => true, () => false))) return fallback();
      const old = await readJson(plainFile, () => undefined, { valid });
      if (old === undefined) return fallback();
      await store.writeJson(KEY, old);
      if (JSON.stringify(await store.readJson(KEY)) === JSON.stringify(old)) await fs.rm(plainFile, { force: true });
      return old;
    },
    write: (value) => store.writeJson(KEY, value),
  };
}

module.exports = { vaultJson };
