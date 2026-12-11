'use strict';
/**
 * The launcher's list of vaults, as plain data.
 *
 * No Electron in here, so the rules for what a row says are tested directly rather than
 * through a window.
 */

const path = require('node:path');
const fs = require('node:fs/promises');

/**
 * Where a vault lives, short enough for one line: `~/Documents/Notes` whole, anything deeper
 * as `…/Parent/Name`. The parent is kept because two vaults with the same name are common
 * (`Notes`, `Writing`) and the folder above is what tells them apart.
 */
function shortPath(full, home) {
  const inHome = home && (full === home || full.startsWith(home + path.sep));
  const shown = inHome ? `~${full.slice(home.length)}` : full;
  const parts = shown.split(path.sep).filter(Boolean);
  return parts.length <= 3 ? shown : `…${path.sep}${parts.slice(-2).join(path.sep)}`; // `\` on Windows, as File Explorer writes it
}

/**
 * One row per remembered vault, most recent first. A folder that has gone missing stays in
 * the list, marked, rather than vanishing: a vault on an unplugged drive is still the
 * person's vault, and silently dropping it reads as the app forgetting.
 */
async function listVaults(state, home) {
  const rows = [];
  for (const root of state.recentVaults || []) {
    if (typeof root !== 'string' || !path.isAbsolute(root)) continue;
    let exists = false;
    try { exists = (await fs.stat(root)).isDirectory(); } catch { /* missing or unreadable */ }
    rows.push({
      root,
      name: path.basename(root) || root,
      where: shortPath(root, home),
      last: root === state.lastVault,
      exists,
    });
  }
  return rows;
}

/** Take a vault off the remembered list; its folder and every file in it stay as they are. */
async function forgetVault({ loadState, saveState }, root) {
  const state = await loadState();
  if (typeof root !== 'string' || !(state.recentVaults || []).includes(root)) {
    throw new Error('That vault is not in the remembered list.');
  }
  state.recentVaults = state.recentVaults.filter(value => value !== root);
  if (state.lastVault === root) delete state.lastVault;
  await saveState(state);
  return { ok: true };
}

module.exports = { listVaults, shortPath, forgetVault };
