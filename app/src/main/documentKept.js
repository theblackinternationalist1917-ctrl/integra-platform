'use strict';
/*
 * Where a reader keeps a document as it was before Integra first changed it, so "Revert to original" can
 * undo every change at once (documentFiles.js). Never in the vault. A plain vault's copies sit in the app's
 * own folder (Application Support/Integra/<kind>-originals/…); a sealed vault's are sealed under the vault's
 * key, so a PDF or Word file never rests on disk in the clear. Dropped once reverted, or after 30 days.
 */
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createStore } = require('./sealed/store');

const KEEP_MS = 30 * 24 * 3600 * 1000;
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
const fresh = (meta) => Date.now() - (meta?.keptAt || 0) < KEEP_MS;

/** → { has, keptAt, save(rel, bytes), load(rel) → bytes, drop(rel) } for the vault open right now. */
function keptOriginals({ vault, userData, spec }) {
  const scope = hash(vault.scopeId());
  const sealed = vault.sealed;
  if (sealed) return sealedKept(sealed, path.join(userData, 'sealed', scope, spec.kept));
  return plainKept(path.join(userData, spec.kept, scope), spec.ext);
}

function plainKept(dir, ext) {
  const base = (rel) => path.join(dir, hash(rel));
  async function prune() {
    for (const name of await fs.readdir(dir).catch(() => [])) {
      if (!name.endsWith('.json')) continue;
      const meta = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8').catch(() => '{}'));
      if (!fresh(meta)) {
        const stem = path.join(dir, name.slice(0, -5));
        await fs.rm(`${stem}${ext}`, { force: true }); await fs.rm(`${stem}.json`, { force: true });
      }
    }
  }
  return {
    async keptAt(rel) {
      try { return JSON.parse(await fs.readFile(`${base(rel)}.json`, 'utf8')).keptAt; } catch { return null; }
    },
    async save(rel, read) {
      if (await this.keptAt(rel)) return;
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      await prune();
      await fs.writeFile(`${base(rel)}${ext}`, await read(), { mode: 0o600 });
      await fs.writeFile(`${base(rel)}.json`, JSON.stringify({ path: rel, keptAt: Date.now() }), { mode: 0o600 });
    },
    load: (rel) => fs.readFile(`${base(rel)}${ext}`),
    async drop(rel) { await fs.rm(`${base(rel)}${ext}`, { force: true }); await fs.rm(`${base(rel)}.json`, { force: true }); },
  };
}

function sealedKept(backend, root) {
  const store = createStore({ root, getKey: () => backend.vbk });
  const name = (rel) => hash(rel);
  async function prune() {
    for (const key of await store.list('meta/')) {
      const meta = await store.readJson(key).catch(() => undefined);
      if (!fresh(meta)) { await store.remove(key); await store.remove(`doc/${key.slice(5)}`); }
    }
  }
  return {
    async keptAt(rel) { return (await store.readJson(`meta/${name(rel)}`).catch(() => undefined))?.keptAt ?? null; },
    async save(rel, read) {
      if (await this.keptAt(rel)) return;
      await prune();
      await store.writeBuffer(`doc/${name(rel)}`, await read());
      await store.writeJson(`meta/${name(rel)}`, { path: rel, keptAt: Date.now() });
    },
    async load(rel) {
      const bytes = await store.readBuffer(`doc/${name(rel)}`);
      if (!bytes) throw Object.assign(new Error('No kept original'), { code: 'ENOENT' });
      return bytes;
    },
    async drop(rel) { await store.remove(`meta/${name(rel)}`); await store.remove(`doc/${name(rel)}`); },
  };
}

module.exports = { keptOriginals };
