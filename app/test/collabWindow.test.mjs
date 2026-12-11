import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { Collab } from '../src/renderer/js/collab.js';

const id = 'ab'.repeat(16);
function fixture(t) {
  let remote, reset, awareness;
  const opens = [], closes = [], updates = [], recoveries = [];
  const api = { collab: {
    onRemote: fn => { remote = fn; }, onAwareness: fn => { awareness = fn; }, onChanged() {},
    onReset: fn => { reset = fn; },
    open: path => new Promise(resolve => opens.push({ path, resolve })),
    close: async (...args) => closes.push(args), update: async (...args) => updates.push(args), awareness: async () => {},
    recover: async (...args) => { recoveries.push(args.slice(0, 4)); return { saved: true }; },
    state: async () => collab.state,
  } };
  const collab = new Collab(api); collab.state = { vault: { permissionsReady: true, policyHash: 'first', permissions: [] }, alias: 'Alice', color: 0 };
  const main = new Y.Doc(); main.getText('body').insert(0, 'initial');
  t.after(() => { collab.detach(); collab.room.destroy(); collab.room.doc.destroy(); main.destroy(); });
  return { collab, main, opens, closes, updates, recoveries, api, reset: () => reset(), remote: (...args) => remote(...args), awareness: (...args) => awareness(...args) };
}

test('pending text is privately saved with its old open scope before a policy reset discards the replica', async t => {
  const r = fixture(t), opening = r.collab.attach('Note.md');
  r.opens[0].resolve({ docId: id, requestId: 23, policyHash: 'old-policy', update: Y.encodeStateAsUpdate(r.main) });
  const session = await opening;
  let sent, durable;
  r.api.collab.update = () => new Promise(resolve => { sent = resolve; });
  r.api.collab.recover = (...args) => { r.recoveries.push(args.slice(0, 4)); return new Promise(resolve => { durable = resolve; }); };
  session.ytext.insert(7, ' unsent');
  const reset = r.collab.resetReplica();
  assert.equal(r.collab.session, session);
  assert.deepEqual(r.recoveries, [[id, 'initial unsent', 23, 'old-policy']]);
  durable({ saved: true }); assert.equal(await reset, true);
  assert.equal(r.collab.session, null); sent();
});

test('a late rejected update recovers captured old-session text after another note opens', async t => {
  const r = fixture(t), opening = r.collab.attach('Note.md');
  r.opens[0].resolve({ docId: id, requestId: 24, policyHash: 'old-policy', update: Y.encodeStateAsUpdate(r.main) });
  const old = await opening;
  let reject;
  r.api.collab.update = () => new Promise((_resolve, fail) => { reject = fail; });
  old.ytext.insert(7, ' failed send');
  const next = r.collab.attach('Other.md');
  r.opens[1].resolve({ docId: 'cd'.repeat(16), requestId: 25, policyHash: 'new-policy', update: Y.encodeStateAsUpdate(r.main) });
  const current = await next; reject(new Error('permissions changed'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(r.recoveries, [[id, 'initial failed send', 24, 'old-policy']]);
  assert.equal(r.collab.session, current);
});

test('a failed private backup retains the visible old replica for copying and can be retried', async t => {
  const r = fixture(t), opening = r.collab.attach('Note.md');
  r.opens[0].resolve({ docId: id, requestId: 26, policyHash: 'old-policy', update: Y.encodeStateAsUpdate(r.main) });
  const session = await opening;
  let finish, problem;
  r.api.collab.update = () => new Promise(resolve => { finish = resolve; });
  r.api.collab.recover = async () => { throw new Error('disk full'); };
  r.collab.onRecoveryFailure = error => { problem = error.message; };
  session.ytext.insert(7, ' keep me');
  assert.equal(await r.collab.resetReplica(), false);
  assert.equal(r.collab.session, session); assert.equal(session.ytext.toString(), 'initial keep me');
  assert.equal(problem, 'disk full'); finish();
  await new Promise(resolve => setImmediate(resolve));
  r.api.collab.recover = async () => ({ saved: true });
  assert.equal(await r.collab.resetReplica(), true); assert.equal(r.collab.session, null);
});

test('a settled editor without pending sends does not create private recovery snapshots', async t => {
  const r = fixture(t), opening = r.collab.attach('Note.md');
  r.opens[0].resolve({ docId: id, requestId: 27, policyHash: 'policy', update: Y.encodeStateAsUpdate(r.main) });
  const session = await opening; session.ytext.insert(7, ' accepted');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(r.collab.resetReplica(), true); assert.deepEqual(r.recoveries, []);
});

test('a newer refresh waits for pending recovery and retains the need to reopen the new generation', async t => {
  const r = fixture(t), opening = r.collab.attach('Note.md');
  r.opens[0].resolve({ docId: id, requestId: 28, policyHash: 'first', update: Y.encodeStateAsUpdate(r.main) });
  const session = await opening;
  let finish, durable, options;
  r.api.collab.update = () => new Promise(resolve => { finish = resolve; });
  const backup = new Promise(resolve => { durable = resolve; });
  r.api.collab.recover = () => backup;
  r.collab.onChange = (_state, value) => { options = value; };
  session.ytext.insert(7, ' in flight');
  r.api.collab.state = async () => ({ ...r.collab.state, vault: { ...r.collab.state.vault, policyHash: 'second' } });
  const first = r.collab.refresh(); await Promise.resolve();
  const newer = r.collab.refresh(); await Promise.resolve();
  assert.equal(options, undefined); assert.equal(r.collab.session, session);
  durable({ saved: true }); await Promise.all([first, newer]);
  assert.equal(options.reset, true); assert.equal(r.collab.session, null); finish();
});

test('updates delivered before the initial open response are merged into the editor replica', async t => {
  const r = fixture(t), snapshot = Y.encodeStateAsUpdate(r.main), opening = r.collab.attach('Note.md');
  const before = Y.encodeStateVector(r.main); r.main.getText('body').insert(7, ' during open');
  r.remote(id, Y.encodeStateAsUpdate(r.main, before));
  r.opens[0].resolve({ docId: id, requestId: 1, update: snapshot });
  const session = await opening;
  assert.equal(session.ytext.toString(), 'initial during open');
  const later = Y.encodeStateVector(r.main); r.main.getText('body').insert(r.main.getText('body').length, ' later');
  r.remote(id, Y.encodeStateAsUpdate(r.main, later));
  assert.equal(session.ytext.toString(), 'initial during open later');
});

test('read-only replicas receive remote edits but cannot send edits, and requests carry their open scope', async t => {
  const r = fixture(t), opening = r.collab.attach('Note.md');
  r.opens[0].resolve({ docId: id, requestId: 17, update: Y.encodeStateAsUpdate(r.main) });
  const session = await opening;
  session.ytext.insert(7, ' mine');
  assert.equal(r.updates.length, 1); assert.equal(r.updates[0][2], 17);
  r.collab.state.vault.permissions = [{ docId: id, path: 'Note.md', readOnly: true }];
  session.ytext.insert(0, 'blocked ');
  assert.equal(r.updates.length, 1);
  const before = Y.encodeStateVector(r.main); r.main.getText('body').insert(0, 'remote ');
  r.remote(id, Y.encodeStateAsUpdate(r.main, before));
  assert.match(session.ytext.toString(), /remote /); assert.equal(r.updates.length, 1);
});

test('a changed policy detaches the old replica and a reset invalidates pending opens', async t => {
  const r = fixture(t), opening = r.collab.attach('Note.md');
  r.opens[0].resolve({ docId: id, requestId: 1, update: Y.encodeStateAsUpdate(r.main) });
  const old = await opening;
  let options;
  r.collab.onChange = (_state, value) => { options = value; };
  r.api.collab.state = async () => ({ ...r.collab.state, vault: { ...r.collab.state.vault, policyHash: 'second' } });
  await r.collab.refresh();
  assert.equal(r.collab.session, null); assert.equal(options.reset, true);
  old.ytext.insert(0, 'stale '); assert.equal(r.updates.length, 0);
  const pending = r.collab.attach('Note.md');
  r.reset();
  assert.equal(r.collab.canWrite('Note.md'), false);
  r.opens[1].resolve({ docId: id, requestId: 2, update: Y.encodeStateAsUpdate(r.main) });
  assert.equal(await pending, null);
});

test('failure to refresh a shared permission state does not turn the vault into an unrestricted local vault', async t => {
  const r = fixture(t);
  r.api.collab.state = async () => { throw new Error('offline IPC'); };
  await r.collab.refresh();
  assert.equal(r.collab.canWrite('Note.md'), false);
  assert.match(r.collab.permission('Note.md').reason, /Cannot read/);
});

test('a forced replica reset survives an overlapping newer state refresh', async t => {
  const r = fixture(t), replies = [];
  r.api.collab.state = () => new Promise(resolve => replies.push(resolve));
  let options;
  r.collab.onChange = (_state, value) => { options = value; };
  r.reset();
  const newer = r.collab.refresh();
  replies[1]({ ...r.collab.state, vault: { ...r.collab.state.vault, permissionsReady: true } });
  await newer;
  assert.equal(options.reset, true);
  replies[0]({ ...r.collab.state });
});

test('rebuilding a permission generation clears old-generation presence rather than leaving ghost cursors', t => {
  const r = fixture(t), remoteDoc = new Y.Doc(), remotePresence = new Awareness(remoteDoc);
  t.after(() => { remotePresence.destroy(); remoteDoc.destroy(); });
  remotePresence.setLocalState({ user: { name: 'Bob', colorIndex: 1 }, note: id, path: 'Note.md' });
  r.awareness(encodeAwarenessUpdate(remotePresence, [remotePresence.clientID]));
  assert.equal(r.collab.presence().length, 1);
  r.reset();
  assert.equal(r.collab.presence().length, 0);
});

test('detaching while an open is pending cancels it and closes only that main-process request', async t => {
  const r = fixture(t), opening = r.collab.attach('Note.md');
  r.collab.detach(); r.opens[0].resolve({ docId: id, requestId: 1, update: Y.encodeStateAsUpdate(r.main) });
  assert.equal(await opening, null); assert.equal(r.collab.session, null);
  assert.deepEqual(r.closes, [[id, 1]]);
});

test('overlapping opens retain only the newest session and scope stale closes by request', async t => {
  const r = fixture(t), first = r.collab.attach('Note.md'), second = r.collab.attach('Note.md');
  r.opens[1].resolve({ docId: id, requestId: 2, update: Y.encodeStateAsUpdate(r.main) });
  const live = await second;
  r.opens[0].resolve({ docId: id, requestId: 1, update: Y.encodeStateAsUpdate(r.main) });
  assert.equal(await first, null); assert.equal(r.collab.session, live);
  assert.deepEqual(r.closes, [[id, 1]]);
  r.collab.detach(); assert.deepEqual(r.closes, [[id, 1], [id, 2]]);
});


test('save waits for main-process acceptance before another note can replace the session', async t => {
  const r = fixture(t), opening = r.collab.attach('Note.md');
  r.opens[0].resolve({ docId: id, requestId: 30, policyHash: 'first', update: Y.encodeStateAsUpdate(r.main) });
  const session = await opening;
  let accept, flushed = false;
  r.api.collab.update = () => new Promise(resolve => { accept = resolve; });
  session.ytext.insert(7, ' pending');
  const saving = r.collab.flush().then(() => { flushed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(flushed, false);
  accept(); await saving;
  assert.equal(flushed, true);
  assert.deepEqual(r.recoveries, []);
});
