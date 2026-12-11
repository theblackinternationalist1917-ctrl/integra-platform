/*
 * Word and character counts, and what they imply about reading time.
 *
 * Frontmatter is excluded. It is metadata about the note rather than part of it, and
 * counting `tags: historical-materialism` as two words of prose makes every short note look
 * longer than it is — which is precisely when the count is being watched.
 *
 * Code blocks *are* counted. They are part of what is on the page, and a note that is mostly
 * code is genuinely long; excluding them would make the number disagree with the scrollbar.
 */

/** Words per minute for silent reading of prose. A convention, and close enough to useful. */
const WPM = 225;

/** The body of a note: everything after a frontmatter block, if there is one. */
export function body(text) {
  const lines = text.split('\n');
  if (lines[0]?.trim() !== '---') return text;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') return lines.slice(i + 1).join('\n');
  }
  // Unterminated: someone is mid-edit, and treating the whole file as metadata would drop
  // the count to zero while they type.
  return text;
}

/**
 * Words in a string.
 *
 * A word is a run of anything that is not whitespace, which counts `well-known` and `don't`
 * once each — the way a person counting would. Markdown punctuation on its own (`-`, `>`,
 * `#`) is not a word, so a bullet does not add one to every list item.
 */
export function countWords(text) {
  const matches = text.match(/[^\s]+/g);
  if (!matches) return 0;
  return matches.filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

/** Minutes to read, never rounded down to zero for a note that has words in it. */
export function readingMinutes(words) {
  if (!words) return 0;
  return Math.max(1, Math.round(words / WPM));
}

/**
 * The facts a status bar shows.
 *
 * When something is selected the counts are of the selection, because that is the question
 * being asked — nobody selects three paragraphs to find out how long the whole note is.
 */
export function statsFor(doc, selection = '') {
  const selected = selection.length > 0;
  const text = selected ? selection : body(doc);
  const words = countWords(text);
  return {
    selected,
    words,
    characters: text.length,
    minutes: readingMinutes(words),
  };
}
