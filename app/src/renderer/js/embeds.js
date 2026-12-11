/*
 * Embeds: `![[image.png]]`, `![[image.png|320]]`, `![[Note]]`, `![[Note#Heading]]`,
 * `![[Note#^block]]` — Obsidian's syntax, resolved by name anywhere in the vault.
 *
 * An embedded note is shown as a quiet panel carrying the note's name, which opens it, and
 * the text rendered read-only. Obsidian makes embeds editable in place, which is clever and
 * a frequent source of editing the wrong note by accident; here the note you are in is the
 * only one your keys change. The panel is capped, with the rest a click away.
 *
 * A StateField: an embed on a line of its own is a block, and blocks belong to fields.
 */

import { Facet, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import { reading } from './livePreview.js';
import { inlineNodes } from './inline.js';
import { parseTarget, findNote } from './wikilinks.js';
import { headings } from './outline.js';
import { kindOf, mediaElement, mediaOptions } from './mediaView.js';
import { blockWidget } from './blockWidget.js';

const EMBED = /!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
/** Lines of an embedded note shown before "Open the rest". */
const CAP = 40;
/** On the page a note is printed on (print.js): embedded notes in full, as paper has no "open the rest". */
export const fullEmbeds = Facet.define({ combine: (values) => values.some(Boolean) });

/*
 * Every file in the vault, cached briefly: an embed resolves by name, and a note with ten
 * images should ask the main process once, not ten times.
 */
let cache = { at: 0, files: null };
export async function files(vault) {
  if (cache.files && Date.now() - cache.at < 3000) return cache.files;
  const flat = [];
  const walk = (nodes) => nodes.forEach((n) => (n.kind === 'dir' ? walk(n.children || []) : flat.push(n)));
  walk(await vault.tree());
  cache = { at: Date.now(), files: flat };
  return flat;
}


/** The part of `text` a link points at: all of it, a heading's section, or a block's line. */
export function excerpt(text, { heading, block }) {
  const lines = text.replace(/^---\n[\s\S]*?\n---\n?/, '').split('\n');
  if (block) return lines.filter((l) => l.trimEnd().endsWith(`^${block}`)).map((l) => l.replace(/\s\^[\w-]+\s*$/, ''));
  if (!heading) return lines;
  const all = headings(lines.join('\n'));
  const at = all.findIndex((h) => h.text.toLowerCase() === heading.toLowerCase());
  if (at < 0) return [];
  const next = all.slice(at + 1).find((h) => h.level <= all[at].level);
  return lines.slice(all[at].line - 1, next ? next.line - 1 : undefined);
}

/** A few lines of markdown as read-only DOM: headings, bullets, quotes, paragraphs. */
export function renderLines(lines) {
  const out = [];
  let fence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    const el = document.createElement('div');
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    const li = /^(\s*)([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line);
    if (fence) { el.className = 'cm-embed-code'; el.textContent = line; }
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) el.className = 'cm-embed-hr';
    else if (li && li[3] != null) {
      el.className = 'cm-embed-li cm-embed-task';
      el.style.paddingLeft = `${1.5 + li[1].length * 0.5}em`;
      const box = document.createElement('span');
      box.className = `cm-embed-box${li[3] === ' ' ? '' : ' is-done'}`;
      el.append(box, ...inlineNodes(li[4]));
    }
    else if (h) { el.className = `cm-embed-h cm-embed-h${Math.min(h[1].length, 3)}`; el.append(...inlineNodes(h[2])); }
    else if (li) { el.className = 'cm-embed-li'; el.style.paddingLeft = `${1.2 + li[1].length * 0.5}em`; el.append(...inlineNodes(li[4])); }
    else if (/^\s*>/.test(line)) { el.className = 'cm-embed-quote'; el.append(...inlineNodes(line.replace(/^\s*>\s?/, ''))); }
    else if (!line.trim()) el.className = 'cm-embed-gap';
    else el.append(...inlineNodes(line));
    out.push(el);
  }
  return out;
}

class EmbedWidget extends WidgetType {
  constructor(target, size, ctx, block) {
    super();
    Object.assign(this, { target, size, ctx, block });
  }
  eq(other) {
    return other.target === this.target && other.size === this.size && other.block === this.block;
  }
  toDOM(view) {
    const link = parseTarget(this.target);
    const box = document.createElement(this.block ? 'div' : 'span');
    box.className = 'cm-embed';
    box.dataset.target = this.target;
    box.textContent = '…';
    files(this.ctx.vault).then(async (all) => {
      const file = findNote(link.name, all) || all.find((f) => f.path.split('/').pop().toLowerCase() === link.name.toLowerCase());
      box.textContent = '';
      if (!file) {
        box.classList.add('cm-embed-missing');
        box.textContent = `Nothing called “${link.name}” to embed`;
      } else if (kindOf(file.path)) {
        // A picture, a PDF, a recording or a film: `#page=3` / `#height=400` after the name,
        // `|480` or `|480x270` after the bar, as Obsidian writes them.
        const kind = kindOf(file.path);
        box.classList.add(`cm-embed-media`, `cm-embed-${kind}`);
        const [w, h] = (this.size || '').split('x').map(Number);
        const options = { ...mediaOptions(this.target.split('#')[1]), width: w, onResize: () => view.requestMeasure() };
        if (h && kind === 'pdf') options.height = h;
        const element = mediaElement(file.path, options);
        if (h && kind === 'image') element.style.height = `${h}px`;
        box.append(element);
      } else if (/\.md$/i.test(file.path)) {
        box.classList.add('cm-embed-note');
        const head = document.createElement('div');
        head.className = 'cm-embed-head';
        head.textContent = [file.path.split('/').pop().replace(/\.md$/i, ''), link.heading, link.block && `^${link.block}`]
          .filter(Boolean).join(' › ');
        head.title = 'Open this note';
        const body = document.createElement('div');
        body.className = 'cm-embed-body';
        const lines = excerpt((await this.ctx.vault.read(file.path)).content, link);
        const cap = view.state.facet(fullEmbeds) ? Infinity : CAP;
        body.append(...renderLines(lines.slice(0, cap)));
        box.append(head, body);
        if (lines.length > cap) {
          const more = document.createElement('div');
          more.className = 'cm-embed-more';
          more.textContent = `${lines.length - cap} more lines — open the note`;
          box.append(more);
        }
      } else {
        box.classList.add('cm-embed-file');
        box.textContent = file.path.split('/').pop();
      }
      view.requestMeasure();
    }).catch(() => { box.textContent = `Could not embed “${link.name}”`; });
    return this.block ? blockWidget(box) : box;
  }
  /** A player or a PDF keeps its own clicks; anywhere else, a click edits the embed's source. */
  ignoreEvent(event) {
    return Boolean(event.target.closest?.('audio, video, iframe'));
  }
}

function build(state, ctx) {
  const read = state.facet(reading);
  const decos = [];
  const text = state.doc.toString();
  if (!text.includes('![[')) return Decoration.none;
  for (const m of text.matchAll(EMBED)) {
    const from = m.index;
    const to = from + m[0].length;
    if (!read && state.selection.ranges.some((r) => r.from <= to && r.to >= from)) continue;
    const line = state.doc.lineAt(from);
    const alone = line.text.trim() === m[0];
    const size = /^\d+(x\d+)?$/.test(m[2] || '') ? m[2] : '';
    decos.push(Decoration.replace({ widget: new EmbedWidget(m[1], size, ctx, alone), block: alone })
      .range(alone ? line.from : from, alone ? line.to : to));
  }
  return Decoration.set(decos, true);
}

export function embeds(ctx) {
  const field = StateField.define({
    create: (state) => build(state, ctx),
    update(deco, tr) {
      if (!tr.docChanged && !tr.selection && tr.startState.facet(reading) === tr.state.facet(reading)) return deco;
      return build(tr.state, ctx);
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  return [
    field,
    EditorView.domEventHandlers({
      mousedown(event) {
        const head = event.target.closest?.('.cm-embed-head, .cm-embed-more');
        if (!head) return false;
        ctx.onOpenWikiLink?.(head.closest('.cm-embed').dataset.target);
        return true;
      },
    }),
  ];
}
