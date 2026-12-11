'use strict';
/*
 * Vault templates on demand: fetching, snapshotting, and tidying over LibraryStore (networks/libraryStore.js)
 * and peer transfer (collab/libraryTransfer.js). Re-exports the full public API from libraryStore.js so
 * existing callers and tests stay unchanged.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const storeMod = require('./libraryStore');
const {
  HASH, PART, MAX_FILES, MAX_FILE, MAX_MANIFEST, hex, setBudget,
  LibraryStore, storeFor, cache, remember, templatePath, parseRef, refFile, validRef, parseManifest, referenced,
} = storeMod;

async function ensure(shared, hash, size, options) {
  const store = storeFor(shared);
  if (await store.size(hash) === size) { store.touch(hash); return; }
  if (size === 0) { if (hash !== hex(Buffer.alloc(0))) throw new Error('This template’s file list is damaged'); await store.putBytes(Buffer.alloc(0)); return; }
  await require('../collab/libraryTransfer').fetch(shared, hash, size, options);
}

/** The template's files ({ path, size, sha256 }); fetches the list itself if this device has not seen it. */
async function manifest(shared, ref) {
  if (cache(shared).has(ref.manifest)) return cache(shared).get(ref.manifest);
  const store = storeFor(shared);
  let bytes = await store.read(ref.manifest);
  if (!bytes) { await require('../collab/libraryTransfer').fetch(shared, ref.manifest, null); bytes = await store.read(ref.manifest); }
  if (!bytes) throw new Error('This template’s file list could not be fetched');
  const files = parseManifest(bytes, ref); remember(shared, ref.manifest, files);
  return files;
}

async function fileBytes(shared, entry, max) {
  await ensure(shared, entry.sha256, entry.size);
  const bytes = await storeFor(shared).read(entry.sha256, max);
  if (!bytes) throw new Error(`${entry.path} arrived damaged; try again`);
  return bytes;
}

/**
 * Snapshots files into the store, one at a time, and returns the reference to publish. Each source is
 * { path, file } (a path on disk, cloned), { path, copy: temp => … } or { path, bytes }; paths a template cannot hold go to `skipped`.
 */
function snapshotter(shared) {
  const store = storeFor(shared), files = [], skipped = [], seen = new Set();
  return {
    async add(source) {
      if (!templatePath(source.path)) { skipped.push(source.path); return; }
      const key = source.path.normalize('NFC').toLowerCase();
      if (seen.has(key)) { skipped.push(source.path); return; }
      if (files.length >= MAX_FILES) throw new Error(`A template can hold up to ${MAX_FILES.toLocaleString('en-US')} files`);
      seen.add(key);
      const put = source.file ? await store.putFile(source.file) : source.copy ? await store.putCopy(source.copy) : await store.putBytes(source.bytes);
      if (put.size > MAX_FILE) throw new Error(`${source.path} is too large for a template`);
      files.push({ path: source.path, size: put.size, sha256: put.sha256 });
    },
    async finish() {
      if (!files.length) throw new Error('Choose a folder with files a vault can hold');
      files.sort((a, b) => a.path.localeCompare(b.path));
      const body = Buffer.from(JSON.stringify({ v: 1, files }));
      if (body.length > MAX_MANIFEST) throw new Error('This template has too many files to list');
      const list = await store.putBytes(body);
      await store.pin([list.sha256, ...files.map(f => f.sha256)]);
      remember(shared, list.sha256, files.slice());
      return { ref: { v: 1, manifest: list.sha256, files: files.length, bytes: files.reduce((n, f) => n + f.size, 0) }, skipped };
    },
  };
}

async function snapshot(shared, sources) {
  const s = snapshotter(shared);
  for await (const source of sources) await s.add(source);
  return s.finish();
}

/** Files under a folder on disk, skipping hidden entries and links. */
async function* folderSources(root) {
  async function* walk(abs, rel) {
    for (const entry of (await fs.readdir(abs, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') || ['node_modules', '__pycache__'].includes(entry.name)) continue;
      const childAbs = path.join(abs, entry.name), childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) yield* walk(childAbs, childRel);
      else if (entry.isFile()) yield { path: childRel.normalize('NFC'), file: childAbs };
    }
  }
  yield* walk(root, '');
}

/** An .integravault package's entries into the store, one entry in memory at a time. */
async function snapshotPackage(shared, file, passphrase) {
  const s = snapshotter(shared);
  await require('../packages/container').readPackage(file, { expectKind: 'vault', ...(passphrase ? { secret: { passphrase } } : {}),
    onEntry: async (entry, data) => { if (!entry.path.split('/').some(p => p.startsWith('.'))) await s.add({ path: entry.path, bytes: data }); } });
  return s.finish();
}

async function tidy(shared, keep) { const store = storeFor(shared); await store.tidy(await referenced(shared), keep); }

module.exports = { setBudget, LibraryStore, storeFor, templatePath, parseRef, refFile, validRef, parseManifest, manifest, ensure, fileBytes, referenced, snapshot, snapshotter, snapshotPackage, folderSources, tidy, HASH, PART, MAX_FILES };
