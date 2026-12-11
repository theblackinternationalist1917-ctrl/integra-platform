'use strict';
/* Original signed states are retained for relaying and catch-up. A synthesized merged
 * Yjs snapshot has no authorship evidence, so it may only replace these records when
 * the caller supplies a separately authorized signed checkpoint. */
const path = require('node:path');
const fs = require('node:fs/promises');
const { readPrivateJson, writePrivateJson, serialQueue } = require('./privateFile');
const { validHeader, stateHash, MAX_STATE_BYTES } = require('./signedState');
const { DOC_ID } = require('./store');
const seqVector = require('./seqVector');

const DEFAULT_BYTES = 96 * 1024 * 1024;
const DEFAULT_ENTRIES = 100000;
const copy = record => ({ header: JSON.parse(JSON.stringify(record.header)), payload: Buffer.from(record.payload) });
const identity = record => `${record.header.policy}:${record.header.author}:${record.header.sig}`;

class StateEvidence {
  constructor(dir, { maxBytes = DEFAULT_BYTES, maxEntries = DEFAULT_ENTRIES } = {}) {
    Object.assign(this, { dir, maxBytes, maxEntries });
    this.docs = new Map(); this.bytes = 0; this.count = 0; this.queue = serialQueue();
  }

  #file(docId) {
    if (!DOC_ID.test(docId)) throw new Error('Invalid signed-state document');
    return path.join(this.dir, `${docId}.json`);
  }

  #record(header, payload) {
    validHeader(header);
    const bytes = Buffer.from(payload);
    if (bytes.length > MAX_STATE_BYTES || stateHash(bytes) !== header.hash) throw new Error('Signed-state evidence is damaged');
    return { header: JSON.parse(JSON.stringify(header)), payload: bytes };
  }

  #size(record) { return Buffer.byteLength(JSON.stringify(record.header)) + record.payload.length; }
  #account(records) { return records.reduce((size, record) => size + this.#size(record), 0); }

  async open() {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const files = await fs.readdir(this.dir);
    for (const file of files) {
      if (!file.endsWith('.json') || !DOC_ID.test(file.slice(0, -5))) continue;
      const docId = file.slice(0, -5);
      const saved = await readPrivateJson(this.#file(docId), 'signed-state evidence', Math.ceil(this.maxBytes * 1.5));
      if (!Array.isArray(saved.states)) throw new Error('Invalid signed-state evidence');
      const records = saved.states.map(record => {
        if (!record || typeof record.payload !== 'string' || record.payload.length > Math.ceil(MAX_STATE_BYTES * 1.4)) throw new Error('Invalid signed-state evidence');
        const value = this.#record(record.header, Buffer.from(record.payload, 'base64'));
        if (value.header.doc !== docId) throw new Error('Signed-state evidence belongs to another document');
        return value;
      });
      const size = this.#account(records);
      if (this.bytes + size > this.maxBytes || this.count + records.length > this.maxEntries) throw new Error('Signed-state evidence limit reached');
      this.docs.set(docId, records); this.bytes += size; this.count += records.length;
    }
    return this;
  }

  records(docId, policyHash = null) {
    return (this.docs.get(docId) || []).filter(record => policyHash === null || record.header.policy === policyHash).map(copy);
  }

  /** Persist before publishing. A failure leaves memory unchanged, so later retries do
   * not mistake a record that was never saved for durable evidence. */
  remember(header, payload) {
    const record = this.#record(header, payload);
    return this.queue(async () => {
      const previous = this.docs.get(header.doc) || [];
      if (previous.some(old => identity(old) === identity(record))) return false;
      // A snapshot that stands in for earlier states (seqVector.js) lets this device drop them: a relay's cache, not anyone's file.
      const next = [...previous.filter((old) => !seqVector.supersededBy(record.header, old)), record];
      await this.#replace(header.doc, next);
      return true;
    });
  }

  replace(docId, policyHash, states) {
    const records = states.map(record => this.#record(record.header, record.payload));
    if (records.some(record => record.header.doc !== docId || record.header.policy !== policyHash)) throw new Error('Wrong signed-state checkpoint scope');
    return this.queue(() => this.#replace(docId, records));
  }

  async #replace(docId, records) {
    const previous = this.docs.get(docId) || [], previousBytes = this.#account(previous), nextBytes = this.#account(records);
    if (this.bytes - previousBytes + nextBytes > this.maxBytes || this.count - previous.length + records.length > this.maxEntries) {
      throw new Error('Signed-state evidence limit reached; an administrator checkpoint is needed');
    }
    await writePrivateJson(this.#file(docId), { states: records.map(record => ({ header: record.header, payload: record.payload.toString('base64') })) }, Math.ceil(this.maxBytes * 1.5));
    this.docs.set(docId, records); this.bytes += nextBytes - previousBytes; this.count += records.length - previous.length;
  }

  flush() { return this.queue(() => {}); }
  close() { return this.flush(); }
}

module.exports = { StateEvidence };
