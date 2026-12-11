'use strict';
/*
 * An area's files on this disk (plan 03 §5.4, point 6): in an encrypted vault a file inside a folder area is sealed under
 * the area's key for the epoch it was written in, not the vault's base key. This keeps the sealed backend's key list in
 * step with the keys this device holds in the index: a key that arrives is added; one it no longer holds — access taken
 * away, the area removed — is dropped from memory, and the files stay on disk, unreadable, never deleted. Given the key
 * back, they read again. Files written before the area existed stay under the base key until they are written again.
 * A plain (unencrypted) vault has nothing to seal: this does nothing there.
 */
const areas = require('./areas');
const { gateFor } = require('./areaAccess');

const keyringId = (areaId, epoch) => `area:${areaId}:${epoch}`;

/** Wires `shared.vault.sealed` to the area keys; returns `{ sync }`. Safe to call before the index has loaded. */
function wireAtRest(shared) {
  const backend = shared.vault?.sealed;
  if (!backend) return { sync() { return 0; } };
  const held = new Map(); // keyring id → key
  const gate = gateFor(shared), me = shared.device.publicKey.toString('hex');
  function sync() {
    const index = shared.docs?.index;
    if (!index) return 0;
    held.clear();
    if (shared.contentLocked && shared.permissions?.everyone) { backend.dropKeys(() => false); return 0; } // locked: no content key stays in memory
    for (const area of shared.permissions?.areas || []) {
      if (!gate.accessTo(me, `${area.folder}/x`)) continue; // no longer a reader: this computer lets go of the keys
      for (let epoch = 0; epoch <= area.epoch; epoch++) {
        const key = areas.openKey(index, area, epoch, shared.device);
        if (key) held.set(keyringId(area.id, epoch), key);
      }
    }
    backend.dropKeys((id) => held.has(id));
    for (const [id, key] of held) backend.addKey(id, key);
    return held.size;
  }
  backend.keyringFor = (rel) => {
    const area = areas.areaFor(shared.permissions?.areas || [], rel);
    return area ? keyringId(area.id, area.epoch) : null;
  };
  shared.on('permission', sync);
  shared.on('doc', (id) => { if (id === 'index') sync(); });
  sync();
  return { sync, held: () => [...held.keys()] };
}

module.exports = { wireAtRest, keyringId };
