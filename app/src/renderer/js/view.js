/*
 * How big the prose is. Split from `app.js` when it hit the line ceiling; zoom is set with keys
 * only. Themes, layouts and density are looks.js.
 */

/**
 * Zoom, as a root font-size step.
 *
 * Electron's own `webFrame.setZoomLevel` scales the chrome as well, which turns a request
 * for larger text into a smaller window. Stepping `--zoom` leaves the layout alone and
 * moves only what is read.
 */
const ZOOM = { min: 0.8, max: 1.6, step: 0.1 };
export function zoom(direction, { prefs }) {
  const root = document.documentElement;
  const now = Number(getComputedStyle(root).getPropertyValue('--zoom')) || 1;
  const next = Math.min(ZOOM.max, Math.max(ZOOM.min, Math.round((now + direction * ZOOM.step) * 10) / 10));
  root.style.setProperty('--zoom', String(next));
  prefs.set({ zoom: next });
  // Text changed size: the editor measures its lines again (remeasure.js).
  window.dispatchEvent(new Event('integra:title-layout'));
}
