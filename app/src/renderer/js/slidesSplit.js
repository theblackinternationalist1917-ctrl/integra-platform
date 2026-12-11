/*
 * A note as slides: split on lines of `---` (not inside a code fence, not the properties block),
 * each slide's speaker notes after a `Note:` line. No DOM here, so the tests can run it.
 */

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const NOTE = /^\s*notes?:\s*$/i;

/**
 * The note's slides: `{ body, notes, line }` each, `line` the 1-based line it starts on.
 * A `---` inside a fenced code block is code, not a break.
 */
export function splitSlides(text) {
  const front = FRONTMATTER.exec(text);
  const offsetLines = front ? front[0].split('\n').length - 1 : 0;
  const lines = text.slice(front ? front[0].length : 0).split('\n');
  const slides = [];
  let current = [], start = offsetLines + 1, fence = null;
  const close = (endLine) => {
    const at = current.findIndex((l) => NOTE.test(l));
    const body = (at < 0 ? current : current.slice(0, at)).join('\n').trim();
    const notes = at < 0 ? '' : current.slice(at + 1).join('\n').trim();
    if (body || notes) slides.push({ body, notes, line: start });
    current = [];
    start = endLine + 1;
  };
  lines.forEach((line, i) => {
    const fenceMark = /^\s*(```+|~~~+)/.exec(line);
    if (fenceMark) fence = fence ? (line.trim().startsWith(fence) ? null : fence) : fenceMark[1];
    if (!fence && /^\s*---\s*$/.test(line)) close(offsetLines + i + 1);
    else current.push(line);
  });
  close(offsetLines + lines.length);
  return slides;
}

/** Whether a note is marked as a presentation (`presentation: true` in its properties). */
export const isPresentation = (text) => /^presentation:\s*(true|yes)\s*$/im.test(FRONTMATTER.exec(text)?.[0] || '');

/** A title slide is a heading, perhaps a line or two under it, and nothing else. */
export const isTitle = (body) => /^#{1,2} .+/.test(body) && body.split('\n').filter((l) => l.trim()).length <= 3 && !/^\s*([-*+] |\d+\. |\||```|!\[)/m.test(body);
