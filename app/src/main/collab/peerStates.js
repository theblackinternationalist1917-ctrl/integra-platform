'use strict';
const { stateHash, MAX_STATE_BYTES } = require('./signedState');
const CHUNK = 1024 * 1024;
const SINGLE = 7 * 1024 * 1024;

/** Large checkpoints retain the exact original signature across bounded chunks. No
 * Yjs update is applied until all bytes match that signature and the current policy. */
class PeerStates {
  constructor(peer, send, apply) {
    Object.assign(this, { peer, send, apply }); this.incoming = null;
  }

  publish(type, header, payload) {
    if (!this.peer.policy.ready || header.policy !== this.peer.shared.permissions.hash) return;
    if (payload.length > MAX_STATE_BYTES) throw new Error('Signed shared state is too large');
    if (payload.length <= SINGLE) {
      this.send(type, type === 'SYNC2' ? { doc: header.doc, state: header } : { state: header }, payload);
      return;
    }
    for (let offset = 0; offset < payload.length; offset += CHUNK) {
      this.send('STATE_PART', { state: header, sync: type === 'SYNC2', offset, total: payload.length }, payload.subarray(offset, offset + CHUNK));
    }
  }

  async part({ state, sync, offset, total }, payload) {
    if (!this.peer.policy.ready || typeof sync !== 'boolean') throw new Error('Signed state arrived without an agreed policy');
    if (state?.policy !== this.peer.shared.permissions.hash) throw new Error('Signed state uses an old vault policy');
    this.peer.shared.verifyStateHeader(state);
    if (!Number.isSafeInteger(total) || total <= 0 || total > MAX_STATE_BYTES || !payload.length || payload.length > CHUNK) {
      throw new Error('Signed shared state is too large');
    }
    const identity = JSON.stringify(state);
    if (!this.incoming) this.incoming = { state, identity, sync, total, parts: [], received: 0 };
    const slot = this.incoming;
    if (slot.identity !== identity || slot.sync !== sync || slot.total !== total || slot.received !== offset
        || slot.received + payload.length > total) throw new Error('Signed shared state arrived out of order');
    slot.parts.push(payload); slot.received += payload.length;
    if (slot.received !== total) return;
    this.incoming = null;
    const bytes = Buffer.concat(slot.parts);
    if (stateHash(bytes) !== state.hash) throw new Error('Signed shared state arrived damaged');
    await this.apply(state, bytes);
  }

  policyChanged() {
    if (!this.peer.shared.permissions.ready || this.peer.shared.permissions.busy
      || this.incoming?.state.policy !== this.peer.shared.permissions.hash) this.incoming = null;
  }
  close() { this.incoming = null; }
}

module.exports = { PeerStates };
