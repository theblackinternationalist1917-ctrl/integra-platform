'use strict';
/*
 * Path-level sealing for the app's own text files that hold what a user wrote (memory.json, instructions.json
 * and the like), so each store keeps its path and its own shape and only swaps how the bytes are read and written.
 *
 * Once the key service is set up (sealed/keyService.js) a file lives sealed under the app key (plan 06 §5.7),
 * named by its path below the app's folder. Before first-run setup there is no key and files stay plain, as always.
 * A file left in the plain place is moved in on first read: sealed, read back and compared, and only then removed.
 * While locked there is no key and the calls throw `locked`; a file that cannot be opened is set aside by the store.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeDurable, readJson: readPlainJson } = require('./jsonFile');

let setup = null; // { base, store(): sealed store under the app key, ready(): whether keys exist }

/** `service` is the KeyService; `base` the app's data folder. Called once at start. */
function use(service, base) {
  setup = service ? { base, ready: () => service.status().initialised, store: () => service.appStore('app-files') } : null;
}

const keyOf = (file) => {
  const rel = setup ? path.relative(setup.base, file) : '';
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : path.basename(file);
};

/** The file's text, or undefined when there is none. */
async function readText(file) {
  const plain = () => fs.readFile(file, 'utf8').catch((error) => { if (error.code === 'ENOENT') return undefined; throw error; });
  if (!setup?.ready()) return plain();
  const store = setup.store(), key = keyOf(file);
  const sealed = await store.readBuffer(key);
  if (sealed !== undefined) return sealed.toString('utf8');
  const old = await plain();
  if (old === undefined) return undefined;
  await store.writeBuffer(key, old);
  if ((await store.readBuffer(key))?.toString('utf8') === old) await fs.rm(file, { force: true });
  return old;
}

/** Replace the file's text, durably. `guard` runs just before the new text lands, as `writeDurable`'s does. */
async function writeText(file, text, { guard = () => {} } = {}) {
  if (!setup?.ready()) return writeDurable(file, text, { guard });
  guard();
  await setup.store().writeBuffer(keyOf(file), text);
  await fs.rm(file, { force: true });
}

/** The parsed file, as jsonFile.readJson: absent → `fallback()`; unreadable → kept aside (sealed too) and `fallback()`. */
async function readJson(file, fallback, { valid = () => true } = {}) {
  if (!setup?.ready()) return readPlainJson(file, fallback, { valid });
  const text = await readText(file);
  if (text === undefined) return fallback();
  try { const value = JSON.parse(text); if (valid(value)) return value; } catch { /* set aside below */ }
  const aside = `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  await writeText(aside, text);
  await remove(file);
  console.warn(`[integra] ${path.basename(file)} could not be read; kept as ${path.basename(aside)}`);
  return fallback();
}

/** Delete the file, plain and sealed. */
async function remove(file) {
  await fs.rm(file, { force: true });
  if (setup?.ready()) await setup.store().remove(keyOf(file));
}

/** Move a file's text to another path (sealed stays sealed). False when there was nothing to move. */
async function move(from, to) {
  const text = await readText(from);
  if (text === undefined) return false;
  await writeText(to, text);
  await remove(from);
  return true;
}

/** When the file last changed (ms; the sealed copy's if there is one), or null. */
async function modified(file) {
  const sealed = setup?.ready() ? await setup.store().modified(keyOf(file)) : null;
  return sealed ?? (await fs.stat(file).then((s) => s.mtimeMs, () => null));
}

/** Whether files are sealed now (keys exist), so a synchronous write at quit cannot be used. */
const sealing = () => Boolean(setup?.ready());

/** Names directly inside `dir`: plain files and sealed ones together, sorted. */
async function list(dir) {
  const names = new Set(await fs.readdir(dir).catch((error) => { if (error.code === 'ENOENT') return []; throw error; }));
  if (setup?.ready()) {
    const prefix = `${keyOf(dir)}/`;
    for (const key of await setup.store().list(prefix)) { const rest = key.slice(prefix.length); if (rest && !rest.includes('/')) names.add(rest); }
  }
  return [...names].sort();
}

module.exports = { use, readText, writeText, readJson, remove, move, list, modified, sealing };
