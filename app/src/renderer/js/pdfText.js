/*
 * Material for an AI plan, read from the files someone drops in or chooses: text and markdown
 * as they are, PDFs through PDF.js (vendored, loaded the first time one is read), and Word, RTF
 * and web pages through macOS's own converter in the main process. Everything becomes plain text
 * here, so no file path ever has to be trusted from the page.
 */

const TEXT = /\.(md|markdown|txt|csv|json|tex|org|rst)$/i;
const CONVERT = /\.(docx?|rtfd?|odt|html?|webarchive)$/i;
const MAX_BYTES = 25 * 1024 * 1024;
export const ACCEPT = '.md,.markdown,.txt,.csv,.json,.tex,.pdf,.docx,.rtf,.odt,.html,.htm'
  + (['linux', 'win32'].includes(globalThis.integra?.platform) ? '' : ',.doc'); // .doc needs macOS's textutil

let pdfjs = null;
export async function loadPdf() {
  if (!pdfjs) {
    pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  }
  return pdfjs;
}

const VENDOR = new URL('../vendor/pdfjs/', import.meta.url).href;

/** PDF.js's binary-data hook: the data files come from the main process, since the page may not fetch. */
function assetFactory(api) {
  return class {
    constructor(urls) { this.urls = urls; }
    async fetch({ kind, filename }) { return api.pdfFile.asset(kind, filename); }
  };
}

/**
 * How a document is opened from bytes, wherever it is opened — the reader (pdfLib.js) and the
 * assistant's reading (pdfExtract.js). The fonts, character maps and decoders arrive through
 * `pdfFile:asset`, so a PDF that names Helvetica without embedding it reads as it should — and
 * naming the paths without that route would only make PDF.js fetch them, which the page may not do.
 */
export function pdfDocumentOptions(api, bytes, { password } = {}) {
  return {
    data: new Uint8Array(bytes),
    password,
    isEvalSupported: false,
    useWorkerFetch: false,
    ...(api ? {
      BinaryDataFactory: assetFactory(api),
      cMapUrl: `${VENDOR}cmaps/`,
      standardFontDataUrl: `${VENDOR}standard_fonts/`,
      wasmUrl: `${VENDOR}wasm/`,
    } : {}),
  };
}

/** A PDF's text, one entry per page, each without its trailing blank lines — so a page's line
 *  count is exact, and a citation's line can be mapped back to the page it came from. */
export async function pdfPages(bytes, { api = null, disableFontFace = true } = {}) {
  const lib = await loadPdf();
  const doc = await lib.getDocument({ ...pdfDocumentOptions(api, bytes), disableFontFace }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const content = await (await doc.getPage(n)).getTextContent();
    pages.push(content.items.map((item) => item.str + (item.hasEOL ? '\n' : ' ')).join('').replace(/[ \t]+\n/g, '\n').replace(/\n+$/, ''));
  }
  await doc.destroy();
  return pages;
}

/** A PDF's text, page by page, as one text: what an AI plan reads. A scanned PDF has none, and says so. */
export async function pdfText(bytes, options) {
  return (await pdfPages(bytes, options)).join('\n\n').trim();
}

/** One chosen or dropped file as `{name, text}`, or an error that says what went wrong. */
export async function readFile(file, api) {
  if (file.size > MAX_BYTES) throw new Error(`${file.name} is larger than 25 MB`);
  let text;
  if (TEXT.test(file.name)) text = await file.text();
  else if (/\.pdf$/i.test(file.name)) text = await pdfText(await file.arrayBuffer(), { api });
  else if (CONVERT.test(file.name)) text = await api.goals.convert(file.name, new Uint8Array(await file.arrayBuffer()));
  else throw new Error(`${file.name}: Integra reads text, markdown, PDF, Word, RTF and web pages`);
  if (!text.trim()) throw new Error(`${file.name} has no text to read — a scanned PDF needs OCR first`);
  return { name: file.name, text };
}
