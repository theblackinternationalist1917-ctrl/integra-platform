/*
 * The PDF reader's sidebar: the pages as thumbnails, and the PDF's own table of contents.
 *
 * Thumbnails are drawn when they scroll into view, so a 600-page book costs nothing until you
 * look. Clicking one goes to it; ⌘-click and ⇧-click select several. Selected pages can be
 * dragged to a new place, deleted (Delete key) or saved as a new PDF — from their right-click
 * menu, where Copy link also is. The page operations are pdfEditing.js's.
 */

import { el, isOpenableUrl } from './pdfLib.js';
import { menu } from './contextMenu.js';

const THUMB = 116; // CSS pixels wide

export function pdfSidebar(ctx) {
  const { side } = ctx;
  const tabs = el('div', 'pdf-side-tabs');
  const tab = (label) => { const b = el('button', 'pdf-side-tab', label); b.type = 'button'; tabs.append(b); return b; };
  const pagesTab = tab('Pages');
  const contentsTab = tab('Contents');
  const list = el('div', 'pdf-thumbs');
  list.tabIndex = 0;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-multiselectable', 'true');
  list.setAttribute('aria-label', 'Pages');
  const outline = el('div', 'pdf-outline');
  outline.hidden = true;
  side.append(tabs, list, outline);

  let doc = null;
  let items = [];
  let selected = new Set();
  let painted = new Set();
  let anchor = 1;
  let currentPage = 1;
  let observer = null;
  let pagesLoading = null, outlineLoading = null;
  let idle = 0, active = null;
  const nearby = new Set();
  let base = [3, 4]; // the first page's width and height, unrotated: the shape of an undrawn thumbnail
  const turned = () => (ctx.viewer?.pagesRotation || 0) % 180 !== 0;
  const ratio = () => (turned() ? `${base[1]} / ${base[0]}` : `${base[0]} / ${base[1]}`);

  function showTab(which) {
    pagesTab.classList.toggle('is-on', which === 'pages');
    contentsTab.classList.toggle('is-on', which === 'contents');
    list.hidden = which !== 'pages';
    outline.hidden = which !== 'contents';
    if (list.hidden) stopThumbs();
    activate();
  }
  pagesTab.addEventListener('click', () => showTab('pages'));
  contentsTab.addEventListener('click', () => showTab('contents'));
  showTab('pages');

  // --- thumbnails -------------------------------------------------------------------------------
  const pagesShown = () => !side.hidden && !list.hidden;
  const revealCurrent = () => {
    if (pagesShown()) items[currentPage - 1]?.node.scrollIntoView({ block: 'nearest', container: 'nearest' });
  };

  function stopThumbs() {
    cancelIdleCallback(idle); idle = 0;
    if (active && !active.cancelled) { active.cancelled = true; active.task?.cancel(); }
  }

  function queueThumb() {
    if (idle || active || !doc || !pagesShown() || ![...nearby].some(item => !item.drawn)) return;
    idle = requestIdleCallback(() => {
      idle = 0;
      const item = [...nearby].find(item => !item.drawn);
      if (item && doc && pagesShown()) void draw(item);
    }, { timeout: 180 });
  }

  async function draw(item) {
    const job = { item, cancelled: false, task: null };
    active = job;
    try {
      const page = await doc.getPage(item.n);
      if (job.cancelled) return;
      const viewport = page.getViewport({ scale: 1, rotation: (page.rotate + (ctx.viewer?.pagesRotation || 0)) % 360 });
      const scale = (THUMB * Math.min(2, devicePixelRatio || 1)) / viewport.width;
      const scaled = page.getViewport({ scale, rotation: viewport.rotation });
      const canvas = el('canvas');
      canvas.width = Math.round(scaled.width);
      canvas.height = Math.round(scaled.height);
      job.task = page.render({ canvasContext: canvas.getContext('2d'), viewport: scaled });
      job.task.onContinue = resume => requestIdleCallback(() => { if (!job.cancelled) resume(); }, { timeout: 180 });
      await job.task.promise;
      if (job.cancelled) return;
      item.drawn = true;
      item.frame.style.aspectRatio = `${scaled.width} / ${scaled.height}`;
      item.frame.replaceChildren(canvas);
    } catch {
      if (!job.cancelled) item.drawn = true; // a damaged page is left blank without retrying every frame
    } finally { active = null; queueThumb(); }
  }

  function build(count) {
    observer?.disconnect();
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const item = items[Number(entry.target.dataset.page) - 1];
        if (item?.node !== entry.target) continue;
        if (entry.isIntersecting) nearby.add(item); else nearby.delete(item);
      }
      if (active && !nearby.has(active.item)) stopThumbs();
      queueThumb();
    }, { root: list, rootMargin: '120px 0px' });
    items = [];
    const nodes = [];
    for (let n = 1; n <= count; n += 1) {
      const node = el('div', 'pdf-thumb');
      node.dataset.page = String(n);
      node.draggable = true;
      node.setAttribute('role', 'option');
      node.setAttribute('aria-label', `Page ${n}`);
      node.setAttribute('aria-selected', 'false');
      const frame = el('div', 'pdf-thumb-frame');
      frame.style.aspectRatio = ratio();
      node.append(frame, el('span', 'pdf-thumb-n', String(n)));
      items.push({ n, node, frame, drawn: false });
      nodes.push(node);
      observer.observe(node);
    }
    list.replaceChildren(...nodes);
    paintSelection();
    items[currentPage - 1]?.node.classList.add('is-current');
    revealCurrent();
  }

  function paintSelection() {
    for (const n of new Set([...painted, ...selected])) {
      if (painted.has(n) === selected.has(n)) continue;
      const node = items[n - 1]?.node;
      node?.classList.toggle('is-selected', selected.has(n));
      node?.setAttribute('aria-selected', String(selected.has(n)));
    }
    painted = new Set(selected);
  }

  async function loadPages() {
    if (!doc || items.length || pagesLoading === doc) return;
    const mine = pagesLoading = doc;
    const first = await mine.getPage(1).catch(() => null);
    if (doc !== mine) return;
    pagesLoading = null;
    if (!pagesShown()) return;
    const viewport = first?.getViewport({ scale: 1 });
    if (viewport) base = [viewport.width, viewport.height];
    build(mine.numPages);
  }

  function activate() {
    if (side.hidden || !doc) return;
    if (!list.hidden) { void loadPages(); revealCurrent(); queueThumb(); }
    else void loadOutline();
  }

  const pageOf = (event) => Number(event.target.closest?.('.pdf-thumb')?.dataset.page) || 0;
  list.addEventListener('click', (event) => {
    const n = pageOf(event);
    if (!n) return;
    if (event.shiftKey) {
      const [a, b] = [Math.min(anchor, n), Math.max(anchor, n)];
      selected = new Set(Array.from({ length: b - a + 1 }, (_, i) => a + i));
    } else if (event.metaKey || event.ctrlKey) {
      if (selected.has(n)) selected.delete(n); else selected.add(n);
      anchor = n;
    } else {
      selected = new Set([n]);
      anchor = n;
      ctx.viewer.currentPageNumber = n;
    }
    paintSelection();
  });

  const chosen = () => [...selected].sort((a, b) => a - b);
  const plural = (pages, one, many) => (pages.length === 1 ? `${one} ${pages[0]}` : `${pages.length} ${many}`);
  list.addEventListener('contextmenu', (event) => {
    const n = pageOf(event);
    if (!n || !ctx.editing) return;
    event.preventDefault();
    if (!selected.has(n)) { selected = new Set([n]); anchor = n; paintSelection(); }
    const pages = chosen();
    const all = pages.length === items.length;
    menu(event.clientX, event.clientY, [
      { label: `Copy link to page ${n}`, run: () => ctx.ui.copyLink(n) },
      { label: `Save ${plural(pages, 'page', 'pages')} as a new PDF`, run: () => ctx.editing.extractPages(pages) },
      '-',
      { label: 'Move to the start', disabled: pages[0] === 1 && pages.every((p, i) => p === i + 1), run: () => ctx.editing.movePages(pages, 1) },
      { label: 'Move to the end', disabled: pages.at(-1) === items.length && pages.every((p, i) => p === items.length - pages.length + i + 1), run: () => ctx.editing.movePages(pages, items.length + 1) },
      '-',
      { label: `Delete ${plural(pages, 'page', 'pages')}`, danger: true, disabled: all, run: () => ctx.editing.deletePages(pages) },
    ]);
  });
  list.addEventListener('keydown', (event) => {
    if ((event.key === 'Delete' || event.key === 'Backspace') && selected.size && selected.size < items.length) {
      event.preventDefault();
      ctx.editing?.deletePages(chosen());
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const n = Math.min(items.length, Math.max(1, anchor + (event.key === 'ArrowDown' ? 1 : -1)));
      selected = new Set([n]);
      anchor = n;
      ctx.viewer.currentPageNumber = n;
      paintSelection();
    }
  });

  // Dragging selected pages to a new place: the line shows where they will go.
  let dropBefore = 0;
  const clearMarks = () => list.querySelectorAll('.is-drop-before, .is-drop-after').forEach((node) => node.classList.remove('is-drop-before', 'is-drop-after'));
  list.addEventListener('dragstart', (event) => {
    const n = pageOf(event);
    if (!n) return;
    if (!selected.has(n)) { selected = new Set([n]); anchor = n; paintSelection(); }
    event.dataTransfer.setData('application/x-integra-pdf-pages', chosen().join(','));
    event.dataTransfer.effectAllowed = 'move';
  });
  list.addEventListener('dragover', (event) => {
    if (!event.dataTransfer.types.includes('application/x-integra-pdf-pages')) return;
    const node = event.target.closest?.('.pdf-thumb');
    if (!node) return;
    event.preventDefault();
    const box = node.getBoundingClientRect();
    const after = event.clientY > box.top + box.height / 2;
    clearMarks();
    node.classList.add(after ? 'is-drop-after' : 'is-drop-before');
    dropBefore = Number(node.dataset.page) + (after ? 1 : 0);
  });
  list.addEventListener('dragleave', (event) => { if (!list.contains(event.relatedTarget)) clearMarks(); });
  list.addEventListener('drop', (event) => {
    const pages = event.dataTransfer.getData('application/x-integra-pdf-pages');
    clearMarks();
    if (!pages || !dropBefore) return;
    event.preventDefault();
    ctx.editing?.movePages(pages.split(',').map(Number), dropBefore);
  });
  list.addEventListener('dragend', clearMarks);

  // --- the table of contents --------------------------------------------------------------------
  function tree(entries, depth = 0, deferred = []) {
    const box = el('div', 'pdf-outline-level');
    for (const entry of entries) {
      const row = el('div', 'pdf-outline-item');
      const link = el('button', 'pdf-outline-link', entry.title || 'Untitled');
      link.type = 'button';
      link.title = entry.title || 'Untitled'; // the rail is narrow: the tooltip carries the whole title
      link.style.paddingLeft = `${20 + depth * 14}px`;
      link.addEventListener('click', () => {
        if (entry.dest) ctx.linkService.goToDestination(entry.dest);
        else if (entry.url && isOpenableUrl(entry.url)) window.open(entry.url, '_blank', 'noopener');
      });
      row.append(link);
      if (entry.items?.length) {
        const children = el('div');
        const fold = el('button', 'pdf-outline-fold');
        fold.type = 'button';
        fold.style.left = `${3 + depth * 14}px`;
        fold.setAttribute('aria-label', 'Show or hide the sections under this one');
        const populate = () => { if (!children.firstChild) children.append(tree(entry.items, depth + 1)); };
        const set = (open) => { children.hidden = !open; fold.classList.toggle('is-open', open); fold.setAttribute('aria-expanded', String(open)); };
        const expanded = depth < 1 && entries.length < 40;
        set(expanded);
        if (expanded) deferred.push(() => { if (children.isConnected && !children.hidden) populate(); });
        fold.addEventListener('click', () => { if (children.hidden) populate(); set(children.hidden); });
        row.prepend(fold);
        row.append(children);
      }
      box.append(row);
    }
    return box;
  }

  async function loadOutline() {
    if (!doc || outlineLoading === doc) return;
    const mine = outlineLoading = doc;
    outline.replaceChildren(el('p', 'pdf-side-empty', 'Loading contents…'));
    const entries = await mine.getOutline().catch(() => null);
    if (doc !== mine) return;
    const deferred = [];
    outline.replaceChildren(entries?.length ? tree(entries, 0, deferred) : el('p', 'pdf-side-empty', 'This PDF has no table of contents.'));
    let next = 0;
    const expand = deadline => {
      if (doc !== mine) return;
      do { deferred[next++](); } while (next < deferred.length && deadline.timeRemaining() > 4);
      if (next < deferred.length) requestIdleCallback(expand, { timeout: 120 });
    };
    if (deferred.length) requestIdleCallback(expand, { timeout: 120 });
  }

  return {
    load(next) { doc = next; activate(); },
    clear() {
      stopThumbs(); nearby.clear();
      doc = null;
      pagesLoading = outlineLoading = null;
      currentPage = anchor = 1; selected = new Set(); painted = new Set();
      observer?.disconnect();
      observer = null;
      items = [];
      list.replaceChildren();
      outline.replaceChildren();
    },
    /** The page in view, marked; kept in sight while the sidebar is open. */
    current(n) {
      if (currentPage === n) return;
      items[currentPage - 1]?.node.classList.remove('is-current');
      currentPage = n;
      items[n - 1]?.node.classList.add('is-current');
      revealCurrent();
    },
    /** The view was rotated: the thumbnails are drawn again, turned the same way. */
    rotated() {
      stopThumbs();
      for (const item of items) { item.drawn = false; item.frame.style.aspectRatio = ratio(); item.frame.replaceChildren(); }
      queueThumb();
    },
    toggle(force) {
      side.hidden = force === undefined ? !side.hidden : !force;
      ctx.ui.sidebarShown(!side.hidden);
      if (side.hidden) stopThumbs(); else activate();
    },
  };
}
