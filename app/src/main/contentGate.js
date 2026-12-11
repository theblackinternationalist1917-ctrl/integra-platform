'use strict';
// Wrap IPC content entry points, including cached search/history and export paths.
const SAFE_VAULT = new Set(['vault:pick', 'vault:open', 'vault:recent', 'vault:forget']);
const CONTENT = /^(vault|pdf|docx|xlsx|csv|slides|media|pins|goals|courses|curricula|learning|boards|workflows|history|activity|reminders|assistant):/;
const SAFE_ASSISTANT = /^(assistant:(cancel|stop|approve|status|models|capabilities))$/;
function installContentGate(ipcMain, vault) {
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, handler) => handle(channel, async (...args) => {
    const gated = (CONTENT.test(channel) && !SAFE_VAULT.has(channel) && !SAFE_ASSISTANT.test(channel))
      || /^(collab:(open|update|awareness|chat|say|voice|group|groups|comments|comment))/.test(channel);
    if (!gated && channel!=='voice:transcribe') return handler(...args);
    const root = vault.root, generation = vault.generation;
    vault.assertReadable?.();
    const result = await handler(...args);
    if (vault.root !== root || vault.generation !== generation) throw new Error('Vault changed; try again');
    vault.assertReadable?.();
    return result;
  });
}
module.exports = { installContentGate };
