'use strict';
/*
 * Edits a shared vault kept aside rather than lose (permissionGeneration.js `recover`): an outside
 * edit to a read-only file, offline edits a permission change overtook, typing that could not be
 * sent. They live in this computer's private folder, `collab/<vault>/rejected-edits`, as a
 * `<id>.content` and a `<id>.json` saying which note, why and when.
 *
 * Kept is not enough: a person who cannot find them has lost them. The Share panel lists the newest
 * (`list`), and "Save a copy…" (`saveCopy`) writes one where the person chooses, to compare and merge.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { readPrivateJson } = require('./privateFile');

const ID = /^[0-9a-f-]{36}$/;
const SHOWN = 50;

const dirOf = (shared) => path.join(shared.dataDir, shared.id, 'rejected-edits');

/** `{ setAside: [{id, path, reason, time}], setAsideCount }`, newest first. */
async function list(shared) {
  if (!shared) return { setAside: [], setAsideCount: 0 };
  const dir = dirOf(shared);
  const names = (await fs.readdir(dir).catch(() => [])).filter((n) => n.endsWith('.json') && ID.test(n.slice(0, -5)));
  const rows = [];
  for (const name of names) {
    const id = name.slice(0, -5), raw = await readPrivateJson(path.join(dir, name), 'kept edit').catch(() => null);
    const meta = raw && (shared.store?.sealer ? shared.store.sealer.openValue(`aside:${id}`, raw) : raw); // sealed ones list again once the key is held
    if (meta && typeof meta.path === 'string') rows.push({ id, path: meta.path, reason: String(meta.reason || ''), time: String(meta.time || '') });
  }
  rows.sort((a, b) => b.time.localeCompare(a.time));
  return { setAside: rows.slice(0, SHOWN), setAsideCount: rows.length };
}

/** The kept bytes of one edit and the note's name, for "Save a copy…". */
async function read(shared, id) {
  if (!ID.test(String(id))) throw new Error('That kept edit is not on this computer');
  const dir = dirOf(shared);
  const sealer = shared.store?.sealer, raw = await readPrivateJson(path.join(dir, `${id}.json`), 'kept edit');
  const meta = sealer ? sealer.openValue(`aside:${id}`, raw) : raw;
  if (!meta || typeof meta.path !== 'string') throw new Error('That kept edit is not on this computer');
  let bytes = await fs.readFile(path.join(dir, `${id}.content`));
  if (require('./areaSeal').peek(bytes, bytes.length)) { // sealed at rest: opened with the vault's key, or left alone
    bytes = sealer?.open(`aside:${id}`, bytes);
    if (!bytes) throw new Error('That kept edit cannot be opened while this computer is locked');
  }
  return { bytes, name: path.basename(meta.path) };
}

module.exports = { list, read };
