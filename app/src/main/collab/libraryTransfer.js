'use strict';
/*
 * Network library objects on demand (networks/content.js): LIB_WANT asks a member for one object by hash from an
 * offset; LIB_PART answers in 1 MiB parts; LIB_NONE says this member does not hold it, and the fetch moves on to
 * the next. Only members whose AUTH says `library: 1` are asked, so older builds never see these frames.
 *
 * A member serves only objects a current template of the network names, and only while its permissions are
 * settled. The receiver writes each part straight to disk and keeps the object only if its sha256 matches the
 * hash the signed index (or a manifest it names) asked for, so a member cannot slip in different bytes.
 */
const { serialQueue } = require('./privateFile');
const { drained } = require('./wire');

const HASH = /^[0-9a-f]{64}$/;
const PART = 1024 * 1024;
const IDLE_MS = 30 * 1000;
const MAX_MANIFEST = 32 * 1024 ** 2;
// peer.js closes a connection past 256 MB in 10 s; a sender stays well below that.
const PACE_BYTES = 160 * 1024 * 1024, PACE_MS = 10 * 1000;

const usable = peer => peer.libraryVersion === 1 && peer.policy?.ready && !peer.closed;
const content = () => require('../networks/libraryStore');

// --- serving ---------------------------------------------------------------------------------------------

function serve(peer, send, header) {
  if (!usable(peer)) return;
  if (!HASH.test(header?.hash) || !Number.isSafeInteger(header.offset) || header.offset < 0) throw new Error('Bad library request');
  (peer.librarySends ||= serialQueue())(() => stream(peer, send, header.hash, header.offset)).catch(error => peer.close(error.message));
}

async function stream(peer, send, hash, offset) {
  if (!usable(peer)) return;
  const shared = peer.shared, store = content().storeFor(shared);
  const blocked = require('./contentAccess').access(shared).blocked;
  const size = !blocked && (await content().referenced(shared)).has(hash) ? await store.size(hash) : null;
  if (size == null || offset > size) { send('LIB_NONE', { hash }); return; }
  store.touch(hash);
  const pace = shared.libraryPace ||= { start: Date.now(), bytes: 0 };
  for (let at = offset; at < size || (at === offset && size === offset); at += PART) {
    if (!usable(peer)) return;
    if (Date.now() - pace.start > PACE_MS) { pace.start = Date.now(); pace.bytes = 0; }
    if (pace.bytes > PACE_BYTES) { await new Promise(r => setTimeout(r, PACE_MS - (Date.now() - pace.start))); pace.start = Date.now(); pace.bytes = 0; }
    const length = Math.min(PART, size - at), bytes = length ? await store.range(hash, at, length) : Buffer.alloc(0);
    pace.bytes += bytes.length;
    if (send('LIB_PART', { hash, offset: at, total: size }, bytes) === false) await drained(peer.conn);
    if (!length) break;
  }
}

// --- fetching --------------------------------------------------------------------------------------------

function settle(peer, error) {
  const want = peer.libraryWant; if (!want) return;
  peer.libraryWant = null; clearTimeout(want.timer);
  if (error) want.reject(error); else want.resolve();
}
function arm(peer) {
  const want = peer.libraryWant; if (!want) return;
  clearTimeout(want.timer);
  want.timer = setTimeout(() => settle(peer, new Error('The member stopped sending')), IDLE_MS); want.timer.unref?.();
}

function ask(peer, store, hash, size, progress) {
  return new Promise((resolve, reject) => {
    // Claimed synchronously, so two fetches never pick the same member for different files.
    const want = peer.libraryWant = { hash, size, store, offset: 0, resolve, reject, timer: null, progress };
    arm(peer);
    store.received(hash).then(async (offset) => {
      if (peer.libraryWant !== want) return;
      if (size != null && offset > size) { await store.restart(hash); offset = 0; }
      want.offset = offset;
      peer.sendLibrary('LIB_WANT', { hash, offset });
    }).catch(error => settle(peer, error));
  });
}

async function receive(peer, header, payload) {
  const want = peer.libraryWant;
  if (!want || header?.hash !== want.hash) return; // a late part for a fetch that already moved on
  const { total, offset } = header;
  const limit = want.size ?? MAX_MANIFEST;
  if (!Number.isSafeInteger(total) || total < 0 || total > limit || (want.size != null && total !== want.size)
    || offset !== want.offset || offset + payload.length > total) { settle(peer, new Error('A library file arrived out of order')); await want.store.restart(want.hash); return; }
  want.size = total;
  if (payload.length) await want.store.append(want.hash, offset, payload);
  want.offset += payload.length; arm(peer);
  want.progress?.(want.offset, total);
  if (want.offset < total) return;
  const ok = await want.store.complete(want.hash, total);
  settle(peer, ok ? null : new Error('A library file arrived damaged'));
}

function none(peer, header) {
  if (peer.libraryWant && header?.hash === peer.libraryWant.hash) settle(peer, Object.assign(new Error('Not held'), { code: 'none' }));
}

function disconnect(peer) { settle(peer, new Error('The member disconnected')); }

/**
 * Brings one object into this device's store from whichever member holds it. `size` is known for a file (from
 * its manifest) and null for a manifest, which is then bounded and checked by hash alone.
 */
function fetch(shared, hash, size, { progress } = {}) {
  if (!HASH.test(hash)) return Promise.reject(new Error('Invalid library object'));
  const running = shared.libraryFetches ||= new Map();
  if (running.has(hash)) return running.get(hash);
  const job = (async () => {
    const store = content().storeFor(shared), tried = new Set(), end = Date.now() + 5 * 60 * 1000;
    let lastError = null;
    for (;;) {
      if (await store.size(hash) != null) return;
      const peers = [...shared.peers].filter(p => usable(p) && !tried.has(p));
      const idle = peers.find(p => !p.libraryWant);
      if (!idle) {
        if (!peers.length || Date.now() > end) {
          throw lastError?.code === 'none' || !lastError
            ? new Error('No member online has this template’s files right now. Try again when its publisher has Integra open.')
            : new Error(`This template could not be fetched: ${lastError.message}`);
        }
        await new Promise(r => setTimeout(r, 200)); continue;
      }
      tried.add(idle);
      try {
        await ask(idle, store, hash, size, progress); return;
      } catch (error) { lastError = error; }
    }
  })().finally(() => running.delete(hash));
  running.set(hash, job);
  return job;
}

module.exports = { serve, receive, none, disconnect, fetch, usable };
