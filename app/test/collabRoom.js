'use strict';
// Members of one shared vault in a temporary folder, joined by in-memory connections (no network).
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { duplexPair } = require('node:stream');
const keys = require('../src/main/collab/keys');
const { newTicket, admitWithTicket, admitByAdmin } = require('../src/main/collab/admission');
const { SharedVault } = require('../src/main/collab/shared');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// Windows spawns icacls for every private write, so a four-person room needs several times longer.
async function until(check, ms = process.platform === 'win32' ? 120000 : 30000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${check}`);
    await delay(40);
  }
}

async function room(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-peers-')));
  const admin = keys.newSigningPair();
  const r = { base, admin, key: keys.newVaultKey(), id: keys.vaultIdFor(admin.publicKey), members: [] };
  /** Admitted on an invite of the creator's (or as the creator, or not at all with `credential: null`). */
  r.credentialFor = (device, { creator = false, ticket = newTicket(r.id, admin.secretKey) } = {}) => (creator
    ? admitByAdmin(r.id, admin.secretKey, device.publicKey)
    : admitWithTicket(r.id, ticket, device));
  r.member = async (name, seed = {}, { key = r.key, device = keys.newSigningPair(), credential, authMs, docLimit, creator = r.members.length === 0 } = {}) => {
    const root = path.join(base, name);
    await fs.mkdir(root, { recursive: true });
    for (const [rel, content] of Object.entries(seed)) {
      await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
      await fs.writeFile(path.join(root, rel), content);
    }
    const trash = async (abs) => fs.rm(abs);
    const shared = await new SharedVault({
      id: r.id, root, dataDir: path.join(base, `${name}-data`), key, epoch: 0, device, trash, sweepMs: 700, authMs, docLimit,
      adminPublicKey: admin.publicKey, adminSecretKey: creator ? admin.secretKey : null,
      credential: credential === undefined ? r.credentialFor(device, { creator }) : credential,
    }).open();
    shared.on('problem', (e) => { shared.problems = [...(shared.problems || []), e]; });
    shared.read = (rel) => fs.readFile(path.join(root, rel), 'utf8').catch(() => null);
    shared.write = (rel, text) => fs.writeFile(path.join(root, rel), text);
    r.members.push(shared);
    return shared;
  };
  t.after(async () => { for (const m of r.members) await m.close().catch(() => {}); await fs.rm(base, { recursive: true, force: true }); });
  return r;
}

/** Two members joined by an in-memory connection, as Hyperswarm would after its handshake. */
function connect(a, b) {
  const [x, y] = duplexPair();
  const handshakeHash = crypto.randomBytes(64);
  const pa = a.attach(x, { remoteKey: b.device.publicKey, handshakeHash });
  const pb = b.attach(y, { remoteKey: a.device.publicKey, handshakeHash });
  return { pa, pb, close: () => { pa?.close(); pb?.close(); } };
}

module.exports = { until, room, connect, delay };
