/*
 * PDFs, audio, video and images: shown in a note by `![[file]]`, and on their own when
 * clicked in the file list.
 *
 * PDFs open in Integra's own reader (pdfReader.js): the full one in the centre pane, a compact
 * one where a note embeds a PDF. Recordings and films use the platform's <audio> and <video>
 * players, fed through `integra-media:`, the vault-bounded protocol the images already use.
 *
 * Obsidian's embed options carry over: `![[paper.pdf#page=3]]` opens at a page,
 * `![[paper.pdf#height=400]]` sets the frame's height, and `![[clip.mp4|480]]` a width.
 */

import { registerPdfExtract } from './pdfExtract.js';
import { IMAGE, AUDIO, VIDEO, PDF, DOCX, SHEET, DECK, kindOf, mediaUrl, opensInViewer } from './mediaTypes.js';

export { IMAGE, AUDIO, VIDEO, PDF, DOCX, SHEET, DECK, kindOf, mediaUrl, opensInViewer };

// Loaded the first time a PDF is shown, not with the editor (and not in the unit tests' Node).
const loadReader = () => import('./pdfReader.js').then((m) => m.pdfReader);

/** What the PDF readers need from the app: the API, the status line, and a way to open one in full. */
let pdfDeps = null;
export function configureMedia(deps) {
  pdfDeps = deps;
  // The assistant's PDF reading goes through this page's reader — main asks, this answers, because
  // main has no PDF reader of its own (pdfExtract.js).
  registerPdfExtract({ api: deps.api });
}

/** A citation into a file that opens in the viewer: a PDF's cited line opens the page it is on, a spreadsheet's its sheet. */
export async function openViewerAt(api, source, open) {
  const page = /\.(pdf|xlsx|csv|slides)$/i.test(source.path) ? await api.assistant.pdfPage(source.path, source.start_line || 1).catch(() => null) : null;
  return open(source.path, page ? { page } : {});
}

/*
 * Compact readers are closed when their element leaves the page (a note scrolled, a preview
 * replaced), so a PDF in a note does not hold its document after the note is gone.
 */
const compactReaders = new Set();
let sweepTimer = null;
let sweeper = null;
const sweep = () => {
  clearTimeout(sweepTimer);
  sweepTimer = setTimeout(() => {
    for (const reader of compactReaders) if (!reader.root.isConnected) { compactReaders.delete(reader); reader.close(); }
    if (!compactReaders.size) sweeper.disconnect();
  }, 1000);
};

function compactPdf(path, { page, height }) {
  const box = document.createElement('div');
  box.className = 'media-pdf';
  if (height) box.style.height = `${height}px`;
  if (!pdfDeps) return box;
  loadReader().then((pdfReader) => {
    const reader = pdfReader(box, {
      api: pdfDeps.api, setStatus: pdfDeps.setStatus, compact: true,
      onOpenFull: (file, at) => pdfDeps.openFile(file, { page: at }),
    });
    sweeper ||= new MutationObserver(sweep);
    if (!compactReaders.size) sweeper.observe(document.body, { childList: true, subtree: true });
    compactReaders.add(reader);
    reader.open(path, { page });
  });
  return box;
}

/** `page=3&height=400` (after the `#` of a link) as `{ page: 3, height: 400 }`. */
export function mediaOptions(fragment = '') {
  const out = {};
  for (const part of fragment.split('&')) {
    const [key, value] = part.split('=');
    if ((key === 'page' || key === 'height') && Number(value) > 0) out[key] = Number(value);
  }
  return out;
}

/**
 * The element for one file. `onResize` is called when its size becomes known, so a host
 * that lays out around it (the editor) can measure again.
 */
export function mediaElement(path, { page, height, width, onResize } = {}) {
  const kind = kindOf(path);
  const name = path.split('/').pop();
  if (kind === 'pdf') return compactPdf(path, { page, height });
  if (kind === 'audio' || kind === 'video') {
    const player = document.createElement(kind);
    player.className = `media-${kind}`;
    player.controls = true;
    player.preload = 'metadata';
    player.src = mediaUrl(path);
    if (width) player.style.width = `${width}px`;
    player.addEventListener('loadedmetadata', () => onResize?.());
    // A file the platform cannot decode says so, instead of a player that never starts.
    player.addEventListener('error', () => {
      const note = document.createElement('span');
      note.className = 'media-unplayable';
      note.textContent = `Can't play ${name} — this format isn't supported`;
      player.replaceWith(note);
      onResize?.();
    });
    return player;
  }
  if (kind === 'image') {
    const img = document.createElement('img');
    img.className = 'media-image';
    img.src = mediaUrl(path);
    img.alt = name;
    if (width) img.style.width = `${width}px`;
    img.addEventListener('load', () => onResize?.());
    return img;
  }
  return null;
}

const LOADERS = {
  pdf: () => loadReader(),
  docx: () => import('./docxReader.js').then((m) => m.docxReader),
  sheet: () => import('./sheetReader.js').then((m) => m.sheetReader),
  deck: () => import('./deckReader.js').then((m) => m.deckReader),
};

/**
 * The centre pane's viewer, for a PDF, a Word document, a recording, a film or a picture clicked
 * in the file list: the file fills the pane. A PDF or a Word document gets its full reader, with
 * its name in the reader's bar; anything else its name above it. `show(path, {page})` / `hide()`.
 */
export function mediaViewer(host) {
  const pane = document.createElement('div');
  pane.className = 'media-viewer';
  pane.hidden = true;
  host.append(pane);
  const readers = {};
  let active = null;
  const changed = (opened = false) => pane.dispatchEvent(new CustomEvent('integra:viewer-changed', { bubbles: true, detail: { opened } }));
  async function readerFor(kind) {
    if (!readers[kind]) {
      const make = await LOADERS[kind]();
      readers[kind] ||= make(document.createElement('div'), { api: pdfDeps.api, setStatus: pdfDeps.setStatus });
      readers[kind].toolbar = readers[kind].root.querySelector(':scope > .pdf-bar');
      readers[kind].kind = kind;
    }
    return readers[kind];
  }
  async function leave(except) {
    for (const reader of Object.values(readers)) if (reader !== except) { reader.leaving(); await reader.close(); }
  }
  return {
    async show(path, { page } = {}) {
      const kind = kindOf(path) === 'pdf' ? 'pdf' : DOCX.test(path) ? 'docx' : SHEET.test(path) ? 'sheet' : DECK.test(path) ? 'deck' : null;
      if (kind && pdfDeps) {
        const reader = await readerFor(kind);
        await leave(reader);
        active = reader;
        if (!pane.contains(reader.root)) pane.replaceChildren(reader.root);
        pane.hidden = false;
        try { return await reader.open(path, { page }); } finally { changed(true); }
      }
      active = null;
      await leave();
      const title = document.createElement('div');
      title.className = 'media-viewer-title';
      title.textContent = path.split('/').pop();
      const element = mediaElement(path);
      const stage = document.createElement('div');
      stage.className = `media-viewer-stage media-viewer-${kindOf(path)}`;
      if (element) stage.append(element);
      pane.replaceChildren(title, stage);
      pane.hidden = false;
      changed(true);
    },
    hide() {
      // Emptied, not just hidden, so a video stops playing when you go back to a note; a PDF's
      // last marks and a document's last edits are saved as it closes.
      active = null;
      leave();
      pane.replaceChildren();
      pane.hidden = true;
      changed();
    },
    /** ⌘+ / ⌘− while a PDF or a document is showing zoom it; false when there is none. */
    zoom(direction) { return !pane.hidden && Boolean(active?.doc) && active.zoom(direction); },
    followMove(from, to) { for (const reader of Object.values(readers)) reader.followMove(from, to); },
    /** ⌘S: a PDF's pending marks, or a document's edits, written now. */
    save() { return active?.flush(); },
    get open() { return !pane.hidden; },
    get toolbar() { return !pane.hidden && active?.toolbar ? { root: active.root, bar: active.toolbar, kind: active.kind, path: active.path } : null; },
    /** ⌘⇧Enter over a presentation plays it; false when what is showing is not one. */
    present() { return !pane.hidden && Boolean(active?.present) && (active.present(), true); },
    get path() { return pane.hidden ? null : active?.path || null; },
  };
}
