'use strict';
/*
 * Scheduled tasks and the two histories (scheduler.js, history.js), offered to the window.
 * `record` is handed back to ipc.js, whose vault handlers report each save and file operation.
 */
const { app, ipcMain } = require('electron');
const appFiles = require('./appFiles');
const { History } = require('./history');
const { Scheduler } = require('./scheduler');
const { RecurringLedger } = require('./recurringLedger');
const { registerQuickNotes } = require('./quickNotes');
const { sendToWindow } = require('./windowEvents');
const { capture, assertCurrent } = require('./vaultBoundary');

function registerActivity({ vault, engine, getWindow }) {
  const base = app.getPath('userData');
  const history = new History(base, () => (vault.isOpen ? vault.root : null),
    (kind) => sendToWindow(getWindow(), 'history:changed', kind), () => vault.generation);
  engine.subscribe((event) => { history.event(event).catch(() => {}); });
  const scheduler = new Scheduler({ base, vault, engine, history, notify: () => sendToWindow(getWindow(), 'tasks:changed'),
    // The engine's recurring ledger, so a scheduled task is one logical run per slot (scheduler.js,
    // recurringLedger.js). The stale window clears the scheduler's own 15-minute turn limit.
    identity: engine.identity, readNote: engine.readNote,
    ledger: new RecurringLedger({ engine }) });
  // The last saves before Quit reach the history after `stop` has run; written again as the app goes.
  app.on('will-quit', (event) => {
    history.flushSync();
    // Sealed logs cannot be written synchronously: hold the quit until they are, then quit again.
    if (appFiles.sealing() && history.pending()) { event.preventDefault(); history.flush().finally(() => app.quit()); }
  });

  // Quick notes (quickNotes.js): the solo vault's notes of your own, in the assistant panel.
  const quickNotes = registerQuickNotes({ ipcMain, base, vault });

  ipcMain.handle('tasks:list', () => scheduler.list());
  ipcMain.handle('tasks:preview', (_e, schedule) => scheduler.preview(String(schedule || '')));
  ipcMain.handle('tasks:save', (_e, task) => scheduler.save(task || {}));
  ipcMain.handle('tasks:remove', (_e, id) => scheduler.remove(String(id)));
  ipcMain.handle('tasks:enable', (_e, id, on) => scheduler.setEnabled(String(id), on === true));
  ipcMain.handle('tasks:run', (_e, id) => scheduler.run(String(id), 'manual'));
  ipcMain.handle('tasks:resume', (_e, id) => scheduler.run(String(id), 'resume'));
  ipcMain.handle('tasks:changed', (_e, id) => scheduler.run(String(id), 'changed'));
  ipcMain.handle('tasks:refresh', (_e, id) => scheduler.run(String(id), 'full'));
  ipcMain.handle('tasks:runs', (_e, id) => scheduler.runs(String(id)));

  ipcMain.handle('history:list', (_e, kind, filter) => history.list(kind === 'ai' ? 'ai' : 'edits', { path: filter?.path }));
  ipcMain.handle('history:snapshot', (_e, id) => history.snapshot(String(id)));
  /** Carry on an assistant chat from AI activity (history.js conversation, engineIpc.js resume). */
  ipcMain.handle('history:openChat', async (_e, key) => {
    const turns = await history.conversation(String(key));
    if (!turns.length) throw new Error('That chat is no longer recorded');
    await engine.resume(String(key), turns);
    return true;
  });

  /** Put a version back: the note's text replaced (or the note recreated) as it was. */
  ipcMain.handle('history:restore', async (_e, relPath, id) => {
    const owner = capture(vault);
    const text = await history.snapshot(String(id));
    assertCurrent(vault, owner);
    if (text == null) throw new Error('That version is no longer stored');
    const before = await vault.read(relPath).then((n) => n.content, () => null);
    assertCurrent(vault, owner);
    if (before == null) await vault.create(relPath, text); else await vault.writeForce(relPath, text);
    await history.file('restore', { path: relPath }, before ?? undefined, owner);
    return true;
  });

  return {
    /** For ipc.js: a note saved, or a file created, renamed, moved, trashed. */
    edit: (relPath, before, after, owner) => history.edit(relPath, before, after, owner).catch(() => {}),
    superseded: (relPath, local, current, why, owner) => history.superseded(relPath, local, current, why, owner).catch(() => {}),
    file: (kind, detail, content, owner) => history.file(kind, detail, content, owner).catch(() => {}),
    quickNotes,
    stop: () => { scheduler.stop(); history.flushSync(); },
  };
}

module.exports = { registerActivity };
