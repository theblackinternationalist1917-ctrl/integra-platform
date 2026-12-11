'use strict';
/* The key that seals a sealed vault's search index (plan 06 §5.4): BLAKE2b of the vault key under its own label, sent to
   the engine for the session so the key itself never reaches it and the index files hold no readable passages or paths. */
const { hash } = require('./crypto');

/** Base64 of the index key for the open vault, or undefined for a plain folder (its index stays as it always was). */
function indexKey(vault) {
  const vbk = vault?.sealed?.vbk;
  return vbk ? hash(['integra/search-index/v1'], vbk).toString('base64') : undefined;
}

module.exports = { indexKey };
