'use strict';
const { InstructionStore } = require('./instructionStore');
const { capture, assertCurrent } = require('./vaultBoundary');
function registerInstructions({ ipcMain, tasks, vault, clientRequest }) {
  const store = new InstructionStore(tasks);
  ipcMain.handle('assistant:conversationState', () => clientRequest('conversation.inspect'));
  ipcMain.handle('assistant:forgetRule', (_e, id) => clientRequest('conversation.forget_rule', { rule_id: String(id) }));
  ipcMain.handle('assistant:updateRule', (_e, id, text) => clientRequest('conversation.update_rule', { rule_id: String(id), text }));
  const guarded = async run => {
    const owner = capture(vault), guard = () => assertCurrent(vault, owner);
    const result = await run(owner.root, guard); guard(); return result;
  };
  ipcMain.handle('assistant:instructions', () => guarded((root, guard) => store.list(root, guard)));
  ipcMain.handle('assistant:saveInstruction', (_e, change) => guarded((root, guard) => store.save(root, change, guard)));
  ipcMain.handle('assistant:forgetInstruction', (_e, id, revision) => guarded((root, guard) => store.remove(root, id, revision, guard)));
  return store;
}
module.exports = { registerInstructions };
