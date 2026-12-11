'use strict';
/*
 * Sealed serving while locked (plan 06 §5.8, plan 03 §5.4). When the app is locked, a shared vault that has the Everyone
 * scope keeps relaying for its members but reads nothing: it holds no content key, loads no note, and treats every note
 * state the way a member without access to a folder does — checks the signature, keeps the ciphertext as signed evidence,
 * passes it on, applies it nowhere. The index (names of nothing, roles, key wraps only this device can open) stays loaded
 * so the policy can still be followed.
 *
 * It applies only where the wire is sealed. In a vault without the scope, note states travel readable and a relay has to
 * hold them to answer a peer, so such a vault serves as it always did.
 *
 * `shared.contentLocked` is set by the service (serviceLock.js) before the vault opens, and flips only by reopening the
 * vault: the old object, its documents and the keys it held are discarded, never edited in place.
 */
const Y = require('yjs');

const NOTE = /^[0-9a-f]{32}$/;

/** Whether this vault is serving sealed right now. */
const engaged = (shared) => shared.contentLocked === true && Boolean(shared.permissions?.everyone);
/** Whether `docId` is a note this vault must relay without opening. */
const relayOnly = (shared, docId) => docId !== 'index' && NOTE.test(docId) && engaged(shared);

/** What a peer handler is given in place of a note it may not open: empty, shared, never written to or stored. */
const stand = new Y.Doc({ guid: 'sealed-serving' });

module.exports = { engaged, relayOnly, stand };
