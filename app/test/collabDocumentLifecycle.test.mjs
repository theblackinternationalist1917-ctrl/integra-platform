import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { Collab } from '../src/renderer/js/collab.js';

async function fixture(t, update) {
  const main = new Y.Doc(); main.getText('body').insert(0, 'initial');
  const backups = [], states = [];
  const api = { onRemote() {}, onAwareness() {}, onChanged() {}, awareness: async () => {}, close: async () => {},
    open: async () => ({ docId: 'ab'.repeat(16), requestId: 1, policyHash: 'one', update: Y.encodeStateAsUpdate(main), stateVector: Y.encodeStateVector(main) }),
    update: async (_id, bytes) => { if (update) await update(main, bytes); else Y.applyUpdate(main, bytes); return { stateVector: Y.encodeStateVector(main) }; },
    recover: async (_id, text) => { backups.push(text); },
  };
  const collab = new Collab({ collab: api });
  collab.state = { vault: { permissionsReady: true, policyHash: 'one', permissions: [] } };
  collab.onDocumentState = state => states.push(state);
  const session = await collab.attach('Note.md');
  t.after(() => { collab.detach(); collab.room.destroy(); collab.room.doc.destroy(); main.destroy(); });
  return { collab, session, api, main, backups, states };
}
const settle = () => new Promise(setImmediate);

test('a rejected update is retained with later dependencies and Save reconciles every character', async t => {
  let sends = 0;
  const r = await fixture(t, (main, bytes) => { if (++sends === 1) throw new Error('temporary disk failure'); Y.applyUpdate(main, bytes); });
  r.session.ytext.insert(7, ' A'); await settle();
  r.session.ytext.insert(9, ' B'); await r.collab.flush();
  assert.equal(r.main.getText('body').toString(), 'initial A B');
  assert.equal(r.main.store.pendingStructs, null);
  assert.equal(r.states.at(-1), 'saved-local');
  assert.equal(r.session.pendingSends, 0);
});

test('retry after a lost durable receipt is idempotent', async t => {
  let sends = 0;
  const r = await fixture(t, (main, bytes) => { Y.applyUpdate(main, bytes); if (++sends === 1) throw new Error('receipt lost'); });
  r.session.ytext.insert(7, ' once'); await settle(); await r.collab.flush();
  assert.equal(r.main.getText('body').toString(), 'initial once');
  assert.equal(r.session.ytext.toString(), 'initial once');
  assert.ok(sends >= 2);
});

test('edits made while a send is in flight require their own durable receipt', async t => {
  let accept;
  const r = await fixture(t, async (main, bytes) => { if (!accept) await new Promise(resolve => { accept = resolve; }); Y.applyUpdate(main, bytes); });
  r.session.ytext.insert(7, ' first'); r.session.ytext.insert(13, ' second');
  accept(); await r.collab.flush();
  assert.equal(r.main.getText('body').toString(), 'initial first second');
  assert.equal(r.session.pendingSends, 0);
});

test('persistent refusal saves the newest recovery text and reports sharing as pending', async t => {
  const r = await fixture(t, () => { throw new Error('disk failure'); });
  for (let n = 0; n < 7; n++) { r.session.ytext.insert(r.session.ytext.length, String(n)); await settle(); }
  const result = await r.collab.flush();
  assert.equal(result.saved, 'recovery'); assert.equal(result.sharingPending, true);
  assert.equal(r.backups.at(-1), 'initial0123456');
  assert.equal(r.states.at(-1), 'recovered-local');
  assert.equal(r.main.getText('body').toString(), 'initial');
});

test('both persistence paths failing rejects Save and retains the visible replica', async t => {
  const r = await fixture(t, () => { throw new Error('disk failure'); });
  r.api.recover = async () => { throw new Error('backup failure'); };
  r.session.ytext.insert(7, ' keep'); await settle();
  await assert.rejects(r.collab.flush(), /Keep it open/);
  assert.equal(r.collab.session, r.session); assert.equal(r.session.ytext.toString(), 'initial keep');
});

test('a permission reset saves edits arriving during backup before destroying the old scope', async t => {
  const r = await fixture(t, () => new Promise(() => {}));
  let durable;
  r.api.recover = async (_id, text) => { r.backups.push(text); if (!durable) await new Promise(resolve => { durable = resolve; }); };
  r.session.ytext.insert(7, ' first');
  const reset = r.collab.resetReplica();
  r.session.ytext.insert(r.session.ytext.length, ' last'); durable();
  assert.equal(await reset, true);
  assert.equal(r.backups.at(-1), 'initial first last'); assert.equal(r.collab.session, null);
});

test('a transient failure retries without another keystroke or explicit Save', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let sends = 0;
  const r = await fixture(t, (main, bytes) => { if (++sends === 1) throw new Error('temporary failure'); Y.applyUpdate(main, bytes); });
  r.session.ytext.insert(7, ' automatic'); await settle();
  t.mock.timers.tick(500); await settle();
  assert.equal(r.main.getText('body').toString(), 'initial automatic');
  assert.equal(r.states.at(-1), 'saved-local');
});

test('a synchronous IPC failure follows the same durable recovery and retry lifecycle', async t => {
  const r = await fixture(t); const normal = r.api.update;
  r.api.update = () => { throw new Error('IPC unavailable'); };
  r.session.ytext.insert(7, ' retained'); await settle();
  assert.equal(r.backups.at(-1), 'initial retained');
  r.api.update = normal; await r.collab.flush();
  assert.equal(r.main.getText('body').toString(), 'initial retained');
});
