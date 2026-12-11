'use strict';
/*
 * Reminders (reminders.js), offered to the window and to the assistant. The window lists, adds and
 * removes them; the engine's `reminders.set` and `reminders.list` host calls are how the assistant
 * sets and reads them (its set_reminder and list_reminders tools). A notification clicked brings
 * the window up on the Reminders page.
 */
const { app, ipcMain, Notification } = require('electron');
const { ReminderStore, ReminderClock } = require('./reminders');
const { sendToWindow } = require('./windowEvents');

function registerReminders({ getWindow, showApp, vault = null, agenda = null }) {
  const store = new ReminderStore(app.getPath('userData'));
  const changed = () => sendToWindow(getWindow(), 'reminders:changed');
  // Reminders for everyone in a shared vault (sharedAgenda.js): a member's, coming or cancelled.
  if (agenda) {
    store.useShared(agenda);
    agenda.on('changed', () => { changed(); clock.check().catch(() => {}); });
  }
  let showOnOpen = false;

  const clock = new ReminderClock({
    store,
    changed,
    notify({ title, body }) {
      if (!Notification.isSupported()) return;
      const note = new Notification({ title, body });
      note.on('click', () => {
        const win = getWindow();
        if (win && !win.isDestroyed()) { win.show(); win.focus(); sendToWindow(win, 'reminders:show'); }
        else { showOnOpen = true; showApp(); }
      });
      note.show();
    },
  });
  app.whenReady().then(() => clock.start());

  // Every change moves the timer to the reminder now due soonest.
  const after = (fn) => async (...args) => { const out = await fn(...args); clock.check().catch(() => {}); return out; };
  const add = after((text, at, source, shared = null) => store.add({ text, at, source, vault: shared }));

  ipcMain.handle('reminders:list', () => store.list());
  ipcMain.handle('reminders:add', async (_e, text, at, everyone) => {
    // "Everyone in <vault>": only ever the shared vault the window has open.
    const shared = everyone === true ? await agenda?.forRoot(vault?.isOpen ? vault.root : null) : null;
    if (everyone === true && !shared) throw new Error('This vault is not shared');
    return add(text, at, 'you', shared?.id || null);
  });
  /** The shared vault the window has open, for the form's "Everyone in …" choice; null if none. */
  ipcMain.handle('reminders:sharedVault', async () => {
    const shared = await agenda?.forRoot(vault?.isOpen ? vault.root : null);
    return shared ? { name: shared.name, blocked: shared.blocked } : null;
  });
  ipcMain.handle('reminders:remove', after((_e, id) => store.remove(String(id))));
  ipcMain.handle('reminders:clearShown', after(() => store.clearShown()));
  ipcMain.handle('reminders:takeShow', () => { const taken = showOnOpen; showOnOpen = false; return taken; });

  /** The engine's host calls: what the assistant may do with reminders. */
  const hostCalls = {
    async 'reminders.set'(args = {}) {
      const saved = await add(args.text, args.at, 'assistant');
      changed();
      return { id: saved.id, at: saved.at };
    },
    async 'reminders.list'() {
      return { reminders: (await store.list()).map(({ text, at, fired }) => ({ text, at, fired })) };
    },
  };
  return { hostCalls, stop: () => clock.stop() };
}

module.exports = { registerReminders };
