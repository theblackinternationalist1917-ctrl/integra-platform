/*
 * Reading Office XML with a real parser while keeping the file's own bytes.
 *
 * Integra edits .xlsx files by keeping every untouched cell's XML exactly as it was, so it
 * needs to know where each element sits in the text, not only what it says. A DOM parser
 * gives the meaning but throws the positions away (and builds a node for each of perhaps a
 * hundred thousand cells); regular expressions keep positions but misread legal XML such as
 * CDATA, comments, or a ">" inside an attribute.
 *
 * htmlparser2's streaming parser (MIT) does both: it decodes names, attributes and text
 * properly and reports where each tag starts and ends, without building a tree. This module
 * is a thin layer over it that the spreadsheet reader and writer share.
 */

import { Parser } from 'htmlparser2';

/** "x:row" → "row": OOXML parts may give every element a namespace prefix. */
export const localName = (name) => name.slice(name.indexOf(':') + 1);

/** "x:row" → "x:", "row" → "". */
export const prefixOf = (name) => name.slice(0, name.indexOf(':') + 1);

/** XML text with OOXML's `_x000D_` escapes for control characters turned back into characters. */
export const unescapeOoxml = (text) => text.replace(/_x([0-9A-F]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

/**
 * Walks `xml` start to end, calling:
 *   open(element)  at each start tag,
 *   close(element) at each end tag (a self-closing tag gets both, back to back),
 *   text(string)   for character data, entities decoded and CDATA included.
 *
 * An element is { name, prefix, attrs, parent, depth, start, openEnd, end }:
 *   name/prefix  the local name and its namespace prefix ("row", "x:")
 *   attrs        attribute values, decoded
 *   parent       the enclosing element, or null for the root
 *   start        index of its "<"; openEnd just past its start tag's ">"
 *   end          just past its end tag (set before close is called)
 * so xml.slice(element.start, element.end) is the element's own text, byte for byte.
 */
export function scanXml(xml, { open, close, text } = {}) {
  const stack = [];
  const parser = new Parser({
    onopentag(qualified, attrs) {
      const element = {
        name: localName(qualified),
        prefix: prefixOf(qualified),
        attrs,
        parent: stack[stack.length - 1] || null,
        depth: stack.length,
        start: tagStart(xml, parser.startIndex),
        openEnd: parser.endIndex + 1,
        end: -1,
      };
      stack.push(element);
      open?.(element);
    },
    onclosetag() {
      const element = stack.pop();
      element.end = parser.endIndex + 1;
      close?.(element);
    },
    ontext(chunk) {
      text?.(chunk);
    },
  }, { xmlMode: true });
  parser.end(xml);
}

/*
 * After an `<?xml …?>` declaration htmlparser2 reports the next tag as starting one character
 * early, on the declaration's ">". Every tag starts with "<", so step forward to it.
 */
function tagStart(xml, reported) {
  return xml[reported] === '<' ? reported : xml.indexOf('<', reported);
}

/** The elements directly inside the root element, in order — a part's top-level sections. */
export function sections(xml) {
  const found = [];
  scanXml(xml, { close: (element) => { if (element.depth === 1) found.push(element); } });
  return found;
}

/** Escapes text for use in XML content or a double-quoted attribute. */
export const escapeXml = (s) => String(s)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  // Characters XML 1.0 cannot carry, written as OOXML writes them.
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`);

/** Attributes as `name="value"` text, leaving out the names in `omit`. */
export function attributeText(attrs, omit = []) {
  return Object.entries(attrs)
    .filter(([name]) => !omit.includes(name))
    .map(([name, value]) => `${name}="${escapeXml(value)}"`)
    .join(' ');
}

/** `element`'s start tag written again with `attrs`, self-closing if it was. */
export function startTag(xml, element, attrs) {
  const selfClosing = xml[element.openEnd - 2] === '/';
  const text = attributeText(attrs);
  return `<${element.prefix}${element.name}${text ? ` ${text}` : ''}${selfClosing ? '/>' : '>'}`;
}

/**
 * `xml` with `edits` applied: each { start, end, text } replaces xml.slice(start, end) with
 * `text` (an insertion when start === end). Positions are all in the original text and must
 * not overlap; at the same position an insertion goes before a replacement.
 */
export function applyEdits(xml, edits) {
  const ordered = edits.filter(Boolean).sort((a, b) => a.start - b.start || (a.end - a.start) - (b.end - b.start));
  let out = '';
  let at = 0;
  for (const edit of ordered) {
    out += xml.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + xml.slice(at);
}
