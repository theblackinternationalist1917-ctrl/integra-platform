'use strict';
/*
 * The service end to end over a real HyperDHT — a local testnet on 127.0.0.1, never the
 * public network: create a shared vault, join it from a second "Mac", sync, leave.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${check}`);
    await delay(50);
  }
}
const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};

test('create, invite, join and sync between two Macs on a local DHT; leaving keeps the notes', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-service-')));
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
  await fs.writeFile(path.join(aliceRoot, 'Welcome.md'), '# Welcome\n');
  const { id, invite } = await alice.createShared({ root: aliceRoot, name: 'Reading group', alias: 'Alice' });
  assert.match(invite, /^[A-Za-z0-9_-]+$/); // one bare line, the code people paste
  const marker = JSON.parse(await fs.readFile(path.join(aliceRoot, '.integra/shared.json'), 'utf8'));
  assert.equal(marker.vaultId, id);
  assert.ok(!JSON.stringify(marker).includes(invite.slice(15)), 'the folder never holds the key');

  const bobRoot = path.join(base, 'Bob copy');
  await assert.rejects(bob.join({ invite: invite.slice(0, 40), root: bobRoot, alias: 'Bob' }), /incomplete/);
  await fs.mkdir(bobRoot, { recursive: true });
  await fs.writeFile(path.join(bobRoot, 'stray.md'), 'x');
  await assert.rejects(bob.join({ invite, root: bobRoot, alias: 'Bob' }), /empty folder/);
  await fs.rm(path.join(bobRoot, 'stray.md'));
  const joined = await bob.join({ invite, root: bobRoot, alias: 'Bob' });
  assert.equal(joined.name, 'Reading group');

  await until(async () => (await fs.readFile(path.join(bobRoot, 'Welcome.md'), 'utf8').catch(() => '')) === '# Welcome\n');
  // Receiving a file can precede verification of the signed permission policy.
  // The editor stays read-only during that interval; wait for the same write authority.
  await until(() => bob.permission(bobRoot, 'Welcome.md').allowed === true);
  await fs.writeFile(path.join(bobRoot, 'Welcome.md'), '# Welcome\n\nBob says hi.\n');
  await until(async () => (await fs.readFile(path.join(aliceRoot, 'Welcome.md'), 'utf8')) === '# Welcome\n\nBob says hi.\n');

  await until(async () => (await alice.status(id)).members.length === 2);
  const status = await alice.status(id);
  assert.equal(status.connected, 1);
  assert.equal(status.isAdmin, true);
  assert.deepEqual(status.members.map((m) => m.alias).sort(), ['Alice', 'Bob']);
  assert.equal(status.members.find((m) => m.alias === 'Alice').creator, true);
  assert.equal((await bob.status(id)).isAdmin, false);

  // A restart picks the vault back up from the registry and the key store.
  await bob.close();
  const saved = await bob.secrets.vault(id);
  const { d, ...legacy } = saved.cred;
  await bob.secrets.setVault(id, { ...saved, cred: legacy });
  const bob2 = await mac('bob').start();
  assert.equal((await bob2.secrets.vault(id)).cred.d, d, 'own saved credential gains its device signature on restart');
  await fs.writeFile(path.join(aliceRoot, 'While away.md'), 'news\n');
  await until(async () => (await fs.readFile(path.join(bobRoot, 'While away.md'), 'utf8').catch(() => '')) === 'news\n');

  // A third member can join through an existing member with the creator offline.
  const thirdInvite = await alice.invite(id);
  // The creator goes offline: members still save locally, then reconcile on restart.
  await alice.close();
  await until(() => bob2.live(id).online().length === 0);
  assert.equal(bob2.permission(bobRoot, 'Welcome.md').allowed, true);
  await fs.writeFile(path.join(bobRoot, 'Welcome.md'), '# Welcome\n\nSaved without the creator.\n');
  await until(async () => {
    const docId = bob2.live(id).docs.live().find(([, e]) => e.path === 'Welcome.md')?.[0];
    return docId && (await bob2.live(id).docs.text(docId)).getText('body').toString().includes('Saved without the creator.');
  });
  const carol = await mac('carol').start();
  const carolRoot = path.join(base, 'Carol copy');
  await carol.join({ invite: thirdInvite, root: carolRoot, alias: 'Carol' });
  await until(() => carol.permission(carolRoot, 'Welcome.md').allowed === true);
  await until(async () => (await fs.readFile(path.join(carolRoot, 'Welcome.md'), 'utf8').catch(() => '')).includes('Saved without the creator.'));
  const alice2 = await mac('alice').start();
  await until(async () => (await fs.readFile(path.join(aliceRoot, 'Welcome.md'), 'utf8')).includes('Saved without the creator.'));
  await alice2.resync(id);
  await fs.writeFile(path.join(aliceRoot, 'Reconnected.md'), 'back online\r\n');
  await until(async () => (await fs.readFile(path.join(bobRoot, 'Reconnected.md'), 'utf8').catch(() => '')) === 'back online\r\n');

  await bob2.leave(id);
  assert.equal(await bob2.forRoot(bobRoot), null);
  assert.equal(await fs.readFile(path.join(bobRoot, 'Welcome.md'), 'utf8'), '# Welcome\n\nSaved without the creator.\n', 'leaving keeps the notes');
  await assert.rejects(fs.access(path.join(bobRoot, '.integra/shared.json')));
});

test('a key store that is not ready yet is waited for; one that stays unready pauses the vault', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-keystore-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const dataDir = path.join(base, 'userdata', 'collab');
  const root = path.join(base, 'Reading group');
  const running = [];
  const service = (protection) => {
    const instance = new CollabService({ dataDir, protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 });
    running.push(instance); return instance;
  };
  t.after(async () => { for (const instance of running) await instance.close(); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });

  const alice = await service(protection).start();
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'Welcome.md'), '# Welcome\n');
  const { id } = await alice.createShared({ root, name: 'Reading group', alias: 'Alice' });
  await alice.close();

  // Electron's own words for the OS key store being unready this instant.
  const UNAVAILABLE = 'safeStorage.decryptStringAsync is temporarily unavailable. Please try again.';
  let refused = 0;
  const unready = {
    encrypt: protection.encrypt,
    decrypt: async (value) => { if (refused < 2) { refused += 1; throw new Error(UNAVAILABLE); } return protection.decrypt(value); },
  };
  const second = await service(unready).start();
  assert.equal(refused, 2, 'the read that failed was repeated');
  const status = await second.status(id);
  assert.equal(status.paused, null, 'the vault came up rather than being paused for the session');
  assert.equal(status.open, true, 'and the panel can see that it is running');
  assert.equal(status.isCreator, true);
  assert.equal(status.locked, false);
  assert.deepEqual(status.members.map((m) => m.alias), ['Alice']);

  // One that never becomes ready is paused with the reason, after a bound number of tries.
  await second.close();
  let attempts = 0;
  let unlocked = false;
  const denied = { encrypt: protection.encrypt, decrypt: async value => {
    if (unlocked) return protection.decrypt(value);
    attempts += 1; throw new Error(UNAVAILABLE);
  } };
  const third = await service(denied).start();
  assert.equal(attempts, 3, 'three tries, and then the reason rather than a loop');
  const paused = await third.status(id);
  assert.match(paused.paused, /temporarily unavailable/);
  assert.equal(paused.open, false, 'the panel is told the vault is not running, not that it is empty');
  assert.equal(paused.restartRequired, true, 'the native provider needs a fresh process after refusing the key');
  assert.deepEqual(paused.members, []);

  const before = await fs.readFile(path.join(dataDir, 'secrets.json'));
  unlocked = true;
  const resumed = await Promise.all([third.resume(id), third.resume(id)]);
  assert.ok(resumed.every(s => s.open && s.isCreator && !s.locked && !s.paused));
  assert.equal(resumed[0].restartRequired, false);
  assert.equal(third.open.size, 1, 'concurrent retries open one vault');
  assert.deepEqual(await fs.readFile(path.join(dataDir, 'secrets.json')), before, 'recovery preserves the encrypted creator keys');
  assert.deepEqual(resumed[0].members.map(m => m.alias), ['Alice']);
  assert.match(await third.invite(id), /^[A-Za-z0-9_-]+$/);
});
