'use strict';
/*
 * The assistant's paperclip: the system's own file picker, opened at the vault, for notes and
 * folders to attach to the next question (assistantAttach.js shows them as chips).
 *
 * The engine reads notes in this vault and nothing else, so only those come back; the rest are
 * counted so the page can say what was left out rather than attach something it cannot read.
 */

const fs = require('node:fs');
const path = require('node:path');
const { dialog, ipcMain } = require('electron');

const NOTE = /\.(md|markdown|pdf)$/i;

/** Chosen absolute paths sorted against the vault's real root: `{items, outside, other}`. */
function classify(folder, files) {
  const out = { items: [], outside: 0, other: 0 };
  for (const file of files) {
    let real, stat;
    try { real = fs.realpathSync.native(file); stat = fs.statSync(real); } catch { out.other += 1; continue; }
    const rel = path.relative(folder, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { out.outside += 1; continue; }
    const parts = rel.split(path.sep);
    if (parts.some((p) => p.startsWith('.'))) out.other += 1;
    else if (stat.isDirectory()) out.items.push({ path: parts.join('/'), folder: true });
    else if (stat.isFile() && NOTE.test(rel)) out.items.push({ path: parts.join('/'), folder: false });
    else out.other += 1;
  }
  return out;
}

function registerAttachPicker({ vault, getWindow }) {
  ipcMain.handle('assistant:pickAttachments', async () => {
    // A sealed vault has no folder to point the system picker at; its notes are attached from the tree.
    if (!vault.isOpen || vault.sealed) return { items: [], outside: 0, other: 0 };
    const { canceled, filePaths } = await dialog.showOpenDialog(getWindow(), {
      title: 'Attach to your question', buttonLabel: 'Attach', defaultPath: vault.plainRoot(),
      message: 'Choose notes or folders from this vault',
      // Only macOS shows files and folders in one picker; elsewhere asking for both gives folders only.
      properties: [...(process.platform === 'darwin' ? ['openDirectory'] : []), 'openFile', 'multiSelections'],
    });
    return canceled ? { items: [], outside: 0, other: 0 } : classify(vault.plainRoot(), filePaths);
  });
}

module.exports = { classify, registerAttachPicker };
