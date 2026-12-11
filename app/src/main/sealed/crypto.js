'use strict';
/*
 * The primitives of the sealed format (docs/ENCRYPTED_VAULT_FORMAT.md): XChaCha20-Poly1305 for
 * everything, BLAKE2b for key tags and derivations. Nothing else in the sealed code calls
 * libsodium directly, so the format stays small enough to re-implement (tools/integra-unseal).
 */
const sodium = require('sodium-native');

const KEY_BYTES = 32;
const NONCE_BYTES = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES; // 24
const TAG_BYTES = sodium.crypto_aead_xchacha20poly1305_ietf_ABYTES; // 16

/** Random bytes. Tests replace this to make the format reproducible (`setRandom`). */
let fill = (buffer) => sodium.randombytes_buf(buffer);
const random = (n) => { const out = Buffer.alloc(n); fill(out); return out; };
const setRandom = (fn) => { fill = fn || ((buffer) => sodium.randombytes_buf(buffer)); };

function checkKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) throw sealError('bad-key', 'A key must be 32 bytes');
}

function sealError(code, message) {
  return Object.assign(new Error(message), { code });
}

/** `plain` as one XChaCha20-Poly1305 message with a fresh random nonce: nonce ‖ ciphertext ‖ tag. */
function seal(key, plain, ad = Buffer.alloc(0)) {
  checkKey(key);
  const nonce = random(NONCE_BYTES);
  const out = Buffer.alloc(NONCE_BYTES + plain.length + TAG_BYTES);
  nonce.copy(out);
  sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(out.subarray(NONCE_BYTES), plain, ad, null, nonce, key);
  return out;
}

/** The inverse of `seal`; throws `{ code: 'auth' }` if the key, the data or the context is wrong. */
function open(key, box, ad = Buffer.alloc(0)) {
  checkKey(key);
  if (!Buffer.isBuffer(box) || box.length < NONCE_BYTES + TAG_BYTES) throw sealError('auth', 'Sealed data is too short');
  const out = Buffer.alloc(box.length - NONCE_BYTES - TAG_BYTES);
  try {
    sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(out, null, box.subarray(NONCE_BYTES), ad, box.subarray(0, NONCE_BYTES), key);
  } catch { throw sealError('auth', 'Sealed data could not be opened'); }
  return out;
}

/** One chunk with an explicit nonce (the object format derives it from a prefix and an index). */
function sealChunk(key, nonce, plain, ad) {
  const out = Buffer.alloc(plain.length + TAG_BYTES);
  sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(out, plain, ad, null, nonce, key);
  return out;
}

function openChunk(key, nonce, cipher, ad) {
  if (cipher.length < TAG_BYTES) throw sealError('auth', 'Chunk is too short');
  const out = Buffer.alloc(cipher.length - TAG_BYTES);
  try {
    sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(out, null, cipher, ad, nonce, key);
  } catch { throw sealError('auth', 'Chunk could not be opened'); }
  return out;
}

/** BLAKE2b-256 of the parts, optionally keyed (a key must be 16 to 64 bytes). */
function hash(parts, key = null) {
  const out = Buffer.alloc(32);
  sodium.crypto_generichash(out, Buffer.concat([].concat(parts).map((p) => Buffer.from(p))), key);
  return out;
}

/** A short public label for a key, so a reader picks the right one without trying all of them. */
const keyTag = (key) => hash(['integra/keytag/v1'], key).subarray(0, 8);

const zero = (buffer) => { if (Buffer.isBuffer(buffer)) sodium.sodium_memzero(buffer); };

module.exports = { KEY_BYTES, NONCE_BYTES, TAG_BYTES, random, setRandom, seal, open, sealChunk, openChunk, hash, keyTag, zero, sealError };
