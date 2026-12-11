'use strict';
/*
 * Giving every sealed vault a new recovery key (plan 06 §5.1: "regenerating the recovery key re-wraps all RK
 * entries"). Each vault header keeps the vault key sealed under the recovery key, so a new recovery key is only
 * worth anything once every vault's header has it.
 *
 * Order, so a crash or a missing vault never leaves the person with a key that opens less than before:
 *   1. check: every listed folder that is a sealed vault can be opened with this device's keys (a folder that has
 *      gone missing or cannot be read stops the change, naming it; nothing is written);
 *   2. add: each header gets a recovery wrap under the new key beside the old one (both keys open it);
 *   3. the key file takes the new key (done by the keyring);
 *   4. finish: each header drops the old recovery wraps.
 * A crash after 2 leaves old and new both working; a crash after 3 leaves the old key working on those vaults
 * until the next regeneration, which repeats 4.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const header = require('./header');
const { sealError } = require('./crypto');

/** `dirs()` lists the folders of the vaults this computer knows (async). `keys` has `deviceId` and `unlockKey`. */
async function planRewrap(dirs, keys) {
  const found = [];
  for (const dir of await dirs()) {
    let present = true;
    try { present = (await fs.stat(dir)).isDirectory(); } catch { present = false; }
    if (!present) throw Object.assign(sealError('unreachable', `${path.basename(dir)} cannot be reached. Reconnect it, or take it off the list, then try again.`), { dir });
    if (!(await header.isSealedDir(dir))) continue;
    const head = await header.readHeader(dir);
    let vbk;
    try { vbk = header.unwrap(head, { deviceId: keys.deviceId, unlockKey: keys.unlockKey }); } catch {
      throw Object.assign(sealError('unreachable', `${path.basename(dir)} does not open with this computer's keys, so its recovery key cannot be changed. Open it first with the old recovery key.`), { dir });
    }
    found.push({ dir, vbk });
  }
  const forget = () => { for (const f of found) f.vbk.fill(0); };
  return {
    count: found.length,
    /** Step 2: both keys open each vault. */
    async add(recoveryKey) {
      for (const f of found) {
        const head = await header.readHeader(f.dir);
        await header.addRecovery(f.dir, head, { recoveryKey, vbk: f.vbk });
      }
    },
    /** Step 4: only `recoveryKey` opens each vault. Returns the folders that could not be finished (they still accept the old key). */
    async finish(recoveryKey) {
      const left = [];
      for (const f of found) {
        try { await header.replaceRecovery(f.dir, await header.readHeader(f.dir), { recoveryKey, vbk: f.vbk }); } catch { left.push(f.dir); }
      }
      forget();
      return left;
    },
    forget,
  };
}

module.exports = { planRewrap };
