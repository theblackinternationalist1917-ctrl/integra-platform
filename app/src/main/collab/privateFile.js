'use strict';
/*
 * Small private JSON files for shared vaults: the encrypted keys and the list of shared
 * folders. The same protections as the API-key store (localCredentials.js): opened without
 * following a link, refused unless it is a single-link 0600 file of bounded size, written
 * atomically through an exclusive 0600 temporary file in a 0700 folder.
 */
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { openNoFollow } = require('../noFollow');
const { isPrivate, makePrivate, placePrivate } = require('../privateAcl');

const MAX_BYTES = 1024 * 1024;

/** The parsed object, `{}` when the file does not exist yet; anything malformed throws. */
async function readPrivateJson(file, label = 'private file', max = MAX_BYTES) {
  let handle;
  try {
    handle = await openNoFollow(file, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || !await isPrivate(file, stat) || stat.size > max) {
      throw new Error(`The ${label} must be a private file (mode 0600)`);
    }
    let data;
    try { data = JSON.parse(await handle.readFile('utf8')); } catch { throw new Error(`Invalid ${label}`); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`Invalid ${label}`);
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  } finally { await handle?.close(); }
}

async function writePrivateJson(file, data, max = MAX_BYTES, guard = () => {}) {
  const text = JSON.stringify(data);
  if (Buffer.byteLength(text) > max) throw new Error('Private file would be too large');
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    // On the disk before it replaces the old file: a crash then leaves one or the other, never an
    // empty file — and this one may hold every shared vault's keys.
    const handle = await fs.open(temp, 'wx', 0o600);
    try { await handle.writeFile(text, 'utf8'); await handle.sync(); } finally { await handle.close(); }
    guard();
    await makePrivate(temp);
    guard(); // ACL preparation awaits native commands on Windows.
    await (guard.commit || (install => install()))(async () => {
      guard();
      await placePrivate(temp, file);
      if (process.platform !== 'win32') {
        const directory = await fs.open(path.dirname(file), 'r');
        try { await directory.sync(); } finally { await directory.close(); }
      }
    });
  } finally { await fs.rm(temp, { force: true }); }
}

/** Calls in order, one at a time: a read-modify-write never interleaves with another. */
function serialQueue() {
  let queue = Promise.resolve();
  return (fn) => { const result = queue.catch(() => {}).then(fn); queue = result; return result; };
}

module.exports = { readPrivateJson, writePrivateJson, serialQueue, MAX_BYTES };
