'use strict';
/*
 * `sealedStore`: where a feature keeps its private app data (caches, histories, accounts). Same
 * object format as the vault, flat: one sealed file per key, named by a keyed hash of the key
 * so the folder shows nothing, with the key itself inside the sealed header for `list`.
 *
 *   const store = sealedStore({ vault: vaultId, name: 'news-cache' });   // or { scope: 'app', name }
 *   await store.writeJson('feeds', value);   await store.readJson('feeds');   // → value | undefined
 *
 * A file that is there but cannot be opened is set aside as `.unreadable-<time>` and the call throws
 * `unreadable`: it is never mistaken for "no data", so the next save cannot wipe it. `remove` is for
 * app caches only, never vault files. While the app is locked there is no key and calls throw `locked`.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { hash, sealError } = require('./crypto');
const objects = require('./object');

const KEY_MAX = 200;

function createStore({ root, getKey, keyring = 'base' }) {
  const chains = new Map();
  const idOf = (name, key) => hash(['integra/store/name/v1', key], name).subarray(0, 16).toString('hex');
  const nameKey = () => hash(['integra/store/names/v1'], getKey());

  function check(key) {
    if (typeof key !== 'string' || !key || Buffer.byteLength(key) > KEY_MAX) throw sealError('key', 'Bad store key');
    return key;
  }
  const fileFor = (key) => objects.objectPath(root, idOf(nameKey(), check(key)));
  const keysList = () => [{ id: keyring, key: getKey() }];

  /** Run `task` after earlier writes to the same key. */
  function inOrder(key, task) {
    const run = (chains.get(key) || Promise.resolve()).then(task);
    chains.set(key, run.catch(() => {}));
    return run;
  }

  async function openFile(key) {
    const file = fileFor(key);
    try { return await objects.openObject(file, keysList()); } catch (error) {
      if (error.code === 'ENOENT') return null;
      if (error.code === 'locked') throw error;
      await setAside(file);
      throw sealError('unreadable', `Stored data for "${key}" could not be opened; it was kept aside`);
    }
  }

  async function setAside(file) {
    const aside = `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    await fs.rename(file, aside).catch(() => {});
    console.warn(`[integra] a sealed file could not be read; kept as ${path.basename(aside)}`);
  }

  const store = {
    async readBuffer(key) {
      const object = await openFile(key);
      if (!object) return undefined;
      try { return await objects.readAll(object); } catch { await setAside(object.file); throw sealError('unreadable', `Stored data for "${key}" could not be opened; it was kept aside`); }
    },
    async readJson(key) {
      const data = await store.readBuffer(key);
      if (data === undefined) return undefined;
      try { return JSON.parse(data.toString('utf8')); } catch { await setAside(fileFor(key)); throw sealError('unreadable', `Stored data for "${key}" could not be read; it was kept aside`); }
    },
    /** Async iterable of the stored bytes, or undefined if the key has none. */
    async readStream(key) {
      const object = await openFile(key);
      return object ? objects.readStream(object) : undefined;
    },
    writeBuffer: (key, source) => store.writeStream(key, source),
    writeJson: (key, value) => store.writeStream(key, JSON.stringify(value)),
    /** Seal `source` (Buffer, string or async iterable) as the new value, replacing the old one atomically. */
    writeStream(key, source) {
      return inOrder(key, () => objects.writeObject(root, { key: getKey(), keyring, path: check(key), kind: 'store', source, objectId: idOf(nameKey(), key) }).then(() => undefined));
    },
    async list(prefix = '') {
      const out = [];
      let shards = [];
      try { shards = await fs.readdir(path.join(root, 'objects')); } catch { return out; }
      for (const shard of shards) {
        let names = [];
        try { names = await fs.readdir(path.join(root, 'objects', shard)); } catch { continue; }
        for (const name of names.filter((n) => n.endsWith('.iob'))) {
          try {
            const { header } = await objects.openObject(path.join(root, 'objects', shard, name), keysList());
            if (header.path.startsWith(prefix)) out.push(header.path);
          } catch (error) { if (error.code === 'locked') throw error; }
        }
      }
      return out.sort();
    },
    /** When the key's file last changed (ms), or null. */
    modified: (key) => fs.stat(fileFor(key)).then((s) => s.mtimeMs, () => null),
    remove: (key) => inOrder(key, () => fs.rm(fileFor(key), { force: true })),
  };
  return store;
}

// --- the app-wide factory: `sealedStore({ vault, name })` / `sealedStore({ scope: 'app', name })` ---
let provider = null;
/** `provider = { dir, keyFor(vaultIdOrApp) → 32-byte Buffer (throws { code: 'locked' } while locked) }`, set once at startup. */
const setProvider = (p) => { provider = p; };

function sealedStore({ vault, scope, name }) {
  if (!provider) throw sealError('locked', 'Sealed storage is not ready');
  const owner = scope === 'app' ? 'app' : vault;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(owner || '') || !/^[A-Za-z0-9_-]{1,64}$/.test(name || '')) throw sealError('key', 'Bad store scope');
  return createStore({ root: path.join(provider.dir, 'sealed', owner, name), getKey: () => provider.keyFor(owner) });
}

module.exports = { createStore, sealedStore, setProvider };
