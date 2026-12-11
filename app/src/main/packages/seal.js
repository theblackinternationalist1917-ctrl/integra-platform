'use strict';
/*
 * The optional outer seal of an Integra package (plan 00 §6): `INTEGRA-SEALED\0`, a version byte, the key kind
 * (1 = passphrase, 2 = recovery key), the Argon2id salt and limits, a 16-byte nonce prefix, then the zip's bytes as
 * XChaCha20-Poly1305 chunks of 64 KiB (nonce = prefix ‖ chunk index; associated data = index ‖ final flag), so a
 * truncated or reordered file fails instead of yielding part of a package. Streaming both ways.
 */
const sodium = require('sodium-native');
const { random, sealChunk, openChunk, zero, sealError, TAG_BYTES } = require('../sealed/crypto');

const MAGIC = Buffer.from('INTEGRA-SEALED\0');
const VERSION = 1;
const CHUNK = 64 * 1024;
const KDF = { opslimit: 3, memlimit: 64 * 1024 * 1024 };
const HEAD = MAGIC.length + 1 + 1 + 16 + 4 + 4 + 16;

function deriveKey({ passphrase, recoveryKey }, salt, kdf) {
  const out = Buffer.alloc(32);
  if (recoveryKey) { recoveryKey.copy(out); return out; }
  const word = Buffer.from(String(passphrase || '').normalize('NFKC'));
  if (!word.length) throw sealError('passphrase', 'Enter a passphrase');
  try { sodium.crypto_pwhash(out, word, salt, kdf.opslimit, kdf.memlimit, sodium.crypto_pwhash_ALG_ARGON2ID13); } finally { zero(word); }
  return out;
}

const nonceFor = (prefix, index) => { const n = Buffer.alloc(24); prefix.copy(n); n.writeBigUInt64BE(BigInt(index), 16); return n; };
const adFor = (index, final) => { const a = Buffer.alloc(9); a.writeBigUInt64BE(BigInt(index)); a[8] = final ? 1 : 0; return a; };

const isSealed = (head) => Buffer.isBuffer(head) && head.length >= MAGIC.length && head.subarray(0, MAGIC.length).equals(MAGIC);

/** A sealer: `push(bytes)` and `end()` call `write(buffer)` with sealed output, in order. */
function sealer(write, secret) {
  const salt = random(16), prefix = random(16);
  const key = deriveKey(secret, salt, KDF);
  const head = Buffer.alloc(HEAD);
  let at = 0;
  MAGIC.copy(head, at); at += MAGIC.length;
  head[at++] = VERSION; head[at++] = secret.recoveryKey ? 2 : 1;
  salt.copy(head, at); at += 16;
  head.writeUInt32BE(KDF.opslimit, at); at += 4; head.writeUInt32BE(KDF.memlimit, at); at += 4;
  prefix.copy(head, at);
  write(head);
  let pending = Buffer.alloc(0), index = 0;
  const emit = (plain, final) => { write(sealChunk(key, nonceFor(prefix, index), plain, adFor(index, final))); index += 1; };
  return {
    push(bytes) {
      pending = pending.length ? Buffer.concat([pending, bytes]) : Buffer.from(bytes);
      while (pending.length > CHUNK) { emit(pending.subarray(0, CHUNK), false); pending = pending.subarray(CHUNK); }
    },
    end() { emit(pending, true); pending = Buffer.alloc(0); zero(key); },
  };
}

/** An opener: `push(bytes)` and `end()` call `out(plain)`; throws on a wrong key, damage or truncation. */
function opener(out, secret) {
  let head = null, key = null, prefix = null, buffered = Buffer.alloc(0), index = 0, finished = false;
  const step = CHUNK + TAG_BYTES;
  const take = (cipher, final) => {
    let plain = null;
    try { plain = openChunk(key, nonceFor(prefix, index), cipher, adFor(index, final)); } catch { plain = null; }
    if (!plain) throw sealError(index === 0 ? 'key' : 'damaged', index === 0 ? 'Wrong passphrase or recovery key' : 'This package is damaged');
    index += 1; if (final) finished = true; out(plain);
  };
  return {
    kind: () => head && head[MAGIC.length + 1],
    push(bytes) {
      buffered = buffered.length ? Buffer.concat([buffered, bytes]) : Buffer.from(bytes);
      if (!head) {
        if (buffered.length < HEAD) return;
        head = buffered.subarray(0, HEAD); buffered = buffered.subarray(HEAD);
        if (!isSealed(head) || head[MAGIC.length] !== VERSION) throw sealError('format', 'Not a sealed Integra package');
        let at = MAGIC.length + 2;
        const salt = head.subarray(at, at + 16); at += 16;
        const kdf = { opslimit: head.readUInt32BE(at), memlimit: head.readUInt32BE(at + 4) }; at += 8;
        if (kdf.opslimit > 10 || kdf.memlimit > 512 * 1024 * 1024) throw sealError('format', 'Package limits out of range');
        prefix = head.subarray(at, at + 16);
        key = deriveKey(secret, salt, kdf);
      }
      // Hold back one whole chunk: the last one is the final one, known only at end().
      while (buffered.length > step) { take(buffered.subarray(0, step), false); buffered = buffered.subarray(step); }
    },
    end() {
      if (!head) throw sealError('format', 'Not a sealed Integra package');
      take(buffered, true); buffered = Buffer.alloc(0); zero(key);
      if (!finished) throw sealError('damaged', 'This package is damaged');
    },
  };
}

module.exports = { MAGIC, isSealed, sealer, opener, CHUNK };
