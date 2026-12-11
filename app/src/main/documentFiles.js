'use strict';
/*
 * The readers' file operations, for a PDF, a Word document, a workbook or a CSV: read the bytes, write changed bytes
 * back, keep the original. pdfFiles.js and the Word reader register one set each.
 *
 * Writing replaces the file whole (vault.replaceBytes: a temporary file renamed into place in a plain
 * folder, a new sealed version in an encrypted one), so a document is never half-written. A write names the version it was made from (modified time and size);
 * if the file changed on disk since, nothing is written and the reader saves a copy instead.
 *
 * The first time Integra changes a file, the file as it was is kept in the app's own folder
 * (Application Support/Integra/<kind>-originals/…, never in the vault), so "Revert to original"
 * can undo every change at once. A kept original is dropped once reverted, or after 30 days.
 *
 * A document is opened whatever its size: there is no ceiling here, so a large PDF reads like any
 * other file. (Reading one whole means its bytes are in memory twice over, main and page.)
 */
const path = require('node:path');
const { capture, assertCurrent } = require('./vaultBoundary');
const { freeName } = require('./vaultFiles');
const { keptOriginals } = require('./documentKept');
const { writeGuard } = require('./writeGuard');

/** What each kind of document is: its channel prefix, its extension, the bytes it starts with. */
const KINDS = {
  pdf: { channel: 'pdfFile', ext: '.pdf', label: 'PDF', magic: '%PDF-', kept: 'pdf-originals' },
  docx: { channel: 'docxFile', ext: '.docx', label: 'Word document', magic: 'PK\x03\x04', kept: 'docx-originals' },
  xlsx: { channel: 'xlsxFile', ext: '.xlsx', label: 'Excel workbook', magic: 'PK\x03\x04', kept: 'xlsx-originals' },
  // A CSV is plain text: nothing to check it starts with.
  csv: { channel: 'csvFile', ext: '.csv', label: 'CSV file', magic: '', kept: 'csv-originals' },
  // A presentation (deckReader.js): JSON, so it starts with a brace.
  slides: { channel: 'slidesFile', ext: '.slides', label: 'presentation', magic: '{', kept: 'slides-originals' },
};

function registerDocumentFiles({ ipcMain, vault, userData, kind }) {
  const spec = KINDS[kind];
  const a = /^[aeiou]/i.test(spec.label) ? 'an' : 'a';
  const pattern = new RegExp(`\\${spec.ext}$`, 'i');
  const docPath = (rel) => {
    if (typeof rel !== 'string' || !pattern.test(rel)) throw new Error(`Not ${a} ${spec.label}`);
    return vault.checkPath(rel);
  };
  const keptNow = () => keptOriginals({ vault, userData, spec });

  function checkBytes(bytes) {
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw new Error(`Invalid ${spec.label}`);
    if (Buffer.from(bytes.subarray(0, spec.magic.length)).toString('latin1') !== spec.magic) throw new Error(`Not ${a} ${spec.label}`);
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  /** Bytes over the file; `check` runs once they are ready, just before they land. */
  async function replace(owner, rel, buffer, writable) {
    writable();
    const { mtimeMs, size } = await vault.replaceBytes(rel, buffer, { check: () => { assertCurrent(vault, owner); docPath(rel); writable(); } });
    return { ok: true, mtimeMs, size };
  }

  const on = (name, fn) => ipcMain.handle(`${spec.channel}:${name}`, fn);

  on('read', async (_e, rel) => {
    const owner = capture(vault);
    docPath(rel);
    const stat = await vault.fileStat(rel);
    const bytes = await vault.readBytes(rel, { unlimited: true });
    assertCurrent(vault, owner);
    return { bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), mtimeMs: stat.mtimeMs, size: stat.size };
  });

  on('stat', async (_e, rel) => {
    try { docPath(rel); const { mtimeMs, size } = await vault.fileStat(rel); return { mtimeMs, size }; } catch { return null; }
  });

  /** Changed bytes over the file they were made from; `{ ok: false, conflict: true }` if it changed since. */
  on('write', async (_e, rel, bytes, base) => {
    const owner = capture(vault);
    const writable = writeGuard(vault, rel);
    const buffer = checkBytes(bytes);
    docPath(rel);
    const stat = await vault.fileStat(rel);
    if (!base || stat.mtimeMs !== base.mtimeMs || stat.size !== base.size) return { ok: false, conflict: true };
    await keptNow().save(rel, () => vault.readBytes(rel, { unlimited: true }));
    assertCurrent(vault, owner);
    return replace(owner, rel, buffer, writable);
  });

  /** A new file beside `rel` (extracted pages, or a copy that lost a conflict); returns its path. */
  on('create', async (_e, rel, bytes, name) => {
    const owner = capture(vault);
    const buffer = checkBytes(bytes);
    docPath(rel);
    const clean = String(name || '').replace(/[/\\:\0]/g, ' ').replace(/^\.+/, '').trim().slice(0, 180);
    if (!pattern.test(clean)) throw new Error('Invalid name');
    const made = await freeName(vault, path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel), clean);
    const writable = writeGuard(vault, made, { create: true });
    assertCurrent(vault, owner);
    writable();
    await vault.createBytes(made, buffer);
    return made;
  });

  on('original', async (_e, rel) => {
    capture(vault);
    docPath(rel);
    const keptAt = await keptNow().keptAt(rel);
    return keptAt ? { keptAt } : null;
  });

  /** The kept original back over the file, after which it is no longer kept. */
  on('revert', async (_e, rel) => {
    const owner = capture(vault);
    const writable = writeGuard(vault, rel);
    const kept = keptNow();
    const buffer = await kept.load(rel);
    docPath(rel);
    const done = await replace(owner, rel, buffer, writable);
    await kept.drop(rel);
    return done;
  });
}

module.exports = { registerDocumentFiles };
