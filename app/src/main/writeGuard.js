'use strict';

/** Recheck the same permission generation after any asynchronous preparation. */
function writeGuard(vault, relPath, options = {}) {
  const permission = vault.assertWritable(relPath, options);
  return () => vault.assertWritable(relPath, { ...options, policyHash: permission.policyHash });
}

module.exports = { writeGuard };
