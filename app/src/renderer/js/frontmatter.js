/*
 * Frontmatter: the YAML subset notes actually use, parsed into typed properties.
 *
 * Deliberately not a YAML library. A full parser is a large dependency for a block that is
 * nearly always a flat map of scalars and string lists, and — more to the point — a real
 * parser normalises. It would reformat quoting, reorder nothing but reflow everything, and
 * turn `date_published: "2025"` into `date_published: 2025` on the first save. These are
 * people's files. Anything not understood here is carried through byte for byte.
 *
 * Every entry records the lines it came from, so editing one property rewrites exactly
 * those lines and leaves the rest of the block — comments, blank lines, odd spacing,
 * anything this does not model — untouched.
 */

/** What a value *is*, which decides the control the card renders for it. */
export const TYPES = {
  TEXT: 'text',
  NUMBER: 'number',
  BOOLEAN: 'boolean',
  DATE: 'date',
  LIST: 'list',
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const KEY_LINE = /^([A-Za-z_][\w .-]*):(?:\s+(.*))?$/;
const LIST_ITEM = /^\s+-\s*(.*)$/;

/** `"a"` and `'a'` both mean `a`. Anything else is its own text. */
function unquote(raw) {
  const text = raw.trim();
  if (text.length >= 2 && /^(".*"|'.*')$/s.test(text)) return text.slice(1, -1);
  return text;
}

/** The narrowest type the text honestly supports. */
export function inferType(raw, isList) {
  if (isList) return TYPES.LIST;
  const text = raw.trim();
  if (text === '') return TYPES.TEXT;
  // Only an *unquoted* true/false is a boolean. `"true"` is someone's string and stays one.
  if (/^(true|false)$/i.test(text)) return TYPES.BOOLEAN;
  const bare = unquote(text);
  if (DATE.test(bare)) return TYPES.DATE;
  // A quoted number is text: `"2025"` as a year is a label, not a quantity, and turning it
  // into 2025 on save is exactly the silent rewrite this module exists to avoid.
  if (text === bare && /^-?\d+(\.\d+)?$/.test(text)) return TYPES.NUMBER;
  return TYPES.TEXT;
}

/**
 * Split a document into its frontmatter block and the rest.
 *
 * Only a `---` on the very first line opens a block: further down it is a horizontal rule,
 * and treating one as frontmatter would swallow half the note.
 */
export function locate(lines) {
  if (!lines.length || lines[0].trim() !== '---') return null;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') return { open: 0, close: i };
  }
  return null; // unterminated: someone is mid-edit, not a document that is all metadata
}

/**
 * Parse a frontmatter block into ordered entries.
 *
 * @returns {null | {open:number, close:number, entries:Array}} line numbers are 0-based
 *   indices into `lines`; each entry carries `{key, value, type, from, to, raw}` where
 *   `from`/`to` are the inclusive line span it occupies.
 */
export function parse(text) {
  const lines = text.split('\n');
  const block = locate(lines);
  if (!block) return null;

  const entries = [];
  for (let i = block.open + 1; i < block.close; i += 1) {
    const match = KEY_LINE.exec(lines[i]);
    if (!match) continue; // a comment, a blank line, or something we do not model: left alone

    const [, key, inlineValue = ''] = match;
    const items = [];
    let last = i;
    // A list is the indented `- ` lines that follow a bare key.
    if (inlineValue.trim() === '') {
      for (let j = i + 1; j < block.close; j += 1) {
        const item = LIST_ITEM.exec(lines[j]);
        if (!item) break;
        items.push(unquote(item[1]));
        last = j;
      }
    }

    const isList = items.length > 0;
    entries.push({
      key,
      type: inferType(inlineValue, isList),
      value: isList ? items : unquote(inlineValue),
      raw: inlineValue.trim(),
      from: i,
      to: last,
    });
  }
  return { ...block, entries };
}

/** Quote only when the text would otherwise parse as something else. */
function quote(text) {
  if (text === '') return '';
  const needs =
    /^(true|false)$/i.test(text) ||
    /^-?\d+(\.\d+)?$/.test(text) ||
    DATE.test(text) ||
    /^[\s>|*&!%@`'"[{]/.test(text) ||
    /:\s/.test(text) ||
    /\s$/.test(text);
  return needs ? `"${text.replace(/"/g, '\\"')}"` : text;
}

/**
 * The replacement lines for one entry's new value.
 *
 * Returns lines rather than a document so the caller can splice exactly `from..to` and
 * leave every other byte alone — which is the whole reason entries carry a line span.
 */
export function renderEntry(entry, value) {
  const { key, type } = entry;
  if (type === TYPES.LIST || Array.isArray(value)) {
    const items = (Array.isArray(value) ? value : [value]).filter((v) => String(v).trim() !== '');
    if (!items.length) return [`${key}:`];
    return [`${key}:`, ...items.map((item) => `  - ${quote(String(item))}`)];
  }
  if (type === TYPES.BOOLEAN) return [`${key}: ${value ? 'true' : 'false'}`];
  const text = String(value ?? '');
  if (text === '') return [`${key}:`];

  // A value that was quoted stays quoted, even when it no longer has to be. Stripping the
  // quotes someone typed is a change they did not ask for.
  if (/^(".*"|'.*')$/s.test(entry.raw)) return [`${key}: "${text.replace(/"/g, '\\"')}"`];

  // `quote()` exists to stop a *text* value being read back as something else, so it must
  // not run on a value that is meant to be read as a number or a date — otherwise every
  // save turns `date: 2025-03-01` into a quoted string. It still applies once the text has
  // stopped being one, which is how a mistyped date degrades to text rather than to YAML
  // that no longer parses.
  const keepsShape =
    (type === TYPES.NUMBER && /^-?\d+(\.\d+)?$/.test(text)) ||
    (type === TYPES.DATE && DATE.test(text));
  return [`${key}: ${keepsShape ? text : quote(text)}`];
}

/** A new property, appended just before the closing `---`. */
export function renderNew(key, type = TYPES.TEXT) {
  return type === TYPES.BOOLEAN ? [`${key}: false`] : [`${key}:`];
}
