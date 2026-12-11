'use strict';
/*
 * A PDF as the assistant and the index both see it: its pages joined into one text, and the line
 * each page starts on.
 *
 * One rule, in one place, because a citation's line is a line of *this* text: what the host serves
 * (vaultHost.js) and what the index ranks (vaultIndex.js) have to build it the same way, or a cited
 * line would point at a different page than the passage it came from.
 */

/** The most text one PDF contributes. The same bound as a note read, and for the same reason: the
 *  engine's protocol message is 4 MB once JSON-escaped. A document longer than this is refused
 *  rather than truncated, and the index does not rank text the assistant could never be shown. */
const PDF_LIMIT = 3 * 1024 * 1024;

/** The documents the assistant reads — the only non-note files its tools will open: PDFs, and
 *  spreadsheets (.xlsx, .csv), each sheet one page of tab-separated rows, and presentations (.slides),
 *  each slide one page with its speaker notes (js/pdfExtract.js). */
const DOCUMENT = /\.(pdf|xlsx|csv|slides)$/i;

/** Pages joined with a blank line, as one text, and the line each page starts on — so a citation's
 *  line number (a line of this text, not of the file) maps back to the page it came from. */
function paginate(pages) {
  let content = '', line = 1;
  const starts = [];
  pages.forEach((page, i) => {
    const text = String(page ?? '').replace(/\n+$/, '');
    if (i) { content += '\n\n'; line += 2; }
    starts.push({ page: i + 1, line });
    content += text;
    line += text.split('\n').length - 1;
  });
  return { content, starts };
}

/** How many documents' texts are held to quote passages from; beyond that they are read again. */
const DOC_TEXTS = 4;

/**
 * The vault's documents, as the index and the assistant read them.
 *
 * A document is read through the page — main has no PDF reader of its own, so main asks and the page
 * answers (pdfExtract.js, js/pdfExtract.js) — which is slow enough to be worth keeping: extraction
 * of an 873-page book measured about two seconds and about 1.4 MB of text. The *text* is held for
 * the last few documents, to quote passages from; what the index keeps of it is term counts, as it
 * does for a note.
 */
class Documents {
  constructor({ extractPdf = null } = {}) { this.extractPdf = extractPdf; this.texts = new Map(); this.generation = 0; }

  /**
   * A document for the index: its text where the page can give one, and nothing where it cannot.
   * `unread` marks a failure that may pass next time (the page not being there yet), so the next
   * build tries again rather than leaving a name-only entry standing for the whole session.
   */
  async entry(relPath, mtimeMs) {
    const generation = this.generation;
    let text = null, unread = false;
    if (this.extractPdf) {
      try {
        const { pages } = await this.extractPdf(relPath);
        const built = paginate(pages);
        if (Buffer.byteLength(built.content, 'utf8') <= PDF_LIMIT) text = built.content.trim() ? built.content : null;
      } catch { unread = true; }
    }
    if (text && generation === this.generation) this.#hold(relPath, text);
    return { mtimeMs, text, unread };
  }

  /** A document's text: the one held from its last read, or read again now. Throws if it cannot be. */
  async text(relPath) {
    const generation = this.generation;
    const held = this.texts.get(relPath);
    if (held !== undefined) return held;
    if (!this.extractPdf) throw new Error('Reading a PDF needs the app window');
    const { pages } = await this.extractPdf(relPath);
    const { content } = paginate(pages);
    if (generation === this.generation) this.#hold(relPath, content);
    return content;
  }

  #hold(relPath, text) {
    this.texts.delete(relPath); this.texts.set(relPath, text);
    while (this.texts.size > DOC_TEXTS) this.texts.delete(this.texts.keys().next().value);
  }

  forget(relPath) { this.texts.delete(relPath); }
  clear() { this.generation++; this.texts.clear(); }
}

module.exports = { paginate, PDF_LIMIT, DOCUMENT, Documents };
