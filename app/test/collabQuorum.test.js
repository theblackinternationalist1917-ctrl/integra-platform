'use strict';
/*
 * Stage 6. First the signed records: a policy needs three members and two agreeing, every member's
 * confirmation, and a quorum of distinct unrevoked members on one exact action, bound to the authority head.
 * Then over a real HyperDHT: the creator's device is lost, two of three recovery members approve, and a member
 * takes the vault over — and cannot do it with one approval, a replay, or a revoked member's signature.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const keys = require('../src/main/collab/keys');
const chain = require('../src/main/collab/authorityChain');
const q = require('../src/main/collab/quorumCrypto');
const quorum = require('../src/main/collab/quorum');

const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};
async function until(check, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const value = await check(); if (value) return value; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
const hex = (p) => p.publicKey.toString('hex');

function world() {
  const root = keys.newSigningPair(), vault = keys.vaultIdFor(root.publicKey);
  const people = [keys.newSigningPair(), keys.newSigningPair(), keys.newSigningPair()], successor = keys.newSigningPair(), next = keys.newSigningPair();
  const authority = chain.build(root.publicKey, vault), previous = authority.hashes[0];
  const policy = q.makePolicy({ vault, members: people.map(hex), threshold: 2, authority: previous, secret: root.secretKey });
  const confirmations = Object.fromEntries(people.map((p) => [hex(p), keys.sign(q.confirmBytes(q.policyHash(policy), hex(p)), p.secretKey).toString('hex')]));
  const heads = chain.currentHeads({ rotation: 1 });
  const proposal = { vault, previous, nonce: 'ab'.repeat(16), to: hex(next), successor: hex(successor), generation: 1, heads };
  const sign = (p, body = proposal) => keys.sign(q.proposalBytes({ ...body, policy: q.policyHash(policy) }), p.secretKey).toString('hex');
  const link = (signers, patch = {}) => {
    const transfer = { v: 1, vault, generation: 1, from: hex(root), to: hex(next), successor: hex(successor), heads, previous, sig: '' };
    return { transfer, acceptance: chain.makeAcceptance(transfer, { toSecret: next.secretKey, deviceSecret: successor.secretKey, receipt: heads }),
      recovery: { nonce: proposal.nonce, policy, confirmations, signatures: Object.fromEntries(signers.map((p) => [hex(p), sign(p)])), ...patch } };
  };
  return { root, vault, people, successor, next, authority, previous, policy, confirmations, proposal, link, sign };
}

test('a recovery policy needs three members, two agreeing, and the authority’s signature', () => {
  const w = world();
  assert.throws(() => q.makePolicy({ vault: w.vault, members: w.people.slice(0, 2).map(hex), threshold: 2, authority: w.previous, secret: w.root.secretKey }), /at least three recovery members/);
  assert.throws(() => q.makePolicy({ vault: w.vault, members: w.people.map(hex), threshold: 1, authority: w.previous, secret: w.root.secretKey }), /at least two members to agree/);
  assert.throws(() => q.makePolicy({ vault: w.vault, members: w.people.map(hex), threshold: 4, authority: w.previous, secret: w.root.secretKey }), /at least two members to agree/);
  const forged = q.makePolicy({ vault: w.vault, members: w.people.map(hex), threshold: 2, authority: w.previous, secret: w.next.secretKey });
  assert.throws(() => q.checkPolicy(forged, { vault: w.vault, authorityKey: w.root.publicKey, head: w.previous }), /authority did not sign/);
  assert.throws(() => q.checkPolicy(w.policy, { vault: w.vault, authorityKey: w.root.publicKey, head: 'f'.repeat(64) }), /earlier authority/);
  const partial = { ...w.confirmations }; delete partial[hex(w.people[2])];
  assert.throws(() => q.checkConfirmations(w.policy, partial), /has not confirmed/);
});

test('two of three members authorise one exact successor; one, a stranger, a replay or a different action do not', () => {
  const w = world(), [a, b, c] = w.people;
  assert.ok(chain.build(w.root.publicKey, w.vault, [w.link([a, b])]), 'two members');
  assert.ok(chain.build(w.root.publicKey, w.vault, [w.link([b, c])]), 'any two');
  assert.throws(() => chain.build(w.root.publicKey, w.vault, [w.link([a])]), /Not enough recovery members agreed/, 'one member is not a quorum');
  const stranger = keys.newSigningPair();
  assert.throws(() => chain.build(w.root.publicKey, w.vault, [w.link([a, stranger])]), /Not enough recovery members agreed/, 'a stranger’s signature does not count');
  // The same member twice is one member.
  const doubled = w.link([a]); doubled.recovery.signatures = { [hex(a)]: w.sign(a) };
  assert.throws(() => chain.build(w.root.publicKey, w.vault, [doubled]), /Not enough recovery members agreed/);
  // Signatures for another successor, or another head, authorise nothing here.
  const other = keys.newSigningPair();
  const wrong = w.link([a, b]); wrong.recovery.signatures = Object.fromEntries([a, b].map((p) => [hex(p), w.sign(p, { ...w.proposal, to: hex(other) })]));
  assert.throws(() => chain.build(w.root.publicKey, w.vault, [wrong]), /Not enough recovery members agreed/);
  const stale = w.link([a, b]); stale.recovery.signatures = Object.fromEntries([a, b].map((p) => [hex(p), w.sign(p, { ...w.proposal, previous: 'e'.repeat(64) })]));
  assert.throws(() => chain.build(w.root.publicKey, w.vault, [stale]), /Not enough recovery members agreed/);
  // A removed member's signature counts for nothing.
  assert.throws(() => chain.build(w.root.publicKey, w.vault, [w.link([a, b])], { revoked: (d) => d === hex(b) }), /Not enough recovery members agreed/);
  assert.ok(chain.build(w.root.publicKey, w.vault, [w.link([a, b, c])], { revoked: (d) => d === hex(b) }), 'two others still agree');
});

test('a recovery cannot be replayed once the chain has moved, and two different successors are a fork', () => {
  const w = world(), [a, b] = w.people, authority = chain.build(w.root.publicKey, w.vault);
  const link = w.link([a, b]);
  assert.equal(chain.extend(authority, w.vault, link), true);
  assert.equal(chain.extend(authority, w.vault, link), false, 'the same link again is nothing new');
  const rival = keys.newSigningPair(), second = w.link([a, b]);
  second.transfer = { ...second.transfer, to: hex(rival) };
  assert.throws(() => chain.extend(authority, w.vault, second), /Two successors for authority generation 1/);
  // A later recovery of the same vault needs a fresh policy under the new head: the old one was made under the old head.
  const again = w.link([a, b]); again.transfer = { ...again.transfer, generation: 2, from: hex(w.next), previous: authority.hashes[1] };
  assert.throws(() => chain.extend(authority, w.vault, again), /does not follow the vault’s current authority|Bad authority|earlier authority|Bad recovery/);
});

test('with the creator’s device lost, two of three members approve and a member takes the vault over', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-quorum-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = new Set(), macs = {};
  for (const name of ['alice', 'bob', 'carol', 'dave', 'erin']) {
    const service = new CollabService({ dataDir: path.join(base, `${name}-userdata`, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 });
    running.add(service); macs[name] = await service.start();
  }
  t.after(async () => { for (const service of running) await service.close(); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });
  const { alice, bob, carol, dave, erin } = macs;
  const folder = async (name) => { const root = path.join(base, name); await fs.mkdir(root, { recursive: true }); return root; };
  const { id } = await alice.createShared({ root: await folder('Alice'), name: 'Reading group', alias: 'Alice' });
  for (const [name, service] of [['Bob', bob], ['Carol', carol], ['Dave', dave], ['Erin', erin]]) await service.join({ invite: await alice.invite(id), root: await folder(name), alias: name });
  await until(() => alice.live(id).roster.list().length === 5);
  for (const service of [alice, bob, carol, dave, erin]) await until(() => service.live(id).permissions.ready);
  const dev = async (s) => keys.deviceFor(await s.secrets.device(), id).publicKey.toString('hex');
  const [bobHex, carolHex, daveHex, erinHex] = [await dev(bob), await dev(carol), await dev(dave), await dev(erin)];

  // Recovery needs three members who each confirm; fewer than three, or one agreeing, is refused.
  await assert.rejects(Promise.resolve().then(() => quorum.enroll(alice.live(id), [bobHex, carolHex], 2)), /at least three recovery members/);
  await assert.rejects(Promise.resolve().then(() => quorum.enroll(bob.live(id), [bobHex, carolHex, daveHex], 2)), /Only the vault’s creator can set up recovery/);
  const enrolled = await quorum.enroll(alice.live(id), [bobHex, carolHex, daveHex], 2);
  assert.equal(enrolled.active, true);
  for (const s of [bob, carol, dave, erin]) await until(() => quorum.status(s.live(id)).active, 30000);
  assert.equal(quorum.status(erin.live(id)).mine, false);
  assert.equal(quorum.status(bob.live(id)).mine, true);
  assert.equal(quorum.status(bob.live(id)).threshold, 2);

  // The creator's device is lost (offline, and its key never used again). Erin asks to take over, once she is
  // connected to every recovery member.
  running.delete(alice); await alice.close();
  const connected = (s, hex) => [...s.live(id).peers].some((p) => p.authed && p.device === hex);
  await until(() => [bobHex, carolHex, daveHex].every((h) => connected(erin, h)) && connected(bob, erinHex) && connected(carol, erinHex) && connected(dave, erinHex), 60000);
  const asking = quorum.recover(erin.live(id));
  await until(() => [bob, carol, dave].every((s) => quorum.status(s.live(id)).requests.length === 1), 30000);
  // One approval is not a quorum: the vault stays where it was.
  quorum.approve(bob.live(id), quorum.status(bob.live(id)).requests[0].id);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(chain.generationOf(erin.live(id).adminPublicKey), 0, 'one of three has not moved the vault');
  quorum.deny(dave.live(id), quorum.status(dave.live(id)).requests[0].id);
  quorum.approve(carol.live(id), quorum.status(carol.live(id)).requests[0].id);
  const done = await asking;
  assert.equal(done.generation, 1);
  for (const s of [bob, carol, dave, erin]) await until(() => chain.generationOf(s.live(id).adminPublicKey) === 1, 30000);
  assert.ok((await erin.secrets.vault(id)).adminSecretKey, 'the successor holds its own key');
  await until(() => erin.live(id).permissions.roles.creator === erinHex, 40000);
  assert.equal(erin.live(id).permissions.isCreator, true);
  // The recovery policy was made under the old authority: it does not carry over.
  assert.equal(quorum.status(bob.live(id)).valid, false);
  // And the new creator works: it removes a member.
  const removed = await erin.remove(id, daveHex);
  assert.deepEqual(removed.removed, [daveHex]);
  await until(() => bob.live(id).epoch === 1, 40000);
});
