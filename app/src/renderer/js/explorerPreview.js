/*
 * The file explorer's preview pane: what the selected thing is, and as much of it as fits —
 * a note's opening, a picture, a PDF, a recording or a film, a folder's contents.
 */

import { icon, el, typeOf, displayName, kindLabel, when, bytes, countOf } from './explorerItems.js';
import { mediaElement, kindOf } from './mediaView.js';
import { renderLines, excerpt } from './embeds.js';

/**
 * @param {HTMLElement} pane
 * @param {object} what `{ node, count, api, vaultName }` — `node` null with `count` > 1 for
 *   a multiple selection
 */
export function previewPane(pane, { node, count, api, vaultName }) {
  if (!node) {
    pane.replaceChildren(el('div', 'ex-pv-empty', `${count} items selected`));
    return;
  }
  const type = typeOf(node);
  const head = el('div', 'ex-pv-head');
  head.append(icon(type, 'ex-icon ex-icon-large'), el('div', 'ex-pv-name', displayName(node)), el('div', 'ex-pv-kind', kindLabel(node)));
  const facts = el('dl', 'ex-pv-facts');
  const fact = (k, v) => facts.append(el('dt', null, k), el('dd', null, v));
  if (node.kind === 'dir') {
    const kids = node.children || [];
    fact('Contains', countOf(node));
    fact('Notes', String(kids.filter((k) => typeOf(k) === 'note').length));
    fact('Folders', String(kids.filter((k) => k.kind === 'dir').length));
  } else {
    fact('Modified', when(node.mtimeMs));
    fact('Created', when(node.birthtimeMs));
    fact('Size', bytes(node.size));
  }
  if (node.path) fact('Where', node.path.split('/').slice(0, -1).join(' › ') || vaultName);
  const body = el('div', 'ex-pv-body');
  pane.replaceChildren(head, facts, body);
  if (kindOf(node.path)) {
    body.append(mediaElement(node.path));
  } else if (type === 'note') {
    api.vault.read(node.path).then(({ content }) => {
      if (!pane.contains(body)) return; // the selection moved on while this was reading
      const words = (content.replace(/^---\n[\s\S]*?\n---\n/, '').match(/\S+/g) || []).length;
      fact('Words', words.toLocaleString());
      const lines = excerpt(content, {}).slice(0, 40);
      body.replaceChildren(...(lines.some((l) => l.trim()) ? renderLines(lines) : [el('div', 'ex-pv-empty', 'Empty note')]));
    }).catch(() => {});
  }
}
