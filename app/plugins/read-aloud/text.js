/*
 * From a note's Markdown to what is worth saying: blocks of plain prose with the place in the note
 * each came from (so reading can begin at the cursor), cut into chunks of a sentence or two. A voice
 * handles a sentence at a time far better than a page, and a chunk is the unit that is synthesised ahead.
 */
const MIN = 70, MAX = 240;
// Match the editor's inline math rules so two currency amounts stay intact.
const INLINE_MATH = /(?<![\\$])\$(?![\s$])([^$\n]+?)(?<![\s\\])\$(?![$\d])/g;
const sentence = text => /[.!?]$/.test(text) ? text : `${text}.`;

/** One line of Markdown as it should be spoken. */
export function speakable(line) {
  return line
    .replace(/%%.*?%%/g, '').replace(/<!--.*?-->/g, '')
    .replace(/!\[\[[^\]]*\]\]/g, '').replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt) => alt.trim() ? `${sentence(alt.trim())} ` : '')
    .replace(/\[\[([^\]|#]*)(?:#[^\]|]*)?\|([^\]]*)\]\]/g, '$2').replace(/\[\[([^\]#|]*)(?:#([^\]|]*))?\]\]/g, (_, name, heading) => (heading ? `${name}, ${heading}` : name))
    .replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, '$1').replace(/\[\^[^\]]+\]/g, '')
    .replace(/https?:\/\/\S+?(?=[.,;:!?)]*(?:\s|$))/g, 'link').replace(/<[^>\n]+>/g, '')
    .replace(/\$\$[^$]*\$\$/g, 'formula').replace(INLINE_MATH, 'formula')
    .replace(/`([^`]*)`/g, '$1').replace(/(\*\*|__)(.*?)\1/g, '$2').replace(/([*_]|==|~~)(.+?)\1/g, '$2')
    .replace(/\\([\\`*_{}\[\]()#+\-.!|])/g, '$1').replace(/\s+/g, ' ').trim();
}

function tableCells(line) {
  const cells = [];
  let start = 0, fence = 0;
  const text = line.trim();
  for (const match of text.matchAll(/\\.|\x60+|\|/g)) {
    const token = match[0];
    if (token.startsWith('\x60')) {
      if (!fence || fence === token.length) fence = fence ? 0 : token.length;
    } else if (token === '|' && !fence) {
      if (match.index > 0) cells.push(text.slice(start, match.index));
      start = match.index + 1;
    }
  }
  if (start < text.length) cells.push(text.slice(start));
  return cells.map(cell => speakable(cell));
}

function diagramDescription(lines) {
  const text = lines.join('\n');
  const title = text.match(/^\s*accTitle\s*:\s*([^\n]+)$/m)?.[1].trim();
  const description = text.match(/^\s*accDescr\s*\{([^}]+)\}/m)?.[1]
    ?? text.match(/^\s*accDescr\s*:\s*([^\n]+)$/m)?.[1];
  const body = description?.replace(/\s+/g, ' ').trim();
  return [title, body === title ? '' : body].filter(Boolean).map(sentence).join(' ');
}

/** `[{ text, start, end, pause }]`: paragraphs of speech with source offsets; `pause` is seconds after. */
export function blocks(markdown) {
  const out = []; let offset = 0, fence = null, inFront = false, para = null, table = null;
  const flush = (pause = 0.35) => { if (para) { const text = para.parts.join(' ').trim(); if (text) out.push({ text, start: para.start, end: para.end, pause }); para = null; } };
  const endTable = () => {
    if (table) out.at(-1).text += ' End of table.';
    table = null;
  };
  const lines = markdown.split('\n');
  lines.forEach((raw, i) => {
    const start = offset, end = start + raw.length; offset = end + 1;
    const line = raw.replace(/\r$/, '');
    if (i === 0 && /^---\s*$/.test(line)) { inFront = true; return; }
    if (inFront) { if (/^(---|\.\.\.)\s*$/.test(line)) inFront = false; return; }
    const fenceMatch = line.match(/^\s*(```+|~~~+)\s*([^\s]*)/);
    if (fence) {
      if (fenceMatch && fenceMatch[1].startsWith(fence.marker) && !fenceMatch[2]) {
        const description = fence.lines && diagramDescription(fence.lines);
        if (description) out.push({ text: `Diagram description. ${description} End of description.`, start: fence.start, end, pause: 0.5, kind: 'image' });
        fence = null;
      } else fence.lines?.push(line);
      return;
    }
    if (fenceMatch) { flush(); endTable(); fence = { marker: fenceMatch[1], start, lines: /^mermaid$/i.test(fenceMatch[2]) ? [] : null }; return; }
    if (table?.rule === i) return;
    if (table && line.includes('|')) {
      const values = tableCells(line);
      const text = Array.from({ length: Math.max(values.length, table.headers.length) }, (_, column) =>
        `${table.headers[column] || `Column ${column + 1}`}, ${values[column] || 'blank'}`).join('. ');
      out.push({ text: sentence(text), start, end, pause: 0.3, kind: 'table', group: table.start });
      return;
    }
    endTable();
    if (!line.trim()) { flush(); return; }
    if (line.includes('|') && /^\s*[|:-][|:\s-]*$/.test(lines[i + 1] || '')) {
      const headers = tableCells(line), divider = tableCells(lines[i + 1]);
      if (headers.length && headers.length === divider.length && divider.every(cell => /^:?-+:?$/.test(cell))) {
        flush();
        table = { start, headers, rule: i + 1 };
        out.push({ text: `Table. Columns: ${headers.map((cell, n) => cell || `Column ${n + 1}`).join(', ')}.`,
          start, end, pause: 0.45, kind: 'table', group: start });
        return;
      }
    }
    const image = line.match(/^\s*!\[([^\]]*)\]\([^)]+\)\s*$/) ?? line.match(/^\s*!\[\[[^\]|]+\|([^\]]+)\]\]\s*$/);
    if (image) {
      flush();
      const caption = speakable(image[1]);
      if (caption && !/^\d+(?:x\d+)?$/i.test(caption)) {
        out.push({ text: `Image description. ${sentence(caption)} End of description.`, start, end, pause: 0.5, kind: 'image' });
      }
      return;
    }
    const footnote = line.match(/^\s{0,3}\[\^([^\]]+)\]:\s*(.+)$/);
    if (footnote) {
      flush();
      out.push({ text: `Footnote ${footnote[1]}. ${sentence(speakable(footnote[2]))} End of footnote.`,
        start, end, pause: 0.5, kind: 'footnote' });
      return;
    }
    let text = line;
    const heading = text.match(/^\s{0,3}#{1,6}\s+(.*)$/);
    if (heading) { flush(); text = speakable(heading[1].replace(/\s#+\s*$/, '')); if (text) out.push({ text: /[.!?:]$/.test(text) ? text : `${text}.`, start, end, pause: 0.6 }); return; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(text)) { flush(0.6); return; }
    const bullet = text.match(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/);
    if (bullet) { flush(0.2); text = speakable(bullet[1]); if (text) out.push({ text: /[.!?:;]$/.test(text) ? text : `${text}.`, start, end, pause: 0.25 }); return; }
    text = speakable(text.replace(/^\s*>+\s?/, '').replace(/^\s*\[![a-z]+\][+-]?\s*/i, ''));
    if (!text) return;
    if (!para) para = { parts: [], start };
    para.parts.push(text);
    para.end = end;
  });
  endTable();
  flush();
  return out;
}

const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('en', { granularity: 'sentence' }) : null;
const sentences = text => (segmenter ? [...segmenter.segment(text)].map(s => s.segment.trim()).filter(Boolean) : text.split(/(?<=[.!?])\s+/));

function splitLong(sentence) {
  if (sentence.length <= MAX) return [sentence];
  const parts = sentence.split(/(?<=[,;:—–])\s+/), out = []; let cur = '';
  for (const p of parts) { if (cur && (cur + ' ' + p).length > MAX) { out.push(cur); cur = p; } else cur = cur ? `${cur} ${p}` : p; }
  if (cur) out.push(cur);
  return out.flatMap(part => {
    const pieces = [];
    while (part.length > MAX * 1.5) {
      const end = part.lastIndexOf(' ', MAX);
      const split = end > 0 ? end : MAX;
      pieces.push(part.slice(0, split));
      part = part.slice(split).trimStart();
    }
    return [...pieces, part];
  });
}

/** Chunks to synthesise: `[{ text, start, end, pause }]`, in reading order. */
export function chunks(markdown) {
  return chunksFromBlocks(blocks(markdown));
}

export function noteChunks({ text, selection, selectionStart = 0 }) {
  if (!selection) return chunks(text);
  const full = blocks(text);
  let at = 0;
  return chunksFromBlocks(blocks(selection).map(block => {
    const from = selectionStart + block.start, to = selectionStart + block.end;
    while (at < full.length && full[at].end <= from) at++;
    const paragraph = full[at];
    return { ...block, start: paragraph?.start ?? from, end: Math.max(paragraph?.end ?? to, to) };
  }));
}

export function chunksFromBlocks(blocks) {
  const out = [];
  for (const block of blocks) {
    let cur = '';
    const parts = sentences(block.text).flatMap(splitLong);
    parts.forEach((s, i) => {
      cur = cur ? `${cur} ${s}` : s;
      const last = i === parts.length - 1;
      if (last || cur.length >= MIN) { out.push({ ...block, text: cur, pause: last ? block.pause : 0.12 }); cur = ''; }
    });
  }
  return out;
}

/** Index of the first chunk at or after a source offset (the cursor). */
export function chunkAt(list, offset) { const i = list.findIndex(c => c.end >= offset); return i < 0 ? 0 : i; }
