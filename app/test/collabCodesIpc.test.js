'use strict';
/*
 * The window's side of group invite codes, contact codes and direct spaces (collabCodesIpc.js), with Electron and the
 * service stood in: a code goes to the clipboard from main and never back to the window; a direct space is reached
 * only by its own id; a contact code is told apart from a vault invite before anything is made.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const keys = require('../src/main/collab/keys');
const claims = require('../src/main/collab/inviteClaims');

const clipboard = [];
const electron = { app: { getPath: () => '/fixture' }, clipboard: { writeText: (t) => clipboard.push(t) } };
const real = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electron : real.call(this, request, ...rest); };
const { registerCodesIpc, inspect } = require('../src/main/collabCodesIpc');
Module._load = real;

const G1 = '11'.repeat(16);
const device = keys.newSigningPair(), admin = keys.newSigningPair();
const base = { key: keys.newVaultKey(), epoch: 0, adminPublicKey: admin.publicKey, name: 'Ana' };
const contact = claims.purposeCode('ab'.repeat(16), device, { ...base, direct: true });
const groupCode = claims.purposeCode('ab'.repeat(16), device, { ...base, groups: [G1] });
const plain = keys.encodeDelegatedInvite({ ...base, ticket: { seed: Buffer.alloc(32, 1), sig: Buffer.alloc(64, 2) }, via: device.publicKey.toString('hex'), generation: 0 });

function load({ vaults = {}, alias = 'Bob' } = {}) {
  const handlers = new Map(), calls = [];
  const service = {
    registry: { read: async () => ({ alias, vaults }) },
    createShared: async (o) => { calls.push(['createShared', o]); return { id: 'cd'.repeat(16), invite: null }; },
    invite: async (id, purpose) => { calls.push(['invite', id, purpose]); return `CODE-${JSON.stringify(purpose)}`; },
    join: async (o) => { calls.push(['join', o]); return { id: 'ab'.repeat(16), name: 'Ana', direct: true }; },
    leave: async (id) => calls.push(['leave', id]),
    live: () => null,
  };
  registerCodesIpc({ ipcMain: { handle: (n, f) => handlers.set(n, f) }, service, current: async () => null });
  return { handlers, calls, service };
}

test('inspect tells a contact code and a group code from an ordinary invite', () => {
  assert.deepEqual(inspect(contact), { name: 'Ana', direct: true });
  assert.deepEqual(inspect(groupCode), { name: 'Ana', groups: 1 });
  assert.deepEqual(inspect(plain), { name: 'Ana' });
  assert.match(inspect('nonsense!').error, /not an Integra invite/);
});

test('a contact code makes a direct space, copies the code, and shows it to nobody', async () => {
  const h = load();
  const result = await h.handlers.get('collab:contactCode')();
  assert.deepEqual(Object.keys(result).sort(), ['copied', 'id']);
  assert.equal(h.calls[0][1].kind, 'direct');
  assert.match(h.calls[0][1].root, /[\\/]fixture[\\/]direct[\\/][0-9a-f]{16}$/);
  assert.deepEqual(h.calls[1].slice(2), [{ direct: true }]);
  assert.match(clipboard.at(-1), /^CODE-/);
  await assert.rejects(load({ alias: '' }).handlers.get('collab:contactCode')(), /Choose a name/);
});

test('joining a contact code refuses an ordinary invite and joins a direct one into the app’s own folder', async () => {
  const h = load();
  await assert.rejects(h.handlers.get('collab:joinContact')(null, plain, 'Bob'), /not a contact code/);
  assert.equal(h.calls.length, 0, 'nothing was made');
  const joined = await h.handlers.get('collab:joinContact')(null, contact, 'Bob');
  assert.equal(joined.direct, true);
  assert.match(h.calls[0][1].root, /[\\/]fixture[\\/]direct[\\/]/);
  assert.equal(h.calls[0][1].alias, 'Bob');
});

test('a group invite needs groups; a direct space is reached only by its own id', async () => {
  const h = load({ vaults: { ['ab'.repeat(16)]: { kind: 'direct' }, ['cd'.repeat(16)]: {} } });
  await assert.rejects(h.handlers.get('collab:groupInvite')(null, []), /Choose the groups/);
  await assert.rejects(h.handlers.get('collab:groupInvite')(null, ['x']), /Choose the groups/);
  await assert.rejects(h.handlers.get('collab:groupInvite')(null, [G1]), /not shared/);
  await assert.rejects(h.handlers.get('collab:directChat')(null, 'cd'.repeat(16)), /not running/, 'an ordinary vault is not a direct space');
  await assert.rejects(h.handlers.get('collab:directSay')(null, 'nope', 'hi'), /Invalid conversation/);
  const list = await h.handlers.get('collab:directSpaces')();
  assert.deepEqual(list.map((s) => s.id), ['ab'.repeat(16)]);
});
