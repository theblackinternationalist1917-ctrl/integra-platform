'use strict';
/*
 * The launch window's side of converting a plain folder into an encrypted vault (plan 06 §5.6, sealed/convert.js).
 * Open on a folder asks `launcher:encryptCheck` what to do: open it as it is (already encrypted, shared, or no keys
 * yet), encrypt it (the sheet shows the counts), or finish an interrupted run. `launcher:encrypt` runs the conversion
 * with progress, pausable; `launcher:originals` takes the answer about the plain originals left beside the vault.
 * Nothing here removes a file: the originals go to the Trash only when the person says so.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { shell } = require('electron');

/** `skipped` as the sheet shows it: the reason and how many files, never the vault's own file names. */
function tally(skipped) {
  const counts = {};
  for (const s of skipped) counts[s.reason] = (counts[s.reason] || 0) + 1;
  return counts;
}

function registerLauncherConvert({ handle, pending, collab, offered, getLauncher, loadState, saveState, forced = new Set(), trash = (p) => shell.trashItem(p) }) {
  const convert = require('./sealed/convert');
  let run = null; // { root, controller }

  const keysReady = async () => {
    const service = await pending.catch(() => null);
    const s = service?.status();
    return s?.initialised && !s.locked ? service : null;
  };
  const isShared = async (root) => {
    const real = await fs.realpath(root);
    const { vaults = {} } = await collab.service.registry.read();
    return (await Promise.all(Object.values(vaults).map((entry) => fs.realpath(entry.root).catch(() => entry.root)))).includes(real);
  };
  const known = (root) => typeof root === 'string' && offered.has(root);

  // Encryption is offered once, when a folder first becomes a vault. A vault Integra has opened before
  // opens as it is; encrypting it later is Settings → Vaults → Encrypt a folder (`forced`).
  const openedBefore = async (root) => ((await loadState().catch(() => ({}))).recentVaults || []).includes(root);

  handle('launcher:encryptCheck', async (root) => {
    if (!known(root)) return { action: 'open' };
    const force = forced.delete(root);
    if (!force && await openedBefore(root)) return { action: 'open' };
    const service = await keysReady();
    if (!service || (await service.isSealed(root)) || (await isShared(root).catch(() => true))) return { action: 'open' };
    const name = path.basename(root);
    if (await convert.interrupted(root)) return { action: 'finish', name };
    const found = await convert.inspectFolder(root).catch((error) => ({ error: error.message }));
    if (found.error) return { action: 'open', error: found.error };
    return { action: 'encrypt', name, files: found.files, bytes: found.bytes, left: tally(found.skipped) };
  });

  handle('launcher:encrypt', async (root) => {
    const service = await keysReady();
    if (!known(root) || !service) return { error: 'Encryption is not ready.' };
    if (run) return { error: 'Another folder is being encrypted.' };
    run = { root, controller: new AbortController() };
    const send = (update) => { const win = getLauncher(); if (win && !win.isDestroyed()) win.webContents.send('launcher:encryptProgress', update); };
    try {
      const out = await convert.convertFolder(root, { service, signal: run.controller.signal, onProgress: (p) => send({ done: p.done, total: p.total, current: path.basename(p.current) }) });
      return { status: out.status, converted: out.converted, left: tally(out.skipped), originals: path.basename(out.originals || '') };
    } catch (error) {
      return { error: error.code === 'sealed' ? 'That folder is already encrypted.' : `Could not finish: ${error.message}` };
    } finally { run = null; }
  });

  handle('launcher:encryptPause', () => { run?.controller.abort(); return true; });

  /** `choice`: 'trash' or 'keep'. Keep is remembered in state.json so the question is not asked again. */
  handle('launcher:originals', async (root, choice) => {
    if (!known(root) || !['trash', 'keep'].includes(choice)) return { error: 'Choose Move to Trash or Keep beside the vault.' };
    try {
      const out = await convert.settleOriginals(root, choice, trash);
      if (out.folder) {
        const state = await loadState();
        const kept = new Set(state.keptOriginals || []);
        if (choice === 'keep') kept.add(root); else kept.delete(root);
        await saveState({ ...state, keptOriginals: [...kept] });
      }
      return { ok: true, trashed: out.trashed };
    } catch (error) { return { error: error.message }; }
  });
}

module.exports = { registerLauncherConvert, tally };
