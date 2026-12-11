'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { buildVault, BUILD } = require('../src/main/vaultBuilder');

/** A session that plays back `events` for the turn, and records what was accepted. */
function fakeSession(events, { refuse = [] } = {}) {
  const listeners = new Set();
  const accepted = [];
  return {
    accepted,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async request(op, args) {
      if (op === 'turn') {
        this.turn = args.message;
        setImmediate(() => { for (const event of events) for (const fn of listeners) fn(event); });
        return { turn_id: 't' };
      }
      if (op === 'proposal.accept') {
        if (refuse.includes(args.proposal_id)) return { ok: false, message: 'The note or editor changed.' };
        accepted.push(args.proposal_id);
        return { ok: true };
      }
      throw new Error('unexpected ' + op);
    },
  };
}
const draft = (id, path, exists = false) => ({ type: 'proposal', proposal_id: id, proposal: { path, exists } });

test('every new file drafted in the turn is written after it ends, and the index is opened first', async () => {
  const session = fakeSession([draft('a', 'Journal.md'), draft('b', 'Sources/Reading list.md'), draft('c', 'Index.md'),
    { type: 'done', status: 'completed' }]);
  const updates = [];
  const result = await buildVault(session, 'A research log', (u) => updates.push(u));
  assert.equal(session.turn, BUILD + 'A research log');
  assert.deepEqual(session.accepted, ['a', 'b', 'c']);
  assert.deepEqual(result, { status: 'completed', created: ['Journal.md', 'Sources/Reading list.md', 'Index.md'], first: 'Index.md', error: null });
  assert.deepEqual(updates.filter((u) => u.type === 'created').map((u) => u.path), result.created);
});

test('a proposal to change an existing file is never written by a build', async () => {
  const session = fakeSession([draft('a', 'Index.md'), draft('x', 'Existing.md', true), { type: 'done', status: 'completed' }]);
  const result = await buildVault(session, 'p', () => {});
  assert.deepEqual(session.accepted, ['a']);
  assert.deepEqual(result.created, ['Index.md']);
});

test('a stopped build writes nothing', async () => {
  const session = fakeSession([draft('a', 'Index.md'), { type: 'done', status: 'cancelled' }]);
  const result = await buildVault(session, 'p', () => {});
  assert.deepEqual(session.accepted, []);
  assert.deepEqual(result.created, []);
});

test('a file that cannot be written is reported and the rest still are', async () => {
  const session = fakeSession([draft('a', 'A.md'), draft('b', 'B.md'), { type: 'done', status: 'completed' }], { refuse: ['a'] });
  const updates = [];
  const result = await buildVault(session, 'p', (u) => updates.push(u));
  assert.deepEqual(result.created, ['B.md']);
  assert.deepEqual(updates.find((u) => u.type === 'failed'), { type: 'failed', path: 'A.md', text: 'The note or editor changed.' });
});

test('an unavailable assistant ends the build with its reason', async () => {
  const session = fakeSession([{ type: 'unavailable', message: 'No provider key' }]);
  const result = await buildVault(session, 'p', () => {});
  assert.deepEqual(result, { status: 'unavailable', created: [], first: null, error: 'No provider key' });
});

test('folders a build lays out are made before its files are written, and not at all if it is stopped', async () => {
  const order = [];
  const makeFolder = async (rel) => { order.push(`mkdir ${rel}`); };
  const events = [{ type: 'structure', folders: ['Enzymes', 'Enzymes/Basics', 42] }, draft('s', 'Start here.md'), { type: 'done', status: 'completed' }];
  const session = fakeSession(events);
  const accept = session.request.bind(session);
  session.request = async (op, args) => { if (op === 'proposal.accept') order.push(`write ${args.proposal_id}`); return accept(op, args); };
  const updates = [];
  const result = await buildVault(session, 'Learning enzymes', (u) => updates.push(u), { makeFolder });
  assert.deepEqual(order, ['mkdir Enzymes', 'mkdir Enzymes/Basics', 'write s'], 'folders first; a name that is not a string is ignored');
  assert.deepEqual(result.created, ['Start here.md']);
  assert.deepEqual(updates.filter((u) => u.type === 'created').map((u) => u.path), ['Enzymes/', 'Enzymes/Basics/', 'Start here.md']);

  const stopped = [];
  await buildVault(fakeSession([{ type: 'structure', folders: ['A'] }, { type: 'done', status: 'cancelled' }]), 'x', () => {},
    { makeFolder: async (rel) => stopped.push(rel) });
  assert.deepEqual(stopped, []);

  const without = await buildVault(fakeSession([{ type: 'structure', folders: ['A'] }, draft('s', 'Start here.md'), { type: 'done', status: 'completed' }]), 'x', () => {});
  assert.deepEqual(without.created, ['Start here.md'], 'with no way to make folders, the files are still written');
});

test('a folder that cannot be made is reported, and the build goes on', async () => {
  const updates = [];
  const result = await buildVault(fakeSession([{ type: 'structure', folders: ['Bad', 'Good'] }, draft('s', 'Start here.md'), { type: 'done', status: 'completed' }]),
    'x', (u) => updates.push(u), { makeFolder: async (rel) => { if (rel === 'Bad') throw new Error('path escapes the vault: Bad'); } });
  assert.deepEqual(updates.filter((u) => u.type === 'failed').map((u) => u.path), ['Bad/']);
  assert.deepEqual(result.created, ['Start here.md']);
});

test('reset and unsuccessful completion discard drafts and never create folders', async () => {
  for (const end of [{ type: 'reset' }, { type: 'done', status: 'error' }, { type: 'unavailable' }]) {
    const session = fakeSession([{ type: 'structure', folders: ['Private'] }, draft('a', 'Private.md'), end]), folders = [];
    const result = await buildVault(session, 'fixture', () => {}, { makeFolder: async p => folders.push(p) });
    assert.deepEqual(result.created, []); assert.deepEqual(session.accepted, []); assert.deepEqual(folders, []);
  }
});

test('a session change between building folders and accepting files cannot accept old drafts', async () => {
  const session = fakeSession([{ type: 'structure', folders: ['Private'] }, draft('a', 'Private.md'), { type: 'done', status: 'completed' }]);
  session.generation = 1;
  const result = await buildVault(session, 'fixture', () => {}, { makeFolder: async () => { session.generation++; } });
  assert.equal(result.status, 'reset'); assert.deepEqual(session.accepted, []);
});

test('a timed out build returns without accepting drafts even if the turn request never resolves', async () => {
  const session = fakeSession([]); session.request = () => new Promise(() => {});
  const result = await buildVault(session, 'fixture', () => {}, { turnLimitMs: 10 });
  assert.equal(result.status, 'timed out'); assert.deepEqual(result.created, []);
});
