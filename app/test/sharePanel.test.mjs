import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sharePanel } from '../src/renderer/js/sharePanel.js';

/*
 * The panel's own rule: a vault that is not running on this computer cannot be read, so the panel may
 * not report its fail-safe defaults as facts. Those defaults — no members, not the creator, locked
 * — are what a failed key-store read looks like, and the creator of the vault is the person they
 * mislead most.
 */
class Node {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.events = new Map();
    this.className = ''; this.textContent = ''; this.value = ''; this.hidden = false;
    this.style = { setProperty() {} };
    this.dataset = {};
    // The renderer toggles classes on real elements, so a fake without classList cannot run the
    // code these tests drive — it threw on the panel's first line instead. Backed by className so
    // a test can still read the class it set.
    this.classList = {
      contains: (name) => this.className.split(' ').includes(name),
      add: (...names) => { this.className = [...new Set([...this.className.split(' '), ...names].filter(Boolean))].join(' '); },
      remove: (...names) => { this.className = this.className.split(' ').filter((name) => name && !names.includes(name)).join(' '); },
      toggle: (name, force) => {
        const on = force === undefined ? !this.classList.contains(name) : Boolean(force);
        return on ? (this.classList.add(name), true) : (this.classList.remove(name), false);
      },
    };
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, fn) { this.events.set(name, fn); }
  getBoundingClientRect() { return { top: 0, right: 100, bottom: 20, left: 0 }; }
  querySelector() { return null; }
  contains() { return false; }
  focus() {}
}

function fixture(t, vault) {
  const documentBefore = globalThis.document, windowBefore = globalThis.window;
  globalThis.document = { body: new Node('body'), activeElement: null, addEventListener() {}, createElement: (tag) => new Node(tag) };
  globalThis.window = { innerWidth: 1200, innerHeight: 800, addEventListener() {} };
  t.after(() => { globalThis.document = documentBefore; globalThis.window = windowBefore; });
  const anchor = new Node('button');
  const api = { collab: {} };
  sharePanel({ api, collab: { state: { vault, alias: 'Anon' }, refresh: async () => {} }, anchor, setStatus() {}, onRemove() {} });
  return { anchor, api, root: () => globalThis.document.body.children[0] };
}

function lines(node, out = []) {
  if (node.textContent) out.push(node.textContent);
  for (const child of node.children) lines(child, out);
  return out;
}

function fields(node, out = []) {
  if (node.tagName === 'input') out.push(node);
  for (const child of node.children) fields(child, out);
  return out;
}

/** Every node whose own text is exactly this, so a click can be delivered to the menu entry. */
function button(node, text, out = []) {
  if (node.textContent === text) out.push(node);
  for (const child of node.children) button(child, text, out);
  return out;
}

/** The Social button opens a menu; the share view these tests assert on is one click further in. */
async function openShareView(r) {
  await r.anchor.events.get('click')();
  const label = lines(r.root()).includes('Manage sharing') ? 'Manage sharing' : 'Create network from this vault';
  const [entry] = button(r.root(), label);
  await entry.events.get('click')();
}

const member = { alias: 'Anon', device: '11'.repeat(32), invite: 'ticket', creator: true, you: true, online: true, lastSeen: Date.now(), color: 0 };

test('a vault this Mac cannot read is not reported as having no members and no creator', async (t) => {
  const vault = {
    name: 'ICA Vault', open: false, paused: 'safeStorage.decryptStringAsync is temporarily unavailable. Please try again.',
    members: [], isCreator: false, isAdmin: false, locked: true, permissionsReady: false, permissions: [],
    online: false, connected: 0,
  };
  const r = fixture(t, vault);
  await r.anchor.events.get('click')();
  const menu = lines(r.root());
  assert.ok(menu.includes('Networks'), 'the Social menu routes shared membership through Networks');
  const [entry] = button(r.root(), 'Manage sharing');
  await entry.events.get('click')();

  const shown = lines(r.root());
  assert.ok(shown.some((line) => /temporarily unavailable/.test(line)), 'why it is not running is still shown');
  assert.ok(shown.some((line) => /not running on this computer/.test(line)), 'and the panel says what it cannot read');
  assert.equal(fields(r.root()).map((field) => field.value).includes('Anon'), true, 'the name from the readable registry is still offered');
  assert.ok(shown.includes('Try again'), 'the person can retry after granting Keychain access');
  for (const claim of [/Only the person who created this vault/, /Vault locked/, /^Members$/, /Emergency lockdown/]) {
    assert.ok(!shown.some((line) => claim.test(line)), `no claim it cannot support: ${claim}`);
  }
});

test('retrying a paused vault refreshes its real creator controls without changing identity', async t => {
  const vault = { name: 'ICA Vault', open: false, paused: 'Keychain access denied', members: [] };
  const r = fixture(t, vault);
  await openShareView(r);
  const retry = r.root().children.find(node => node.textContent === 'Try again');
  // fixture's panel owns these objects: replace the API while keeping the same state.
  r.api.collab.resume = async () => { vault.open = true; vault.paused = null; vault.isCreator = true; vault.members = [member]; };
  await retry.events.get('click')();
  assert.ok(lines(r.root()).includes('Copy invite code'));
  assert.ok(lines(r.root()).includes('Members'));
  assert.ok(!lines(r.root()).includes('Try again'));
});

test('a cached Keychain refusal explains that retrying restarts Integra for a fresh access prompt', async t => {
  const r = fixture(t, { name: 'ICA Vault', open: false, restartRequired: true, paused: 'Keychain unavailable', members: [] });
  await openShareView(r);
  assert.ok(lines(r.root()).includes('Restart Integra and try again'));
  assert.ok(lines(r.root()).some(line => /saved keys|Integra Safe Storage/.test(line)));
});

test('an open vault still shows its members, its invite button and its permissions', async (t) => {
  const bea = { alias: 'Bea', device: '22'.repeat(32), invite: 'other', online: false, lastSeen: Date.now(), color: 1 };
  const vault = {
    name: 'ICA Vault', open: true, paused: null, members: [member, bea],
    isCreator: true, isAdmin: true, locked: false, permissionsReady: true, permissions: [],
    online: true, connected: 1,
  };
  const r = fixture(t, vault);
  await openShareView(r);

  const shown = lines(r.root());
  assert.ok(shown.includes('Members'), 'the members section is drawn');
  assert.ok(shown.includes('Bea') && shown.includes('Member'), 'the other member is listed, with the creator’s role control');
  assert.ok(shown.some((line) => /Copy invite code/.test(line)), 'the creator can invite');
  assert.ok(shown.some((line) => /Emergency lockdown/.test(line)), 'the permission controls are drawn');
  assert.deepEqual(fields(r.root()).filter((field) => field.type === 'text').map((field) => field.value), ['Anon'], 'your name is edited in your own row, once');
  assert.ok(!shown.some((line) => /not running on this computer/.test(line)), 'and nothing says it cannot read the vault');
});


test('a connected member awaiting permission verification can resync instead of appearing ready', async t => {
  const vault = { name: 'Team', open: true, online: true, connected: 2,
    permissionsReady: false, permissions: [], members: [member], isCreator: false, isAdmin: false };
  const r = fixture(t, vault);
  let resynced = 0;
  r.api.collab.resync = async () => { resynced++; };
  await openShareView(r);
  assert.ok(lines(r.root()).some(line => /verifying shared-vault permissions/.test(line)));
  const [resync] = button(r.root(), 'Resync now');
  assert.ok(resync, 'a live transport must not hide recovery for stalled permission sync');
  await resync.events.get('click')();
  assert.equal(resynced, 1);
});

test('connected and verified members still see file placement failures separately', async t => {
  const r = fixture(t, { name: 'Team', open: true, online: true, connected: 1, permissionsReady: true,
    members: [member], permissions: [], isCreator: true, isAdmin: true, materializationReady: false,
    materializationProblems: [{ path: 'Conflict.md', reason: 'destination is temporarily locked' }] });
  await openShareView(r);
  assert.ok(lines(r.root()).includes('Some shared files are waiting to sync on this device'));
  assert.ok(lines(r.root()).includes('Conflict.md: destination is temporarily locked'));
});

test('portable-name migrations show the original and resulting names', async t => {
  const r = fixture(t, { name: 'Team', open: true, online: true, connected: 1, permissionsReady: true,
    members: [member], permissions: [], isCreator: true, isAdmin: true,
    renamedPaths: [{ original: 'CON.md', path: '_CON~1234.md' }] });
  await openShareView(r);
  assert.ok(lines(r.root()).includes('Renamed for sharing'));
  assert.ok(lines(r.root()).includes('CON.md → _CON~1234.md'));
});
