'use strict';
/*
 * Cryptographic primitives for Integra's clean-slate Fractal Mesh.
 * Uses sodium-native exclusively: Ed25519 signatures, BLAKE2b-256 content addressing,
 * XChaCha20-Poly1305 AEAD for chunks, and X25519 sealed boxes for per-area key wrapping.
 */
const sodium = require('sodium-native');

const HASH_BYTES = 32;
const KEY_BYTES = sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES;
const NONCE_BYTES = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
const ABYTES = sodium.crypto_aead_xchacha20poly1305_ietf_ABYTES;

/** Deterministic canonical JSON (sorted object keys, recursive) for signing and hashing. */
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

function hashBytes(buf, context = null) {
  const input = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const out = Buffer.alloc(HASH_BYTES);
  if (context) {
    const key = Buffer.alloc(HASH_BYTES);
    sodium.crypto_generichash(key, Buffer.from(String(context), 'utf8'));
    sodium.crypto_generichash(out, input, key);
  } else {
    sodium.crypto_generichash(out, input);
  }
  return out.toString('hex');
}

function hashObject(obj, context = null) {
  return hashBytes(Buffer.from(canonicalJson(obj), 'utf8'), context);
}

function randomBytes(n) {
  const b = Buffer.alloc(n);
  sodium.randombytes_buf(b);
  return b;
}

/** Generate an Ed25519 signing identity + derived X25519 encryption keypair. */
function generateIdentity() {
  const publicKey = Buffer.alloc(sodium.crypto_sign_PUBLICKEYBYTES);
  const secretKey = Buffer.alloc(sodium.crypto_sign_SECRETKEYBYTES);
  sodium.crypto_sign_keypair(publicKey, secretKey);
  const boxPublicKey = Buffer.alloc(sodium.crypto_box_PUBLICKEYBYTES);
  const boxSecretKey = Buffer.alloc(sodium.crypto_box_SECRETKEYBYTES);
  sodium.crypto_sign_ed25519_pk_to_curve25519(boxPublicKey, publicKey);
  sodium.crypto_sign_ed25519_sk_to_curve25519(boxSecretKey, secretKey);
  return {
    publicKey: publicKey.toString('hex'),
    secretKey: secretKey.toString('hex'),
    boxPublicKey: boxPublicKey.toString('hex'),
    boxSecretKey: boxSecretKey.toString('hex'),
  };
}

function ed25519PkToBox(edPkHex) {
  const out = Buffer.alloc(sodium.crypto_box_PUBLICKEYBYTES);
  sodium.crypto_sign_ed25519_pk_to_curve25519(out, Buffer.from(edPkHex, 'hex'));
  return out;
}

function signEnvelope(payload, secretKeyHex, publicKeyHex) {
  const body = { ...payload, signer: publicKeyHex };
  delete body.signature;
  const msg = Buffer.from(canonicalJson(body), 'utf8');
  const sig = Buffer.alloc(sodium.crypto_sign_BYTES);
  sodium.crypto_sign_detached(sig, msg, Buffer.from(secretKeyHex, 'hex'));
  return { ...body, signature: sig.toString('hex') };
}

function verifyEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object') return false;
  if (typeof envelope.signer !== 'string' || !/^[0-9a-f]{64}$/.test(envelope.signer)) return false;
  if (typeof envelope.signature !== 'string' || !/^[0-9a-f]{128}$/.test(envelope.signature)) return false;
  const { signature, ...body } = envelope;
  const msg = Buffer.from(canonicalJson(body), 'utf8');
  return sodium.crypto_sign_verify_detached(
    Buffer.from(signature, 'hex'),
    msg,
    Buffer.from(envelope.signer, 'hex'),
  );
}

function generateSymmetricKey() {
  return randomBytes(KEY_BYTES);
}

/** Encrypt a chunk with XChaCha20-Poly1305, prepending its 24-byte nonce. */
function sealChunk(plaintext, keyBuf, aad = '') {
  const pt = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext);
  const key = Buffer.isBuffer(keyBuf) ? keyBuf : Buffer.from(keyBuf, 'hex');
  const nonce = randomBytes(NONCE_BYTES);
  const ct = Buffer.alloc(pt.length + ABYTES);
  const ad = aad ? Buffer.from(String(aad), 'utf8') : null;
  sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(ct, pt, ad, null, nonce, key);
  return Buffer.concat([nonce, ct]);
}

function openChunk(sealedBuf, keyBuf, aad = '') {
  const sealed = Buffer.isBuffer(sealedBuf) ? sealedBuf : Buffer.from(sealedBuf);
  if (sealed.length < NONCE_BYTES + ABYTES) throw new Error('Corrupt encrypted chunk');
  const key = Buffer.isBuffer(keyBuf) ? keyBuf : Buffer.from(keyBuf, 'hex');
  const nonce = sealed.subarray(0, NONCE_BYTES);
  const ct = sealed.subarray(NONCE_BYTES);
  const pt = Buffer.alloc(ct.length - ABYTES);
  const ad = aad ? Buffer.from(String(aad), 'utf8') : null;
  const ok = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(pt, null, ct, ad, nonce, key);
  if (!ok) throw new Error('Encrypted chunk failed authentication');
  return pt;
}

/** Wrap a 32-byte symmetric key for a recipient's Ed25519 public key (sealed box). */
function wrapKeyForPeer(keyBuf, recipientEd25519PkHex) {
  const key = Buffer.isBuffer(keyBuf) ? keyBuf : Buffer.from(keyBuf, 'hex');
  const boxPk = ed25519PkToBox(recipientEd25519PkHex);
  const sealed = Buffer.alloc(key.length + sodium.crypto_box_SEALBYTES);
  sodium.crypto_box_seal(sealed, key, boxPk);
  return sealed.toString('hex');
}

function unwrapKeyForPeer(wrappedHex, identity) {
  const sealed = Buffer.from(wrappedHex, 'hex');
  if (sealed.length < sodium.crypto_box_SEALBYTES) throw new Error('Invalid wrapped key');
  const out = Buffer.alloc(sealed.length - sodium.crypto_box_SEALBYTES);
  const ok = sodium.crypto_box_seal_open(
    out,
    sealed,
    Buffer.from(identity.boxPublicKey, 'hex'),
    Buffer.from(identity.boxSecretKey, 'hex'),
  );
  if (!ok) throw new Error('Unable to unwrap key for this device');
  return out;
}

module.exports = {
  HASH_BYTES,
  KEY_BYTES,
  canonicalJson,
  hashBytes,
  hashObject,
  randomBytes,
  generateIdentity,
  signEnvelope,
  verifyEnvelope,
  generateSymmetricKey,
  sealChunk,
  openChunk,
  wrapKeyForPeer,
  unwrapKeyForPeer,
};
