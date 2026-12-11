/*
 * The slide editor's exports (officeExport.js), as PowerPoint and Google Slides offer them: the slides
 * as pages (PDF, printing), PowerPoint (deckPptx.js) and OpenDocument (deckOdp.js) copies, the slide on
 * screen as a PNG or JPEG picture, and the deck's words as plain text.
 */

import { W, H, textOf } from './deckModel.js';
import { slideNode } from './deckRender.js';
import { pptxDeck } from './deckPptx.js';
import { odpDeck } from './deckOdp.js';

const bytes = (text) => new TextEncoder().encode(text);

/** deck.css's rules for a slide's parts, so the printed slide is drawn as the editor draws it. */
function slideCss() {
  const sheet = [...document.styleSheets].find((s) => /\/deck\.css$/.test(s.href || ''));
  return sheet ? [...sheet.cssRules].map((r) => r.cssText).filter((t) => !/is-editing|deck-(strip|thumb|stage|frame|notes|overlay|box|handle|guide|marquee|show)/.test(t)).join('\n') : '';
}

/** Slides as print pages, one per sheet of paper the slide's own size. */
function pages(deck, slides) {
  const body = slides.map((s) => `<div class="deck-page">${slideNode(s, deck).outerHTML}</div>`).join('');
  return {
    css: `@page { size: ${W}px ${H}px; margin: 0; }
      .deck-page { position: relative; width: ${W}px; height: ${H}px; overflow: hidden; break-after: page; }
      .deck-page:last-child { break-after: auto; }
      .deck-page > .deck-slide { position: absolute; inset: 0; width: ${W}px; height: ${H}px; }
      ${slideCss()}`,
    body,
  };
}

export const deckPage = (ctx) => pages(ctx.deck, ctx.deck.slides);

/** The deck's words: each slide's text boxes in order, then its notes, as Google Slides' plain text has them. */
export function deckText(deck) {
  return `${deck.slides.map((s, i) => [`Slide ${i + 1}`, ...s.elements.filter((e) => e.type === 'text').map(textOf).filter((x) => x.trim()), ...(s.notes ? ['', `Notes: ${s.notes}`] : [])].join('\n')).join('\n\n')}\n`;
}

/** The Export menu's copies, in PowerPoint's and Google Slides' order. */
export function deckCopies(ctx) {
  const pictures = (path) => ctx.api.office.picture(path);
  return [
    { label: 'PowerPoint presentation', ext: 'pptx', make: () => pptxDeck(ctx.deck, pictures) },
    { label: 'OpenDocument presentation', ext: 'odp', make: () => odpDeck(ctx.deck, pictures) },
    '-',
    { label: 'PNG image, this slide', ext: 'png', image: async () => pages(ctx.deck, [ctx.slide()]) },
    { label: 'JPEG image, this slide', ext: 'jpg', image: async () => pages(ctx.deck, [ctx.slide()]) },
    { label: 'Plain text', ext: 'txt', make: async () => bytes(deckText(ctx.deck)) },
  ];
}
