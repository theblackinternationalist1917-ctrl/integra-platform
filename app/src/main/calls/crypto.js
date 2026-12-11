'use strict';
const crypto = require('node:crypto');
const keys = require('../collab/keys');
const { checkCredential } = require('../collab/admission');
const HEX = /^[0-9a-f]{64}$/;
const MAX_MEDIA = 96 * 1024;
const MAX_MEMBERS = 64;
const domain = 'integra-call-v1';
const signed = value => Buffer.from(JSON.stringify(value));

function delegation(shared, ephemeral) {
  const body = { v: 1, vault: shared.id, epoch: shared.epoch, device: shared.device.publicKey.toString('hex'),
    ephemeral: ephemeral.publicKey.toString('hex') };
  return { ...body, signature: keys.sign(signed(body), shared.device.secretKey).toString('hex'), credential: shared.credential };
}
function verifyDelegation(cert, publicKey, config) {
  if (!cert || cert.v !== 1 || cert.vault !== config.vault || cert.epoch !== config.epoch ||
      !HEX.test(cert.device) || cert.ephemeral !== publicKey.toString('hex') || !/^[0-9a-f]{128}$/.test(cert.signature)) return false;
  const admitted = checkCredential(cert.credential, { vaultId: config.vault, adminPublicKey: config.authority ? require('../collab/authorityChain').attach(Buffer.from(config.admin), { keys: config.authority.keys.map(k => Buffer.from(k, 'hex')), heads: config.authority.heads, hashes: [], links: [] }) : Buffer.from(config.admin), device: Buffer.from(cert.device, 'hex'), grantSet: config.grantSet, vouch: config.vouchers && ((via) => config.vouchers.includes(via)) });
  if (!admitted || config.removed.includes(cert.device) || config.tickets.includes(admitted.ticket)) return false;
  const { v, vault, epoch, device, ephemeral } = cert;
  return keys.verify(Buffer.from(cert.signature, 'hex'), signed({ v, vault, epoch, device, ephemeral }), Buffer.from(device, 'hex'));
}
function headerBytes(h) {
  return signed([domain, h.source, h.generation, h.seq, h.kind, h.targets]);
}
function validHeader(h) {
  return h && HEX.test(h.source) && /^[0-9a-f]{32}$/.test(h.generation) && Number.isSafeInteger(h.seq) && h.seq > 0 &&
    ['audio', 'camera', 'screen'].includes(h.kind) && Array.isArray(h.targets) && h.targets.length > 0 && h.targets.length < MAX_MEMBERS &&
    h.targets.every(t => HEX.test(t) && t !== h.source) && new Set(h.targets).size === h.targets.length;
}
class MediaCrypto {
  constructor(pair) { this.pair = pair; this.rotate(); }
  rotate() { this.key?.fill(0); this.key = crypto.randomBytes(32); this.generation = crypto.randomBytes(16).toString('hex'); this.seq = 0; }
  encrypt(kind, targets, data) {
    if (!Buffer.isBuffer(data) || !data.length || data.length > MAX_MEDIA) throw new Error('Invalid media frame');
    const h = { source: this.pair.publicKey.toString('hex'), generation: this.generation, seq: ++this.seq, kind, targets };
    if (!validHeader(h)) throw new Error('Invalid media destination');
    const nonce = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', this.key, nonce);
    cipher.setAAD(headerBytes(h));
    const body = Buffer.concat([nonce, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
    const signature = keys.sign(Buffer.concat([headerBytes(h), body]), this.pair.secretKey);
    return { h, body: Buffer.concat([signature, body]) };
  }
  static verify(h, body) {
    return validHeader(h) && Buffer.isBuffer(body) && body.length > 92 && body.length <= MAX_MEDIA + 92 &&
      keys.verify(body.subarray(0, 64), Buffer.concat([headerBytes(h), body.subarray(64)]), Buffer.from(h.source, 'hex'));
  }
  static decrypt(h, body, key) {
    const data = body.subarray(64), cipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    cipher.setAAD(headerBytes(h)); cipher.setAuthTag(data.subarray(-16));
    return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]);
  }
  destroy() { this.key.fill(0); }
}
module.exports = { delegation, verifyDelegation, MediaCrypto, HEX, MAX_MEDIA, MAX_MEMBERS };
