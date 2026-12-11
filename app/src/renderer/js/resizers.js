/*
 * Panel resizing.
 *
 * Split from `app.js` when it hit the line ceiling, and it is the right piece to leave on
 * its own: dragging a divider touches the DOM and the stored width and nothing else in the
 * app. The 1px line with a 9px invisible hit target lives in `shell.css`; this is only the
 * drag.
 */

// The flexible column takes up the remaining space. Measure the other columns so a
// drag cannot push a fixed panel or divider past the edge of the window.
export function panelWidthLimit(target, flexible, reserve) {
  const row = target.parentElement;
  const style = getComputedStyle(row);
  const room = row.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const fixed = [...row.children].reduce((width, child) => child === target || child === flexible
    ? width : width + child.getBoundingClientRect().width, 0);
  return Math.max(0, Math.floor(room - fixed - reserve));
}

/**
 * Make `handle` drag `panel`'s width, writing it to `cssVar` and remembering it.
 *
 * @param {object} options `{ min, max, invert }` — `invert` for the right-hand panel, where
 *   dragging left makes it wider.
 */
export function draggable(handle, panel, cssVar, { min, max, invert = false, prefs, onToggle }) {
  handle.addEventListener('mousedown', (event) => {
    event.preventDefault();
    handle.dataset.dragging = 'true';
    document.body.dataset.resizing = 'true';
    const startX = event.clientX;
    const startWidth = panel.getBoundingClientRect().width;
    const row = panel.parentElement;
    const wide = row.classList.contains('is-assistant-wide');
    const flexible = row.querySelector(wide ? '.panel-right' : '.center');
    const limit = Math.min(max, panelWidthLimit(panel, flexible, wide ? 200 : 180));

    const onMove = (move) => {
      const delta = (move.clientX - startX) * (invert !== (document.documentElement.dataset.layout === 'mirrored') ? -1 : 1);
      const width = Math.min(limit, Math.max(min, startWidth + delta));
      document.documentElement.style.setProperty(cssVar, `${Math.round(width)}px`);
    };
    const onUp = () => {
      handle.dataset.dragging = 'false';
      document.body.dataset.resizing = 'false';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      // Only the width dragged is remembered: the other panel's may be a passing one (Goals gives
      // the assistant half the window while it is open) and must not become its saved width.
      const value = getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim();
      prefs.set(cssVar === '--left-width' ? { leftWidth: value } : { rightWidth: value });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  // Double-click collapses, which is the fastest way to get a panel out of the way.
  handle.addEventListener('dblclick', () => onToggle(panel));
}

/**
 * Open or close `panel` from a hotkey. Opening puts it back at its standard width (tokens.css: the
 * same on both sides, so the centre sits under the Goals bulb) and
 * remembers that, whatever it was dragged to or given for a while — Goals gives the assistant half
 * the window, and leaves a panel opened this way alone (goalsSetup.js, `data-sized`).
 */
export function toggleStandard(panel, cssVar, prefs) {
  if (panel.dataset.open !== 'true') {
    const root = document.documentElement;
    root.style.removeProperty(cssVar);
    panel.dataset.sized = 'standard';
    setTimeout(() => { delete panel.dataset.sized; }, 0); // only for this opening
    const value = getComputedStyle(root).getPropertyValue(cssVar).trim();
    prefs.set(cssVar === '--left-width' ? { leftWidth: value } : { rightWidth: value });
  }
  panel.dataset.open = panel.dataset.open === 'true' ? 'false' : 'true';
}
