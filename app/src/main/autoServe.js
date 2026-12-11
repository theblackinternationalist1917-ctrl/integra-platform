'use strict';
// A shared vault is only as reachable as the computers that serve it, and the people in one should not have to
// know that. The first time a shared vault exists on this computer, background sync (a tray icon that keeps
// the vault syncing after windows close) and opening at login turn on by themselves, once, and the person is
// told. A setting they have already chosen, either way, is never overridden; both remain in Settings.
function install({ app, collab, serving, loadState, notify = () => {}, atLogin = require('./desktopStartup').configureAtLogin }) {
  let busy = false, again = false, done = false;
  const run = async () => {
    if (done) return;
    if (busy) { again = true; return; }
    busy = true;
    try {
      do {
        again = false;
        const { vaults, openAtLoginChosen } = await collab.service.registry.read();
        if (!Object.keys(vaults).length) continue;
        const turned = [];
        const prefs = (await loadState()).prefs || {};
        if (prefs.peerServing === undefined && serving.status().available) { await serving.configure(true); turned.push('keep syncing when windows close'); }
        if (!openAtLoginChosen && app.isPackaged) {
          await atLogin(app, true); await collab.service.registry.setOpenAtLogin(true); turned.push('open at login');
        }
        const left = (await loadState()).prefs?.peerServing === undefined && serving.status().available;
        if (turned.length) notify(`Your shared vaults now stay in sync in the background: ${turned.join(' and ')}. Change this in Settings.`);
        if (!left) done = true;
      } while (again);
    } catch { /* a platform that cannot do either leaves the setting as it was */ } finally { busy = false; }
  };
  Promise.resolve(collab.ready).then(run, () => {});
  collab.service.on('changed', () => { setTimeout(run, 1000).unref?.(); });
  return run;
}
module.exports = { install };
