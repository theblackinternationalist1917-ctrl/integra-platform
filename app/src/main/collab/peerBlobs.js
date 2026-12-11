'use strict';
/*
 * Sending a media file a member asked for (peer.js BLOB_WANT).
 *
 * Not while the request is handled, but queued: one file at a time for the whole vault, since
 * each is read into memory whole (up to 200 MB) to be checked against the index's hash. Each
 * 1 MiB part is written only once the network has taken the last, so a slow member, or one who
 * asks for the same large file over and over, cannot make this Mac buffer gigabytes for it; a
 * file asked for again while it waits is sent once.
 */
const { serialQueue } = require('./privateFile');
const { BLOB_MAX } = require('./paths');
const { drained } = require('./wire');

const FILE_ID = /^[0-9a-f]{32}$/;
const HASH = /^[0-9a-f]{64}$/;
const CHUNK = 1024 * 1024;
const MAX_SENDING = 64;
const MAX_DEFERRED = 100000;

/** `send(type, header, payload)` writes a frame, returning false when the connection is full. */
function sendBlob(peer, send, { file, hash }) {
  if (!FILE_ID.test(file) || !HASH.test(hash)) throw new Error('Bad file request');
  const key = `${file}:${hash}`;
  if (peer.sending.has(key)) return;
  if (peer.sending.size >= MAX_SENDING) throw new Error('Asked for too many shared files at once');
  peer.sending.add(key);
  (peer.shared.blobSends ||= serialQueue())(() => stream(peer, send, file, hash))
    .catch((error) => peer.close(error.message))
    .finally(() => {
      peer.sending.delete(key);
      if (peer.blobWakeups.delete(key) && !peer.closed && peer.deferredBlobs.get(file) === hash)
        peer.blobAvailable(file).catch(error => peer.close(error.message));
    });
}

async function stream(peer, send, file, hash) {
  if (peer.closed) return;
  const current = () => {
    const entry = peer.shared.docs.entry(file);
    return entry?.kind === 'blob' && !entry.deleted && entry.hash === hash;
  };
  if (!peer.policy.ready || !current()) { peer.deferredBlobs.delete(file); return; }
  // A file in a folder area goes only to a member who may read it (plan 03 §5.4): asking with its id and hash is not enough.
  const entry = peer.shared.docs.entry(file);
  if ((peer.shared.permissions.areas || []).length && !require('./areaAccess').gateFor(peer.shared).canRead(peer.device, entry.path)) { peer.deferredBlobs.delete(file); return; }
  const unavailable = () => {
    if (!peer.policy.ready || !current()) return;
    if (!peer.deferredBlobs.has(file) && peer.deferredBlobs.size >= MAX_DEFERRED) throw new Error('Too many unavailable shared files requested');
    peer.deferredBlobs.set(file, hash);
  };
  const plain = await peer.shared.bridge.readBlob(file, unavailable);
  if (!peer.policy.ready || !current()) { peer.deferredBlobs.delete(file); return; }
  // Sealed under the scope its path lies in (areaTransport.sealBlob), so what crosses the wire is ciphertext; this device holds the key or it could not have read the file.
  const bytes = plain && peer.shared.runtime.transport.sealBlob(file, peer.shared.docs.entry(file), plain);
  if (!bytes) {
    // Not on this computer yet: sent when it arrives (peer.blobAvailable).
    unavailable(); return;
  }
  peer.deferredBlobs.delete(file);
  for (let offset = 0; offset < bytes.length || offset === 0; offset += CHUNK) {
    if (peer.closed || !peer.policy.ready || !current()) return;
    if (send('BLOB_PART', { file, hash, offset, total: bytes.length }, bytes.subarray(offset, offset + CHUNK)) === false) await drained(peer.conn);
    if (bytes.length === 0) break;
  }
}

/** Opens a file's received bytes and saves them. False when there is nothing to save: no longer the version asked for, or sealed under a key this device lacks (asked for again when it arrives). */
async function receivedBlob(shared, file, hash, bytes) {
  const entry = shared.docs.entry(file);
  if (!entry || entry.hash !== hash) return false;
  const opened = shared.runtime.transport.openBlob(file, entry, bytes);
  if (opened.opaque) return false;
  await shared.bridge.writeBlob(file, opened.plain);
  return true;
}

/** One part of a media file this member asked `peer` for (BLOB_WANT); the whole file is checked and saved once it is in. */
async function receiveBlobPart(peer, { file, hash, offset, total }, payload) {
  if (peer.wanted.get(file) !== hash) {
    if (peer.staleBlobWants.has(`${file}:${hash}`) || peer.shared.docs.entry(file)?.hash !== hash) return;
    throw new Error('Sent a file nobody asked for');
  }
  if (!Number.isSafeInteger(total) || total < 0 || total > BLOB_MAX + 1024) throw new Error('File too large');
  let slot = peer.incoming.get(file);
  if (!slot) {
    // One file at a time from each member (that is how files are sent): parts of several at once
    // would make this Mac hold several whole files in memory.
    if (peer.incoming.size) throw new Error('Shared files arrived interleaved');
    slot = { total, parts: [], received: 0 }; peer.incoming.set(file, slot);
  }
  if (offset !== slot.received || total !== slot.total || slot.received + payload.length > total) throw new Error('File arrived out of order');
  slot.parts.push(payload);
  slot.received += payload.length;
  if (slot.received < total) return;
  peer.incoming.delete(file);
  peer.wanted.delete(file);
  if (await receivedBlob(peer.shared, file, hash, Buffer.concat(slot.parts))) peer.emit('blob', file);
}

module.exports = { sendBlob, receivedBlob, receiveBlobPart };
