/*
 * The markdown highlight style, shared by the editor and the page a note is printed on
 * (print.js), so an exported PDF sets headings, emphasis and code exactly as reading view does.
 */

import { HighlightStyle } from '@codemirror/language';
import { tags } from '@lezer/highlight';

/*
 * Class names rather than colours. Each maps to a rule in `editor.css`, which reads the
 * same custom properties as the rest of the app — so a palette change recolours the
 * editor without this file knowing any palette exists.
 */
export const highlight = HighlightStyle.define([
  { tag: tags.heading1, class: 'tok-h1' },
  { tag: tags.heading2, class: 'tok-h2' },
  { tag: tags.heading3, class: 'tok-h3' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], class: 'tok-h4' },
  { tag: tags.strong, class: 'tok-strong' },
  { tag: tags.emphasis, class: 'tok-em' },
  { tag: tags.strikethrough, class: 'tok-strike' },
  { tag: tags.link, class: 'tok-link' },
  { tag: tags.url, class: 'tok-url' },
  { tag: tags.monospace, class: 'tok-code' },
  { tag: tags.quote, class: 'tok-quote' },
  { tag: tags.list, class: 'tok-list' },
  // Markdown's own punctuation — the #, the *, the fence. Dimmed rather than hidden:
  // live preview hides it when the cursor is elsewhere, and that lands next.
  { tag: [tags.processingInstruction, tags.meta], class: 'tok-mark' },
  { tag: tags.contentSeparator, class: 'tok-rule' },
]);
