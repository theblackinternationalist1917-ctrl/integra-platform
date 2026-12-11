'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const admission = require('../src/main/collab/admission');
const { Roster, MAX_PER_TICKET } = require('../src/main/collab/roster');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const hex = device => device.publicKey.toString('hex');

async function room(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-roster-'));
  const index = new Y.Doc(), admin = keys.newSigningPair(), vaultId = keys.vaultIdFor(admin.publicKey);
  const docs = { index, devices: index.getMap('devices'), members: index.getMap('members'), closed: false };
  const errors = [], roster = await new Roster({ docs, vaultId, adminPublicKey: admin.publicKey, dir, onProblem: error => errors.push(error) }).open();
  const ticket = () => admission.newTicket(vaultId, admin.secretKey);
  const member = (alias, invite = ticket()) => {
    const device = keys.newSigningPair();
    return { device, cred: admission.admitWithTicket(vaultId, invite, device),
      entry: admission.signMember(vaultId, device, { alias, color: 1, lastSeen: 10 }) };
  };
  const put = m => index.transact(() => { docs.devices.set(hex(m.device), m.cred); docs.members.set(hex(m.device), m.entry); }, 'remote');
  t.after(async () => { await roster.close(); docs.closed = true; index.destroy(); await fs.rm(dir, { recursive: true, force: true }); });
  return { dir, index, admin, vaultId, docs, roster, errors, ticket, member, put };
}

test('invalid credential replacement and reused-signature alias tampering are repaired', async t => {
  const r = await room(t), bob = r.member('Bob'); r.put(bob);
  r.index.transact(() => {
    r.docs.devices.set(hex(bob.device), { ...bob.cred, b: '00'.repeat(64) });
    r.docs.members.set(hex(bob.device), { ...bob.entry, alias: 'Hidden' });
  }, 'remote');
  await delay(260);
  assert.deepEqual(r.docs.devices.get(hex(bob.device)), bob.cred);
  assert.deepEqual(r.docs.members.get(hex(bob.device)), bob.entry);
  await r.roster.flush();
  assert.equal(JSON.parse(await fs.readFile(r.roster.file)).devices[hex(bob.device)].member.alias, 'Bob');
});

test('learning a device from authentication repairs an index containing junk', async t => {
  const r = await room(t), bob = r.member('Bob');
  r.docs.devices.set(hex(bob.device), { t: '00'.repeat(32) });
  r.roster.remember(bob.device.publicKey, bob.cred);
  await delay(260);
  assert.deepEqual(r.docs.devices.get(hex(bob.device)), bob.cred);
  assert.equal(r.roster.list().length, 1);
});

test('credential repairs do not rewrite an unchanged signed alias', async t => {
  const r = await room(t), bob = r.member('Bob'); r.put(bob);
  let changedMembers = 0;
  r.docs.members.observe((_event, transaction) => { if (transaction.origin === 'roster') changedMembers++; });
  r.docs.devices.delete(hex(bob.device)); await delay(260);
  assert.deepEqual(r.docs.devices.get(hex(bob.device)), bob.cred);
  assert.equal(changedMembers, 0);
});

test('a poisoned victim binding is ignored and removing the attacker leaves the victim admitted', async t => {
  const r = await room(t), attackTicket = r.ticket(), mallory = r.member('Mallory', attackTicket), nina = r.member('Nina');
  r.put(mallory);
  const forged = admission.admitWithTicket(r.vaultId, attackTicket, { publicKey: nina.device.publicKey, secretKey: mallory.device.secretKey });
  r.docs.devices.set(hex(nina.device), forged); r.docs.members.set(hex(nina.device), nina.entry);
  assert.equal(r.roster.entry(hex(nina.device)), null);
  r.roster.remember(nina.device.publicKey, nina.cred);
  assert.equal(r.roster.entry(hex(nina.device)).ticket, nina.cred.t);
  r.roster.revoke({ removed: [hex(mallory.device)], tickets: [mallory.cred.t] });
  assert.equal(r.roster.isRevoked(hex(nina.device)), false);
  assert.equal(r.roster.list().length, 1);
  await delay(260); assert.deepEqual(r.docs.devices.get(hex(nina.device)), nina.cred);
});

test('one invite cannot exhaust the roster; other invites and the creator remain visible', async t => {
  const r = await room(t), invite = r.ticket();
  r.index.transact(() => {
    for (let n = 0; n < 2100; n++) {
      const m = r.member('Device', invite); r.docs.devices.set(hex(m.device), m.cred);
    }
  }, 'remote');
  assert.equal(r.roster.known.size, MAX_PER_TICKET);
  assert.match(r.roster.problem, /32-device limit/);
  const extra = r.member('Extra', invite);
  const admitted = r.roster.admit(extra.device.publicKey, extra.cred);
  assert.equal(r.roster.roomFor(hex(extra.device), admitted), false, 'authentication cannot accept an invisible device');
  const nina = r.member('Nina'); r.put(nina);
  assert.equal(r.roster.entry(hex(nina.device)).ticket, nina.cred.t);
  const creator = keys.newSigningPair();
  r.roster.announce(creator, admission.admitByAdmin(r.vaultId, r.admin.secretKey, creator.publicKey), { alias: 'Creator', color: 0 });
  assert.equal(r.roster.entry(hex(creator)).creator, true);
  r.roster.revoke({ removed: [], tickets: [extra.cred.t] });
  assert.equal(r.roster.known.size, 2);
  r.docs.devices.set(hex(extra.device), extra.cred);
  assert.equal(r.roster.entry(hex(extra.device)), null, 'revoked ticket never relearned');
  await r.roster.flush();
  assert.equal(Object.keys(JSON.parse(await fs.readFile(r.roster.file)).devices).length, 2);
});

test('unrelated index edits never rescan credentials or member signatures', async t => {
  const r = await room(t);
  for (let n = 0; n < 200; n++) r.put(r.member('Member'));
  let credentials = 0, members = 0;
  for (const [map, increment] of [[r.docs.devices, () => credentials++], [r.docs.members, () => members++]]) {
    const get = map.get.bind(map); map.get = (...args) => { increment(); return get(...args); };
    map.entries = () => { throw new Error('Whole-map scan'); };
  }
  r.index.getMap('files').set('note', { path: 'Note.md' });
  assert.equal(credentials, 0); assert.equal(members, 0);
  const first = r.roster.list()[0];
  r.docs.members.set(first.device, { ...r.docs.members.get(first.device), lastSeen: 11 });
  assert.ok(credentials < 5 && members < 5, 'only the changed device is inspected');
});

test('self-signed oversized aliases cannot enter memory or break private persistence', async t => {
  const r = await room(t), bob = r.member('Bob');
  const alias = 'x'.repeat(1024 * 1024), raw = { alias, color: 1, lastSeen: 10 };
  raw.sig = keys.sign(Buffer.concat([Buffer.from('integra/member/v1'), Buffer.from(r.vaultId, 'hex'), bob.device.publicKey, Buffer.from(JSON.stringify([alias, 1, 10]))]), bob.device.secretKey).toString('hex');
  r.docs.devices.set(hex(bob.device), bob.cred); r.docs.members.set(hex(bob.device), raw);
  assert.equal(r.roster.entry(hex(bob.device)).member, null);
  await r.roster.flush(); assert.ok((await fs.stat(r.roster.file)).size < 2048);
  assert.equal(r.errors.length, 0);
});

test('the bounded roster persists more than the former 1MiB private-file cap and restores after restart', async t => {
  const r = await room(t);
  r.index.transact(() => { for (let n = 0; n < 2100; n++) r.put(r.member('Member')); }, 'remote');
  await r.roster.flush(); assert.ok((await fs.stat(r.roster.file)).size > 1024 * 1024);
  const copy = new Y.Doc(), docs = { index: copy, devices: copy.getMap('devices'), members: copy.getMap('members'), closed: false };
  const restored = await new Roster({ docs, vaultId: r.vaultId, adminPublicKey: r.admin.publicKey, dir: r.dir }).open();
  assert.equal(restored.list().length, 2100);
  await restored.close(); copy.destroy();
});

test('private roster read failures fail closed and background save failures are surfaced', async t => {
  const r = await room(t), bob = r.member('Bob');
  await fs.mkdir(r.roster.file); r.put(bob);
  for (let n = 0; n < 200 && !r.errors.length; n++) await delay(50);
  assert.match(r.roster.problem, /Could not save/); assert.ok(r.errors.length);
  await assert.rejects(new Roster({ docs: r.docs, vaultId: r.vaultId, adminPublicKey: r.admin.publicKey, dir: r.dir }).open());
  await fs.rmdir(r.roster.file); // Restore the fixture so normal teardown can flush.
});
