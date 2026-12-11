import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawLock, drawPermissions, memberEntries } from '../src/renderer/js/sharePermissions.js';

class Node {
  constructor(tag) { this.tagName = tag; this.children = []; this.events = new Map(); this.value = ''; this.attributes = {}; }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, fn) { this.events.set(name, fn); }
  all(tag) { return [...(this.tagName === tag ? [this] : []), ...this.children.flatMap(node => node.all(tag))]; }
  text() { return [this.textContent || '', ...this.children.map(node => node.text())].join(' '); }
}

function fixture(t) {
  const original = globalThis.document;
  globalThis.document = { createElement: tag => new Node(tag) };
  t.after(() => { globalThis.document = original; });
  const calls = [], root = new Node('root');
  const api = { collab: {
    setAdmin: async (...args) => calls.push(['admin', ...args]),
    setLocked: async (...args) => calls.push(['locked', ...args]),
    setReadOnly: async (...args) => calls.push(['readonly', ...args]),
    setMemberPins: async (...args) => calls.push(['pins', ...args]),
  } };
  return { root, calls, api, collab: { refresh: async () => {} }, setStatus() {} };
}

test('the creator’s member menu names each device when names and invites are shared', async t => {
  const r = fixture(t), first = '11'.repeat(32), second = '22'.repeat(32);
  const group = [
    { alias: 'Alex', device: first, invite: 'same', administrator: false },
    { alias: 'Alex', device: second, invite: 'same', administrator: true },
  ];
  const removed = [];
  const entries = memberEntries({ ...group[0], group }, { ...r, vault: { permissionsReady: true, isCreator: true }, onRemove: person => removed.push(person.alias) });
  assert.match(entries[0].label, /11111111/); assert.match(entries[1].label, /22222222/);
  assert.deepEqual(entries.slice(0, 2).map(entry => entry.checked), [false, true]);
  await entries[1].run();
  assert.deepEqual(r.calls, [['admin', second, false]]);
  entries.at(-1).run();
  assert.deepEqual(removed, ['Alex']);
  assert.equal(memberEntries({ ...group[0], group }, { ...r, vault: { permissionsReady: false, isCreator: true } })[0].disabled, true, 'no appointments before permissions are verified');
});

test('delegated administrators receive protection controls and lockdown freezes writing for everyone', async t => {
  const r = fixture(t), vault = { isAdmin: true, isCreator: false, permissionsReady: true, locked: false,
    members: [], permissions: [{ path: 'Protected.md', readOnly: true }, { path: 'Regular.md', readOnly: false }] };
  drawPermissions(r.root, { ...r, vault });
  const buttons = r.root.all('button');
  const lock = buttons.find(button => button.textContent === 'Lock vault');
  await lock.events.get('click')();
  assert.deepEqual(r.calls, [['locked', true]]);
  const clear = buttons.find(button => button.attributes['aria-label'] === 'Allow members to edit Protected.md');
  await clear.events.get('click')();
  assert.deepEqual(r.calls[1], ['readonly', 'Protected.md', false]);
  const add = r.root.all('select')[0];
  assert.deepEqual(add.children.map(option => option.value), ['', 'Regular.md'], 'only files not yet read-only are offered');
  add.value = 'Regular.md'; await add.events.get('change')();
  assert.deepEqual(r.calls[2], ['readonly', 'Regular.md', true]);
  assert.doesNotMatch(r.root.text(), /Members can pin for everyone/, 'personal bookmarks have no shared pin permission');
});

test('while locked, administrators unlock from the band and the Lock control is gone', async t => {
  const r = fixture(t), vault = { isAdmin: true, permissionsReady: true, locked: true, permissions: [] };
  drawLock(r.root, { ...r, vault }); drawPermissions(r.root, { ...r, vault });
  const labels = r.root.all('button').map(button => button.textContent);
  assert.ok(labels.includes('Unlock vault') && !labels.includes('Lock vault'));
  await r.root.all('button').find(button => button.textContent === 'Unlock vault').events.get('click')();
  assert.deepEqual(r.calls, [['locked', false]]);
});

test('ordinary members see protection state without authority controls', t => {
  const r = fixture(t), vault = { isAdmin: false, isCreator: false, locked: true, permissionsReady: true,
    permissions: [{ path: 'Protected.md', readOnly: true }] };
  drawLock(r.root, { ...r, vault }); drawPermissions(r.root, { ...r, vault });
  assert.equal(r.root.all('button').length, 0);
  assert.equal(r.root.all('select').length + r.root.all('input').length, 0);
  assert.match(r.root.all('p')[0].textContent, /Nobody can edit/);
  assert.match(r.root.text(), /Protected\.md/);
});
