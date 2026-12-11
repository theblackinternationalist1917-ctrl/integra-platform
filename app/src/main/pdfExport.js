'use strict';
/**
 * Export to PDF: a note, typeset for paper, previewed as the real file before it is saved.
 *
 * Obsidian previews its export as HTML beside the settings, so what you see is a guess at the
 * file: no page numbers, and page breaks that land somewhere else. Here the note is laid out
 * once in a hidden window of its own (`print.html`, with the same renderers as reading view),
 * Chromium makes the PDF, and the dialog draws *those bytes* with PDF.js. The preview is the
 * file, and saving writes the bytes last previewed, so the two cannot differ.
 *
 * Beyond Obsidian's export: page numbers and a running title, bookmarks from the headings,
 * working links (web links, and links to headings within the note), embedded notes in full,
 * a paper size that follows the country, and settings that are remembered.
 *
 * The renderer never names the output path: the save dialog here does, and "Show in Finder"
 * and "Open" act only on the file this module itself last wrote.
 */

const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { capture, assertCurrent } = require('./vaultBoundary');
const { externalWriteGuard } = require('./externalWriteGuard');
const { within: withinMs } = require('./windowEvents');

const { defaults, clean, pageFlags, pageMargins, MARGINS, BAND } = require('../renderer/js/pdfSettings.js');
const TIMEOUT_MS = 30000;
const within = (promise, message, ms = TIMEOUT_MS) => withinMs(promise, message, ms);

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The margin band's content. Chromium draws these in a context of their own, without the
 * page's fonts or styles and at a default size too small to read, so every property is set
 * here. The side padding matches the page's margin, or the band would run edge to edge.
 */
function band(content, left, right) {
  if (!content) return '<span></span>';
  return `<div style="width:100%;box-sizing:border-box;padding:0 ${right}in 0 ${left}in;font:8pt Georgia,'Times New Roman',serif;`
    + `color:#77777c;text-align:center;letter-spacing:0.02em">${content}</div>`;
}

/** The arguments for `webContents.printToPDF`. */
function printOptions(o, name) {
  const margins = pageMargins(o);
  return {
    pageSize: o.pageSize,
    landscape: o.landscape,
    scale: o.scale / 100,
    margins,
    printBackground: true,
    displayHeaderFooter: o.header || o.pageNumbers,
    headerTemplate: band(o.header && escapeHtml(name), margins.left, margins.right),
    footerTemplate: band(o.pageNumbers && '<span class="pageNumber"></span> / <span class="totalPages"></span>', margins.left, margins.right),
    generateDocumentOutline: true,
    generateTaggedPDF: true,
  };
}

const noteName = (notePath) => path.basename(notePath).replace(/\.md$/i, '');

function registerPdfExport({ vault, getWindow, loadState, saveState, writePermission }) {
  let win = null;
  /** The note laid out in `win`, and the promise of it being ready. */
  let loaded = null;
  let ready = null;
  /** The last PDF made, so saving writes exactly what was previewed. */
  let last = null;
  /** The file last saved: the only one "Show in Finder" and "Open" will touch. */
  let saved = null;
  let owner = null;
  /** One print at a time: a hidden window paginating twice at once gives neither. */
  let queue = Promise.resolve();
  const country = () => { try { return app.getLocaleCountryCode(); } catch { return ''; } };

  function close() {
    if (win && !win.isDestroyed()) win.destroy();
    win = null; loaded = null; ready = null; last = null; owner = null;
  }

  function notePathOf(value) {
    if (typeof value !== 'string' || !/\.md$/i.test(value)) throw new Error('only a note can be exported to PDF');
    return vault.checkPath(value); // throws for anything outside the vault
  }

  /** The hidden window with `notePath` laid out in it. */
  function layout(notePath, origin) {
    if (win && !win.isDestroyed() && loaded === notePath && owner?.root === origin.root && owner?.generation === origin.generation) return ready;
    close();
    win = new BrowserWindow({
      show: false,
      width: 900,
      height: 1200,
      webPreferences: {
        preload: path.join(__dirname, 'printPreload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // Hidden windows are throttled by default, and the note's images and diagrams would
        // then take seconds to arrive.
        backgroundThrottling: false,
      },
    });
    // It shows a note and prints it. It goes nowhere and opens nothing.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.on('console-message', ({ level, message }) => {
      if (level === 'error' || level === 'warning') console.log(`[print:${level}] ${message}`);
    });
    loaded = notePath; owner = origin;
    const job = JSON.stringify({ path: notePath, name: noteName(notePath) });
    const own = win;
    ready = within(
      own.loadFile(path.join(__dirname, '..', 'renderer', 'print.html'))
        .then(() => { assertCurrent(vault, origin); return own.webContents.executeJavaScript(`window.typeset(${job})`); }),
      'Laying out the note took too long',
    );
    ready.catch(() => { if (win === own) close(); });
    return ready;
  }

  async function render(notePath, raw, origin = capture(vault)) {
    assertCurrent(vault, origin);
    const o = clean(raw, country());
    const key = JSON.stringify([origin.root, origin.generation, notePath, o]);
    if (last?.key === key) return last;
    await layout(notePath, origin);
    assertCurrent(vault, origin);
    await win.webContents.executeJavaScript(`window.applyPrint(${JSON.stringify(pageFlags(o))})`);
    assertCurrent(vault, origin);
    const bytes = await within(win.webContents.printToPDF(printOptions(o, noteName(notePath))), 'Making the PDF took too long');
    assertCurrent(vault, origin);
    last = { key, bytes };
    return last;
  }
  const serial = (fn) => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };

  ipcMain.handle('pdf:defaults', () => defaults(country()));
  ipcMain.handle('pdf:preview', (_e, notePath, options) => {
    const origin = capture(vault);
    return serial(async () => {
      try { const { bytes } = await render(notePathOf(notePath), options, origin); return bytes; }
      catch (error) { close(); throw error; }
    });
  });
  ipcMain.handle('pdf:save', (_e, notePath, options) => {
    const origin = capture(vault);
    return serial(async () => {
      assertCurrent(vault, origin);
      const note = notePathOf(notePath);
      const { bytes } = await render(note, options, origin);
      const state = await loadState();
      let dir = state.pdfExportDir || app.getPath('documents');
      try { await fs.access(dir); } catch { dir = app.getPath('documents'); }
      const result = await dialog.showSaveDialog(getWindow(), {
        title: 'Export to PDF',
        defaultPath: path.join(dir, `${noteName(note)}.pdf`),
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      });
      assertCurrent(vault, origin);
      if (result.canceled || !result.filePath) return null;
      const file = /\.pdf$/i.test(result.filePath) ? result.filePath : `${result.filePath}.pdf`;
      const writable = externalWriteGuard(writePermission, file, { create: true, metadata: true });
      writable();
      await fs.writeFile(file, bytes);
      saved = file;
      const latest = await loadState();
      latest.pdfExportDir = path.dirname(file);
      await saveState(latest);
      return { name: path.basename(file), folder: path.basename(path.dirname(file)) };
    });
  });
  ipcMain.handle('pdf:close', () => close());
  ipcMain.handle('pdf:showSaved', () => { if (saved) shell.showItemInFolder(saved); });
  ipcMain.handle('pdf:openSaved', async () => { if (saved) await shell.openPath(saved); });

  return { close };
}

module.exports = { registerPdfExport, defaults, clean, printOptions, MARGINS, BAND };
