'use strict';
/*
 * The app's own small JSON files (state.json, histories, scheduled tasks, reminders), read and
 * written the one safe way.
 *
 * A file that is there but cannot be read is not "no data": treating it so, the next save would
 * write an empty list over everything it held. It is moved aside, as `<name>.unreadable-<time>`,
 * where it can be recovered, and the caller starts from empty with a note in the log.
 *
 * Writes go to a temporary file that is flushed to the disk before it is renamed over the old
 * one, so a crash or power loss leaves the previous version or the new one, never an empty file.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

/** The parsed file; `fallback()` when it does not exist, or (moved aside) when it cannot be read. */
async function readJson(file, fallback, { valid = () => true } = {}) {
  let text;
  try { text = await fs.readFile(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return fallback();
    throw error; // unreadable for now (permissions, I/O): never mistaken for empty
  }
  try {
    const value = JSON.parse(text);
    if (valid(value)) return value;
  } catch { /* set aside below */ }
  const aside = `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  await fs.rename(file, aside).catch(() => {});
  console.warn(`[integra] ${path.basename(file)} could not be read; kept as ${path.basename(aside)}`);
  return fallback();
}

/** `text` into `file`, durably: exclusive temporary file, flushed, then renamed into place. */
async function writeDurable(file, text, { mode = 0o600, guard = () => {} } = {}) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    const handle = await fs.open(temp, 'wx', mode);
    try { await handle.writeFile(text, 'utf8'); await handle.sync(); } finally { await handle.close(); }
    guard(); await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }); }
}

module.exports = { readJson, writeDurable };
