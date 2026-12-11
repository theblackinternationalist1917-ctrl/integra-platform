'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { duplexPair } = require('node:stream');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const { newTicket, admitWithTicket, admitByAdmin } = require('../src/main/collab/admission');
const { SharedVault } = require('../src/main/collab/shared');
const { signState } = require('../src/main/collab/signedState');
const { BLOB_MAX } = require('../src/main/collab/paths');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, ms = 10000) {
  const end = Date.now() + ms;
  while (!await check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${check}`);
    await delay(20);
  }
}

async function room(t, seed = { 'Note.md': 'original', 'Other.md': 'other' }) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-vault-permissions-'));
  const admin = keys.newSigningPair(), id = keys.vaultIdFor(admin.publicKey), key = keys.newVaultKey();
  const members = [];
  async function member(name, creator = false) {
    const root = path.join(base, name); await fs.mkdir(root);
    if (creator) for (const [rel, bytes] of Object.entries(seed)) await fs.writeFile(path.join(root, rel), bytes);
    const device = keys.newSigningPair();
    const credential = creator ? admitByAdmin(id, admin.secretKey, device.publicKey)
      : admitWithTicket(id, newTicket(id, admin.secretKey), device);
    const shared = new SharedVault({ id, root, dataDir: path.join(base, `${name}-data`),
      key, epoch: 0, adminPublicKey: admin.publicKey, adminSecretKey: creator ? admin.secretKey : null,
      device, credential, sweepMs: 60000, trash: async abs => fs.rm(abs) });
    shared.problems = []; shared.closes = [];
    shared.on('problem', error => shared.problems.push(error));
    shared.on('peers', reason => { if (reason) shared.closes.push(reason); });
    members.push(shared); await shared.open(); return shared;
  }
  t.after(async () => { for (const shared of members) await shared.close().catch(() => {}); await fs.rm(base, { recursive: true, force: true }); });
  return { base, members, member, creator: await member('creator', true) };
}

function connect(a, b) {
  const [x, y] = duplexPair(), handshakeHash = crypto.randomBytes(64);
  const pa = a.attach(x, { remoteKey: b.device.publicKey, handshakeHash });
  const pb = b.attach(y, { remoteKey: a.device.publicKey, handshakeHash });
  return { pa, pb, close: () => { pa.close(); pb.close(); } };
}

async function joined(a, b) {
  const link = connect(a, b);
  await until(() => link.pa.policy.ready && link.pb.policy.ready && a.permissions.hash === b.permissions.hash);
  await until(() => b.docs.live().some(([, entry]) => entry.path === 'Note.md'));
  return link;
}

const idOf = (shared, name = 'Note.md') => shared.docs.live().find(([, entry]) => entry.path === name)?.[0];
const body = async (shared, id = idOf(shared)) => (await shared.docs.text(id)).getText('body').toString();
function delta(doc, mutate) {
  const replica = new Y.Doc();
  try {
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(doc));
    const vector = Y.encodeStateVector(replica); mutate(replica);
    return Y.encodeStateAsUpdate(replica, vector);
  } finally { replica.destroy(); }
}
async function edit(shared, id, text) {
  const doc = await shared.docs.text(id);
  return shared.applyLocal(id, delta(doc, replica => {
    const ytext = replica.getText('body'); ytext.delete(0, ytext.length); ytext.insert(0, text);
  }), 'renderer');
}

test('authenticated read-only rejects member edits; designated administrator content edits cross a member relay', async t => {
  const { creator: a, member } = await room(t), b = await member('member'), c = await member('administrator');
  await joined(a, b); await joined(b, c);
  const id = idOf(a);
  await a.changePermissions({ readOnly: [id], admins: [c.device.publicKey.toString('hex')] });
  await until(() => [a, b, c].every(shared => shared.permissions.ready && shared.permissions.hash === a.permissions.hash));
  assert.equal(b.permission('Note.md').allowed, false);
  assert.equal(c.permission('Note.md').allowed, true);
  await assert.rejects(edit(b, id, 'member destruction'), /cannot change/);
  assert.equal(await body(a, id), 'original');
  await edit(c, id, 'approved administrator edit');
  await until(async () => await body(a, id) === 'approved administrator edit');
  assert.equal(await body(b, id), 'approved administrator edit');
  await assert.rejects(c.changePermissions({ admins: [] }), /creator/);
});

test('read-only metadata and path collision changes are rejected even for an administrator', async t => {
  const { creator: a } = await room(t), id = idOf(a);
  await a.changePermissions({ readOnly: [id] });
  for (const patch of [{ path: 'Moved.md' }, { deleted: true }, { kind: 'blob', hash: 'a'.repeat(64) }]) {
    const update = delta(a.docs.index, replica => {
      const files = replica.getMap('files'); files.set(id, { ...files.get(id), ...patch });
    });
    await assert.rejects(a.applyLocal('index', update, 'renderer'), /Protected shared files/);
    assert.equal(a.docs.entry(id).path, 'Note.md'); assert.equal(a.docs.entry(id).deleted, false);
  }
  const colliding = delta(a.docs.index, replica => replica.getMap('files').set('0'.repeat(32), { path: 'Note.md', kind: 'text' }));
  await assert.rejects(a.applyLocal('index', colliding, 'renderer'), /Protected shared files/);
  assert.equal(a.permission('Note.md', { metadata: true }).allowed, false);
  assert.equal(a.permission('', { tree: true, metadata: true }).allowed, false);
});

test('emergency lockdown rejects content and file operations for every writer, and a verified unlock restores writing', async t => {
  const { creator: a, member } = await room(t), b = await member('administrator'); await joined(a, b);
  const id = idOf(a);
  await a.changePermissions({ admins: [b.device.publicKey.toString('hex')] });
  await until(() => b.permissions.ready && b.permissions.hash === a.permissions.hash);
  await b.changePermissions({ locked: true });
  await until(() => a.permissions.ready && a.permissions.hash === b.permissions.hash && a.permissions.locked, 60000);
  for (const shared of [a, b]) {
    await assert.rejects(edit(shared, id, 'destroyed'), /cannot change/);
    assert.equal(shared.permission('Note.md').allowed, false);
    const add = delta(shared.docs.index, replica => replica.getMap('files').set('f'.repeat(32), { path: 'New.md', kind: 'text' }));
    await assert.rejects(shared.applyLocal('index', add, 'renderer'), /locked/);
  }
  await b.changePermissions({ locked: false });
  await until(() => a.permissions.ready && a.permissions.hash === b.permissions.hash && !a.permissions.locked, 60000);
  await edit(a, id, 'after unlock');
  await until(async () => await body(b, id) === 'after unlock');
});

test('stale signed frames and incomplete CRDT updates cannot cross a permission checkpoint', async t => {
  const { creator: a, member } = await room(t), b = await member('member'); await joined(a, b);
  const id = idOf(a), oldPolicy = a.permissions.hash, oldDoc = await b.docs.text(id);
  const stale = delta(oldDoc, replica => replica.getText('body').insert(0, 'offline destruction: '));
  const header = signState({ vaultId: a.id, policyHash: oldPolicy, docId: id,
    device: b.device, credential: b.credential }, stale);
  // Only the second clock of a new client: retained by Yjs as an incomplete pending structure.
  const attacker = new Y.Doc(); attacker.getText('body').insert(0, 'dependency');
  const vector = Y.encodeStateVector(attacker); attacker.getText('body').insert(0, 'hidden');
  const pending = Y.encodeStateAsUpdate(attacker, vector); attacker.destroy();
  await b.applyLocal(id, pending, 'renderer');
  assert.ok((await b.docs.text(id)).store.pendingStructs);
  await a.changePermissions({ locked: true });
  await until(() => b.permissions.ready && b.permissions.hash === a.permissions.hash);
  await assert.rejects(a.applyState(header, stale, null), /current vault policy/);
  assert.equal((await b.docs.text(id)).store.pendingStructs, null);
  assert.equal((await b.docs.text(id)).store.pendingDs, null);
  assert.equal(await body(a, id), 'original'); assert.equal(await body(b, id), 'original');
});

test('concurrent administrator policy branches freeze all peers until an explicit resolution acknowledges both', async t => {
  const { creator: a, member } = await room(t), b = await member('administrator');
  let link = await joined(a, b);
  await a.changePermissions({ admins: [b.device.publicKey.toString('hex')] });
  await until(() => b.permissions.ready && b.permissions.hash === a.permissions.hash);
  link.close(); await until(() => !a.online().length && !b.online().length);
  await Promise.all([a.changePermissions({ readOnly: [idOf(a)] }), b.changePermissions({ locked: true })]);
  link = connect(a, b);
  await until(() => a.permissions.conflicted && b.permissions.conflicted && a.permissions.hash === b.permissions.hash && !a.permissions.ready && !b.permissions.ready);
  assert.equal(a.permissions.locked, true); assert.equal(b.permissions.locked, true);
  assert.equal(a.permission('Other.md').allowed, false);
  await a.changePermissions({ locked: false });
  await until(() => b.permissions.ready && a.permissions.hash === b.permissions.hash && !a.permissions.conflicted && !b.permissions.conflicted);
  assert.equal(a.permissions.locked, false);
  assert.equal(b.permission('Note.md').allowed, true, 'designated administrator retains content access');
  link.close();
});

test('revoked administrator designation and removed administrator credentials cannot authorize a policy', async t => {
  const { creator: a, member } = await room(t), b = await member('administrator'); await joined(a, b);
  await a.changePermissions({ admins: [b.device.publicKey.toString('hex')] });
  await until(() => b.permissions.ready && b.permissions.hash === a.permissions.hash);
  const oldPacket = b.permissions.make({ cut: b.permissions.cut, locked: true, readOnly: [] });
  await a.changePermissions({ admins: [] });
  await until(() => b.permissions.ready && b.permissions.hash === a.permissions.hash);
  const hash = a.permissions.hash;
  assert.equal(await a.permissions.accept(oldPacket), false);
  assert.equal(a.permissions.hash, hash); assert.equal(a.permissions.locked, false);
  await assert.rejects(b.changePermissions({ locked: true }), /administrators/);
  await a.changePermissions({ admins: [b.device.publicKey.toString('hex')] });
  await until(() => b.permissions.ready && b.permissions.hash === a.permissions.hash);
  const removedPacket = b.permissions.make({ cut: b.permissions.cut, locked: true, readOnly: [] });
  a.roster.revoke({ removed: [b.device.publicKey.toString('hex')], tickets: [b.credential.t] });
  await assert.rejects(a.permissions.accept(removedPacket), /not signed by an administrator/);
});

test('policy generations preserve approved blob IDs instead of importing duplicate files', async t => {
  const { creator: a } = await room(t, { 'Note.md': 'original', 'Paper.pdf': '%PDF-approved' });
  const before = a.docs.live().filter(([, entry]) => entry.kind === 'blob').map(([id]) => id);
  assert.equal(before.length, 1);
  await a.changePermissions({ readOnly: before });
  assert.deepEqual(a.docs.live().filter(([, entry]) => entry.kind === 'blob').map(([id]) => id), before);
  assert.equal(await fs.readFile(path.join(a.root, 'Paper.pdf'), 'utf8'), '%PDF-approved');
});

test('an administrator replacement of a read-only blob retains original authority through offline relay catch-up', async t => {
  const { creator: a, member } = await room(t, { 'Note.md': 'original', 'Paper.pdf': '%PDF-approved' });
  const b = await member('relay'), c = await member('late-member'); await joined(a, b);
  const id = idOf(a, 'Paper.pdf'); await a.changePermissions({ readOnly: [id] });
  await until(() => b.permissions.ready && b.permissions.hash === a.permissions.hash);
  await fs.writeFile(path.join(a.root, 'Paper.pdf'), '%PDF-administrator-edited');
  await a.bridge.ensure('Paper.pdf');
  await until(async () => (await fs.readFile(path.join(b.root, 'Paper.pdf'), 'utf8').catch(() => '')) === '%PDF-administrator-edited');
  await joined(b, c);
  await until(async () => (await fs.readFile(path.join(c.root, 'Paper.pdf'), 'utf8').catch(() => '')) === '%PDF-administrator-edited')
    .catch(error => { throw new Error(`${error.message}; ${JSON.stringify({ wanted: [...c.peers].map(peer => [...peer.wanted]),
      relayHash: b.docs.entry(id)?.hash, memberHash: c.docs.entry(id)?.hash, closes: c.closes, problems: c.problems.map(e => e.message) })}`); });
  assert.equal(c.docs.entry(id).hash, a.docs.entry(id).hash);
  assert.equal(c.problems.length, 0);
});

test('files changed offline under an old policy are never removed: a differing blob is set aside beside the shared one, an unlisted note stays', async t => {
  const { creator: a, member, base } = await room(t, { 'Note.md': 'original', 'Paper.pdf': '%PDF-approved' });
  const b = await member('offline-member'), link = await joined(a, b);
  await until(async () => (await fs.readFile(path.join(b.root, 'Paper.pdf'), 'utf8').catch(() => '')) === '%PDF-approved');
  link.close(); await until(() => !a.online().length && !b.online().length);
  await a.changePermissions({ locked: true });
  await fs.writeFile(path.join(b.root, 'Paper.pdf'), '%PDF-offline-change');
  await fs.writeFile(path.join(b.root, 'Unlisted.md'), 'stale creation');
  await joined(a, b);
  await until(() => b.permissions.ready && b.permissions.hash === a.permissions.hash);
  await a.changePermissions({ locked: false });
  await until(() => b.permissions.ready && b.permissions.hash === a.permissions.hash);
  // The note made offline is still there (and, writing being allowed again, shared like any new note).
  assert.equal(await fs.readFile(path.join(b.root, 'Unlisted.md'), 'utf8'), 'stale creation');
  // The offline PDF is kept, as it was, beside the approved one the vault brings back.
  await until(async () => (await fs.readFile(path.join(b.root, 'Paper.pdf'), 'utf8').catch(() => '')) === '%PDF-approved');
  assert.equal(await fs.readFile(path.join(b.root, 'Paper (conflicted copy).pdf'), 'utf8'), '%PDF-offline-change');
  void base;
});

test('a file too large to share stays on this computer when permissions change, and never stops the vault', async t => {
  const { creator: a } = await room(t);
  const big = path.join(a.root, 'Large.pdf');
  await fs.writeFile(big, '%PDF'); await fs.truncate(big, BLOB_MAX + 1);
  await a.changePermissions({ locked: true });
  await a.changePermissions({ locked: false });
  assert.equal((await fs.stat(big)).size, BLOB_MAX + 1);
  assert.equal(a.docs.live().some(([, entry]) => entry.path === 'Large.pdf'), false);
  assert.deepEqual(a.problems.map(e => e.message), []);
});

test('verified file creation and its edit survive restarting the permission generation', async t => {
  const { creator: a, members } = await room(t), id = 'e'.repeat(32);
  const create = delta(a.docs.index, replica => replica.getMap('files').set(id, { path: 'Created.md', kind: 'text' }));
  await a.applyLocal('index', create, 'renderer'); await edit(a, id, 'accepted creation');
  members.splice(members.indexOf(a), 1); await a.close();
  const restored = new SharedVault({ id: a.id, root: a.root, dataDir: a.dataDir, key: a.key, epoch: a.epoch,
    adminPublicKey: a.adminPublicKey, adminSecretKey: a.adminSecretKey, device: a.device,
    credential: a.credential, trash: a.trash, sweepMs: 60000 });
  restored.on('problem', error => { throw error; }); members.push(restored); await restored.open();
  assert.equal(restored.permissions.ready, true);
  assert.equal(await body(restored, id), 'accepted creation');
  assert.equal(await fs.readFile(path.join(restored.root, 'Created.md'), 'utf8'), 'accepted creation');
});

test('lockdown rejects unsigned roster junk and every policy checkpoint strips malformed legacy roster data', async t => {
  const { creator: a, member } = await room(t), b = await member('member'); await joined(a, b);
  const junk = delta(a.docs.index, replica => replica.getMap('members').set('f'.repeat(64), { alias: 'Forged', junk: 'x' }));
  await a.applyLocal('index', junk, 'legacy');
  assert.equal(a.docs.members.has('f'.repeat(64)), true, 'unlocked legacy behavior remains bounded by document limits');
  await a.changePermissions({ locked: true });
  await until(() => b.permissions.ready && b.permissions.hash === a.permissions.hash);
  assert.equal(a.docs.members.has('f'.repeat(64)), false); assert.equal(b.docs.members.has('f'.repeat(64)), false);
  const unsigned = delta(b.docs.index, replica => replica.getMap('members').set('f'.repeat(64), { alias: 'Forged', junk: 'x' }));
  await assert.rejects(b.applyLocal('index', unsigned, 'renderer'), /roster/);
  const unrelated = delta(b.docs.index, replica => replica.getMap('injected').set('secret', 'junk'));
  await assert.rejects(b.applyLocal('index', unrelated, 'renderer'), /metadata root/);
});

test('same-policy restart preserves writable outside edits and new files, then syncs them to a member', async t => {
  const { creator: a, member, members } = await room(t), b = await member('member'), link = await joined(a, b);
  const hash = a.permissions.hash, id = idOf(a); link.close();
  members.splice(members.indexOf(a), 1); await a.close();
  await fs.writeFile(path.join(a.root, 'Note.md'), 'outside edit while closed');
  await fs.writeFile(path.join(a.root, 'Outside.md'), 'new outside file');
  const restored = new SharedVault({ id: a.id, root: a.root, dataDir: a.dataDir, key: a.key, epoch: a.epoch,
    adminPublicKey: a.adminPublicKey, adminSecretKey: a.adminSecretKey, device: a.device,
    credential: a.credential, trash: a.trash, sweepMs: 60000 });
  restored.on('problem', error => { throw error; }); members.push(restored); await restored.open();
  assert.equal(restored.permissions.hash, hash); assert.equal(await body(restored, id), 'outside edit while closed');
  assert.ok(idOf(restored, 'Outside.md')); await joined(restored, b);
  // The index and a new note's text sync independently. Seeing its name does not mean
  // its body has arrived yet, especially while the full suite is running.
  await until(async () => {
    const outside = idOf(b, 'Outside.md');
    return Boolean(outside) && await body(b, id) === 'outside edit while closed'
      && await body(b, outside) === 'new outside file';
  });
  assert.equal(await body(b, idOf(b, 'Outside.md')), 'new outside file');
});

test('same-policy restart of a read-only member still recovers and rejects its outside edit', async t => {
  const { creator: a, member, members, base } = await room(t), b = await member('readonly-member');
  const link = await joined(a, b), id = idOf(a); await a.changePermissions({ readOnly: [id] });
  await until(() => b.permissions.ready && b.permissions.hash === a.permissions.hash);
  const hash = b.permissions.hash; link.close(); members.splice(members.indexOf(b), 1); await b.close();
  await fs.writeFile(path.join(b.root, 'Note.md'), 'read-only outside edit while closed');
  const restored = new SharedVault({ id: b.id, root: b.root, dataDir: b.dataDir, key: b.key, epoch: b.epoch,
    adminPublicKey: b.adminPublicKey, device: b.device, credential: b.credential, trash: b.trash, sweepMs: 60000 });
  restored.on('problem', error => { throw error; }); members.push(restored); await restored.open();
  assert.equal(restored.permissions.hash, hash); assert.equal(await body(restored, id), 'original');
  assert.equal(await fs.readFile(path.join(b.root, 'Note.md'), 'utf8'), 'original');
  const recovery = path.join(base, 'readonly-member-data', b.id, 'rejected-edits');
  const recovered = await Promise.all((await fs.readdir(recovery)).filter(name => name.endsWith('.content')).map(name => fs.readFile(path.join(recovery, name), 'utf8')));
  assert.ok(recovered.includes('read-only outside edit while closed'));
});
