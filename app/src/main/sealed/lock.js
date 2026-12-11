'use strict';
/*
 * `integra-vault.lock`: which Integra process on this computer has the vault open. A second
 * process on the same computer is refused (or may open read-only); a lock left by a process that is
 * gone, or written by another computer through a cloud folder, does not block anyone.
 */
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { sealError } = require('./crypto');

const LOCK_FILE = 'integra-vault.lock';
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

async function acquire(dir) {
  const file = path.join(dir, LOCK_FILE);
  try {
    const held = JSON.parse(await fs.readFile(file, 'utf8'));
    if (held.host === os.hostname() && held.pid !== process.pid && alive(held.pid)) {
      throw sealError('busy', 'Another Integra window has this vault open');
    }
    if (held.host === os.hostname() && held.pid === process.pid) throw sealError('busy', 'This vault is already open here');
  } catch (error) {
    if (error.code === 'busy') throw error;
    // missing, unreadable or from another computer: take it
  }
  await fs.writeFile(file, JSON.stringify({ pid: process.pid, host: os.hostname(), since: new Date().toISOString() }), { mode: 0o600 });
  return async () => {
    try {
      const held = JSON.parse(await fs.readFile(file, 'utf8'));
      if (held.pid === process.pid && held.host === os.hostname()) await fs.rm(file, { force: true });
    } catch { /* already gone */ }
  };
}

module.exports = { LOCK_FILE, acquire };
