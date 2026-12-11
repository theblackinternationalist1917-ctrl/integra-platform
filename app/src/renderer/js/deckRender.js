/*
 * One slide drawn: the same drawing for the canvas being edited, the filmstrip's thumbnails and
 * presenting, so what is edited is exactly what is shown. 1280 × 720 in its own pixels, scaled by
 * whoever holds it. Built from nodes, never from HTML (the file is untrusted data).
 */

import { W, H, THEMES, FACES, PLACEHOLDERS } from './deckModel.js';
import { mediaUrl } from './mediaTypes.js';

const SVG = 'http://www.w3.org/2000/svg';
import { el } from './dom.js';

export const themeOf = (deck) => THEMES[deck.theme] || THEMES.paper;

/** The text element's paragraphs as nodes: a block per paragraph, a span per run. */
export function textNodes(e) {
  return e.paras.map((p) => {
    const block = el('div', 'deck-para');
    for (const r of p.runs) {
      const span = el('span');
      span.textContent = r.text;
      if (r.b) span.style.fontWeight = '700';
      if (r.i) span.style.fontStyle = 'italic';
      if (r.u) span.style.textDecoration = 'underline';
      if (r.color) span.style.color = r.color;
      block.append(span);
    }
    if (!p.runs.length) { block.append(el('br')); block.classList.add('is-blank'); }
    return block;
  });
}

/**
 * A text box's *style* lines, as drawing paints them — also how an edit changing them reaches the
 * page without redrawing it (`refreshEditing`, deckCanvas.js): alignment, vertical placement, the
 * role's face and weight, size, colour. Structure (the paragraphs and runs) stays where it was, so
 * the text being written is never disturbed.
 */
export function paintTextStyle(node, e, deck) {
  const t = themeOf(deck);
  const face = e.role === 'body' ? t.body : t.heading;
  Object.assign(node.style, {
    justifyContent: { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[e.valign],
    fontFamily: FACES[face], fontSize: `${e.size}px`, textAlign: e.align,
    color: e.color || (e.role === 'subtitle' ? t.muted : t.text),
    fontWeight: e.role === 'title' ? '600' : '400',
  });
  node.style.setProperty('--deck-accent', t.accent);
}

/** One element's node, positioned. `placeholders`: show "Click to add title" in empty boxes (the editor only). */
export function elementNode(e, deck, { placeholders = false } = {}) {
  const t = themeOf(deck);   // shapes and lines take the theme's accent when they have no colour of their own
  const node = el('div', `deck-el deck-${e.type}`);
  node.dataset.id = e.id;
  Object.assign(node.style, { left: `${e.x}px`, top: `${e.y}px`, width: `${e.w}px`, height: `${e.h}px` });
  if (e.type === 'text') {
    const body = el('div', `deck-text-body${e.bullets ? ' is-bullets' : ''}`);
    body.append(...textNodes(e));
    paintTextStyle(node, e, deck);
    const empty = e.paras.every((p) => !p.runs.some((r) => r.text));
    if (empty && placeholders) { node.classList.add('is-empty'); node.dataset.placeholder = PLACEHOLDERS[e.role] || PLACEHOLDERS.body; }
    node.append(body);
  } else if (e.type === 'image') {
    const img = el('img');
    img.src = mediaUrl(e.src);
    img.alt = '';
    img.draggable = false;
    node.append(img);
  } else if (e.shape === 'line') {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('viewBox', `0 0 ${e.w} ${e.h}`);
    const line = document.createElementNS(SVG, 'line');
    for (const [k, v] of [['x1', 0], ['y1', 0], ['x2', e.w], ['y2', e.h], ['stroke', e.stroke || t.accent], ['stroke-width', 4], ['stroke-linecap', 'round']]) line.setAttribute(k, v);
    svg.append(line);
    node.append(svg);
  } else {
    Object.assign(node.style, {
      background: e.fill || t.accent,
      border: e.stroke ? `3px solid ${e.stroke}` : 'none',
      borderRadius: e.shape === 'ellipse' ? '50%' : `${e.radius || 0}px`,
    });
  }
  return node;
}

/** The whole slide, 1280 × 720. */
export function slideNode(slide, deck, options = {}) {
  const t = themeOf(deck);
  const node = el('div', 'deck-slide');
  Object.assign(node.style, { width: `${W}px`, height: `${H}px`, background: slide.background || t.bg, color: t.text });
  node.append(...slide.elements.map((e) => elementNode(e, deck, options)));
  return node;
}
