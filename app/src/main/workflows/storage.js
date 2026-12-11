'use strict';
const path = require('node:path');
const { readPrivateJson, writePrivateJson, serialQueue } = require('../collab/privateFile');
const { hash, seal, open } = require('./crypto');
const LIMIT = 64 * 1024 * 1024;
class WorkflowStorage {
  constructor(dir, device) { this.dir = dir; this.device = device; this.serial = serialQueue(); }
  async open() {
    await require('./journalCommit').recover(this);
    this.data = await readPrivateJson(path.join(this.dir, 'journal.json'), 'workflow journal', LIMIT);
    this.data = { records: {}, waiting: {}, rejected: {}, operations: {}, ...this.data };
    for (const [id, packet] of Object.entries(this.data.records)) if (hash(packet) !== id) throw new Error('Damaged workflow journal');
    const local = await readPrivateJson(path.join(this.dir, 'private.json'), 'workflow private records', LIMIT);
    this.local = local.boxes ? open(local.boxes, this.device, LIMIT) : { keys: {}, learning: {}, pending: {} };
    if (!this.local) throw new Error('Cannot open this device’s workflow secrets');
    return this;
  }
  async save(guard = () => {}) {
    if (this.failed) throw new Error('Workflow journal requires recovery before more changes');
    guard();
    await writePrivateJson(path.join(this.dir, 'journal.json'), guard.data || this.data, LIMIT, guard);
  }

  async saveLocal() {
    await writePrivateJson(path.join(this.dir, 'private.json'), { boxes: seal(this.local, [this.device.publicKey.toString('hex')]) }, LIMIT);
  }
  keep(packet, guard = () => {}, publish = () => {}) {
    return require('./journalCommit').keep(this, packet, guard, publish);
  }

  async reject(packet, reason) {
    const id = hash(packet);
    if (Object.keys(this.data.rejected).length >= 2000 && !this.data.rejected[id]) throw new Error('Workflow recovery inbox is full');
    this.data.rejected[id] = { packet, reason }; await this.save();
    return { rejected: id, reason };
  }
  async operation(command, work) {
    const id = command.operationId;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(id)) throw new Error('An operation ID is required');
    const digest = hash(command), old = this.data.operations[id];
    if (old) { if (old.digest !== digest) throw new Error('Operation ID reused with different arguments'); return old.result; }
    const result = await work();
    this.data.operations[id] = { digest, result }; await this.save(); return result;
  }
}
module.exports = { WorkflowStorage, LIMIT };
