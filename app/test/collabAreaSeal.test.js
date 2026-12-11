'use strict';
/*
 * Area sealing (collab/areaSeal.js) and the read gate (collab/areaAccess.js): sealed bytes and records open only with the
 * right key, area, epoch and context; the gate keeps another member's question — a Vault AI request — out of an area.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const areas = require('../src/main/collab/areas');
const seal = require('../src/main/collab/areaSeal');
const { gateFor } = require('../src/main/collab/areaAccess');

const AREA = 'ab'.repeat(16), KEY = crypto.randomBytes(32), OTHER = crypto.randomBytes(32);
const keyFor = (a, e) => (a === AREA && e === 3 ? KEY : null);

test('sealed bytes open only to the right key, epoch, area and document; a relay sees the area and epoch, not the words', () => {
  const doc = new Y.Doc(); doc.getText('body').insert(0, 'the board met in secret');
  const plain = Y.encodeStateAsUpdate(doc);
  const sealed = seal.sealBytes(KEY, AREA, 3, 'doc-1', plain);
  assert.deepEqual(seal.peek(sealed), { area: AREA, epoch: 3 });
  assert.ok(!sealed.includes('secret'));
  assert.deepEqual(seal.openBytes(keyFor, 'doc-1', sealed), Buffer.from(plain));
  assert.equal(seal.openBytes(keyFor, 'doc-2', sealed), null, 'not as another document’s');
  assert.equal(seal.openBytes((a, e) => (e === 3 ? OTHER : null), 'doc-1', sealed), null, 'not under another key');
  assert.equal(seal.openBytes(() => null, 'doc-1', sealed), null, 'a non-reader holds no key');
  const bent = Buffer.from(sealed); bent[bent.length - 1] ^= 1;
  assert.equal(seal.openBytes(keyFor, 'doc-1', bent), null);
  const moved = Buffer.from(sealed); moved[4] = 2;
  assert.equal(seal.openBytes(() => KEY, 'doc-1', moved), null, 'the epoch is bound in');
  assert.equal(seal.peek(Buffer.from('not sealed at all, just bytes')), null);
  assert.notDeepEqual(sealed, seal.sealBytes(KEY, AREA, 3, 'doc-1', plain), 'a fresh nonce each time');
});

test('a sealed path record hides the name and folder, and opens only to a reader in its own place', () => {
  const record = { path: 'Board/Minutes 2026.md', kind: 'text', pathVersion: 2 };
  const raw = seal.sealRecord(KEY, AREA, 3, 'file-9', record);
  assert.ok(seal.isSealedRecord(raw));
  assert.ok(!JSON.stringify(raw).includes('Minutes'));
  assert.deepEqual(seal.openRecord(keyFor, 'file-9', raw), record);
  assert.equal(seal.openRecord(keyFor, 'file-10', raw), null);
  assert.equal(seal.openRecord(() => null, 'file-9', raw), null);
  assert.equal(seal.isSealedRecord({ ...raw, extra: 1 }), false);
  assert.equal(seal.isSealedRecord({ path: 'a.md' }), false);
  assert.throws(() => seal.sealBytes(Buffer.alloc(8), AREA, 0, 'x', Buffer.from('a')), /Invalid area seal/);
});

test('the gate keeps a requester out of an area they cannot read, and out of the vault if they are not admitted', () => {
  const alice = keys.newSigningPair(), bob = keys.newSigningPair(), carol = keys.newSigningPair(), stranger = keys.newSigningPair();
  const hex = (d) => d.publicKey.toString('hex');
  const rows = [{ device: hex(alice), creator: true, ticket: null }, { device: hex(bob), creator: false, ticket: 'b0'.repeat(32) }, { device: hex(carol), creator: false, ticket: 'c0'.repeat(32) }];
  const index = new Y.Doc();
  const ctx = areas.contextOf({ areas: [], sets: [] }, index, rows, (d) => d === hex(alice));
  const made = areas.saveArea([], { folder: 'Board', name: 'Board', read: [`person:${'b0'.repeat(32)}`], write: [] }, { ctx, members: rows });
  const shared = { permissions: { areas: made.areas, sets: [], isAdmin: (d) => d === hex(alice) }, docs: { index },
    roster: { list: () => rows, entry: (d) => rows.find((r) => r.device === d) || null } };
  const gate = gateFor(shared);
  assert.equal(gate.accessTo(hex(bob), 'Board/minutes.md'), 'read');
  assert.equal(gate.accessTo(hex(alice), 'Board/minutes.md'), 'write');
  assert.throws(() => gate.assertReadable(hex(carol), 'Board/minutes.md'), /not available/);
  assert.doesNotThrow(() => gate.assertReadable(hex(carol), 'Notes/plain.md'));
  assert.doesNotThrow(() => gate.assertReadable(hex(carol), 'Boards/plain.md'), 'a folder that only starts the same is not the area');
  assert.throws(() => gate.assertReadable(hex(stranger), 'Notes/plain.md'), /not available/);
  assert.deepEqual(gate.filter(hex(carol), ['Board/a.md', 'Board', 'Board/x/y.md', 'Other/b.md']), ['Other/b.md']);
});
