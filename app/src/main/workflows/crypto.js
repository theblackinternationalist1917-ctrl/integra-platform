'use strict';
const crypto = require('node:crypto');
const keys = require('../collab/keys');
const { checkCredential } = require('../collab/admission');
const MAX_PACKET = 2 * 1024 * 1024;
const HASH = /^[0-9a-f]{64}$/;
const SIG = /^[0-9a-f]{128}$/;
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  if (value === undefined || !['string', 'number', 'boolean', 'object'].includes(typeof value)) throw new Error('Invalid signed value');
  return JSON.stringify(value);
}
const bytes = value => Buffer.from(canonical(value));
const hash = value => crypto.createHash('sha256').update(bytes(value)).digest('hex');
const sign = (value, pair) => keys.sign(bytes(value), pair.secretKey).toString('hex');
function signed(value, pair) { return { ...value, signature: sign(value, pair) }; }
function verify(value, publicKey) {
  const { signature, ...body } = value;
  if (!SIG.test(signature) || !HASH.test(publicKey) || !keys.verify(Buffer.from(signature, 'hex'), bytes(body), Buffer.from(publicKey, 'hex'))) throw new Error('Invalid workflow signature');
  return body;
}
function packet(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || bytes(raw).length > MAX_PACKET
    || raw.v !== 1 || !['manifest', 'grant', 'request', 'receipt', 'content', 'checkpoint', 'fence'].includes(raw.kind)) throw new Error('Invalid workflow packet');
  return raw;
}
// No recipient labels: a public box must not publish a task -> person/device mapping.
function seal(value, recipients) {
  const boxes = [...new Set(recipients)].map(to => keys.sealFor(bytes(value), Buffer.from(to, 'hex')).toString('base64'));
  for (let i = boxes.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [boxes[i], boxes[j]] = [boxes[j], boxes[i]]; }
  return boxes;
}
function open(boxes, device, max = MAX_PACKET) {
  if (!Array.isArray(boxes) || boxes.length > 10000 || boxes.some(b => typeof b !== 'string' || b.length > max)) throw new Error('Invalid private workflow boxes');
  for (const box of boxes) {
    const plain = keys.openSealed(Buffer.from(box, 'base64'), device);
    if (plain) { try { return JSON.parse(plain); } catch { throw new Error('Invalid private workflow record'); } }
  }
  return null;
}
function member(raw, shared) {
  verify(raw, raw.author);
  const cred = checkCredential(raw.cred, { vaultId: shared.id, adminPublicKey: shared.adminPublicKey, device: Buffer.from(raw.author, 'hex'), grantSet: shared.grantSet, vouch: shared.vouch });
  if (!cred || shared.roster.isRevoked(raw.author, cred.ticket)) throw new Error('Workflow actor is not a current member');
  return cred.creator ? 'creator' : cred.ticket;
}
function admin(raw, shared, historical = false) {
  verify(raw, raw.author);
  if (!historical) {
    member(raw, shared);
    if (!shared.permissions.isAdmin(raw.author)) throw new Error('Only administrators can establish shared requirements');
  }
}
function envelope(shared, kind, body) {
  return signed({ v: 1, kind, vault: shared.id, policy: shared.permissions.hash,
    author: shared.device.publicKey.toString('hex'), cred: shared.credential, ...body }, shared.device);
}
module.exports = { keys, hash, sign, signed, verify, packet, seal, open, member, admin, envelope, MAX_PACKET, HASH, canonical };
