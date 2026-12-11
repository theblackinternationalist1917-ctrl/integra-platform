/*
 * Page preview: rest the pointer on a `[[link]]` and the note it points at appears beside
 * it — the heading's section for `[[Note#Heading]]`, the block for `[[Note#^id]]`.
 *
 * Obsidian shows this on ⌘-hover while editing, a gesture most people never find. Here a
 * plain hover does it, after a pause long enough that sweeping the pointer across a page
 * never pops anything, and only over the link itself, never over the text around it.
 * Rendered by the same code as embeds, so a preview looks like the embed it would be.
 */

import { hoverTooltip } from '@codemirror/view';
import { parseTarget, findNote } from './wikilinks.js';
import { excerpt, renderLines, files } from './embeds.js';

const WIKILINK = /(?<!!)\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
const LINES = 24;

export function hoverPreview(ctx) {
  return hoverTooltip((view, pos) => {
    const line = view.state.doc.lineAt(pos);
    for (const m of line.text.matchAll(WIKILINK)) {
      const from = line.from + m.index;
      const to = from + m[0].length;
      if (pos < from || pos > to) continue;
      return {
        pos: from,
        end: to,
        above: true,
        create() {
          const dom = document.createElement('div');
          dom.className = 'cm-page-preview';
          dom.textContent = '…';
          const link = parseTarget(m[1]);
          (async () => {
            const hit = link.name ? findNote(link.name, await files(ctx.vault)) : { path: ctx.getNotePath() };
            if (!hit?.path?.endsWith('.md')) { dom.textContent = `No note called “${link.name}”`; return; }
            const lines = excerpt((await ctx.vault.read(hit.path)).content, link);
            const head = document.createElement('div');
            head.className = 'cm-embed-head';
            head.textContent = [hit.path.split('/').pop().replace(/\.md$/i, ''), link.heading, link.block && `^${link.block}`]
              .filter(Boolean).join(' › ');
            const body = document.createElement('div');
            body.className = 'cm-page-preview-body';
            body.append(...renderLines(lines.slice(0, LINES)));
            if (!lines.some((l) => l.trim())) body.textContent = 'Empty';
            dom.replaceChildren(head, body);
          })().catch(() => { dom.textContent = 'Could not preview this note'; });
          return { dom };
        },
      };
    }
    return null;
  }, { hoverTime: 550 });
}
