/*
 * The headings of a note, as a flat list with their depth.
 *
 * Flat rather than a tree: the only thing anyone does with an outline is jump, and a tree
 * would have to be flattened again to be navigated with two arrow keys. Depth is carried as
 * a number and rendered as indentation, which is the part of the hierarchy that is actually
 * useful to see.
 */

const HEADING = /^(#{1,6})\s+(.*)$/;
const FENCE = /^\s*(```|~~~)/;
const SETEXT = /^(=+|-+)\s*$/;

/**
 * Every heading in `text`, in document order.
 *
 * @returns {Array<{level:number, text:string, line:number}>} `line` is 1-based, which is
 *   what the editor's `gotoLine` takes.
 */
export function headings(text) {
  const lines = text.split('\n');
  const found = [];
  let fence = null;
  // A `---` block on line 1 is frontmatter, and `title: x` inside it is not a heading. The
  // closing `---` is also a setext rule for the line above it, which is the other reason to
  // skip the block outright rather than filter its results.
  let inFrontmatter = lines[0]?.trim() === '---';

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (inFrontmatter) {
      if (i > 0 && line.trim() === '---') inFrontmatter = false;
      continue;
    }

    const opener = FENCE.exec(line);
    if (opener) {
      if (!fence) fence = opener[1];
      else if (opener[1] === fence) fence = null;
      continue;
    }
    // `# not a heading` inside a code block is a comment in some language.
    if (fence) continue;

    const atx = HEADING.exec(line);
    if (atx) {
      // Closing hashes are decoration, not part of the text.
      found.push({ level: atx[1].length, text: atx[2].replace(/\s+#+\s*$/, '').trim(), line: i + 1 });
      continue;
    }

    // Setext: the underline makes the line above a heading. `=` is h1, `-` is h2 — and a
    // bare `-` line after a blank one is a list bullet, not an underline, so there has to be
    // something above it to underline.
    const underline = SETEXT.exec(line);
    if (underline && i > 0 && lines[i - 1].trim() && !HEADING.test(lines[i - 1])) {
      found.push({ level: underline[1][0] === '=' ? 1 : 2, text: lines[i - 1].trim(), line: i });
    }
  }

  // A heading with no text is a `#` someone has started typing. It is real in the document
  // and useless in a list of places to jump to.
  return found.filter((heading) => heading.text !== '');
}
