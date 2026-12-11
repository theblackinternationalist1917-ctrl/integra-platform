'use strict';
/*
 * The assistant's PDF reading: the main process's half of it.
 *
 * A PDF's text can only be extracted where there is a DOM, and only the page has one (the vendored
 * PDF.js, inside `js/pdfExtract.js`). So this asks the page and waits: one message out with an id,
 * one back. The bytes never pass through here — the page reads them through `pdfFile.read`, which
 * checks the path is inside the vault and is a PDF, so main stays the only thing that names files.
 *
 * A window is required and that is worth knowing: a turn the launcher runs with no window (a vault
 * being built) can read notes but not a PDF, and says so instead of hanging.
 */
const DEFAULT_TIMEOUT = 60000;   // a first read of a long book: pages are ~2ms each, plus the open
const MAX_PAGES = 5000;          // a PDF that long is not a document this panel should pour in

function registerPdfExtract({ ipcMain, getWindow, timeout = DEFAULT_TIMEOUT }) {
  const pending = new Map();
  let sequence = 0;

  ipcMain.handle('pdfFile:extracted', (_e, id, error, result) => {
    const item = pending.get(id);
    if (!item) return false;
    pending.delete(id);
    clearTimeout(item.timer);
    if (error) item.reject(new Error(String(error)));
    else if (!result || !Array.isArray(result.pages)) item.reject(new Error('The PDF could not be read'));
    else item.resolve(result);
    return true;
  });

  /** The pages of `path`, as the page's own reader found them: `{pages, mtimeMs, size}`. */
  return function readPdfPages(path) {
    const win = getWindow();
    if (!win || win.isDestroyed()) return Promise.reject(new Error('Reading a PDF needs the app window'));
    const id = String(++sequence);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('The PDF took too long to read'));
      }, timeout);
      pending.set(id, { resolve, reject, timer });
      try { win.webContents.send('pdfFile:extract', id, path); }
      catch (error) { pending.delete(id); clearTimeout(timer); reject(error); }
    });
  };
}

module.exports = { registerPdfExtract, MAX_PAGES };
