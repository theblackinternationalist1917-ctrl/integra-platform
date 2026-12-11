'use strict';
// Export private recovery material without exposing bytes or keys through renderer IPC.
const fs = require('node:fs/promises');
const path = require('node:path');
const { constants } = require('node:fs');
const { zipSync, strToU8 } = require('fflate');
const { openNoFollow } = require('../noFollow');
const MAX = 128 * 1024 * 1024;
async function recoveryArchive(shared, check) {
  const files = {}, base = path.join(shared.dataDir, shared.id); let total = 0, count = 0;
  async function walk(rel) {
    check();
    const directory = path.join(base, rel);
    const stat = await fs.lstat(directory).catch(e => { if (e.code === 'ENOENT') return null; throw e; }); check();
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return;
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      check(); const name = `${rel}/${entry.name}`;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) { await walk(name); continue; }
      if (!entry.isFile()) continue;
      const handle = await openNoFollow(path.join(base, name), constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        const st = await handle.stat(); check();
        if (!st.isFile() || st.nlink !== 1 || ++count > 5000 || total + st.size > MAX) throw new Error('Recovery archive is too large. Keep the original data folder for manual recovery.');
        const bytes = await handle.readFile(); check(); total += bytes.length;
        if (total > MAX) throw new Error('Recovery archive is too large');
        files[name] = new Uint8Array(bytes);
      } finally { await handle.close(); }
    }
  }
  for (const dir of ['recovery', 'rejected-edits', 'generations', 'checkpoints']) await walk(dir);
  files['README.txt'] = strToU8('Integra private recovery archive\nContains retained checkpoints, abandoned generations and local drafts. Keep it private.\nNo vault administration or encryption secret is exported. Do not replay old journals into the current vault.\n');
  check(); return zipSync(files, { level: 1 });
}
module.exports = { recoveryArchive };
