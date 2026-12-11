'use strict';
/*
 * A member's invite code. By default any member mints one: a ticket signed by its own device, naming it as
 * the inviter. It admits a joining device wherever the verifier lists that member; an explicit
 * creator-signed grant (grants.js) is the other way a delegated credential can be admitted.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const keys = require('../src/main/collab/keys');
const grants = require('../src/main/collab/grants');
const sets = require('../src/main/collab/grantSet');
const admission = require('../src/main/collab/admission');

const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};

test('a member mints an invite by default; it admits where the member is listed and nowhere else', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-member-invite-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = [];
  const mac = (name) => {
    const service = new CollabService({ dataDir: path.join(base, `${name}-userdata`, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 });
    running.push(service); return service;
  };
  const alice = await mac('alice').start();
  const bob = await mac('bob').start();
  t.after(async () => { for (const service of running) await service.close(); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });

  const aliceRoot = path.join(base, 'Reading group');
  await fs.mkdir(aliceRoot);
  const { id } = await alice.createShared({ root: aliceRoot, name: 'Reading group', alias: 'Alice' });
  const bobRoot = path.join(base, 'Bob copy');
  await fs.mkdir(bobRoot, { recursive: true });
  await bob.join({ invite: await alice.invite(id), root: bobRoot, alias: 'Bob' });
  await alice.setMemberInvites(id, true);
  await new Promise((resolve) => { const t = setInterval(() => { if (bob.live(id)?.permissions.memberInvites) { clearInterval(t); resolve(); } }, 100); });

  const bobDevice = keys.deviceFor(await bob.secrets.device(), id);
  const bobHex = bobDevice.publicKey.toString('hex');
  const code = await bob.invite(id);
  const decoded = keys.decodeInvite(code);
  assert.equal(decoded.delegated, true, 'a member’s code is the delegated version');
  assert.equal(decoded.vaultId, id);
  assert.equal(decoded.via, bobHex, 'the code names the inviting device');
  assert.equal(decoded.generation, 0, 'and no grant');

  const joining = keys.newSigningPair();
  const cred = admission.admitFromDelegatedInvite(decoded, joining);
  const options = { vaultId: id, adminPublicKey: decoded.adminPublicKey, device: joining.publicKey };
  assert.ok(admission.checkCredential(cred, { ...options, vouch: (via) => via === bobHex }), 'admitted where the inviter is a listed member');
  assert.equal(admission.checkCredential(cred, { ...options, vouch: () => false }), null, 'and not where it is not');
  assert.equal(admission.checkCredential(cred, options), null, 'nor with no list of members at all');
  assert.match(admission.admissionReason(cred, { ...options, vouch: () => false }), /does not list as a member/);

  // A code is bound to the device that joined with it.
  const other = keys.newSigningPair();
  assert.equal(admission.checkCredential(cred, { ...options, device: other.publicKey, vouch: () => true }), null);

  // The creator's own path is unchanged: still a v3 code signed by the admin key.
  const creatorDecoded = keys.decodeInvite(await alice.invite(id));
  assert.equal(creatorDecoded.delegated, undefined);
  assert.ok(admission.ticketValid(id, creatorDecoded.adminPublicKey, creatorDecoded.ticket.seed, creatorDecoded.ticket.sig));
});
