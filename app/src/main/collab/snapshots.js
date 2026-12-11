'use strict';
/*
 * Periodic sealed snapshots (plan 06 §5.8). In a vault with the Everyone scope a relay cannot read what it keeps, so it
 * cannot squash updates itself. A device that can read and write a document signs a snapshot of it — sealed, and
 * covering the places in each author's run that it includes (seqVector.js) — and sends it on; every device that receives
 * it drops the signed updates it stands in for. Those are relay caches, never a person's files.
 *
 * A document is snapshotted when it has gathered `MIN_RECORDS` signed states here, so a quiet vault sends nothing.
 */
const MIN_RECORDS = 40;
const EVERY_MS = 10 * 60 * 1000;

/** Signs and sends one snapshot per busy document this device may write. Returns the ids it did. */
async function publish(shared, min = MIN_RECORDS) {
  const runtime = shared.runtime;
  if (!runtime || runtime.closed || shared.contentLocked || !shared.permissions.everyone || !shared.permissions.ready || shared.permissions.busy || !runtime.evidence) return [];
  const done = [];
  const ids = shared.docs.live().filter(([, entry]) => entry.kind === 'text').map(([id]) => id);
  if (shared.permissions.isAdmin()) ids.push('index');
  for (const id of ids) {
    if (runtime.evidence.records(id).length < min) continue;
    try {
      const states = await runtime.exportStates(id);
      for (const { header, payload } of states) for (const peer of shared.peers) peer.queueUpdate(id, payload, header);
      if (states.length) done.push(id);
    } catch { /* not readable here (locked, or no key yet): another device will */ }
  }
  return done;
}

/** Runs `publish` on a timer for the life of the shared vault. */
function start(shared, ms = EVERY_MS) {
  const timer = setInterval(() => publish(shared).catch(() => {}), ms);
  timer.unref?.();
  return { stop: () => clearInterval(timer), publish: (min) => publish(shared, min) };
}

module.exports = { start, publish, MIN_RECORDS };
