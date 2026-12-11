'use strict';
const fs = require('node:fs');
const path = require('node:path');

function capture(vault) {
  vault.assertReadable?.();
  if (!vault.isOpen) throw new Error('Open a vault first');
  return { root: vault.root, generation: vault.generation };
}
function assertCurrent(vault, owner) {
  vault.assertReadable?.();
  if (!vault.isOpen || vault.root !== owner.root || vault.generation !== owner.generation)
    throw new Error('Vault changed; try again');
}
/** A checked path for an authorized vault that is not necessarily the active one. */
function contained(root, relative) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || typeof relative !== 'string' || path.isAbsolute(relative))
    throw new Error('Invalid vault path');
  const base = fs.realpathSync.native(root), file = path.resolve(base, relative);
  if (!file.startsWith(base + path.sep)) throw new Error('Path escapes the vault');
  const real = fs.realpathSync.native(file);
  if (!real.startsWith(base + path.sep)) throw new Error('Path escapes the vault through a symlink');
  return real;
}
module.exports = { capture, assertCurrent, contained };
