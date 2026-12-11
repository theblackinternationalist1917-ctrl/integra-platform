/*
 * The assistant's PDF (and spreadsheet) reading: the page's half of it.
 *
 * The assistant's tools run in the main process — that is where the filesystem and the vault
 * boundary are — and the main process has no PDF reader (PDF.js needs a DOM). This page has one:
 * pdfText.js over the vendored PDF.js, the same reader the Goals wizard's material and the PDF
 * reader itself use. So main asks, and this answers.
 *
 * Main names the file; the page never does. The bytes still come through `pdfFile.read`, which
 * checks the path is inside the vault, is a plain file and really is a PDF, so nothing here can
 * reach outside the vault or hand back something that is not a PDF.
 */
import { pdfPages } from './pdfText.js';

export function registerPdfExtract({ api }) {
  api.pdfFile.onExtract(async (path) => {
    // A spreadsheet: one page per sheet (sheetText.js), loaded only when the assistant first reads one.
    if (/\.(xlsx|csv)$/i.test(path)) return (await import('./sheetText.js')).sheetPages(api, path);
    if (/\.slides$/i.test(path)) return (await import('./deckText.js')).deckPages(api, path);
    const file = await api.pdfFile.read(path);
    return { pages: await pdfPages(file.bytes, { api }), mtimeMs: file.mtimeMs, size: file.size };
  });
}
