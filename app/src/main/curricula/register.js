'use strict';
/*
 * Shared curricula (shared.js), offered to the window. Every call belongs to the vault that was
 * open when it started; a vault switched meanwhile ends it rather than writing into the new one.
 */
const { SharedCurricula } = require('./shared');
const { DynamicLearning } = require('./learning');
const { capture, assertCurrent } = require('../vaultBoundary');

function registerCurricula({ ipcMain, workflows, courses, vault, dataDir, engine, available }) {
  const shared = new SharedCurricula({ workflows, courses, dataDir });
  const learning = new DynamicLearning({ engine, available, personal: courses, shared });
  const guarded = run => async (_event, ...args) => {
    const owner = vault.isOpen ? capture(vault) : null;
    const check = () => { if (owner) assertCurrent(vault, owner); };
    const result = await run(check, ...args); check(); return result;
  };
  const str = v => String(v ?? '');
  ipcMain.handle('curricula:list', guarded(() => shared.list()));
  ipcMain.handle('curricula:open', guarded((_c, id) => shared.open(str(id))));
  ipcMain.handle('curricula:prepare', guarded((_c, id) => shared.prepare(str(id))));
  ipcMain.handle('curricula:check', guarded((_c, id, q, response) => shared.check(str(id), str(q), response)));
  ipcMain.handle('curricula:step', guarded((_c, id, item, index, done) => shared.step(str(id), str(item), Number(index) || 0, done === true)));
  ipcMain.handle('curricula:submit', guarded((_c, id, item, answers) => shared.submit(str(id), str(item), answers && typeof answers === 'object' ? answers : {})));
  ipcMain.handle('curricula:publish', guarded((check, input) => shared.publish(input && typeof input === 'object' ? input : {}, check)));
  // Dynamic study: `where` is {course} for your own course or {workflow} for one shared with you.
  const where = v => (v && typeof v === 'object' ? { course: v.course == null ? undefined : str(v.course), workflow: v.workflow == null ? undefined : str(v.workflow) } : {});
  const input = v => (v && typeof v === 'object' ? v : { type: 'open' });
  ipcMain.handle('learning:view', guarded((_c, w) => learning.view(where(w))));
  ipcMain.handle('learning:quick', guarded((_c, w, answers) => learning.quick(where(w), answers && typeof answers === 'object' ? answers : null)));
  ipcMain.handle('learning:lesson', guarded((_c, w, item, v) => learning.lesson(where(w), str(item), input(v))));
  ipcMain.handle('learning:practice', guarded((_c, w, item, v) => learning.practice(where(w), str(item), input(v))));
  ipcMain.handle('learning:dispute', guarded((_c, w, id) => learning.dispute(where(w), str(id))));
  ipcMain.handle('learning:convert', guarded((_c, id, to) => learning.convert(str(id), str(to))));
  ipcMain.handle('learning:teachWithAI', guarded((_c, id, item) => learning.teachWithAI(str(id), str(item))));
  return shared;
}

module.exports = { registerCurricula };
