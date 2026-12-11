/*
 * Inline markdown to DOM, for text rendered outside the editor's own flow: table cells and
 * embedded notes. Bold, italic, strikethrough, highlight, code, wikilinks and links — the
 * spans a cell or an excerpt actually carries. Built as nodes, never as HTML: the text came
 * out of a note, which may have come off the web (no `innerHTML`, as `npm run check` enforces).
 */

const TOKEN = new RegExp([
  '(`+)([^`]+?)\\1',                        // 1,2  code
  '\\*\\*(.+?)\\*\\*|__(.+?)__',            // 3,4  bold
  '\\*(?!\\s)(.+?)\\*|_(?!\\s)(.+?)_',       // 5,6  italic
  '~~(.+?)~~',                              // 7    strike
  '==(.+?)==',                              // 8    highlight
  '\\[\\[([^\\]|]+)(?:\\|([^\\]]+))?\\]\\]', // 9,10 wikilink
  '\\[([^\\]]+)\\]\\(([^)\\s]+)[^)]*\\)',     // 11,12 link
  '(?<![\\w&#/])#([A-Za-z][\\w/-]*)',     // 13   tag
].join('|'), 'g');

function span(tag, className, children) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.append(...children);
  return el;
}

/** `text` as an array of DOM nodes. Links carry `data-target` / `data-href` for the caller. */
export function inlineNodes(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index > last) out.push(document.createTextNode(text.slice(last, m.index)));
    last = m.index + m[0].length;
    if (m[2] != null) out.push(span('code', 'tok-code', [m[2]]));
    else if (m[3] != null || m[4] != null) out.push(span('strong', 'tok-strong', inlineNodes(m[3] ?? m[4])));
    else if (m[5] != null || m[6] != null) out.push(span('em', 'tok-em', inlineNodes(m[5] ?? m[6])));
    else if (m[7] != null) out.push(span('s', 'tok-strike', inlineNodes(m[7])));
    else if (m[8] != null) out.push(span('mark', 'cm-chip cm-chip-highlight', inlineNodes(m[8])));
    else if (m[9] != null) {
      const el = span('span', 'cm-chip cm-chip-wikilink', [m[10] ?? m[9].split('#').filter(Boolean).join(' › ')]);
      el.dataset.target = m[9];
      out.push(el);
    } else if (m[11] != null) {
      const el = span('span', 'tok-link cm-link-target', inlineNodes(m[11]));
      el.dataset.href = m[12];
      el.title = m[12];
      out.push(el);
    } else if (m[13] != null) {
      const el = span('span', 'cm-chip cm-chip-tag', [`#${m[13]}`]);
      el.dataset.target = `#${m[13]}`;
      out.push(el);
    }
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}
