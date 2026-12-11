'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { makePrivate, placePrivate } = require('../privateAcl');
const { writePrivateJson } = require('./privateFile');

/** The text is durable and private before its discoverable metadata is committed.
 * A stable id lets one editor recovery advance to its newest text without a version cap. */
async function writeRecovery(shared, relPath, bytes, reason, id = crypto.randomUUID()) {
  if (bytes === null || bytes === undefined) return;
  const dir = path.join(shared.dataDir, shared.id, 'rejected-edits');
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${id}.content`), temp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    const handle = await fs.open(temp, 'wx', 0o600);
    const sealer = shared.store?.sealer, id_ = `aside:${id}`, sealed = sealer?.active() ? sealer.seal(id_, bytes) : null; // sealed on disk once the vault seals (logSeal.js)
    try { await handle.writeFile(sealed || bytes); await handle.sync(); } finally { await handle.close(); }
    await makePrivate(temp); await placePrivate(temp, file);
    await writePrivateJson(path.join(dir, `${id}.json`), (sealed ? sealer.sealValue(id_, { path: relPath, reason, time: new Date().toISOString(),
      hash: crypto.createHash('sha256').update(bytes).digest('hex') }) : { path: relPath, reason, time: new Date().toISOString(),
      hash: crypto.createHash('sha256').update(bytes).digest('hex') }));
    if (process.platform !== 'win32') {
      const directory = await fs.open(dir, 'r'); try { await directory.sync(); } finally { await directory.close(); }
    }
    require('./supersede').note(shared, relPath, bytes, null, 'aside');
    return id;
  } finally { await fs.rm(temp, { force: true }); }
}
module.exports = { writeRecovery };
