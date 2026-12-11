'use strict';
// A case-sensitive path adapter backed by real temporary files. Physical segment
// hashes keep case/normalization-distinct names separate on a default Mac volume.
// This models filesystem semantics; it is not native Linux execution.
const fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto');
const { Vault } = require('../src/main/vault');
class PortableTestVault extends Vault {
  constructor({ labels = new Map(), byteLimit = false } = {}) { super({ hideOwnWrites: false }); this.labels = labels; this.byteLimit = byteLimit; }
  get onExternalChange() { return null; }
  set onExternalChange(fn) {}
  resolve(rel) {
    if (!rel) return super.resolve('');
    if (typeof rel !== 'string' || rel.startsWith('/') || rel.split('/').some(s => s === '..' || s === '.')) throw new Error('Invalid test filesystem path');
    const encoded = rel.split('/').map(part => {
      const ext = path.extname(part);
      const key = crypto.createHash('sha256').update(part).digest('hex') + (/^\.[a-zA-Z0-9]{1,10}$/.test(ext) ? ext.toLowerCase() : '');
      this.labels.set(key, part); return key;
    }).join('/');
    return super.resolve(encoded);
  }
  async tree(rel = '') {
    const nodes = [];
    for (const entry of await fs.readdir(this.resolve(rel), { withFileTypes: true }).catch(() => [])) {
      const name = this.labels.get(entry.name); if (!name || name.startsWith('.')) continue;
      const next = rel ? `${rel}/${name}` : name, stat = await fs.stat(this.resolve(next));
      nodes.push(entry.isDirectory() ? { kind: 'dir', path: next, children: await this.tree(next) }
        : { kind: 'file', path: next, size: stat.size, mtimeMs: stat.mtimeMs });
    }
    return nodes;
  }
  async create(rel, ...args) {
    if (this.byteLimit && rel.split('/').some(part => Buffer.byteLength(part) > 255)) throw Object.assign(new Error('ext4 component exceeds 255 bytes'), { code: 'ENAMETOOLONG' });
    return super.create(rel, ...args);
  }
  async put(rel, body) { const abs = this.resolve(rel); await fs.mkdir(path.dirname(abs), { recursive: true }); await fs.writeFile(abs, body); }
  async get(rel) { return fs.readFile(this.resolve(rel), 'utf8').catch(() => null); }
}
module.exports = { PortableTestVault };
