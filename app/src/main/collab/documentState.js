'use strict';
const crypto = require('node:crypto');
const Y = require('yjs');
const hashOf = bytes => crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32);
// Full updates carry delete sets and pending state as well as insertion clocks.
// The prefix also forces reconciliation with older vector-only peers/manifests.
const documentState = doc => `state2:${hashOf(Y.encodeStateAsUpdate(doc))}`;
const empty = new Y.Doc();
const EMPTY = documentState(empty), LEGACY_EMPTY = hashOf(Y.encodeStateVector(empty));
empty.destroy();
module.exports = { documentState, EMPTY, LEGACY_EMPTY };
