'use strict';
/*
 * The window's side of the key service (sealed/keyService.js): status, first-run setup, unlock, lock,
 * passcode and recovery key. Every call returns plain status or the one-time recovery key text; no key
 * bytes ever cross. Wrong-passcode errors carry how long to wait, so the lock screen can say so.
 */
const text = (v, max = 256) => (typeof v === 'string' && v.length <= max ? v : '');

/** Errors the window may see verbatim (their text is written for people); the rest read as a general failure. */
function reply(error) {
  if (error?.code && typeof error.waitMs === 'number') return Object.assign(new Error(error.message), { code: error.code, waitMs: error.waitMs });
  const known = ['passcode', 'wait', 'recovery', 'bad-key', 'passcode-required', 'locked', 'keychain', 'exists', 'uninitialised', 'newer', 'unreadable', 'unreachable'];
  return known.includes(error?.code) ? Object.assign(new Error(error.message), { code: error.code }) : new Error('That did not work');
}

/** `pending` is the key service or a promise of it (it loads `keys.json` once at start). */
function registerKeys(pending, ipcMain = require('electron').ipcMain, systemClipboard = null) {
  let service;
  const guard = (fn) => async (_e, input = {}) => {
    try { service ||= await pending; return await fn(input && typeof input === 'object' ? input : {}); } catch (error) { throw reply(error); }
  };
  const handlers = new Map();
  const on = (channel, fn) => { handlers.set(channel, fn); ipcMain.handle(channel, fn); };
  on('keys:status', guard(async () => service.status()));
  on('keys:setup', guard(async (i) => ({ ...(await service.setup({ passcode: text(i.passcode) })), status: service.status() })));
  on('keys:unlock', guard(async (i) => { await service.unlock({ passcode: text(i.passcode) }); return service.status(); }));
  on('keys:unlockWithRecovery', guard(async (i) => { await service.unlockWithRecovery(text(i.recoveryKey), { passcode: text(i.passcode) }); return service.status(); }));
  on('keys:lock', guard(async () => { await service.lock(); return service.status(); }));
  on('keys:setPasscode', guard(async (i) => { await service.setPasscode(text(i.passcode), { current: text(i.current) }); return service.status(); }));
  on('keys:regenerateRecovery', guard(async (i) => { const out = await service.regenerateRecovery({ current: text(i.current) }); return { recoveryKey: out.recoveryKey, left: out.left.map((d) => require('node:path').basename(d)), status: service.status() }; }));
  // The launch window's own calls (its page may use only `launcher:` channels): first-run setup and unlocking, nothing else.
  const launchOps = { status: 'keys:status', setup: 'keys:setup', unlock: 'keys:unlock', unlockWithRecovery: 'keys:unlockWithRecovery' };
  // Errors come back as `{ error, code, waitMs }`: a thrown error loses its code crossing to the window.
  ipcMain.handle('launcher:keys', async (event, op, input) => {
    const channel = launchOps[op];
    if (!channel) return { error: 'That did not work' };
    try { return await handlers.get(channel)(event, input); } catch (error) { return { error: error.message, code: error.code, waitMs: error.waitMs || 0 }; }
  });
  ipcMain.handle('launcher:copyRecovery', (_event, key) => {
    if (typeof key !== 'string' || !/^(?:[A-Z2-7]{4}-){12}[A-Z2-7]{4}$/.test(key)) return { error: 'Recovery key unavailable' };
    (systemClipboard || require('electron').clipboard).writeText(key);
    return { copied: true };
  });
}

/** Loads the key file once, registers the calls and lets `vault` open sealed folders; returns the promise of the service. */
function startKeys(app, vault, loadState = null) {
  const { KeyService, isSealedDir } = require('./sealed/keyService');
  const service = KeyService.create({ dir: app.getPath('userData'), protection: require('./credentialProtection').osCredentialProtection() });
  service.catch(() => {}); // a damaged key file is reported to the window when it asks, not here
  // With no passcode the device key alone opens the keys, so launch is unchanged; a passcode waits for the lock screen.
  service.then(async (ring) => { const s = ring.status(); if (s.initialised && !s.hasPasscode) await ring.unlock().catch(() => {}); }).catch(() => {});
  // Known vaults, for giving each the new recovery key: the launcher's recent list (shared and plain folders are skipped there).
  if (loadState) service.then((ring) => { ring.vaultDirs = async () => ((await loadState()).recentVaults || []).filter((d) => typeof d === 'string' && require('node:path').isAbsolute(d)); }).catch(() => {});
  service.then((ring) => { ring.appDir = app.getPath('userData'); require('./appFiles').use(ring, ring.appDir); }).catch(() => {});
  registerKeys(service);
  // A plain folder opens without the key file; a sealed one needs the keys, so it waits for them and is refused while locked.
  vault.sealedOpener = { isSealed: isSealedDir, openVault: async (dir) => (await service).openVault(dir) };
  return service;
}

/**
 * For the launcher's Create: seals the new empty folder `dir` when the keys are set up and unlocked, so a new vault is
 * encrypted from its first note. Returns false (leaving the folder as it is) before first-run setup or while locked;
 * the window's setup and lock screens take over from there.
 */
function sealNewVault(pending) {
  return async (dir) => {
    const service = await pending.catch(() => null);
    const status = service?.status();
    if (!status?.initialised || status.locked) return false;
    await (await service.createVault(dir)).close();
    return true;
  };
}

module.exports = { registerKeys, startKeys, sealNewVault, reply };
