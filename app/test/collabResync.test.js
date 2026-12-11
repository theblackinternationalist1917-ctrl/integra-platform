'use strict';
/*
 * Getting back in step without a new invite. A member the creator's key change missed — away,
 * and not yet on the creator's list when it was signed — is handed the new key by whichever
 * member it meets next, and catches up by itself. A removed member, or a device turning up on an
 * invite link the change retired, is not. Over a local HyperDHT testnet, never the public network.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const { Roster } = require('../src/main/collab/roster');
const keys = require('../src/main/collab/keys');
const { makeRotation, encodeRotation, readRotation, openRotation } = require('../src/main/collab/members');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
// Problems a shared vault reported (the service's 'problem' event), shown when a wait times out.
const problems = [];
const services = [];
const record = (service) => { services.push(service); service.on('problem', (id, e) => /permissions are not ready/.test(e?.message) || problems.push(`${new Date().toISOString()} ${e?.stack?.split('\n').slice(0, 3).join(' | ') || e}`)); };
// Each service's permission state and, per peer, its checkpoint requests: what a stalled wait was stuck on.
const short = (h) => (h ? String(h).slice(0, 8) : h);
const states = () => services.flatMap((s, n) => [...s.open.values()].map(({ shared }) => {
  const p = shared.permissions;
  const peers = [...shared.peers].map((peer) => { const q = peer.policy; return `{authed:${peer.authed} closed:${peer.closed} remote:${short(q.remote)} want:${short(q.want)} requests:[${[...q.requests].map(short)}] deferred:[${[...q.deferred].map(short)}] provided:${q.provided.size}}`; });
  return `service ${n}: ready:${p.ready} busy:${p.busy} locked:${p.locked} hash:${short(p.hash)} cut:${short(p.cut?.index?.hash)} peers:${peers.join(' ')}`;
}));
async function until(check, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${check}\nStates:\n${(() => { try { return states().join('\n'); } catch (e) { return `(unreadable: ${e.message})`; } })()}${problems.length ? `\nShared-vault problems meanwhile (last 8):\n${problems.slice(-8).join('\n')}` : ''}`);
    await delay(60);
  }
}
const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};

test('a handed-on key opens only if it is the key the creator signed for', () => {
  const admin = keys.newSigningPair(), dave = keys.newSigningPair(), vaultId = keys.vaultIdFor(admin.publicKey);
  const key = keys.newVaultKey();
  const rotation = makeRotation({ vaultId, epoch: 1, key, removed: [], keep: [], adminSecretKey: admin.secretKey });
  const plain = readRotation(encodeRotation(rotation), admin.publicKey, vaultId);
  assert.equal(openRotation(plain, dave), null, 'no box, nothing handed on');
  const handed = readRotation(encodeRotation(rotation, keys.sealFor(key, dave.publicKey)), admin.publicKey, vaultId);
  assert.deepEqual(openRotation(handed, dave), key);
  // A member handing on a key of their own making: sealed correctly, but not the one signed for.
  const forged = readRotation(encodeRotation(rotation, keys.sealFor(keys.newVaultKey(), dave.publicKey)), admin.publicKey, vaultId);
  assert.equal(openRotation(forged, dave), null);
  // Sealed to someone else: Dave cannot open it.
  const other = readRotation(encodeRotation(rotation, keys.sealFor(key, keys.newSigningPair().publicKey)), admin.publicKey, vaultId);
  assert.equal(openRotation(other, dave), null);
});

test('a member the key change missed is handed the key by another member and catches up', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-resync-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const macs = [];
  const mac = async (name) => {
    const s = await new CollabService({ dataDir: path.join(base, `${name}-userdata`), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }).start().then((s) => { record(s); return s; });
    macs.push(s);
    return s;
  };
  t.after(async () => { for (const m of macs) await m.close().catch(() => {}); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });
  const read = (root, rel) => fs.readFile(path.join(root, rel), 'utf8').catch(() => null);
  const folder = async (name) => { const p = path.join(base, name); await fs.mkdir(p); return p; };

  const alice = await mac('alice'), bob = await mac('bob'), carol = await mac('carol');
  let dave = await mac('dave');
  const aRoot = await folder('A');
  await fs.writeFile(path.join(aRoot, 'Plan.md'), 'plan\n');
  const { id, invite } = await alice.createShared({ root: aRoot, name: 'Team', alias: 'Alice' });
  const bRoot = await folder('B'), cRoot = await folder('C'), dRoot = await folder('D');
  await bob.join({ invite, root: bRoot, alias: 'Bob' });
  await carol.join({ invite: await alice.invite(id), root: cRoot, alias: 'Carol' });
  await dave.join({ invite: await alice.invite(id), root: dRoot, alias: 'Dave' });
  const unused = await alice.invite(id);
  for (const root of [bRoot, cRoot, dRoot]) await until(async () => (await read(root, 'Plan.md')) === 'plan\n');
  await until(async () => (await alice.status(id)).members.length === 4 && (await carol.status(id)).members.length === 4);
  const daveDevice = (await dave.status(id)).members.find((m) => m.you).device;

  // Dave goes away. Alice removes Bob, and her list happens to lack Dave when she signs the change —
  // as when Dave joined while she was away and had not heard of him yet — so the record has no box for him.
  await dave.close(); macs.splice(macs.indexOf(dave), 1);
  // (On the class: removing re-checkpoints the vault, which gives it a fresh members list.)
  // Membership may arrive before the replicated display name.
  await until(async () => (await alice.status(id)).members.some((m) => m.alias === 'Bob'));
  const bobDevice = (await alice.status(id)).members.find((m) => m.alias === 'Bob').device;
  const list = Roster.prototype.list;
  Roster.prototype.list = function () { return list.call(this).filter((m) => m.device !== daveDevice); };
  try { await alice.remove(id, bobDevice); } finally { Roster.prototype.list = list; }
  assert.ok(!(daveDevice in alice.live(id).rotation.record.sealed), 'the signed change has no box for Dave');
  await until(() => carol.live(id).epoch === 1);
  // And in step with the removal's permissions (its checkpoints come from Alice) before she leaves.
  await until(() => { const p = carol.live(id).permissions; return p.ready && !p.busy && p.hash === alice.live(id).permissions.hash; });

  // Alice goes too: only Carol, a member like Dave, is online when he comes back.
  await alice.close(); macs.splice(macs.indexOf(alice), 1);
  await fs.writeFile(path.join(cRoot, 'From Carol.md'), 'after the change\n');
  dave = await mac('dave');
  await until(() => dave.live(id)?.epoch === 1);
  await until(async () => (await read(dRoot, 'From Carol.md')) === 'after the change\n');
  assert.equal((await dave.status(id)).paused, null, 'no notice is left once caught up');
  await fs.writeFile(path.join(dRoot, 'From Dave.md'), 'back\n');
  await until(async () => (await read(cRoot, 'From Dave.md')) === 'back\n');

  // Resync now, on a vault in step: reconnects and keeps syncing.
  await dave.resync(id);
  await fs.writeFile(path.join(cRoot, 'Again.md'), 'again\n');
  await until(async () => (await read(dRoot, 'Again.md')) === 'again\n');

  // Bob was removed: no handoff, and Resync now says so rather than trying.
  await until(async () => /removed from this vault/.test((await bob.status(id)).paused || ''));
  await assert.rejects(bob.resync(id), /removed from this vault/);
  await delay(1500);
  assert.equal(await read(bRoot, 'From Carol.md'), null);

  // An invite link made before the change, first used after it, is still retired: no handoff.
  const eve = await mac('eve');
  const eRoot = await folder('E');
  await eve.join({ invite: unused, root: eRoot, alias: 'Eve' });
  await until(async () => /Resync now|catch/i.test((await eve.status(id)).paused || ''));
  await delay(1500);
  assert.equal(eve.live(id).epoch, 0);
  assert.equal(await read(eRoot, 'Plan.md'), null);
});

test('a member online when the change missed them catches up in the same session', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-resync-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const macs = [];
  const mac = async (name) => {
    const s = await new CollabService({ dataDir: path.join(base, `${name}-userdata`), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }).start().then((s) => { record(s); return s; });
    macs.push(s);
    return s;
  };
  t.after(async () => { for (const m of macs) await m.close().catch(() => {}); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });
  const read = (root, rel) => fs.readFile(path.join(root, rel), 'utf8').catch(() => null);
  const folder = async (name) => { const p = path.join(base, name); await fs.mkdir(p); return p; };

  const alice = await mac('alice'), bob = await mac('bob'), dave = await mac('dave');
  const aRoot = await folder('A'), bRoot = await folder('B'), dRoot = await folder('D');
  await fs.writeFile(path.join(aRoot, 'Plan.md'), 'plan\n');
  const { id, invite } = await alice.createShared({ root: aRoot, name: 'Team', alias: 'Alice' });
  await bob.join({ invite, root: bRoot, alias: 'Bob' });
  await dave.join({ invite: await alice.invite(id), root: dRoot, alias: 'Dave' });
  for (const root of [bRoot, dRoot]) await until(async () => (await read(root, 'Plan.md')) === 'plan\n');
  await until(async () => (await alice.status(id)).members.length === 3);
  // Dave's own roster names him a moment after Alice's does.
  await until(async () => (await dave.status(id)).members.some((m) => m.you));
  const daveDevice = (await dave.status(id)).members.find((m) => m.you).device;
  // Membership may arrive before the replicated display name.
  await until(async () => (await alice.status(id)).members.some((m) => m.alias === 'Bob'));
  const bobDevice = (await alice.status(id)).members.find((m) => m.alias === 'Bob').device;

  const list = Roster.prototype.list;
  Roster.prototype.list = function () { return list.call(this).filter((m) => m.device !== daveDevice); };
  try { await alice.remove(id, bobDevice); } finally { Roster.prototype.list = list; }
  await until(() => dave.live(id).epoch === 1, 45000);
  await fs.writeFile(path.join(aRoot, 'After.md'), 'after\n');
  await until(async () => (await read(dRoot, 'After.md')) === 'after\n');
  assert.equal((await dave.status(id)).paused, null);
});
