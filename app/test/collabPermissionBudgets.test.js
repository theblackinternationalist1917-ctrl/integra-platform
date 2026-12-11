'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const EventEmitter = require('node:events');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const { admitByAdmin, admitWithTicket, newTicket } = require('../src/main/collab/admission');
const { Permissions, makeRoles, packetHash, MAX_PACKET, MAX_FILES } = require('../src/main/collab/permissions');
const { PermissionRuntime } = require('../src/main/collab/permissionRuntime');
const { VaultDocs } = require('../src/main/collab/docs');
const { SharedVault } = require('../src/main/collab/shared');
const { Vault } = require('../src/main/vault');
const { Bridge } = require('../src/main/collab/bridge');
const { DocStore } = require('../src/main/collab/store');
const { validateIndex, permission, metadataSize, indexLimit, MAX_INDEX_BYTES } = require('../src/main/collab/indexPermissions');

const hex = (n, width = 32) => n.toString(16).padStart(width, '0');
const ref = { hash: 'a'.repeat(64), size: 32 * 1024 * 1024 };
const cut = count => ({ index: ref, docs: Object.fromEntries(Array.from({ length: count }, (_, i) => [hex(i), ref])) });
const tinyCut = { index: { hash: 'b'.repeat(64), size: 1 }, docs: {} };
async function authority(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-control-budget-'));
  const closers = [];
  t.after(async () => { for (const close of closers) await close(); await fs.rm(dir, { recursive: true, force: true }); });
  const admin = keys.newSigningPair(), id = keys.vaultIdFor(admin.publicKey), actors = [];
  for (let i = 0; i < 3; i++) {
    const device = keys.newSigningPair(), credential = i === 0 ? admitByAdmin(id, admin.secretKey, device.publicKey)
      : admitWithTicket(id, newTicket(id, admin.secretKey), device);
    const permissions = new Permissions({ file: path.join(dir, `policy-${i}.json`), vaultId: id,
      adminPublicKey: admin.publicKey, adminSecretKey: i === 0 ? admin.secretKey : null, device, credential });
    actors.push({ device, credential, permissions });
  }
  const admins = [...actors.slice(1).map(actor => actor.device.publicKey.toString('hex')), ...Array.from({ length: 62 }, (_, i) => hex(i + 1, 64))];
  const roles = makeRoles(id, 0, actors[0].device.publicKey.toString('hex'), admins, admin.secretKey);
  return { dir, admin, id, actors, roles, closers };
}
async function maximalHead(actor, roles) {
  const p = actor.permissions; p.roles = roles;
  const old = p.make({ cut: tinyCut, readOnly: [], locked: false }).heads[0];
  p.heads = new Map([['f'.repeat(64), { ...old, clock: 0, seen: Array.from({ length: 9999 }, (_, i) => hex(i + 1, 64)) }]]);
  const packet = p.make({ cut: cut(MAX_FILES), readOnly: Array.from({ length: MAX_FILES }, (_, i) => hex(i)), locked: false });
  await p.accept(packet);
  return packet;
}
function runtimeFor(f, actor) {
  const shared = Object.assign(new EventEmitter(), { id: f.id, dataDir: f.dir, adminPublicKey: f.admin.publicKey,
    device: actor.device, credential: actor.credential, peers: [], admit: undefined });
  const runtime = new PermissionRuntime(shared);
  shared.permissions = runtime.permissions = actor.permissions;
  let kicked = 0; runtime.kick = () => { kicked++; };
  return { shared, runtime, kicked: () => kicked };
}

test('maximum paths, file manifest, read-only IDs, role list and ancestry retain a bounded signed emergency policy', async t => {
  const f = await authority(t), packet = await maximalHead(f.actors[0], f.roles);
  assert.ok(Buffer.byteLength(JSON.stringify(packet)) < MAX_PACKET);
  assert.equal(packet.heads[0].seen.length, 10000);
  assert.equal(packet.heads[0].readOnly.length, MAX_FILES);
  assert.equal(packet.roles.admins.length, 64);
  const docs = new VaultDocs({ store: null, vaultId: f.id });
  t.after(() => docs.index.destroy());
  const prefix = `${'x'.repeat(120)}/${'y'.repeat(120)}/${'z'.repeat(120)}/${'w'.repeat(120)}/`;
  docs.index.transact(() => {
    for (let i = 0; i < MAX_FILES; i++) docs.files.set(hex(i), { path: `${prefix}${String(i).padStart(5, '0')}.md`, kind: 'text' });
  });
  assert.ok(Y.encodeStateAsUpdate(docs.index).length < 32 * 1024 * 1024);
  const shared = { docs, permissions: { locked: false, readOnly: new Set(), isAdmin: () => true } };
  validateIndex(shared, Y.encodeStateAsUpdate(docs.index));
  const locked = f.actors[0].permissions.make({ cut: cut(MAX_FILES), readOnly: [], locked: true, admins: f.roles.admins });
  await f.actors[1].permissions.accept(locked);
  assert.equal(f.actors[1].permissions.locked, true);
  assert.throws(() => f.actors[0].permissions.make({ cut: cut(MAX_FILES + 1), readOnly: [], locked: true, admins: f.roles.admins }), /checkpoint/);
});

test('index admission limits valid file identities including tombstones before touching live state', () => {
  for (const deleted of [false, true]) {
    const docs = new VaultDocs({ store: null, vaultId: '' });
    const staged = new Y.Doc();
    try {
      docs.index.transact(() => {
        for (let i = 0; i < MAX_FILES; i++) docs.files.set(hex(i), { path: `n${i}.md`, kind: 'text', deleted });
      });
      Y.applyUpdate(staged, Y.encodeStateAsUpdate(docs.index));
      const before = Y.encodeStateVector(staged);
      staged.getMap('files').set(hex(MAX_FILES), { path: 'overflow.md', kind: 'text' });
      const shared = { docs, permissions: { locked: false, readOnly: new Set(), isAdmin: () => true } };
      assert.throws(() => validateIndex(shared, Y.encodeStateAsUpdate(staged, before)), /10,000 files/);
      assert.equal(docs.files.size, MAX_FILES);
      assert.equal(docs.files.has(hex(MAX_FILES)), false);
      const policy = { ...shared.permissions, ready: true, busy: false, hash: 'a'.repeat(64), isCreator: true };
      assert.equal(permission({ docs, permissions: policy }, 'overflow.md', { create: true }).allowed, false);
      assert.equal(permission({ docs, permissions: policy }, 'renamed.md', { create: true, move: true }).allowed, true);
      assert.equal(permission({ docs, permissions: policy }, 'folder', { create: true }).allowed, true);
      assert.equal(permission({ docs, permissions: policy }, 'n0.md').allowed, true);
    } finally { staged.destroy(); docs.index.destroy(); }
  }
});

test('admitted metadata reserves checkpoint space and the maximum permitted roster encoding fits the default reserve', () => {
  const docs = new VaultDocs({ store: null, vaultId: '' }), oversized = new Y.Doc(), roster = new Y.Doc();
  try {
    const shared = { docs, permissions: { locked: false, readOnly: new Set(), isAdmin: () => true } };
    assert.equal(indexLimit(shared), MAX_INDEX_BYTES);
    assert.equal(indexLimit({ docs: { store: { docLimit: 64 * 1024 } } }), 32 * 1024);
    const prefix = `${'x'.repeat(120)}/${'y'.repeat(120)}/${'z'.repeat(120)}/${'w'.repeat(120)}/`;
    oversized.transact(() => {
      for (let i = 0; i < 34000; i++) oversized.getMap('folders').set(`${prefix}${String(i).padStart(5, '0')}`, true);
    });
    assert.throws(() => validateIndex(shared, Y.encodeStateAsUpdate(oversized)), /metadata capacity/);
    assert.equal(docs.folders.size, 0);
    // These field lengths dominate every cryptographically verified credential and alias.
    const credential = { t: 'a'.repeat(64), ts: 'b'.repeat(128), b: 'c'.repeat(128), d: 'd'.repeat(128) };
    const member = { alias: '\u9fff'.repeat(40), color: 255, lastSeen: Number.MAX_SAFE_INTEGER, sig: 'e'.repeat(128) };
    roster.transact(() => {
      for (let i = 0; i < 10000; i++) {
        roster.getMap('devices').set(hex(i, 64), credential); roster.getMap('members').set(hex(i, 64), member);
      }
    });
    assert.ok(Y.encodeStateAsUpdate(roster).length < MAX_INDEX_BYTES);
    docs.index.transact(() => {
      for (let i = 0; i < 24000; i++) docs.folders.set(`${prefix}${String(i).padStart(5, '0')}`, true);
    });
    Y.applyUpdate(docs.index, Y.encodeStateAsUpdate(roster));
    assert.ok(Y.encodeStateAsUpdate(docs.index).length > MAX_INDEX_BYTES);
    assert.ok(metadataSize(docs) < MAX_INDEX_BYTES);
    validateIndex(shared, Y.encodeStateAsUpdate(docs.index));
    const p = { ...shared.permissions, ready: true, busy: false, hash: 'a'.repeat(64), isCreator: true };
    assert.equal(permission({ docs, permissions: p }, 'New.md', { create: true }).allowed, true);
    assert.equal(permission({ docs, permissions: p }, 'folder', { tree: true, metadata: true }).allowed, true);
  } finally { docs.index.destroy(); oversized.destroy(); roster.destroy(); }
});

test('long-name collision cannot produce an invalid canonical checkpoint path', () => {
  const docs = new VaultDocs({ store: null, vaultId: '' }), staged = new Y.Doc();
  try {
    const name = `${'x'.repeat(250)}.md`; /* 253 characters: numbered, `x… (2).md` passes the 255 a name may have */ docs.files.set(hex(0), { path: name, kind: 'text' });
    Y.applyUpdate(staged, Y.encodeStateAsUpdate(docs.index)); const before = Y.encodeStateVector(staged);
    staged.getMap('files').set(hex(1), { path: name, kind: 'text' });
    validateIndex({ docs, permissions: { locked: false, readOnly: new Set(), isAdmin: () => true } }, Y.encodeStateAsUpdate(staged, before));
    const resolved = new VaultDocs({ store: null, vaultId: '' });
    try {
      Y.applyUpdate(resolved.index, Y.encodeStateAsUpdate(staged));
      const names = [...resolved.layout().values()];
      assert.equal(new Set(names).size, 2); assert.ok(names.every(n => n.length <= 255 && n.endsWith('.md')));
    } finally { resolved.index.destroy(); }
    assert.equal(docs.live().length, 1);
  } finally { docs.index.destroy(); staged.destroy(); }
});

test('watcher import rechecks capacity after its file read and leaves the 10,001st file outside the index', async t => {
  const f = await authority(t), root = path.join(f.dir, 'import'); await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'New.md'), 'local new file');
  const vault = new Vault({ hideOwnWrites: false }); await vault.open(root);
  const store = await new DocStore(path.join(f.dir, 'store')).open();
  const docs = await new VaultDocs({ store, vaultId: f.id }).open();
  docs.index.transact(() => {
    for (let i = 0; i < MAX_FILES - 1; i++) docs.files.set(hex(i), { path: `deleted${i}.md`, kind: 'text', deleted: true });
  });
  const p = { ready: true, busy: false, hash: 'a'.repeat(64), locked: false, readOnly: new Set(), isAdmin: () => true, isCreator: true };
  let creates = 0;
  const bridge = new Bridge({ docs, store, vault, sweepMs: 60000, trash: abs => fs.rm(abs), permissions: {
    ready: true, hash: p.hash, locked: false, canWrite: () => true,
    assertIndexMutation: (paths, opts) => {
      if (opts.create && ++creates === 2) docs.files.set(hex(MAX_FILES - 1), { path: 'arrived.md', kind: 'text', deleted: true });
      for (const rel of paths) { const result = permission({ docs, permissions: p }, rel, opts); if (!result.allowed) throw new Error(result.reason); }
    },
  } });
  f.closers.push(async () => { await bridge.stop({ flush: false }); await docs.close(); await vault.close(); });
  await bridge.start();
  assert.equal(creates, 2); assert.equal(docs.files.size, MAX_FILES); assert.equal(docs.live().length, 0);
  assert.equal(await fs.readFile(path.join(root, 'New.md'), 'utf8'), 'local new file');
});

test('oversized concurrent policies persist, restart and arrive as one verified sender aggregate alongside a local concurrent head', async t => {
  const f = await authority(t);
  const [a, b, c] = f.actors;
  const pa = await maximalHead(a, f.roles), pb = await maximalHead(b, f.roles);
  await maximalHead(c, f.roles);
  await a.permissions.accept(pb);
  assert.ok(Buffer.byteLength(JSON.stringify(a.permissions.packet())) > MAX_PACKET);
  const parts = a.permissions.packets().map(packet => Buffer.from(JSON.stringify(packet)));
  assert.equal(parts.length, 2); assert.ok(parts.every(part => part.length <= MAX_PACKET));
  const resumed = new Permissions({ file: a.permissions.file, vaultId: f.id, adminPublicKey: f.admin.publicKey,
    device: a.device, credential: a.credential, adminSecretKey: f.admin.secretKey });
  await resumed.open(); assert.equal(resumed.hash, a.permissions.hash); assert.equal(resumed.heads.size, 2);
  const r = runtimeFor(f, c), advertised = packetHash({ roles: f.roles, heads: [pa.heads[0], pb.heads[0]] });
  assert.equal(advertised, a.permissions.hash);
  await r.runtime.onPolicy({ hash: advertised }, parts);
  assert.equal(c.permissions.heads.size, 3); assert.equal(c.permissions.conflicted, true);
  assert.notEqual(c.permissions.hash, advertised); assert.equal(c.permissions.locked, true);
  assert.equal(r.kicked(), 1);
});

test('wrong aggregate digest, inconsistent roles and hidden packet fields cannot alter accepted authority', async t => {
  const f = await authority(t), [a, b, c] = f.actors;
  await maximalHead(a, f.roles); const pb = await maximalHead(b, f.roles); await a.permissions.accept(pb);
  const r = runtimeFor(f, c), parts = a.permissions.packets().map(packet => Buffer.from(JSON.stringify(packet)));
  await assert.rejects(r.runtime.onPolicy({ hash: 'c'.repeat(64) }, parts), /Invalid shared-vault permissions/);
  assert.equal(c.permissions.hash, null);
  const wrong = JSON.parse(parts[1]); wrong.roles.epoch++;
  await assert.rejects(r.runtime.onPolicy({ hash: a.permissions.hash }, [parts[0], Buffer.from(JSON.stringify(wrong))]), /Invalid/);
  const hidden = JSON.parse(parts[1]); hidden.extra = true;
  await assert.rejects(r.runtime.onPolicy({ hash: a.permissions.hash }, [parts[0], Buffer.from(JSON.stringify(hidden))]), /Invalid/);
  assert.equal(c.permissions.hash, null); assert.equal(r.kicked(), 0);
});

test('invalid role or protection changes fail preflight while the ready bridge remains active', async t => {
  const f = await authority(t), a = f.actors[0];
  const initial = a.permissions.make({ cut: tinyCut, readOnly: [], locked: false }); await a.permissions.accept(initial);
  const r = runtimeFor(f, a), docs = new VaultDocs({ store: null, vaultId: f.id });
  t.after(() => docs.index.destroy()); r.shared.docs = docs;
  let stopped = 0; r.shared.bridge = { stop: async () => { stopped++; } };
  a.permissions.ready = true;
  const before = a.permissions.hash;
  await assert.rejects(r.runtime.change({ readOnly: Array.from({ length: MAX_FILES + 1 }, (_, i) => hex(i)) }), /permissions/);
  await assert.rejects(r.runtime.change({ admins: Array.from({ length: 65 }, (_, i) => hex(i + 1, 64)) }), /designation/);
  assert.equal(stopped, 0); assert.equal(a.permissions.ready, true); assert.equal(a.permissions.busy, false);
  assert.equal(a.permissions.hash, before); assert.equal(r.kicked(), 0);
});

test('checkpoint storage failure before authority changes restores the accepted generation and its writable bridge', async t => {
  const f = await authority(t), a = f.actors[0], root = path.join(f.dir, 'vault');
  await fs.mkdir(root); await fs.writeFile(path.join(root, 'Note.md'), 'original');
  const shared = new SharedVault({ id: f.id, root, dataDir: path.join(f.dir, 'data'), key: keys.newVaultKey(), epoch: 0,
    adminPublicKey: f.admin.publicKey, adminSecretKey: f.admin.secretKey, device: a.device, credential: a.credential,
    sweepMs: 60000, trash: async abs => fs.rm(abs) });
  shared.on('problem', () => {}); await shared.open(); f.closers.push(() => shared.close());
  const hash = shared.permissions.hash, put = shared.runtime.checkpoints.put.bind(shared.runtime.checkpoints);
  shared.runtime.checkpoints.put = async () => { throw new Error('Injected checkpoint storage failure'); };
  await assert.rejects(shared.changePermissions({ locked: true }), /Injected checkpoint/);
  shared.runtime.checkpoints.put = put;
  assert.equal(shared.permissions.hash, hash); assert.equal(shared.permissions.ready, true);
  assert.equal(shared.permissions.busy, false); assert.equal(shared.bridge.stopped, false);
  const id = shared.docs.live()[0][0], doc = await shared.docs.text(id), replica = new Y.Doc();
  try {
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(doc)); const before = Y.encodeStateVector(replica);
    replica.getText('body').insert(0, 'after failure ');
    await shared.applyLocal(id, Y.encodeStateAsUpdate(replica, before), 'renderer');
    assert.equal(doc.getText('body').toString(), 'after failure original');
  } finally { replica.destroy(); }
  await shared.changePermissions({ locked: true }); assert.equal(shared.permissions.locked, true);
});

test('an over-cap legacy creator stops its import bridge and fails closed before publishing an initial policy', async t => {
  const f = await authority(t), a = f.actors[0], r = runtimeFor(f, a), docs = new VaultDocs({ store: null, vaultId: f.id });
  t.after(() => docs.index.destroy());
  docs.index.transact(() => {
    for (let i = 0; i <= MAX_FILES; i++) docs.files.set(hex(i), { path: `n${i}.md`, kind: 'text' });
  });
  r.shared.adminSecretKey = f.admin.secretKey; r.shared.docs = docs;
  r.runtime = new PermissionRuntime(r.shared);
  let stopped = false; r.shared.makeBridge = () => { r.shared.bridge = { start: async () => {}, stop: async () => { stopped = true; } }; };
  await assert.rejects(r.runtime.open(), /10,000 files/);
  assert.equal(stopped, true); assert.equal(r.shared.permissions.ready, false); assert.equal(r.shared.permissions.hash, null);
});
