/*
 * Live notes in a shared vault, on the window's side.
 *
 * The main process holds the real documents and the keys; an open note gets a copy here (a
 * replica Y.Doc) that the editor binds to, kept in step over `window.integra.collab`.
 * Presence comes in for the whole vault (`room`: who is here, in which note) and only the
 * people in the open note are mirrored, cleaned, into that note's own presence — which is
 * what draws their cursors.
 */
import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import { sanitizeState, colorOf, lightOf } from './presenceState.js';
import { permissionFor } from './collabPermissions.js';
import { DocumentOutbox } from './collabOutbox.js';

const FROM_MAIN = 'main';

export class Collab {
  constructor(api, { onChange, onPresence } = {}) {
    this.api = api.collab;
    this.onChange = onChange;
    this.onPresence = onPresence;
    this.state = null;
    this.session = null;
    this.room = new Awareness(new Y.Doc());
    this.room.setLocalState(null);
    if (!this.api) return;
    this.api.onRemote((docId, update) => {
      if (this.session?.docId === docId) Y.applyUpdate(this.session.doc, update, FROM_MAIN);
      else if (this.pending) {
        // Main can publish a delta before its open response reaches us. Keep the replica,
        // including pending structs, and merge the initial snapshot into it when it arrives.
        if (!this.pending.docs.has(docId)) this.pending.docs.set(docId, new Y.Doc());
        Y.applyUpdate(this.pending.docs.get(docId), update, FROM_MAIN);
      }
    });
    this.api.onAwareness((update) => this.#hear(update));
    this.api.onChanged(() => this.refresh());
    this.api.onReset?.(() => {
      if (this.state?.vault) this.state = { ...this.state, vault: { ...this.state.vault, permissionsReady: false } };
      this.onReset?.();
      const reset = this.resetReplica();
      if (reset?.then) reset.then(ok => { if (ok) this.refresh(true); });
      else if (reset) this.refresh(true);
    });
  }

  /** Whether the open vault is a shared vault running here. */
  get shared() { return Boolean(this.state?.vault && !this.state.vault.paused); }

  async refresh(forceReset = false) {
    if (!this.api) return null;
    if (forceReset) this.resetRequested = true;
    const sequence = this.refreshSequence = (this.refreshSequence || 0) + 1;
    const before = this.state;
    const previous = this.state?.vault?.policyHash;
    const state = await this.api.state().catch(() => before?.vault ? { ...before, vault: { ...before.vault, paused: 'Cannot read shared-vault permissions' } } : null);
    if (sequence !== this.refreshSequence) return this.state;
    this.state = state;
    const reset = this.resetRequested || (previous !== undefined && previous !== this.state?.vault?.policyHash);
    if (reset) {
      this.resetRequested = true;
      this.onReset?.();
      if (!await this.resetReplica()) {
        if (this.state?.vault) this.state = { ...this.state, vault: { ...this.state.vault, permissionsReady: false } };
        return this.state;
      }
      if (sequence !== this.refreshSequence) return this.state;
    }
    this.resetRequested = false;
    this.onChange?.(this.state, { reset });
    return this.state;
  }

  permission(path) { return permissionFor(this.state?.vault, path); }
  canWrite(path) { return this.permission(path).writable; }

  resetReplica() {
    const session = this.session;
    const clear = () => {
      if (this.session === session) this.detach();
      removeAwarenessStates(this.room, [...this.room.getStates().keys()], FROM_MAIN);
      this.onPresence?.(this.presence());
      return true;
    };
    return session?.pendingSends || session?.recoveryNeeded ? this.#recover(session).then(ok => ok && clear()) : clear();
  }

  #recover(session) {
    if (!session || (!session.pendingSends && !session.recoveryNeeded)) return Promise.resolve(true);
    return session.outbox.recover();
  }

  #hear(update) {
    try { applyAwarenessUpdate(this.room, update, FROM_MAIN); } catch { return; }
    this.#mirror();
    this.onPresence?.(this.presence());
  }

  /** Open a note live. Null when the vault is not shared or the note is not in it (yet). */
  async attach(path) {
    this.detach();
    if (!this.shared) return null;
    const token = this.opening, pending = { docs: new Map() };
    this.pending = pending;
    try {
      const opened = await this.api.open(path).catch(() => null);
      if (!opened || token !== this.opening) {
        if (opened) await this.api.close(opened.docId, opened.requestId).catch(() => {});
        return null;
      }
      const doc = pending.docs.get(opened.docId) || new Y.Doc();
      pending.docs.set(opened.docId, doc);
      Y.applyUpdate(doc, opened.update, FROM_MAIN);
      if (opened.awareness) { try { applyAwarenessUpdate(this.room, opened.awareness, FROM_MAIN); } catch { /* ignore */ } }
      const awareness = new Awareness(doc);
      const color = this.state?.color ?? 0;
      awareness.setLocalState({ user: { name: this.state?.alias || 'Someone', colorIndex: color, color: colorOf(color), colorLight: lightOf(color) }, note: opened.docId, path });
      doc.on('update', (update, origin) => {
        if (origin === FROM_MAIN || this.session?.doc !== doc || !this.canWrite(path)) return;
        session.outbox.changed();
      });
      awareness.on('update', ({ added, updated, removed }, origin) => {
        if (origin === FROM_MAIN) return;
        if ([...added, ...updated, ...removed].includes(awareness.clientID)) this.api.awareness(encodeAwarenessUpdate(awareness, [awareness.clientID])).catch(() => {});
      });
      const session = { docId: opened.docId, requestId: opened.requestId, policyHash: opened.policyHash,
        pendingSends: 0, pendingText: '', doc, ytext: doc.getText('body'), awareness, undoManager: new Y.UndoManager(doc.getText('body')) };
      session.outbox = new DocumentOutbox(session, { api: this.api, vector: opened.stateVector,
        canSend: () => this.session === session && this.canWrite(path),
        status: (state, detail) => { if (this.session === session) this.onDocumentState?.(state, detail); },
        recoveryFailure: error => this.onRecoveryFailure?.(error),
      });
      this.session = session;
      pending.docs.delete(opened.docId);
      this.api.awareness(encodeAwarenessUpdate(awareness, [awareness.clientID])).catch(() => {});
      this.#mirror();
      this.onPresence?.(this.presence());
      return session;
    } finally {
      if (this.pending === pending) this.pending = null;
      for (const doc of pending.docs.values()) doc.destroy();
    }
  }

  /** Wait for main-process acceptance before switching notes or reporting a save. */
  async flush() {
    const session = this.session;
    if (!session) return;
    return session.outbox.flush();
  }

  /** Close the live note: our presence leaves with it. */
  detach() {
    this.opening = (this.opening || 0) + 1;
    if (this.pending) { for (const doc of this.pending.docs.values()) doc.destroy(); this.pending.docs.clear(); this.pending = null; }
    const session = this.session;
    if (!session) return;
    this.session = null;
    session.outbox.stop();
    session.awareness.destroy(); // publishes "gone" for our cursor
    session.undoManager.destroy();
    this.api.close(session.docId, session.requestId).catch(() => {});
    session.doc.destroy();
  }

  /** The open note's people, mirrored from the room, cleaned; anyone who left it, removed. */
  #mirror() {
    const session = this.session;
    if (!session) return;
    const own = session.awareness.clientID;
    for (const [client, raw] of this.room.getStates()) {
      if (client === own) continue;
      const state = sanitizeState(raw);
      if (state && state.note === session.docId) {
        const update = encodeAwarenessUpdate(this.room, [client], new Map([[client, state]]));
        try { applyAwarenessUpdate(session.awareness, update, FROM_MAIN); } catch { /* ignore */ }
      } else if (session.awareness.getStates().has(client)) {
        removeAwarenessStates(session.awareness, [client], FROM_MAIN);
      }
    }
    for (const client of session.awareness.getStates().keys()) {
      if (client !== own && !this.room.getStates().has(client)) removeAwarenessStates(session.awareness, [client], FROM_MAIN);
    }
  }

  /** Everyone present in the vault but this window: `[{client, name, color, note}]`. */
  presence() {
    const own = this.session?.awareness.clientID;
    const out = [];
    for (const [client, raw] of this.room.getStates()) {
      const state = client !== own && sanitizeState(raw);
      if (state) out.push({ client, name: state.user.name, color: state.user.color, colorIndex: state.user.colorIndex, note: state.note, path: state.path });
    }
    return out;
  }
}
