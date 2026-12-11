'use strict';
/*
 * The window's side of shared vaults (collabIpc.js), with Electron and the service stood in:
 * an invite link holds the vault key, so it goes to the clipboard from the main process and
 * never back to the window; sharing an open vault resets an assistant session in full access.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load({ invite = 'integra://join/SECRET-KEY-MATERIAL', root = '/shared', roots = [root], registryError = false, startupError = false, live = null, status = {}, startLocked } = {}) {
  const handlers = new Map(), clipboard = [], resets = [], messages = [], changes = [], restarts = [];
  const shared = Object.assign(new (require('node:events'))(), { root, id: 'id', dataDir: path.join(require('node:os').tmpdir(), 'integra-absent-ipc-fixture'), permissions: { ready: true, hash: 'policy' }, members: () => [] }, live || {});
  shared.assertPaths ||= () => {};
  shared.applyLocal ||= async (id, update, origin) => require('yjs').applyUpdate(shared.docs.loaded(id), update, origin);
  class CollabService extends require('node:events') {
    constructor() { super(); this.open = new Map(); this.registry = { read: async () => { if (registryError) throw new Error('Unreadable registry'); return { alias: 'Alice', vaults: Object.fromEntries(roots.map((r, i) => [i, { root: r }])) }; } }; }
    async start() { this.startedLocked = this.contentLocked; if (startupError) throw new Error('Unavailable collaboration'); Promise.resolve().then(() => this.emit('changed', 'id')); return this; }
    async forRoot(root) { return roots.includes(root) ? 'id' : null; }
    live(id) { return id === 'id' ? shared : null; }
    async status() { return { name: 'Team', isCreator: true, isAdmin: true, permissionsReady: shared.permissions.ready, ...status }; }
    async resume(id) { changes.push(['resume', id]); }
    permission(root, rel, opts) { changes.push(['permission', root, rel, opts]); return { shared: true, allowed: shared.permissions.ready && !shared.permissions.locked, policyHash: shared.permissions.hash, isAdmin: true, isCreator: true }; }
    async setAdmin(...args) { changes.push(['admin', ...args]); }
    async setReadOnly(...args) { changes.push(['readonly', ...args]); }
    async setLocked(...args) { changes.push(['locked', ...args]); }
    async invite() { return invite; }
    async createShared() { return { id: 'id', invite }; }
  }
  const electron = {
    app: { getPath: () => '/fixture', on() {}, dock: null, relaunch: options => restarts.push(options), quit: () => restarts.push('quit') },
    clipboard: { writeText: (text) => clipboard.push(text) },
    dialog: { showMessageBox: async () => ({ response: 1 }) },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    Menu: { buildFromTemplate: () => ({}) },
    shell: {},
  };
  const vault = { isOpen: true, root, generation: 1, resolve: rel => path.join(root, rel), tree: async () => [] };
  const module = { exports: {} };
  const filename = path.join(__dirname, '../src/main/collabIpc.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, process, console, setTimeout, clearTimeout, Uint8Array, Buffer,
    require: (name) => ({
      electron, './collab/service': { CollabService, COLORS: 8 }, './credentialProtection': { osCredentialProtection: () => ({}) },
      './windowEvents': { sendToWindow: (_window, ...args) => messages.push(args) },
    })[name] || require(name.startsWith('./') ? path.join(__dirname, '../src/main', name) : name),
  }, { filename });
  const host = {};
  const registration = module.exports.registerCollab({ vault, getWindow: () => ({}), host, resetAssistant: async () => resets.push(1), ...(startLocked ? { startLocked } : {}) });
  return { handlers, clipboard, resets, host, vault, shared, messages, changes, restarts, dialog: electron.dialog, service: registration.service, registration };
}

test('shared tree aliases follow accepted file identities and reject a vault switch during retrieval', async () => {
  const docs = { layout: () => new Map([['id', 'Safe.md']]), entry: () => ({ path: 'Safe.md', originalPath: 'CON.md' }) };
  const h = load({ live: { docs } });
  h.vault.tree = async () => [{ kind: 'file', path: 'Safe.md', editable: true }];
  assert.equal((await h.registration.tree())[0].originalPath, 'CON.md');
  assert.equal(await h.registration.resolveMediaPath('CON.md'), 'Safe.md');
  h.vault.tree = async () => { h.vault.generation++; return []; };
  await assert.rejects(h.registration.tree(), /Vault changed/);
  h.service.forRoot = async () => { h.vault.generation++; return 'id'; };
  await assert.rejects(h.registration.resolveMediaPath('CON.md'), /Vault changed/);
});

test('a cached Keychain refusal restarts the app on the same vault; other pauses retry in place', async () => {
  const h = load({ root: '/shared vault', status: { restartRequired: true } });
  assert.equal((await h.handlers.get('collab:resume')()).restarting, true);
  assert.deepEqual([...h.restarts[0].args].slice(-2), ['--vault', '/shared vault']);
  assert.equal(h.restarts[1], 'quit');
  assert.ok(!h.changes.some(change => change[0] === 'resume'));
  const ordinary = load();
  assert.equal((await ordinary.handlers.get('collab:resume')()).resumed, true);
  assert.deepEqual(ordinary.changes.filter(change => change[0] === 'resume'), [['resume', 'id']]);
  assert.deepEqual(ordinary.restarts, []);
});

test('an invite link goes to the clipboard from the main process, never to the window', async () => {
  const h = load();
  const result = await h.handlers.get('collab:invite')();
  assert.equal(JSON.stringify(result), JSON.stringify({ copied: true }));
  assert.ok(!JSON.stringify(result).includes('SECRET'));
  assert.deepEqual(h.clipboard, ['integra://join/SECRET-KEY-MATERIAL']);
});

test('sharing the open vault copies its first link the same way, and resets the assistant', async () => {
  const h = load();
  h.vault.root = '/plain';
  const result = await h.handlers.get('collab:share')(null, 'Alice');
  assert.equal(JSON.stringify(result), JSON.stringify({ copied: true }));
  assert.deepEqual(h.clipboard, ['integra://join/SECRET-KEY-MATERIAL']);
  assert.equal(h.resets.length, 1);
});

function folders(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'integra-scope-')));
  const parent = path.join(base, 'notes'), shared = path.join(parent, 'team'), child = path.join(shared, 'research');
  const plain = path.join(base, 'plain');
  fs.mkdirSync(child, { recursive: true }); fs.mkdirSync(plain);
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const mark = dir => { fs.mkdirSync(path.join(dir, '.integra'), { recursive: true }); fs.writeFileSync(path.join(dir, '.integra/shared.json'), '{}'); };
  return { base, parent, shared, child, plain, mark };
}

test('shared-root containment includes parent and subfolder, without matching sibling prefixes', async t => {
  const f = folders(t), h = load({ root: f.shared });
  for (const root of [f.parent, f.shared, f.child]) {
    h.vault.root = root; assert.equal(await h.host.live.shared(), true, root);
  }
  const sibling = f.shared + '-private'; fs.mkdirSync(sibling);
  h.vault.root = sibling; assert.equal(await h.host.live.shared(), false);
  h.vault.root = f.plain; assert.equal(await h.host.live.shared(), false);
  h.vault.isOpen = false; assert.equal(await h.host.live.shared(), false);
});

test('moved and unregistered shared markers count in ancestors and descendants', async t => {
  const f = folders(t); f.mark(f.shared);
  const moved = path.join(f.base, 'moved'); fs.renameSync(f.parent, moved);
  const h = load({ root: moved, roots: [] });
  assert.equal(await h.host.live.shared(), true, 'descendant marker');
  h.vault.root = path.join(moved, 'team'); assert.equal(await h.host.live.shared(), true, 'root marker');
  h.vault.root = path.join(moved, 'team/research'); assert.equal(await h.host.live.shared(), true, 'ancestor marker');
});

test('scope resolves root aliases and skips symbolic-link descendants', async t => {
  const f = folders(t); f.mark(f.shared);
  const alias = path.join(f.base, 'alias'); fs.symlinkSync(f.parent, alias);
  assert.equal(await load({ root: alias, roots: [f.shared] }).host.live.shared(), true);
  fs.symlinkSync(f.shared, path.join(f.plain, 'linked-team'));
  assert.equal(await load({ root: f.plain, roots: [] }).host.live.shared(), false);
});

test('registry, startup, missing vaults and malformed marker paths all fail closed', async t => {
  const f = folders(t);
  for (const args of [{ registryError: true }, { startupError: true }, { roots: [path.join(f.plain, 'missing')] }]) {
    assert.equal(await load({ root: f.plain, ...args }).host.live.shared(), true);
  }
  // A deleted shared folder still in the registry overlaps nothing: other vaults keep full access.
  assert.equal(await load({ root: f.plain, roots: [path.join(f.base, 'missing')] }).host.live.shared(), false);
  assert.equal(await load({ root: path.join(f.base, 'missing'), roots: [] }).host.live.shared(), true);
  fs.writeFileSync(path.join(f.plain, '.integra'), 'not a directory');
  assert.equal(await load({ root: f.plain, roots: [] }).host.live.shared(), true);
});

test('overlapping note opens cannot replace the newest main-process document, or close it stale', async () => {
  const Y = require('yjs'), a = 'a'.repeat(32), b = 'b'.repeat(32);
  const waiting = new Map(), docs = new Map([[a, new Y.Doc()], [b, new Y.Doc()]]);
  const pinned = new Set();
  const live = {
    bridge: { ensure: name => new Promise(resolve => waiting.set(name, resolve)), layout: () => new Map() },
    docs: { byPath: () => new Map([['one.md', a], ['two.md', b]]), text: async id => docs.get(id),
      loaded: id => docs.get(id), pin: id => pinned.add(id), unpin: id => pinned.delete(id) },
    awareness: { clientID: 1, getStates: () => new Map() },
  };
  const h = load({ live }), open = name => h.handlers.get('collab:open')(null, name);
  const first = open('One.md'); await new Promise(resolve => setImmediate(resolve));
  const second = open('Two.md'); await new Promise(resolve => setImmediate(resolve));
  waiting.get('Two.md')(); const newest = await second;
  waiting.get('One.md')(); assert.equal(await first, null);
  assert.equal(newest.docId, b); assert.deepEqual([...pinned], [b]);
  await h.handlers.get('collab:close')(null, b, newest.requestId - 1);
  const source = new Y.Doc(); source.getText('body').insert(0, 'live');
  await assert.rejects(h.handlers.get('collab:update')(null, b, Y.encodeStateAsUpdate(source), newest.requestId - 1), /not open live/);
  await h.handlers.get('collab:update')(null, b, Y.encodeStateAsUpdate(source), newest.requestId);
  assert.equal(docs.get(b).getText('body').toString(), 'live');
  await h.handlers.get('collab:close')(null, b, newest.requestId);
  assert.equal(pinned.size, 0);
  for (const doc of docs.values()) doc.destroy(); source.destroy();
});

test('native permission confirmations cannot cross a policy or vault generation change', async () => {
  const h = load();
  h.dialog.showMessageBox = async () => { h.shared.permissions.hash = 'new-policy'; return { response: 1 }; };
  await assert.rejects(h.handlers.get('collab:setLocked')(null, true), /permissions changed/);
  assert.equal(h.changes.filter(c => c[0] === 'locked').length, 0);
  h.dialog.showMessageBox = async () => { h.vault.generation++; return { response: 1 }; };
  await assert.rejects(h.handlers.get('collab:setLocked')(null, false), /permissions changed/);
  assert.equal(h.changes.filter(c => c[0] === 'locked').length, 0);
});

test('designated administrators can protect files and lock the vault, but cannot appoint administrators', async () => {
  const device = 'aa'.repeat(32), file = 'f'.repeat(32);
  const h = load({ status: { isCreator: false, isAdmin: true }, live: {
    members: () => [{ device, alias: 'Bob', creator: false }],
    docs: { byPath: () => new Map([['note.md', file]]) }, bridge: { layout: () => new Map() },
  } });
  await assert.rejects(h.handlers.get('collab:setAdmin')(null, device, true), /Only the creator/);
  await h.handlers.get('collab:setReadOnly')(null, 'Note.md', true);
  await h.handlers.get('collab:setLocked')(null, true);
  assert.deepEqual(h.changes.filter(c => c[0] !== 'permission'), [['readonly', 'id', 'Note.md', true], ['locked', 'id', true]]);
  await assert.rejects(h.handlers.get('collab:setLocked')(null, 'yes'), /Invalid/);
});

test('renderer permission reads expose guard decisions and the vault hook preserves operation options', async () => {
  const h = load();
  h.shared.permissions.locked = true;
  const p = await h.handlers.get('collab:permissions')(null, 'Note.md');
  assert.equal(p.writable, false); assert.equal(p.policyHash, 'policy');
  const options = { tree: true, metadata: true };
  h.vault.writePermission('Folder', options);
  assert.deepEqual(h.changes.at(-1), ['permission', '/shared', 'Folder', options]);
});

test('busy or rebuilding permission generations cannot open a renderer replica', async () => {
  const h = load();
  h.shared.permissions.busy = true;
  assert.equal(await h.handlers.get('collab:open')(null, 'Note.md'), null);
  h.shared.permissions.busy = false; h.shared.permissions.ready = false;
  assert.equal(await h.handlers.get('collab:open')(null, 'Note.md'), null);
});

test('a registered vault that is paused still exposes its shared read-only status to the window', async () => {
  const h = load({ status: { paused: 'Cannot verify admission', isAdmin: false, isCreator: false, permissionsReady: false } });
  h.service.live = () => null;
  const state = await h.handlers.get('collab:state')();
  assert.equal(state.vault.paused, 'Cannot verify admission');
  assert.equal(state.vault.permissionsReady, false);
});

test('a vault opened through a filesystem alias receives permission resets and awareness', async () => {
  const h = load();
  await Promise.resolve();
  h.vault.root = '/alias'; h.vault.realRoot = '/shared';
  h.shared.emit('permission'); h.shared.emit('awareness', new Uint8Array([1]), null);
  assert.ok(h.messages.some(message => message[0] === 'collab:reset'));
  assert.ok(h.messages.some(message => message[0] === 'collab:awareness'));
});

test('a permission generation reset invalidates a request even if the document ID is reused', async () => {
  const Y = require('yjs'), id = 'e'.repeat(32), doc = new Y.Doc(), pins = new Set();
  const h = load({ live: {
    docs: { byPath: () => new Map([['note.md', id]]), text: async () => doc, loaded: () => doc,
      pin: id => pins.add(id), unpin: id => pins.delete(id) },
    bridge: { ensure: async () => {}, layout: () => new Map() }, awareness: { clientID: 1, getStates: () => new Map() },
  } });
  const opened = await h.handlers.get('collab:open')(null, 'Note.md');
  h.shared.permissions.hash = 'next-policy'; h.shared.emit('permission');
  assert.equal(pins.size, 0); assert.ok(h.messages.some(message => message[0] === 'collab:reset'));
  const source = new Y.Doc(); source.getText('body').insert(0, 'stale');
  await assert.rejects(h.handlers.get('collab:update')(null, id, Y.encodeStateAsUpdate(source), opened.requestId), /not open live/);
  assert.equal(doc.getText('body').toString(), ''); doc.destroy(); source.destroy();
});

test('main process remembers a writable open for private recovery after its policy reset', async t => {
  const Y = require('yjs'), id = 'f'.repeat(32), doc = new Y.Doc();
  const dataDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'integra-ipc-recovery-'));
  t.after(() => { doc.destroy(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const h = load({ live: { id: 'bc'.repeat(32), dataDir,
    docs: { byPath: () => new Map([['note.md', id]]), text: async () => doc, loaded: () => doc, pin() {}, unpin() {} },
    bridge: { ensure: async () => {}, layout: () => new Map() }, awareness: { clientID: 1, getStates: () => new Map() },
  } });
  const opened = await h.handlers.get('collab:open')(null, 'Note.md');
  h.shared.permissions.hash = 'next'; h.shared.emit('permission'); h.service.live = () => null;
  await h.handlers.get('collab:recover')(null, id, 'caught between generations', opened.requestId, opened.policyHash);
  const dir = path.join(dataDir, h.shared.id, 'rejected-edits'), files = fs.readdirSync(dir);
  assert.equal(files.length, 2);
  const metadata = JSON.parse(fs.readFileSync(path.join(dir, files.find(f => f.endsWith('.json'))), 'utf8'));
  assert.equal(metadata.path, 'Note.md');
  await assert.rejects(h.handlers.get('collab:recover')(null, id, 'forged', opened.requestId, 'next'), /recently open/);
});

test('a passcode launch starts the service locked, so shared vaults never come up readable first', async () => {
  const h = load({ startLocked: async () => true });
  await h.registration.ready;
  assert.equal(h.service.startedLocked, true);
  const open = load();
  await open.registration.ready;
  assert.equal(open.service.startedLocked, false);
});
