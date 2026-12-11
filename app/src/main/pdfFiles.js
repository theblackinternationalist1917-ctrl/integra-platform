'use strict';
/*
 * The PDF reader's file operations: a PDF's bytes, marks written back over the version read,
 * the original kept (documentFiles.js, shared with the Word reader) — and the data files PDF.js
 * asks for, from the vendored copy only.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { registerDocumentFiles } = require('./documentFiles');

const VENDOR = path.join(__dirname, '..', 'renderer', 'vendor', 'pdfjs');
const ASSETS = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' };

function registerPdfFiles({ ipcMain, vault, userData }) {
  registerDocumentFiles({ ipcMain, vault, userData, kind: 'pdf' });

  /** PDF.js's own data files (fonts, character maps, decoders), from the vendored copy only. */
  ipcMain.handle('pdfFile:asset', (_e, kind, filename) => pdfAsset(kind, filename));
}

async function pdfAsset(kind, filename) {
    if (!Object.hasOwn(ASSETS, kind) || typeof filename !== 'string' || !/^[\w.-]+$/.test(filename) || filename.startsWith('.'))
      throw new Error('Unknown PDF asset');
    const data = await fs.readFile(path.join(VENDOR, ASSETS[kind], filename));
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

module.exports = { registerPdfFiles, pdfAsset };
