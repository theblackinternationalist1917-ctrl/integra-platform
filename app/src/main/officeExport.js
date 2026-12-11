'use strict';
/**
 * Export and print for the office editors (the Word editor, the spreadsheet, the slide editor), as
 * Office's File menu has them: a PDF, the system's print dialog, and a copy in another format.
 *
 * The page lays its own file out as print HTML (renderer officeExport.js and each kind's exporter);
 * here a hidden window of its own draws that HTML and Chromium prints it. That window runs no script,
 * opens nothing, navigates nowhere and fetches nothing but the page itself and images inlined into it:
 * vault pictures (`integra-media://vault/…`) are read here, through the vault's own bounds, and
 * inlined before the page is drawn, so a document's markup cannot reach the network or the disk.
 *
 * The renderer never names where a file goes: the save dialog here does.
 */

const { app, BrowserWindow, dialog, ipcMain, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const { capture, assertCurrent } = require('./vaultBoundary');
const { externalWriteGuard } = require('./externalWriteGuard');
const { within: withinMs } = require('./windowEvents');

const TIMEOUT_MS = 60000;
const within = (promise, message, ms = TIMEOUT_MS) => withinMs(promise, message, ms);
const MAX_HTML = 200 * 1024 * 1024;
const MAX_BYTES = 200 * 1024 * 1024;
const PICTURE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
/** The formats a copy may be saved as, and their dialog filter names. */
const FORMATS = {
  pdf: 'PDF', docx: 'Word document', doc: 'Word 97–2003 document', odt: 'OpenDocument text', rtf: 'Rich text', html: 'Web page', txt: 'Plain text', md: 'Markdown',
  xlsx: 'Excel workbook', ods: 'OpenDocument spreadsheet', csv: 'CSV', tsv: 'Tab-separated values',
  pptx: 'PowerPoint presentation', odp: 'OpenDocument presentation', png: 'PNG image', jpg: 'JPEG image',
};
/** What macOS's own converter (textutil) makes from a Word document. */
const TEXTUTIL = { doc: 'doc', odt: 'odt', rtf: 'rtf' };
const OFFICE = /\.(docx|xlsx|csv|slides|pdf)$/i;

const baseName = (file) => path.basename(file).replace(/\.[^.]+$/, '');

function registerOfficeExport({ vault, getWindow, loadState, saveState, writePermission }) {
  /** One print at a time. */
  let queue = Promise.resolve();
  const serial = (fn) => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };

  function sourceOf(value) {
    if (typeof value !== 'string' || !OFFICE.test(value)) throw new Error('only a document, spreadsheet, presentation or PDF exports here');
    return vault.checkPath(value); // throws for anything outside the vault
  }

  /** A picture file's bytes from the vault (sealed or plain), or null if it is not a small picture. */
  async function pictureBytes(rel) {
    if (!PICTURE[path.extname(rel).slice(1).toLowerCase()]) return null;
    const stat = await vault.fileStat(rel);
    return stat.size > MAX_BYTES ? null : vault.readBytes(rel);
  }

  /** Vault pictures in the HTML, inlined; anything else that would be fetched, removed. */
  async function inline(html) {
    if (typeof html !== 'string' || html.length > MAX_HTML) throw new Error('That is too large to export');
    const urls = [...new Set(html.match(/integra-media:\/\/vault\/[^"'\s)]+/g) || [])];
    for (const url of urls) {
      let data = '';
      try {
        const rel = decodeURIComponent(url.slice('integra-media://vault/'.length).split(/[?#]/)[0]);
        const bytes = await pictureBytes(vault.checkPath(rel));
        if (bytes) data = `data:${PICTURE[path.extname(rel).slice(1).toLowerCase()]};base64,${bytes.toString('base64')}`;
      } catch { /* a missing picture prints as nothing */ }
      html = html.split(url).join(data);
    }
    return html;
  }

  /** A hidden window with `html` drawn in it, for `use(win)`; closed afterwards. */
  async function drawn(html, use) {
    const dir = await fs.mkdtemp(path.join(app.getPath('temp'), 'integra-export-'));
    const file = path.join(dir, 'page.html');
    const page = pathToFileURL(file).href;
    const partition = session.fromPartition('integra-export');
    // Only the page itself and what is inlined in it.
    partition.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !(details.url === page || details.url.startsWith('data:')) }));
    const win = new BrowserWindow({
      show: false, width: 1280, height: 900,
      webPreferences: { partition: 'integra-export', javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    try {
      await fs.writeFile(file, html);
      await within(win.loadFile(file), 'Laying it out took too long');
      return await use(win);
    } finally {
      if (!win.isDestroyed()) win.destroy();
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Where the user wants `name`, by the save dialog; null if cancelled. */
  async function destination(name, ext) {
    const state = await loadState();
    let dir = state.officeExportDir || app.getPath('documents');
    try { await fs.access(dir); } catch { dir = app.getPath('documents'); }
    const result = await dialog.showSaveDialog(getWindow(), {
      title: `Export as ${FORMATS[ext]}`,
      defaultPath: path.join(dir, `${name}.${ext}`),
      filters: [{ name: FORMATS[ext], extensions: [ext] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (result.canceled || !result.filePath) return null;
    return new RegExp(`\\.${ext}$`, 'i').test(result.filePath) ? result.filePath : `${result.filePath}.${ext}`;
  }
  async function write(file, bytes) {
    const writable = externalWriteGuard(writePermission, file, { create: true, metadata: true });
    writable();
    await fs.writeFile(file, bytes);
    const latest = await loadState();
    latest.officeExportDir = path.dirname(file);
    await saveState(latest);
    return { name: path.basename(file), folder: path.basename(path.dirname(file)), path: file };
  }

  ipcMain.handle('office:pdf', (_e, source, html) => {
    const origin = capture(vault);
    return serial(async () => {
      const name = baseName(sourceOf(source));
      const page = await inline(html);
      assertCurrent(vault, origin);
      const bytes = await drawn(page, (win) => within(win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 }, generateTaggedPDF: true }), 'Making the PDF took too long'));
      assertCurrent(vault, origin);
      const file = await destination(name, 'pdf');
      if (!file) return null;
      const saved = await write(file, bytes);
      return { name: saved.name, folder: saved.folder };
    });
  });

  ipcMain.handle('office:print', (_e, source, html) => {
    const origin = capture(vault);
    return serial(async () => {
      sourceOf(source);
      const page = await inline(html);
      assertCurrent(vault, origin);
      // The system's print dialog, with its own Preview and PDF choices.
      return drawn(page, (win) => new Promise((resolve, reject) => {
        win.webContents.print({ printBackground: true }, (ok, reason) => (ok || reason === 'cancelled' ? resolve(ok) : reject(new Error(`Could not print: ${reason}`))));
      }));
    });
  });

  /** A picture in the vault, for a presentation's own copy (.pptx, .odp): its bytes, or null. Pictures only. */
  ipcMain.handle('office:picture', async (_e, rel) => {
    if (typeof rel !== 'string') return null;
    try {
      const bytes = await pictureBytes(vault.checkPath(rel));
      return bytes && new Uint8Array(bytes);
    } catch { return null; }
  });

  /** A slide as a picture (`png` or `jpg`): the page drawn at the slide's size and captured. */
  ipcMain.handle('office:image', (_e, source, html, ext) => {
    const origin = capture(vault);
    return serial(async () => {
      const from = sourceOf(source);
      if (ext !== 'png' && ext !== 'jpg') throw new Error('A slide is saved as PNG or JPEG');
      const page = await inline(html);
      assertCurrent(vault, origin);
      const image = await drawn(page, async (win) => { win.setContentSize(1280, 720); await new Promise((r) => setTimeout(r, 100)); return win.webContents.capturePage({ x: 0, y: 0, width: 1280, height: 720 }); });
      const file = await destination(baseName(from), ext);
      if (!file) return null;
      const saved = await write(file, ext === 'png' ? image.toPNG() : image.toJPEG(92));
      return { name: saved.name, folder: saved.folder };
    });
  });

  /** A Word document as Word 97–2003, OpenDocument or rich text, by macOS's textutil. */
  ipcMain.handle('office:convert', (_e, source, ext) => {
    const origin = capture(vault);
    return serial(async () => {
      const from = sourceOf(source);
      if (!/\.docx$/i.test(from) || !TEXTUTIL[ext] || process.platform !== 'darwin') throw new Error('Integra cannot make that kind of copy here');
      const dir = await fs.mkdtemp(path.join(app.getPath('temp'), 'integra-convert-'));
      try {
        const out = path.join(dir, `copy.${ext}`), input = path.join(dir, 'source.docx');
        // textutil reads a file, so a sealed vault's document is decrypted into this temporary folder, wiped below.
        await fs.writeFile(input, await vault.readBytes(from, { unlimited: true }), { mode: 0o600 });
        await new Promise((resolve, reject) => execFile('/usr/bin/textutil', ['-convert', TEXTUTIL[ext], '-output', out, input], { timeout: TIMEOUT_MS }, (error) => (error ? reject(new Error('the conversion failed')) : resolve())));
        const bytes = await fs.readFile(out);
        assertCurrent(vault, origin);
        const file = await destination(baseName(from), ext);
        if (!file) return null;
        const saved = await write(file, bytes);
        return { name: saved.name, folder: saved.folder };
      } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
    });
  });

  /** A copy as `ext`: `bytes` made by the page (a text or a converted file), or the file itself (`bytes` null). */
  ipcMain.handle('office:save', (_e, source, ext, bytes) => {
    const origin = capture(vault);
    return serial(async () => {
      const from = sourceOf(source);
      // A PDF only as a copy of a PDF (the PDF reader's Save a copy); otherwise PDFs are printed (office:pdf).
      if (!FORMATS[ext] || (ext === 'pdf' && !(/\.pdf$/i.test(from) && bytes == null))) throw new Error('Integra cannot save that kind of copy');
      if (bytes != null && (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_BYTES)) throw new Error('That is too large to export');
      const own = bytes ?? await vault.readBytes(from, { unlimited: true });
      assertCurrent(vault, origin);
      const file = await destination(baseName(from), ext);
      if (!file) return null;
      const saved = await write(file, own);
      return { name: saved.name, folder: saved.folder };
    });
  });
}

module.exports = { registerOfficeExport, FORMATS };
