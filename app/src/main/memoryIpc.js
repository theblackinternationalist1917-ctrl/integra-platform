'use strict';
const { MemoryStore } = require('./memoryStore');
const { capture, assertCurrent } = require('./vaultBoundary');
function registerMemory({ ipcMain, tasks, vault, read }) {
  const store = new MemoryStore(tasks, read);
  const guarded = async run => {
    const owner = capture(vault), guard = () => assertCurrent(vault, owner);
    const result = await run(owner.root, guard); guard(); return result;
  };
  ipcMain.handle('assistant:memory', () => guarded((root, guard) => store.list(root, guard)));
  ipcMain.handle('assistant:saveMemory', (_e, change) => guarded((root, guard) => store.save(root, change, guard)));
  ipcMain.handle('assistant:forgetMemory', (_e, id, rev) => guarded((root, guard) => store.remove(root, id, rev, guard)));
  return store;
}
module.exports = { registerMemory };
