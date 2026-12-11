/*
 * Everything that renders markdown in place, gathered in one list so the editor switches it
 * as a unit: live preview while editing, all of it while reading, none of it in source mode.
 *
 * @param {object} ctx `{ onOpenWikiLink, onOpenTag, getNotePath, getNotes, vault }`
 */

import { Prec } from '@codemirror/state';
import { livePreview, reading } from './livePreview.js';
import { properties } from './properties.js';
import { links } from './links.js';
import { callouts } from './callouts.js';
import { comments } from './comments.js';
import { tables } from './tables.js';
import { math } from './math.js';
import { embeds } from './embeds.js';
import { codeLabels } from './code.js';
import { hoverPreview } from './hover.js';
import { indentGuides } from './lists.js';
import { diagrams } from './mermaid.js';
import { titleSlot } from './inlineTitle.js';

export function renderers(ctx) {
  return [
    // A note's inline title; documents that are not notes (a plan's Overview) leave it out. Its
    // input is one shared field, so a second editor drawing it would pull it from the note's.
    ...(ctx.title === false ? [] : [titleSlot(ctx.getNotePath, state => state.facet(reading))]),
    properties(),
    livePreview(ctx),
    links(ctx),
    // Above live preview: `[!note]` parses as a link, whose brackets live preview hides, and
    // where two replacements meet the higher-precedence one is the one drawn.
    Prec.high(callouts()),
    comments(),
    tables(ctx),
    math(),
    codeLabels,
    hoverPreview(ctx),
    indentGuides,
    diagrams(),
    // Above live preview, which would otherwise draw the `[[x]]` inside `![[x]]` as a link.
    Prec.high(embeds(ctx)),
  ];
}
