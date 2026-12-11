'use strict';
/* Original-author signatures survive relaying and document catch-up. The transport's
 * device is only a courier: permission is checked against the device that signed these
 * exact bytes, including the vault, policy, document and checkpoint flag. */
const crypto = require('node:crypto');
const { sign, verify } = require('./keys');
const { plainCredential, checkCredential } = require('./admission');
const { DOC_ID } = require('./store');

const HEX32 = /^[0-9a-f]{32}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const SIG = /^[0-9a-f]{128}$/;
const MAX_STATE_BYTES = 32 * 1024 * 1024;
const MAX_STATE_HEADER = 12 * 1024;
const FIELDS = ['v', 'vault', 'policy', 'doc', 'author', 'cred', 'snapshot', 'hash', 'sig'];
// Version 2 (a vault with the Everyone scope) also signs where the state stands in its author's run of updates to the
// document — `seq`, 1, 2, 3 … — and, on a snapshot, `covers`: the highest `seq` of each author it stands in for. A relay
// that cannot open sealed content still reconciles and trims by these (seqVector.js).
const FIELDS_V2 = [...FIELDS, 'seq', 'covers'];
const MAX_COVERS = 100;
const validCovers = (covers) => covers && typeof covers === 'object' && !Array.isArray(covers) && Object.keys(covers).length <= MAX_COVERS
  && Object.entries(covers).every(([author, n]) => HEX64.test(author) && Number.isSafeInteger(n) && n >= 1);
const sortedCovers = (covers) => Object.entries(covers).sort(([a], [b]) => (a < b ? -1 : 1));
const stateHash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const body = header => Buffer.from(JSON.stringify([header.v === 2 ? 'integra/state/v2' : 'integra/state/v1', header.vault, header.policy,
  header.doc, header.author, plainCredential(header.cred), header.snapshot, header.hash,
  ...(header.v === 2 ? [header.seq, sortedCovers(header.covers)] : [])]));

function validHeader(header) {
  const fields = header?.v === 2 ? FIELDS_V2 : FIELDS;
  if (!header || typeof header !== 'object' || Array.isArray(header)
    || Object.keys(header).length !== fields.length || !fields.every(field => Object.hasOwn(header, field))
    || (header.v !== 1 && header.v !== 2) || (header.v === 2 && (!Number.isSafeInteger(header.seq) || header.seq < 1 || !validCovers(header.covers)
      || (!header.snapshot && Object.keys(header.covers).length))) || !HEX32.test(header.vault) || !HEX64.test(header.policy)
    || typeof header.doc !== 'string' || !DOC_ID.test(header.doc) || !HEX64.test(header.author)
    || typeof header.snapshot !== 'boolean' || !HEX64.test(header.hash) || !SIG.test(header.sig)
    || !header.cred || typeof header.cred !== 'object' || Array.isArray(header.cred)
    || Buffer.byteLength(JSON.stringify(header)) > MAX_STATE_HEADER) throw new Error('Invalid signed shared state');
  return header;
}

function signState({ vaultId, policyHash, docId, snapshot = false, device, credential, seq = null, covers = {} }, bytes) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) throw new Error('Invalid shared state bytes');
  if (bytes.length > MAX_STATE_BYTES) throw new Error('Shared state is too large');
  const header = { v: seq === null ? 1 : 2, vault: vaultId, policy: policyHash, doc: docId,
    author: device.publicKey.toString('hex'), cred: plainCredential(credential), snapshot,
    hash: stateHash(bytes), sig: '' };
  if (seq !== null) Object.assign(header, { seq, covers });
  header.sig = sign(body(header), device.secretKey).toString('hex');
  validHeader(header);
  return header;
}

/** Throws before any live document is changed. `admit` adds local revocation checks,
 * and `canWrite` applies the authenticated policy to the original author's identity. */
function verifyAuthor(header, { vaultId, policyHash, adminPublicKey, admit, canWrite } = {}) {
  validHeader(header);
  if (header.vault !== vaultId || header.policy !== policyHash) {
    throw new Error('Shared state does not match the current vault policy');
  }
  const author = Buffer.from(header.author, 'hex');
  if (!verify(Buffer.from(header.sig, 'hex'), body(header), author)) throw new Error('Shared state signature is invalid');
  const admitted = typeof admit === 'function' ? admit(author, header.cred)
    : checkCredential(header.cred, { vaultId, adminPublicKey, device: author });
  if (!admitted || admitted.revoked) throw new Error('Shared state author is not an active member');
  if (typeof canWrite !== 'function' || !canWrite(header.doc, header.author, header)) {
    throw new Error('Shared state author cannot change this document');
  }
  return { author: header.author, snapshot: header.snapshot, hash: header.hash, admitted };
}

function verifyState(header, bytes, options) {
  const author = verifyAuthor(header, options);
  if ((!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) || bytes.length > MAX_STATE_BYTES
      || stateHash(bytes) !== header.hash) throw new Error('Shared state does not match its signature');
  return author;
}

module.exports = { MAX_COVERS, signState, verifyState, verifyAuthor, validHeader, stateHash, MAX_STATE_BYTES, MAX_STATE_HEADER };
