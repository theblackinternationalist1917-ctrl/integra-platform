/*
 * The toolbar, ornament, status mark and title align to the title bar's midline (shell.css).
 * The text column follows the width and centre of its own pane through CSS.
 *
 * Each piece is laid out centred in its own bar as before, then moved sideways by `--axis-shift`
 * (its `left`; the ornament's on the editor as `--axis-ornament`), as far as its bar's room
 * allows — never over a neighbour, never past the page's frame. A bar the midline does not cross
 * (the note as a strip beside the expanded assistant) keeps its pieces on its own centre.
 */
const GAP = 8;

export function windowAxis(center) {
  const $ = (selector) => center.querySelector(selector);
  const box = (el) => el.getBoundingClientRect();
  const shiftOf = (el, name = '--axis-shift', host = el) => parseFloat(host.style.getPropertyValue(name)) || 0;
  const writes = [];
  const set = (host, name, value) => {
    if (host.style.getPropertyValue(name) !== value) writes.push([host, name, value]);
  };
  // Read all the pieces before any position change can invalidate the layout for the next read.
  const align = (measure) => {
    for (const piece of measure) piece();
    for (const [host, name, value] of writes) host.style.setProperty(name, value);
    writes.length = 0;
  };

  /** Move a piece whose unshifted span is [left, right] so that `at` (its centre, unless given)
   *  is on the midline, keeping the span inside [from, to]. */
  const place = (host, name, left, right, from, to, at = (left + right) / 2) => {
    const mid = innerWidth / 2;
    let shift = 0;
    if (mid > from && mid < to && right > left) {
      shift = mid - at;
      shift = Math.min(Math.max(shift, from - left), to - right);
    }
    // The piece's edge on a whole device pixel, not the shift: between pixels its icons blur
    // unevenly. On a Retina screen that is a half CSS pixel, which an odd-width piece needs to be
    // exactly on the midline.
    const dpr = devicePixelRatio || 1;
    shift = Math.round((left + shift) * dpr) / dpr - left;
    set(host, name, `${shift}px`);
  };

  const pieces = {
    ornament() {
      const editor = $('#editor-host .cm-editor');
      if (!editor || !editor.offsetWidth) return;
      const e = box(editor), width = parseFloat(getComputedStyle(editor, '::before').width) || 0;
      const mid = e.left + e.width / 2;
      place(editor, '--axis-ornament', mid - width / 2, mid + width / 2, e.left, e.right);
    },
    toolbar() {
      const bar = $('.toolbar'), groups = bar?.querySelector('.tb-groups');
      if (!groups || !groups.offsetWidth) return;
      const items = [...groups.children].filter((n) => n.offsetWidth);
      if (!items.length) return;
      const s = shiftOf(groups), b = box(bar), g = box(groups);
      const left = Math.min(...items.map((n) => box(n).left)) - s, right = Math.max(...items.map((n) => box(n).right)) - s;
      const pad = parseFloat(getComputedStyle(bar).paddingLeft) || 0;
      let from = b.left + pad, to = b.right - pad;
      for (const flank of bar.querySelectorAll('.tb-start, .tb-end')) {
        const f = box(flank);
        if (!f.width || f.bottom <= g.top || f.top >= g.bottom) continue; // a row of its own when stacked
        if (f.right <= left) from = Math.max(from, f.right + GAP); else to = Math.min(to, f.left - GAP);
      }
      // On one row, the `<>` button is the one on the axis, under the bulb and over the ornament:
      // the run is uneven either side of it, so its own middle falls between two buttons. Stacked,
      // the grid's middle column is on the axis instead.
      const code = groups.querySelector('[data-action="code"]'), c = code && box(code);
      const oneRow = c && Math.abs(c.top - box(items[0]).top) < 2;
      place(groups, '--axis-shift', left, right, from, to, oneRow ? c.left - s + c.width / 2 : undefined);
    },
    mark() {
      const bar = $('#statusbar'), mark = bar?.querySelector('#general-pin');
      if (!mark || !mark.offsetWidth) return;
      const s = shiftOf(mark), m = box(mark), b = box(bar);
      const pad = parseFloat(getComputedStyle(bar).paddingLeft) || 0;
      // The seal stands on the midline whatever the counts say: its place must not change with the
      // word count, only with the layout. (The counts truncate in their own track instead.)
      const from = b.left + pad, to = b.right - pad;
      place(mark, '--axis-shift', m.left - s, m.right - s, from, to);
    },
    crumb() {
      const crumb = $('#crumb'), head = $('#editor-head');
      if (!crumb || !crumb.offsetWidth) return;
      const s = shiftOf(crumb), c = box(crumb), h = box(head);
      let from = h.left, to = h.right;
      for (const n of head.children) {
        if (n === crumb || !n.offsetWidth || n.classList.contains('spacer')) continue;
        const r = box(n);
        if (r.right <= c.left - s + 1) from = Math.max(from, r.right + GAP); else to = Math.min(to, r.left - GAP);
      }
      place(crumb, '--axis-shift', c.left - s, c.right - s, from, to);
    },
  };

  const allPieces = Object.values(pieces);

  let queued = false;
  const update = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      align(allPieces);
    });
  };

  // Any move of the pane is a resize of it or of a neighbour; any change of a piece's own room is
  // a resize of its bar or new text beside it (the counts, the save state, a note opened).
  const sizes = new ResizeObserver(update);
  for (const column of [center.parentElement, ...center.parentElement.children]) sizes.observe(column);
  for (const bar of center.querySelectorAll('#editor-head, #toolbar-host, #editor-host, #statusbar')) sizes.observe(bar);
  // Not the page itself: typing would re-measure on every key.
  const texts = new MutationObserver(update);
  for (const bar of center.querySelectorAll('#editor-head, #toolbar-host, #statusbar')) texts.observe(bar, { childList: true, subtree: true, characterData: true });
  texts.observe(center.querySelector('#editor-host'), { childList: true });
  addEventListener('resize', update);
  addEventListener('integra:title-layout', update);
  addEventListener('integra:look-changed', update);
  update();
  return { update };
}
