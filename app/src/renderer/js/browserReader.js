import { el } from './dom.js';

function tableParagraphs(table, rows, caption) {
  const headers = [], occupied = [];
  const spoken = [];
  rows.forEach((row, index) => {
    const tr = table.insertRow();
    const headerRow = row.every(cell => cell.header && cell.scope !== 'row' && cell.scope !== 'rowgroup');
    let column = 0;
    const cells = row.map(({ header, text, colSpan, rowSpan, scope }) => {
      const cell = el(header ? 'th' : 'td', '', text);
      cell.colSpan = colSpan;
      cell.rowSpan = rowSpan;
      if (scope) cell.scope = scope;
      tr.append(cell);
      while (occupied[column] > index) column++;
      const label = headers[column] || `Column ${column + 1}`;
      for (let at = column; at < column + colSpan; at++) {
        occupied[at] = rowSpan ? index + rowSpan : rows.length;
        if (headerRow || scope === 'col' || scope === 'colgroup') headers[at] = text;
      }
      column += colSpan;
      return header ? text : `${label}, ${text || 'blank'}`;
    });
    if (cells.length) spoken.push(headerRow ? `Columns: ${cells.join(', ')}.` : `${cells.filter(Boolean).join('. ')}.`);
  });
  if (caption) table.createCaption().textContent = caption;
  return [caption ? `Table. ${caption}` : 'Table.', ...spoken, 'End of table.'];
}

export function browserReader({ viewport, load, onChange, onError }) {
  const root = el('section', 'web-reader');
  root.hidden = true;
  root.setAttribute('aria-label', 'Reading view');
  const tools = el('div', 'web-reader-controls');
  tools.id = 'web-reader-controls';
  const body = el('article', 'web-reader-article');
  root.append(tools, body);
  viewport.append(root);
  let page = null, paragraphs = [], active = null, run = 0;

  function highlight(range) {
    const next = range && paragraphs.find(p => p.start === range.start)?.node;
    if (active === next) return;
    active?.classList.remove('is-reading-aloud');
    active = next;
    active?.classList.add('is-reading-aloud');
    active?.scrollIntoView({ block: 'nearest' });
  }

  function close() {
    run++;
    if (!page) return;
    highlight(null);
    page = null;
    root.hidden = true;
    paragraphs = [];
    body.replaceChildren();
    onChange();
  }

  async function toggle(url) {
    if (page) return close();
    const mine = ++run;
    try {
      const blocks = await load(url);
      if (mine !== run) return;
      if (!blocks.length) throw new Error('This page has no readable article text');
      let offset = 0;
      paragraphs = blocks.flatMap(({ tag, text, rows }) => {
        const start = offset;
        const safeTag = /^h[1-6]$|^blockquote$|^pre$|^table$/.test(tag) ? tag : 'p';
        const node = el(safeTag, '', tag === 'table' ? undefined : text);
        const spoken = tag === 'table' ? tableParagraphs(node, rows, text)
          : [tag === 'figure' || tag === 'img' ? `Image description. ${/[.!?]$/.test(text) ? text : text + '.'} End of description.` : text];
        const end = start + spoken.join(' ').length;
        offset = end + 1;
        const kind = tag === 'table' ? 'table' : tag === 'figure' || tag === 'img' ? 'image' : undefined;
        return spoken.map(text => ({ text, start, end, pause: 0.35, kind, group: start, node }));
      });
      body.replaceChildren(...new Set(paragraphs.map(p => p.node)));
      page = { path: url, reading: true, kind: 'web', blocks: paragraphs.map(({ node, ...block }) => block) };
      root.hidden = false;
      root.scrollTop = 0;
      onChange();
    } catch (error) {
      if (mine === run) onError(error.message);
    }
  }

  return { current: () => page, highlight, toggle, close };
}
