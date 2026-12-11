'use strict';
/*
 * The shared vaults on this Mac — which folder each one is, and the folder's identity
 * (device and inode) when it was shared or joined — plus the name you go by and your picture
 * (faces.js), the same in every shared vault. A private file
 * (privateFile.js), no secrets in it: the keys are in secrets.js.
 *
 * The identity matters: a folder that was moved, or replaced by another at the same path,
 * pauses its vault and says so, rather than syncing into whatever is there now.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { readPrivateJson, writePrivateJson, serialQueue } = require('./privateFile');
const { cleanName } = require('./keys');
const { pictureBytes } = require('./faces');

const VAULT_ID = /^[0-9a-f]{32}$/;

/** A saved group-invite claim (inviteClaims.js): kept until the creator's side has put this person in the groups. */
const claimShape = (c) => c && typeof c === 'object' && /^[0-9a-f]{64}$/.test(c.ticket) && /^[0-9a-f]{64}$/.test(c.via) && /^[0-9a-f]{128}$/.test(c.sig)
  && Array.isArray(c.groups) && c.groups.length > 0 && c.groups.length <= 12 && c.groups.every((g) => /^[0-9a-f]{32}$/.test(g));

function validate(data) {
  const out = { alias: cleanName(data.alias), face: pictureBytes(data.face) ? data.face : '', openAtLogin: data.openAtLogin === true, openAtLoginChosen: typeof data.openAtLogin === 'boolean', vaults: {} };
  for (const [id, v] of Object.entries(data.vaults || {})) {
    if (!VAULT_ID.test(id) || !v || typeof v.root !== 'string' || !path.isAbsolute(v.root)) continue;
    if (typeof v.adminPublicKey !== 'string' || !/^[0-9a-f]{64}$/.test(v.adminPublicKey)) continue;
    out.vaults[id] = { root: v.root, name: cleanName(v.name, 60) || path.basename(v.root), adminPublicKey: v.adminPublicKey, dev: v.dev, ino: v.ino, ...(['direct', 'network'].includes(v.kind) ? { kind: v.kind } : {}), ...(v.claim && claimShape(v.claim) ? { claim: { ticket: v.claim.ticket, groups: [...v.claim.groups], via: v.claim.via, sig: v.claim.sig } } : {}) };
  }
  return out;
}

function createRegistry(file) {
  const serial = serialQueue();
  let cache = null;
  const load = async () => (cache ||= validate(await readPrivateJson(file, 'shared-vault list')));
  const change = (fn) => serial(async () => { const data = await load(); fn(data); await writePrivateJson(file, data); return data; });
  return {
    read: () => serial(load),
    async add(id, { root, name, adminPublicKey, kind, claim }) {
      const stat = await fs.stat(root);
      return change((d) => { d.vaults[id] = { root, name, adminPublicKey, dev: stat.dev, ino: stat.ino, ...(['direct', 'network'].includes(kind) ? { kind } : {}), ...(claim ? { claim } : {}) }; });
    },
    markNetwork: id => change(d => { if (d.vaults[id] && d.vaults[id].kind !== 'direct') d.vaults[id].kind = 'network'; }),
    clearClaim: (id) => change((d) => { if (d.vaults[id]) delete d.vaults[id].claim; }),
    remove: (id) => change((d) => { delete d.vaults[id]; }),
    setAlias: (alias) => change((d) => { d.alias = cleanName(alias); }),
    setFace: (face) => change((d) => { d.face = pictureBytes(face) ? face : ''; }),
    setOpenAtLogin: (on) => change((d) => { d.openAtLogin = on === true; }),
    /** Null when the folder is still the one that was shared, else why not. */
    async problem(entry) {
      const stat = await fs.stat(entry.root).catch(() => null);
      if (!stat || !stat.isDirectory()) return 'The folder is missing — it was moved, renamed or deleted';
      if (stat.dev !== entry.dev || stat.ino !== entry.ino) return 'The folder was replaced by a different one';
      return null;
    },
  };
}

module.exports = { createRegistry };
