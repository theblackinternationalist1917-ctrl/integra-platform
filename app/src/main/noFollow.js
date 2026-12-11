'use strict';
/**
 * `fs.open` that refuses a link at the final path component: O_NOFOLLOW on macOS and Linux, as
 * every caller used before. Windows has no O_NOFOLLOW (Node drops the flag), so there a symbolic
 * link or junction is refused after an lstat, and the opened file must be the one the lstat saw —
 * a swap in between is refused too. The refusal is ELOOP, the error O_NOFOLLOW itself gives.
 */
const fs = require('node:fs/promises');
const { constants } = require('node:fs');

const refused = file => Object.assign(new Error(`ELOOP: refusing to follow a symbolic link, open '${file}'`), { code: 'ELOOP' });

async function openNoFollow(file, flags, mode, platform = process.platform) {
  if (platform !== 'win32') return fs.open(file, flags | constants.O_NOFOLLOW, mode);
  const before = await fs.lstat(file).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
  if (before?.isSymbolicLink()) throw refused(file);
  const handle = await fs.open(file, flags, mode);
  try {
    const opened = await handle.stat();
    const after = before || await fs.lstat(file);          // a file this call created
    if (after.isSymbolicLink() || opened.ino !== after.ino || opened.dev !== after.dev) throw refused(file);
    return handle;
  } catch (error) { await handle.close(); throw error; }
}
module.exports = { openNoFollow };
