/*
 * Markdown links and bare URLs you can follow.
 *
 * Deliberately not Obsidian's rule. There a plain click on a rendered link opens it, which
 * makes the text of a link awkward to edit — you have to steer the caret in from outside.
 * Here reading view follows on a click (there is nothing to edit), editing follows on ⌘-click
 * and a plain click edits, and hovering says where the link goes and how to follow it,
 * so the rule is on screen rather than learnt.
 *
 * Web and mail links open in the browser; anything else is a path in the vault, resolved
 * against the note the link is in, and may carry a `#Heading`.
 */

import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { reading } from './livePreview.js';
import { resolveFrom } from './previewWidgets.js';

const EXTERNAL = /^(https?|mailto):/i;

/** The link at `pos`: its range and destination, or null. */
function linkAt(state, pos) {
  for (let node = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent) {
    if (node.name === 'Link') {
      const url = node.getChild('URL');
      return url ? { from: node.from, to: node.to, href: state.sliceDoc(url.from, url.to) } : null;
    }
    if (node.name === 'URL' || node.name === 'Autolink') {
      const href = state.sliceDoc(node.from, node.to).replace(/^<|>$/g, '');
      return EXTERNAL.test(href) || /^www\./i.test(href) ? { from: node.from, to: node.to, href } : null;
    }
  }
  return null;
}

/** Follow `href` from the note at `notePath`. */
export function follow(href, { notePath, onOpenWikiLink }) {
  if (/^www\./i.test(href)) href = `https://${href}`;
  if (EXTERNAL.test(href)) { window.open(href, '_blank'); return; }
  const [path, fragment] = href.split('#');
  const target = path ? resolveFrom(notePath, path) || '' : '';
  onOpenWikiLink?.(fragment ? `${target}#${fragment}` : target, undefined, path ? { from: notePath, link: path } : undefined);
}

const mac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

/** Hover text for every link on screen: where it goes, and how to get there. */
function titles(view) {
  const marks = [];
  const read = view.state.facet(reading);
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter(node) {
        if (node.name !== 'Link' && node.name !== 'URL' && node.name !== 'Autolink') return;
        const link = linkAt(view.state, node.from);
        if (!link || link.from !== node.from) return;
        const how = read ? 'Click to open' : `${mac ? '⌘' : 'Ctrl'}-click to open`;
        marks.push(Decoration.mark({ class: 'cm-link-target', attributes: { title: `${link.href}\n${how}` } })
          .range(link.from, link.to));
        return false;
      },
    });
  }
  return Decoration.set(marks, true);
}

export function links({ onOpenWikiLink, getNotePath }) {
  return [
    ViewPlugin.fromClass(class {
      constructor(view) { this.decorations = titles(view); }
      update(u) {
        if (u.docChanged || u.viewportChanged || u.startState.facet(reading) !== u.state.facet(reading)) {
          this.decorations = titles(u.view);
        }
      }
    }, { decorations: (p) => p.decorations }),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0) return false;
        const read = view.state.facet(reading);
        if (!read && !(event.metaKey || event.ctrlKey)) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        const link = pos == null ? null : linkAt(view.state, pos);
        if (!link) return false;
        event.preventDefault();
        follow(link.href, { notePath: getNotePath?.() || '', onOpenWikiLink });
        return true;
      },
    }),
  ];
}
