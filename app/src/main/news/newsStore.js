'use strict';
/*
 * The news cache: what the view shows is kept here, never in the vault (plan 01 §5.3). A plain vault's
 * copy is JSON files under the app's own folder; a sealed vault's is sealed under the vault's key, exactly
 * as kept-originals are (documentKept.js). It is disposable — a crash that loses it loses the cache, never
 * the sets, which are vault notes.
 *
 * The store itself is the sealed store (sealed/store.js) when the vault is sealed, and a small plain-file
 * store in the same shape when it is not, so the caller sees one interface either way.
 */
const path = require('node:path');
const crypto = require('node:crypto');
const { readJson, writeDurable } = require('../jsonFile');
const { createStore } = require('../sealed/store');

const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);

/** The plain-folder store: one JSON file per key, named by a hash, read and written the one safe way. */
function plainStore(root) {
  const file = (key) => path.join(root, `${hash(key)}.json`);
  return {
    readJson: (key) => readJson(file(key), () => undefined),
    writeJson: (key, value) => writeDurable(file(key), JSON.stringify(value)),
  };
}

/**
 * → the store for the vault open at `vault` right now, in the app's `userData`. Keys are short strings; the
 *   on-disk form is a hash either way, so a URL or an item id never becomes a file name.
 */
function newsStore({ vault, userData }) {
  const scope = hash(vault.scopeId());
  const sealed = vault.sealed;
  if (sealed) return createStore({ root: path.join(userData, 'sealed', scope, 'news'), getKey: () => sealed.vbk });
  return plainStore(path.join(userData, 'news', scope));
}

module.exports = { newsStore };
