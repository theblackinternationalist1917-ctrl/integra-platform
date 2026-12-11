/*
 * Typing and pasting the way Obsidian's editor does, with its rough edges filed off.
 *
 *   paste a web page      becomes markdown: headings, lists, links, bold, quotes, code
 *   ⌘⇧V                   pastes plain text, always
 *   paste a URL over text makes the text a link: `[text](url)`
 *   * _ ~ = ` $ over text wrap it: `**` needs two presses, as in Obsidian
 *
 * Two improvements. HTML with no structure in it — a code editor's coloured spans, a chat
 * message — is pasted as its plain text, because converting it only adds backslashes.
 * And wrapping acts only on a selection; Obsidian's pairing also fires with nothing
 * selected, which fights you every time a line starts with `* ` or a price with `$`.
 */

import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import TurndownService from 'turndown';

const URL_ONLY = /^(https?:\/\/|mailto:)\S+$/i;
const STRUCTURE = /<(p|h[1-6]|ul|ol|li|a\s|strong|em|b>|i>|table|blockquote|img|pre|code|br|hr)\b/i;
const WRAP = new Set(['*', '_', '~', '=', '`', '$']);

let turndown = null;
/** HTML to markdown, set to this app's own conventions: `#` headings, `-` bullets, fences. */
export function toMarkdown(html) {
  if (!turndown) {
    turndown = new TurndownService({
      headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced', emDelimiter: '*', hr: '---',
    });
    turndown.remove(['style', 'script', 'meta', 'title', 'noscript']);
    turndown.addRule('strike', { filter: ['del', 's', 'strike'], replacement: (text) => `~~${text}~~` });
    turndown.addRule('mark', { filter: ['mark'], replacement: (text) => `==${text}==` });
    // `- item`, not Turndown's `-   item`, and nested lines indented to match the marker.
    turndown.addRule('listItem', {
      filter: 'li',
      replacement(content, node) {
        const list = node.parentNode;
        const at = Array.prototype.indexOf.call(list.children, node);
        const prefix = list.nodeName === 'OL' ? `${Number(list.getAttribute('start') || 1) + at}. ` : '- ';
        const body = content.replace(/^\n+/, '').replace(/\n+$/, '\n').replace(/\n/gm, `\n${' '.repeat(prefix.length)}`);
        return prefix + body.trimEnd() + (node.nextSibling ? '\n' : '');
      },
    });
  }
  return turndown.turndown(html).replace(/\n{3,}/g, '\n\n').trim();
}

let plainNext = false;

export function pasting() {
  return EditorView.domEventHandlers({
    keydown(event) {
      // A paste event does not say whether Shift was held; the keystroke before it does.
      plainNext = (event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'v';
      return false;
    },
    paste(event, view) {
      const data = event.clipboardData;
      if (!data || view.state.readOnly || [...data.items].some((i) => i.kind === 'file')) return false;
      const text = data.getData('text/plain');
      const html = data.getData('text/html');
      const plain = plainNext;
      plainNext = false;
      const sel = view.state.selection.main;

      if (!plain && !sel.empty && URL_ONLY.test(text.trim())) {
        const label = view.state.sliceDoc(sel.from, sel.to);
        view.dispatch(view.state.replaceSelection(`[${label}](${text.trim()})`), { userEvent: 'input.paste' });
        event.preventDefault();
        return true;
      }
      // CodeMirror's own paste inserts the plain text, which is what these cases want.
      if (plain || !html || !STRUCTURE.test(html)) return false;
      const markdown = toMarkdown(html);
      if (!markdown) return false;
      view.dispatch(view.state.replaceSelection(markdown), { userEvent: 'input.paste', scrollIntoView: true });
      event.preventDefault();
      return true;
    },
  });
}

/** Typing a markdown mark over a selection wraps it, and keeps it selected for a second press. */
export const wrapSelection = EditorView.inputHandler.of((view, from, to, text) => {
  if (!WRAP.has(text) || view.state.readOnly) return false;
  const { ranges } = view.state.selection;
  if (ranges.every((r) => r.empty)) return false;
  view.dispatch(view.state.changeByRange((range) => {
    if (range.empty) return { range, changes: { from: range.from, insert: text } };
    return {
      changes: [{ from: range.from, insert: text }, { from: range.to, insert: text }],
      range: EditorSelection.range(range.from + 1, range.to + 1),
    };
  }), { userEvent: 'input.type' });
  return true;
});
