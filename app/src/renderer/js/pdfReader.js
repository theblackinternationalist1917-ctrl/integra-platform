/*
 * Integra's PDF reader: continuous pages with selectable text, links, find, an outline and
 * page thumbnails, zoom, rotation — and marks written into the PDF itself (pdfEditing.js).
 *
 * Built on PDF.js's viewer component (vendor/pdfjs), which draws the pages and their text and
 * link layers. Around it: the bar (pdfBar.js), the sidebar (pdfSidebar.js) and the editing
 * tools (pdfEditing.js), each handed the same `ctx`.
 *
 * Where it differs from Obsidian's reader on purpose: every PDF reopens where you left it
 * (page, zoom, rotation), highlights and drawings are saved into the file so any other reader
 * shows them, the original is kept so every mark can be undone at once, scanned pages can be
 * highlighted freehand, and pages can be reordered, removed or saved out as a new PDF.
 *
 * `compact` is the same reader in a note (`![[paper.pdf]]`) or a preview: no tools, no sidebar.
 */

import { loadViewer, openDocument, isOpenableUrl, el, nameOf, plain } from './pdfLib.js';
import { pdfBar } from './pdfBar.js';
import { pdfSidebar } from './pdfSidebar.js';
import { pdfEditing } from './pdfEditing.js';
import { pdfSync, fingerprint } from './pdfSync.js';
import { pdfPermissions } from './pdfPermissions.js';

// Where each PDF was left: page, place on the page, zoom, rotation. On this Mac only.
const VIEW = (path) => `integra:pdf:view:${path}`;
const readView = (path) => { try { return JSON.parse(localStorage.getItem(VIEW(path))) || {}; } catch { return {}; } };
const FIT_SETTLE_MS = 85;

/**
 * The reader in `host`. Returns `{ open(path, {page}), close(), zoom(dir), followMove(from, to),
 * path, root }`. `onOpenFull(path, page)` is for compact readers: their name opens the full one.
 */
export function pdfReader(host, { api, setStatus = () => {}, compact = false, height, onOpenFull } = {}) {
  const root = el('div', `pdf-reader${compact ? ' is-compact' : ''}`);
  const bar = el('div', 'pdf-bar');
  const body = el('div', 'pdf-body');
  const side = el('aside', 'pdf-side');
  side.hidden = true;
  const stage = el('div', 'pdf-stage');
  const scroll = el('div', 'pdf-scroll');
  scroll.tabIndex = 0;
  const pages = el('div', 'pdfViewer');
  const notice = el('div', 'pdf-notice');
  notice.hidden = true;
  scroll.append(pages);
  stage.append(scroll, notice);
  body.append(side, stage);
  root.append(bar, body);
  if (compact && height) root.style.height = `${height}px`;
  host.append(root);

  const ctx = { api, setStatus, root, bar, side, stage, scroll, compact, onOpenFull, path: null, doc: null, file: null, writable: !compact };
  let ready = null;
  let token = 0;

  function say(text, { busy = false } = {}) {
    notice.replaceChildren(el('p', null, text));
    notice.classList.toggle('is-busy', busy);
    notice.hidden = false;
  }

  async function setup() {
    const { lib, viewer: V } = await loadViewer();
    const eventBus = new V.EventBus();
    const linkService = new V.PDFLinkService({ eventBus, externalLinkTarget: V.LinkTarget.BLANK, externalLinkRel: 'noopener noreferrer nofollow' });
    const findController = new V.PDFFindController({ eventBus, linkService, updateMatchesCountOnProgress: true });
    const viewer = new V.PDFViewer({
      container: scroll, viewer: pages, eventBus, linkService, findController,
      textLayerMode: 1,
      annotationMode: lib.AnnotationMode.ENABLE_FORMS,
      annotationEditorMode: compact ? lib.AnnotationEditorType.DISABLE : lib.AnnotationEditorType.NONE,
      // Softer than PDF.js's own, closer to the paper; a highlighter's yellow first.
      annotationEditorHighlightColors: 'yellow=#FFE27A,green=#A8E6B0,blue=#A7D0F5,pink=#F5B3CE,red=#F59A8F',
      enableHighlightFloatingButton: !compact,
      imageResourcesPath: new URL('../vendor/pdfjs/images/', import.meta.url).href,
      maxCanvasPixels: 2 ** 24, // ~64 MB per page canvas at most; this may be an 8 GB Mac
    });
    linkService.setViewer(viewer);
    Object.assign(ctx, { lib, V, eventBus, linkService, findController, viewer });

    // A page's view, once its pages exist: where it was left, or the page a link asked for.
    eventBus.on('pagesinit', () => {
      const view = ctx.pendingView || {};
      ctx.pendingView = null;
      viewer.pagesRotation = [0, 90, 180, 270].includes(view.rotation) ? view.rotation : 0;
      viewer.currentScaleValue = view.scale || 'page-width';
      const page = Math.min(Math.max(1, view.page || 1), viewer.pagesCount);
      // As a destination, not a scroll position: the viewer keeps a destination through the
      // rescale that follows when the pane settles its width, and would lose a bare scrollTop.
      const pageView = viewer.getPageView(page - 1);
      const top = view.offset && pageView ? pageView.viewport.convertToPdfPoint(0, view.offset * pageView.height)[1] : null;
      if (top === null) viewer.currentPageNumber = page;
      else viewer.scrollPageIntoView({ pageNumber: page, destArray: [null, { name: 'XYZ' }, null, top, null], ignoreDestinationZoom: true });
      // Its remembered location is otherwise still page 1 until the next frame, and a refit in
      // between (the pane settling its width) would scroll back to it.
      viewer.update();
    });

    // Each refit updates every PDF.js page view. Keep the drawn page during an animation or drag,
    // then fit once at the final size. Height-only changes matter to fit-page and auto.
    let fitting = 0, lastDoc = null, lastWidth = 0, lastHeight = 0;
    new ResizeObserver(() => {
      clearTimeout(fitting);
      const doc = ctx.doc;
      if (!doc || !scroll.clientWidth) return;
      fitting = setTimeout(() => {
        const preset = viewer.currentScaleValue;
        if (ctx.doc !== doc || !['page-width', 'page-fit', 'auto'].includes(preset)) return;
        const width = scroll.clientWidth, height = scroll.clientHeight;
        if (!width || (doc === lastDoc && width === lastWidth && (preset === 'page-width' || height === lastHeight))) return;
        lastDoc = doc; lastWidth = width; lastHeight = height;
        viewer.currentScaleValue = preset;
      }, FIT_SETTLE_MS);
    }).observe(scroll);

    ctx.ui = pdfBar(ctx);
    if (!compact) {
      ctx.sidebar = pdfSidebar(ctx);
      ctx.editing = pdfEditing(ctx);
      ctx.permissions = pdfPermissions(ctx);
      ctx.sync = pdfSync(ctx); // a member's (or another app's) newer version, while it is open
    }
  }

  // Links leave the app only for the web and mail; any other scheme does nothing.
  scroll.addEventListener('click', (event) => {
    const link = event.target.closest?.('a[href]');
    if (!link) return;
    const href = link.getAttribute('href');
    if (href.startsWith('#') || isOpenableUrl(href)) return;
    event.preventDefault();
    event.stopPropagation();
    setStatus('Only web and mail links open from a PDF');
  }, true);

  function saveView() {
    const { viewer, path } = ctx;
    if (!ctx.doc || !viewer?.pagesCount || compact) return;
    const page = viewer.currentPageNumber;
    const box = viewer.getPageView(page - 1)?.div;
    if (!box?.offsetHeight) return; // not on screen: the last place saved still stands
    const offset = Math.max(0, (scroll.scrollTop - box.offsetTop) / box.offsetHeight);
    try {
      localStorage.setItem(VIEW(path), JSON.stringify({ page, offset: Math.round(offset * 1000) / 1000, scale: viewer.currentScaleValue, rotation: viewer.pagesRotation }));
    } catch { /* storage full: the view is a convenience */ }
  }

  /** Hand the viewer a document made from `bytes`; `view` is where to put it. */
  async function show(bytes, file, view, mine) {
    say('Opening…', { busy: true });
    // Before PDF.js takes the bytes (it moves them to its worker): what this document was read from.
    const [doc, base] = await Promise.all([load(bytes, mine), compact ? null : fingerprint(bytes)]);
    if (!doc) return false;
    if (mine !== token) { doc.destroy(); return false; }
    ctx.doc = doc;
    ctx.file = file;
    ctx.base = base;
    ctx.pendingView = view;
    ctx.viewer.setDocument(doc);
    ctx.linkService.setDocument(doc, null);
    notice.hidden = true;
    ctx.ui.loaded(doc);
    ctx.sidebar?.load(doc);
    ctx.editing?.load(doc);
    ctx.editing?.setWritable(ctx.writable);
    return true;
  }

  /** The document, asking for a password if it has one. Null if it cannot be opened. */
  async function load(bytes, mine) {
    const task = await openDocument(api, bytes);
    task.onPassword = (answer, reason) => {
      if (mine !== token) { task.destroy(); return; }
      askPassword(reason === 2 ? 'That password is not right. Try again:' : 'This PDF is protected by a password:', answer, () => task.destroy());
    };
    try { return await task.promise; }
    catch (error) {
      if (mine === token && error?.name !== 'AbortException' && !/destroyed/i.test(plain(error))) say(`Can't open ${nameOf(ctx.path)} — ${plain(error)}`);
      return null;
    }
  }

  function askPassword(text, answer, cancel) {
    const form = el('form', 'pdf-password');
    const field = el('input');
    field.type = 'password';
    field.autocomplete = 'off';
    const go = el('button', 'pdf-btn', 'Open');
    const no = el('button', 'pdf-btn', 'Cancel');
    no.type = 'button';
    no.addEventListener('click', () => { cancel(); say('Not opened.'); });
    form.append(el('p', null, text), field, go, no);
    form.addEventListener('submit', (event) => { event.preventDefault(); say('Opening…', { busy: true }); answer(field.value); });
    notice.replaceChildren(form);
    notice.hidden = false;
    field.focus();
  }

  // Closes run one after another: a second open while the first close is still saving waits
  // for it, rather than having the first close clear the new document.
  let closing = Promise.resolve(), pendingCloses = 0;
  function close() {
    token += 1;
    pendingCloses += 1;
    closing = closing.then(closeNow, closeNow).finally(() => { pendingCloses -= 1; });
    return closing;
  }
  async function closeNow() {
    if (!ctx.doc) return;
    saveView();
    await ctx.editing?.flush();
    const doc = ctx.doc;
    ctx.doc = null;
    ctx.viewer.setDocument(null);
    ctx.linkService.setDocument(null);
    ctx.sidebar?.clear();
    ctx.ui.reset();
    await doc.destroy();
  }

  const reader = {
    root,
    get path() { return ctx.path; },
    get doc() { return ctx.doc; },
    async open(path, { page } = {}) {
      if (!pendingCloses && ctx.doc && ctx.path === path) {
        if (page) ctx.viewer.currentPageNumber = Math.min(Math.max(1, page), ctx.doc.numPages);
        if (!compact) scroll.focus({ preventScroll: true });
        return;
      }
      const closed = close();
      const mine = token;
      await closed;
      if (mine !== token) return;
      ctx.path = path;
      ready ||= setup();
      await ready;
      if (mine !== token) return;
      await ctx.permissions?.refresh();
      if (mine !== token) return;
      ctx.ui.setName(path);
      say('Opening…', { busy: true });
      let file;
      try { file = await api.pdfFile.read(path); } catch (error) { if (mine === token) say(`Can't open ${nameOf(path)} — ${plain(error)}`); return; }
      if (mine !== token) return;
      const view = { ...(compact ? {} : readView(path)), ...(page ? { page, offset: 0 } : {}) };
      if (await show(file.bytes, { mtimeMs: file.mtimeMs, size: file.size }, view, mine) && !compact) scroll.focus({ preventScroll: true });
    },
    close,
    flush: () => ctx.editing?.flush(),
    /** The same file again from `bytes` (after a page change, or a change on disk), keeping the place. */
    async reload(bytes, file) {
      saveView();
      const doc = ctx.doc;
      const mine = ++token;
      ctx.doc = null;
      ctx.viewer.setDocument(null);
      ctx.sidebar?.clear();
      await doc?.destroy();
      return show(bytes, file, readView(ctx.path), mine);
    },
    /** ⌘+ / ⌘−. */
    zoom(direction) {
      if (!ctx.doc) return false;
      if (direction > 0) ctx.viewer.increaseScale(); else ctx.viewer.decreaseScale();
      return true;
    },
    /** The file was renamed or moved while open: follow it, and its remembered place. */
    followMove(from, to) {
      if (ctx.path !== from) return;
      try { const view = localStorage.getItem(VIEW(from)); if (view) localStorage.setItem(VIEW(to), view); } catch { /* convenience */ }
      ctx.path = to;
      ctx.ui?.setName(to);
    },
    /** Before the reader is taken off the page: its place remembered, a text box being typed committed. */
    leaving() { saveView(); ctx.editing?.commit(); },
  };
  ctx.reader = reader;
  root.pdf = ctx; // for the live benches, over CDP

  root.addEventListener('keydown', (event) => {
    const mod = event.metaKey || event.ctrlKey;
    if (mod && !event.shiftKey && event.key.toLowerCase() === 'f') { event.preventDefault(); ctx.ui?.find?.open(); }
    else if (mod && event.key.toLowerCase() === 'g') { event.preventDefault(); ctx.ui?.find?.again(event.shiftKey); }
    else if (mod && event.key === '0' && ctx.doc) { event.preventDefault(); ctx.viewer.currentScaleValue = 'page-width'; }
  });
  return reader;
}
