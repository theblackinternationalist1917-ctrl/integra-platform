# PDF.js 5.7.284 (vendored)

[PDF.js](https://mozilla.github.io/pdf.js/) (Apache-2.0, licence beside this file), copied from the
npm package by `scripts/vendor-pdfjs.js` — run it to update, after changing the version there.

- `pdf.min.mjs`, `pdf.worker.min.mjs`: the library. Draws Export to PDF's preview, reads a PDF's text
  for an AI plan (`js/pdfText.js`), and runs the PDF reader.
- `pdf_viewer.mjs`: the viewer component the PDF reader (`js/pdfReader.js`) is built on — pages,
  text and link layers, find, the annotation editors.
- `pdf_viewer.css`: its stylesheet, rewritten on the way in to apply only inside `.pdf-reader`
  (see the script for why), and `images/`, the icons it uses.
- `wasm/`: the decoders for scanned pages (JBIG2, CCITT, JPEG 2000) and colour management, with
  their licences. Not the JavaScript sandbox: PDF scripts are never run.
- `standard_fonts/`, `cmaps/`: fonts for PDFs that name Helvetica or Times without embedding them,
  and the character maps CJK text needs.

The page's security policy allows no fetches, so the reader asks the main process for these data
files (`pdfFile:asset` in `src/main/pdfFiles.js`, which serves this folder only).
