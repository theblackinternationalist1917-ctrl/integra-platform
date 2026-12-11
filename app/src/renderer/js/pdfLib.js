/*
 * PDF.js for the reader: the library, its viewer component, and a document opened from bytes.
 *
 * The viewer component expects the library on `globalThis.pdfjsLib`, so it is imported only
 * after that is set, and only the first time a PDF is opened. The data files PDF.js asks for
 * (fonts, character maps, the decoders for scanned pages) come through the main process from
 * the vendored copy: the page's security policy allows it no fetches of its own.
 */

import { loadPdf, pdfDocumentOptions } from './pdfText.js';
import { el, plainError as plain } from './dom.js';
export { el, plain };

let viewer = null;

/** `{ lib, viewer }`: pdf.min.mjs and pdf_viewer.mjs, loaded once. */
export async function loadViewer() {
  const lib = await loadPdf();
  if (!viewer) {
    globalThis.pdfjsLib = lib;
    viewer = await import('../vendor/pdfjs/pdf_viewer.mjs');
  }
  return { lib, viewer };
}

/**
 * A document from `bytes`. Scripts in the PDF are never run, and no font program is evaluated
 * as code; the decoders' fallbacks load from the vendored folder if WebAssembly is refused.
 * The options themselves are pdfText.js's, so a document opens the same way however it is read.
 */
export async function openDocument(api, bytes, { password } = {}) {
  const { lib } = await loadViewer();
  return lib.getDocument({
    ...pdfDocumentOptions(api, bytes, { password }),
    // A PDF's own quirks (an odd border width, a missing font) are not the app's warnings.
    verbosity: lib.VerbosityLevel.ERRORS,
    enableXfa: false,
  });
}

/** Only the web and mail leave the app, as everywhere else in it. */
export const isOpenableUrl = (url) => /^(https?|mailto):/i.test(String(url || ''));
export const nameOf = (path) => (path || '').split('/').pop();

