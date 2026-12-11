import * as Y from 'yjs';

/** A main-process receipt means signed evidence is durable. Peer delivery is separate.
 * Keep the acknowledged vector unchanged on failure: the next retry includes every
 * missing dependency and deletion, including edits typed while a send was in flight. */
export class DocumentOutbox {
  constructor(session, { api, vector, canSend, status, recoveryFailure }) {
    Object.assign(this, { session, api, canSend, status, recoveryFailure });
    this.vector = vector || Y.encodeStateVector(session.doc);
    this.version = this.accepted = this.recovered = 0;
    this.running = this.backup = null;
    this.retryMs = 0;
  }
  get dirty() { return this.version > this.accepted; }
  changed() {
    this.version++;
    this.session.pendingText = this.session.ytext.toString();
    this.session.pendingSends = 1;
    this.status('saving-local');
    this.send();
  }
  send() {
    if (this.running || this.stopped || !this.dirty || !this.canSend()) return this.running;
    clearTimeout(this.timer);
    const version = this.version, vector = Y.encodeStateVector(this.session.doc);
    const update = Y.encodeStateAsUpdate(this.session.doc, this.vector);
    // Invoke immediately; publishing this promise before awaiting also orders flushes.
    let sending;
    try { sending = this.api.update(this.session.docId, update, this.session.requestId); }
    catch (error) { sending = Promise.reject(error); }
    this.running = Promise.resolve(sending).then(result => {
      this.vector = result?.stateVector || vector;
      this.accepted = version;
      this.retryMs = 0;
      this.session.pendingSends = this.dirty ? 1 : 0;
      this.session.recoveryNeeded = false;
      if (!this.stopped) this.status(this.dirty ? 'saving-local' : 'saved-local');
    }, async error => {
      this.error = error;
      this.session.recoveryNeeded = true;
      await this.recover();
    }).finally(() => {
      this.running = null;
      if (!this.dirty || this.stopped) return;
      if (this.accepted >= version) this.send();
      else {
        this.retryMs = Math.min(this.retryMs ? this.retryMs * 2 : 500, 10000);
        this.timer = setTimeout(() => this.send(), this.retryMs);
        this.timer.unref?.();
      }
    });
    return this.running;
  }
  async recover() {
    if (this.backup) await this.backup;
    if (!this.dirty || this.recovered >= this.version) return true;
    const work = async () => {
      while (this.dirty && this.recovered < this.version) {
        const version = this.version, text = this.session.pendingText;
        try {
          await this.api.recover(this.session.docId, text, this.session.requestId, this.session.policyHash, this.snapshot || Y.encodeStateAsUpdate(this.session.doc));
          this.recovered = version;
        } catch (error) {
          if (!this.stopped) { this.status('error', error.message); this.recoveryFailure?.(error); }
          return false;
        }
      }
      if (!this.stopped && this.dirty) this.status('recovered-local');
      return true;
    };
    this.backup = work();
    try { return await this.backup; } finally { this.backup = null; }
  }
  async flush() {
    clearTimeout(this.timer);
    await this.running;
    if (this.dirty && !this.stopped) await this.send();
    if (this.dirty && !await this.recover()) throw new Error('Could not save this shared note. Keep it open and try again.');
    return { saved: this.dirty ? 'recovery' : 'journal', sharingPending: this.dirty };
  }
  stop() {
    if (this.dirty) this.snapshot = Y.encodeStateAsUpdate(this.session.doc);
    this.stopped = true;
    clearTimeout(this.timer);
    // A direct detach (vault change/reset) still preserves the latest unsent text.
    if (this.dirty) this.recover();
  }
}
