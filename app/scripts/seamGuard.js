'use strict';
/*
 * The storage seam (plan 06 §5.3): vault content is reached through `Vault` (vaultIo.js), so it
 * works on a sealed vault. A main-process module that requires `fs` and also builds a path from the
 * vault (`vault.resolve`, `.root`, `realRoot`, `pathFor`) is reading or writing the folder
 * directly, which a sealed vault would answer with ciphertext or fail closed.
 *
 * This is a ratchet. `seamBaseline.json` lists the modules that still do it. A module not on the
 * list fails the check; a listed module that no longer does it must be removed from the list.
 * Only the backends and the seam itself are exempt.
 */
const fs = require('node:fs');
const path = require('node:path');

const EXEMPT = /^src\/main\/(vault|vaultIo|vaultSealed|vaultBoundary)\.js$|^src\/main\/sealed\//;
const FS = /require\('(?:node:)?fs(?:\/promises)?'\)/;
const VAULT_PATH = /\b(?:vault|this\.vault|owner|v)\.(?:resolve|safe|root|realRoot|pathFor)\b|\brealRoot\b/;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out); else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/** → { added: [files not on the baseline], stale: [baseline files that are clean now] } */
function seam(root) {
  const baseline = new Set(JSON.parse(fs.readFileSync(path.join(root, 'scripts/seamBaseline.json'), 'utf8')));
  const direct = new Set();
  for (const file of walk(path.join(root, 'src/main'))) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    if (EXEMPT.test(rel)) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (FS.test(text) && VAULT_PATH.test(text)) direct.add(rel);
  }
  return {
    added: [...direct].filter((f) => !baseline.has(f)).sort(),
    stale: [...baseline].filter((f) => !direct.has(f)).sort(),
    direct: [...direct].sort(),
  };
}

module.exports = { seam };
