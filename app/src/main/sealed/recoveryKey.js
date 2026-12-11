'use strict';
/* The recovery key as people see it: 32 bytes as base32 (RFC 4648 letters), in 13 groups of 4 characters. */
const { KEY_BYTES, sealError } = require('./crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function encode(key) {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) throw sealError('bad-key', 'A recovery key is 32 bytes');
  let bits = 0; let value = 0; let out = '';
  for (const byte of key) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) out += ALPHABET[(value << (5 - bits)) & 31];
  return out.match(/.{4}/g).join('-');
}

/** The key from what a person typed: any case, with spaces or dashes; or 64 hex digits. */
function decode(text) {
  const clean = String(text).replace(/[\s-]/g, '');
  if (/^[0-9a-fA-F]{64}$/.test(clean)) return Buffer.from(clean, 'hex');
  const upper = clean.toUpperCase();
  if (upper.length !== 52 || /[^A-Z2-7]/.test(upper)) throw sealError('bad-key', 'That is not a recovery key');
  const out = [];
  let bits = 0; let value = 0;
  for (const ch of upper) {
    value = (value << 5) | ALPHABET.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out.slice(0, KEY_BYTES));
}

module.exports = { encode, decode };
