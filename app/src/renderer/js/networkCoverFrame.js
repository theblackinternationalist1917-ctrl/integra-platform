// Adapted from the panel binding of Harvard's MS Richardson 6 (Picturing Prayer).
// https://library.harvard.edu/sites/default/files/static/collections/picturingprayer/images/exhibition/MS_Richardson_6.png
export function bookFrame() {
  const ns = 'http://www.w3.org/2000/svg';
  const make = (tag, attrs, parent) => {
    const node = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    parent?.append(node); return node;
  };
  const svg = make('svg', { viewBox: '0 0 240 330', class: 'net-book-frame', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': '.65', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  make('rect', { x: 10, y: 10, width: 220, height: 310, fill: '#fff', stroke: 'none' }, svg);
  make('rect', { x: 30, y: 33, width: 180, height: 264, fill: '#fff', stroke: 'none' }, svg);
  for (const inset of [10, 13, 16]) make('rect', { x: inset, y: inset, width: 240 - inset * 2, height: 330 - inset * 2 }, svg);
  for (const inset of [0, 2.5, 5]) make('rect', { x: 30 + inset, y: 33 + inset, width: 180 - inset * 2, height: 264 - inset * 2 }, svg);
  return svg;
}
