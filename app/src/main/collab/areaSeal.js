'use strict';
/*
 * What travels or rests for a folder area is sealed under the area's key (plan 03 §5.4): XChaCha20-Poly1305, the nonce
 * random, and the area, its epoch and what the bytes are for (a document id, a path record's id) bound in as associated
 * data — so a sealed update cannot be replayed as another document's, or under another epoch, and opens only to a device
 * holding that epoch's key (areas.js openKey). A relay that cannot open one still has everything it needs to pass it on:
 * the area, the epoch and the size are in the clear; the words, file names and folders are not.
 *
 *   bytes    `IAS1` · epoch (1 byte) · area (16 bytes) · nonce (24) · ciphertext        (note updates, snapshots, blobs)
 *   record   { sealed: 1, a, e, n, c }  base64 fields                                     (index path records)
 */
const sodium = require('sodium-native');

const MAGIC = Buffer.from('IAS1');
const NONCE = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
const TAG = sodium.crypto_aead_xchacha20poly1305_ietf_ABYTES;
const HEAD = MAGIC.length + 1 + 16 + NONCE;
const AREA = /^[0-9a-f]{32}$/;
const B64 = /^[A-Za-z0-9+/]+=*$/;
const MAX_SEALED = 40 * 1024 * 1024;
const MAX_SEALED_BLOB = 200 * 1024 * 1024 + 1024; // a media file (paths.js BLOB_MAX) plus the seal's own bytes

const aad = (area, epoch, context) => Buffer.from(JSON.stringify(['integra/areaseal/v1', area, epoch, String(context)]));
function box(key, area, epoch, context, plain) {
  if (!Buffer.isBuffer(key) || key.length !== 32 || !AREA.test(area) || !Number.isSafeInteger(epoch) || epoch < 0 || epoch > 63) throw new Error('Invalid area seal');
  const nonce = Buffer.alloc(NONCE), out = Buffer.alloc(plain.length + TAG);
  sodium.randombytes_buf(nonce);
  sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(out, plain, aad(area, epoch, context), null, nonce, key);
  return { nonce, out };
}
function unbox(key, area, epoch, context, nonce, sealed) {
  if (!key || sealed.length <= TAG || nonce.length !== NONCE) return null;
  const out = Buffer.alloc(sealed.length - TAG);
  try { sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(out, null, sealed, aad(area, epoch, context), nonce, key); } catch { return null; }
  return out;
}

const sealBytes = (key, area, epoch, context, plain) => {
  const { nonce, out } = box(key, area, epoch, context, Buffer.from(plain));
  return Buffer.concat([MAGIC, Buffer.from([epoch]), Buffer.from(area, 'hex'), nonce, out]);
};
/** What the clear part of sealed bytes says — `{area, epoch}` — or null when these are not area-sealed bytes. */
function peek(bytes, max = MAX_SEALED) {
  if (!Buffer.isBuffer(bytes) || bytes.length <= HEAD + TAG || bytes.length > max || !bytes.subarray(0, 4).equals(MAGIC)) return null;
  return { area: bytes.subarray(5, 21).toString('hex'), epoch: bytes[4] };
}
/** The plain bytes, or null: wrong key, wrong context, changed bytes. `keyFor(area, epoch)` is the device's key or null. */
function openBytes(keyFor, context, bytes, max = MAX_SEALED) {
  const head = peek(bytes, max);
  const key = head && keyFor(head.area, head.epoch);
  return key ? unbox(key, head.area, head.epoch, context, bytes.subarray(21, HEAD), bytes.subarray(HEAD)) : null;
}

const sealRecord = (key, area, epoch, context, value) => {
  const { nonce, out } = box(key, area, epoch, context, Buffer.from(JSON.stringify(value)));
  return { sealed: 1, a: area, e: epoch, n: nonce.toString('base64'), c: out.toString('base64') };
};
const isSealedRecord = (r) => Boolean(r && typeof r === 'object' && !Array.isArray(r) && r.sealed === 1 && Object.keys(r).length === 5
  && AREA.test(r.a) && Number.isSafeInteger(r.e) && r.e >= 0 && r.e < 64 && typeof r.n === 'string' && B64.test(r.n) && typeof r.c === 'string' && B64.test(r.c) && r.c.length <= 64 * 1024);
function openRecord(keyFor, context, raw) {
  if (!isSealedRecord(raw)) return null;
  const key = keyFor(raw.a, raw.e), plain = key && unbox(key, raw.a, raw.e, context, Buffer.from(raw.n, 'base64'), Buffer.from(raw.c, 'base64'));
  if (!plain) return null;
  try { return JSON.parse(plain.toString('utf8')); } catch { return null; }
}

module.exports = { sealBytes, openBytes, peek, sealRecord, openRecord, isSealedRecord, MAX_SEALED, MAX_SEALED_BLOB };
