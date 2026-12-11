'use strict';
/*
 * Unified Encrypted Content-Addressed Store (CAS).
 * Replaces base64-in-Yjs and template-only transfers: EVERY binary file, PDF, .docx,
 * network drop, .integra-widget, skill, and LoRA delta lives here as 1 MiB encrypted chunks.
 * Supports ciphertext-only storage (Blind Seed Peers) and parallel multi-peer chunk fetch.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { hashBytes, generateSymmetricKey, sealChunk, openChunk } = require('./crypto');

const CHUNK_SIZE = 1024 * 1024; // 1 MiB
const HEX64 = /^[0-9a-f]{64}$/;
const hashPlaintext = bytes => hashBytes(bytes, 'integra:cas:plain:v2');

function assertHash(h) {
  if (typeof h !== 'string' || !HEX64.test(h)) throw new Error('Invalid CAS chunk hash');
  return h;
}

class CasStore {
  /** @param {string} rootDir - Dedicated CAS directory (never a vault root). */
  constructor(rootDir, { chunkSize = CHUNK_SIZE } = {}) {
    this.rootDir = path.resolve(rootDir);
    this.chunkSize = chunkSize;
    this.pins = new Set();
  }

  #chunkPath(hash) {
    assertHash(hash);
    return path.join(this.rootDir, 'chunks', hash.slice(0, 2), hash);
  }

  async open() {
    await fs.mkdir(path.join(this.rootDir, 'chunks'), { recursive: true, mode: 0o700 });
    return this;
  }

  async has(cipherHash) {
    try {
      await fs.access(this.#chunkPath(cipherHash));
      return true;
    } catch {
      return false;
    }
  }

  /** Store already-encrypted chunk bytes verbatim (Blind Seed Peer & replication path). */
  async putCipherChunk(cipherBytes, expectedHash = null) {
    const buf = Buffer.isBuffer(cipherBytes) ? cipherBytes : Buffer.from(cipherBytes);
    const actual = hashBytes(buf, 'integra:cas:chunk:v2');
    if (expectedHash && assertHash(expectedHash) !== actual) {
      throw new Error('CAS chunk hash mismatch');
    }
    const target = this.#chunkPath(actual);
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    try {
      await fs.access(target);
    } catch {
      const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmp, buf, { mode: 0o600 });
      await fs.rename(tmp, target);
    }
    return actual;
  }

  /** Retrieve raw encrypted chunk bytes (verifying integrity on read). */
  async getCipherChunk(cipherHash) {
    const h = assertHash(cipherHash);
    const buf = await fs.readFile(this.#chunkPath(h));
    if (hashBytes(buf, 'integra:cas:chunk:v2') !== h) {
      throw new Error(`CAS chunk integrity check failed: ${h}`);
    }
    return buf;
  }

  /**
   * Chunk, encrypt, and store arbitrary plaintext bytes.
   * Returns a compact descriptor referencing encrypted chunk hashes + object key.
   */
  async putBytes(plaintext, { key = null, aadPrefix = '' } = {}) {
    const pt = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext);
    const objKey = key ? (Buffer.isBuffer(key) ? key : Buffer.from(key, 'hex')) : generateSymmetricKey();
    const plaintextHash = hashPlaintext(pt);
    const chunks = [];
    const total = pt.length === 0 ? 1 : Math.ceil(pt.length / this.chunkSize);
    for (let i = 0; i < total; i += 1) {
      const slice = pt.subarray(i * this.chunkSize, (i + 1) * this.chunkSize);
      const aad = `${aadPrefix}:${i}`;
      const sealed = sealChunk(slice, objKey, aad);
      const cipherHash = await this.putCipherChunk(sealed);
      chunks.push({ index: i, cipherHash, cipherBytes: sealed.length, plainBytes: slice.length });
    }
    return {
      version: 2,
      plaintextHash,
      size: pt.length,
      chunkSize: this.chunkSize,
      aadPrefix,
      keyHex: objKey.toString('hex'),
      chunks,
    };
  }

  /** Decrypt and reassemble bytes from a descriptor, checking full-object plaintext hash. */
  async getBytes(descriptor, keyOverride = null) {
    const keyHex = keyOverride || descriptor.keyHex;
    if (!keyHex) throw new Error('Missing object decryption key');
    const parts = [];
    for (const chunk of descriptor.chunks) {
      const sealed = await this.getCipherChunk(chunk.cipherHash);
      const aad = `${descriptor.aadPrefix || ''}:${chunk.index}`;
      parts.push(openChunk(sealed, keyHex, aad));
    }
    const out = Buffer.concat(parts);
    if (descriptor.plaintextHash && hashPlaintext(out) !== descriptor.plaintextHash) {
      throw new Error('Reassembled CAS object failed plaintext hash verification');
    }
    return out;
  }

  pin(cipherHash) { this.pins.add(assertHash(cipherHash)); }
  unpin(cipherHash) { this.pins.delete(assertHash(cipherHash)); }

  async listHashes() {
    const base = path.join(this.rootDir, 'chunks');
    const out = [];
    let buckets = [];
    try { buckets = await fs.readdir(base); } catch { return out; }
    for (const b of buckets) {
      const entries = await fs.readdir(path.join(base, b)).catch(() => []);
      for (const name of entries) if (HEX64.test(name)) out.push(name);
    }
    return out.sort();
  }

  /**
   * Parallel multi-peer chunk fetch with round-robin striping and failover.
   * Each peer adapter provides `{ id, hasChunk(hash) -> Promise<bool>, fetchChunk(hash) -> Promise<Buffer> }`.
   */
  async fetchFromPeers(chunks, peers, { concurrency = 4 } = {}) {
    const missing = [];
    for (const c of chunks) {
      const h = typeof c === 'string' ? c : c.cipherHash;
      if (!(await this.has(h))) missing.push(assertHash(h));
    }
    if (!missing.length) return { fetched: 0, total: chunks.length };
    if (!peers.length) throw new Error('No online peers available to fetch missing CAS chunks');

    let cursor = 0;
    let fetched = 0;
    const worker = async (slot) => {
      while (true) {
        const idx = cursor++;
        if (idx >= missing.length) return;
        const hash = missing[idx];
        let done = false;
        // Start from a striped peer offset so chunks pull in parallel across peers.
        for (let attempt = 0; attempt < peers.length; attempt += 1) {
          const peer = peers[(slot + idx + attempt) % peers.length];
          try {
            if (peer.hasChunk && !(await peer.hasChunk(hash))) continue;
            const bytes = await peer.fetchChunk(hash);
            if (!bytes) continue;
            await this.putCipherChunk(bytes, hash);
            fetched += 1;
            done = true;
            break;
          } catch {
            // Try next peer holding this verified chunk hash.
          }
        }
        if (!done) throw new Error(`No online peer could supply verified CAS chunk ${hash.slice(0, 12)}`);
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, missing.length) }, (_, i) => worker(i));
    await Promise.all(workers);
    return { fetched, total: chunks.length };
  }
}

module.exports = { CasStore, CHUNK_SIZE, hashPlaintext };
