'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { writePrivateJson, readPrivateJson } = require('../collab/privateFile');
const LIMIT = 64 * 1024 * 1024;
const INTENT_LIMIT = LIMIT + require('./crypto').MAX_PACKET + 1024;
const journal = storage => path.join(storage.dir, 'journal.json');
const intent = storage => path.join(storage.dir, 'commit.json');
async function clear(storage) {
  await fs.rm(intent(storage), { force: true });
  if (process.platform !== 'win32') {
    const dir = await fs.open(storage.dir, 'r'); try { await dir.sync(); } finally { await dir.close(); }
  }
}
/** An unfinished installation always recovers the last committed journal, never a
 * record which was rejected after placement or had not reached its commit point. */
async function recover(storage) {
  const pending = await readPrivateJson(intent(storage), 'workflow commit recovery', INTENT_LIMIT);
  if (!Object.keys(pending).length) return;
  if (pending.version !== 1 || !pending.previous?.records) throw new Error('Damaged workflow commit recovery');
  const previous = pending.previous;
  if (pending.packet) {
    const id = require('./crypto').hash(pending.packet);
    previous.rejected = { ...previous.rejected, [id]: { packet: pending.packet, reason: 'Workflow save interrupted before commit' } };
  }
  await writePrivateJson(journal(storage), previous, LIMIT);
  await clear(storage);
}
async function keep(storage, packet, guard, publish) {
  const { hash } = require('./crypto'), id = hash(packet), previous = storage.data;
  const next = { ...previous, records: { ...previous.records, [id]: packet }, waiting: { ...previous.waiting } };
  delete next.waiting[id];
  const commit = guard.commit || (work => work());
  guard.data = next;
  guard.commit = install => commit(async () => {
    guard();
    try {
      await writePrivateJson(intent(storage), { version: 1, previous, packet }, INTENT_LIMIT);
      guard(); await install(); guard();
      await clear(storage); guard();
    } catch (error) {
      // The intent remains until rollback is durable. Failed rollback blocks this
      // runtime; opening it again completes recovery before accepting any records.
      try {
        await writePrivateJson(intent(storage), { version: 1, previous, packet }, INTENT_LIMIT);
        await writePrivateJson(journal(storage), previous, LIMIT); await clear(storage);
      }
      catch (rollback) { storage.failed = rollback; throw new Error('Workflow journal requires recovery before more changes'); }
      throw error;
    }
    storage.data = next;
    publish();
  });
  if (storage.failed) throw new Error('Workflow journal requires recovery before more changes');
  await storage.save(guard);
  return id;
}
module.exports = { keep, recover };
