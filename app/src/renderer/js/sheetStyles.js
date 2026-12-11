/*
 * A workbook's cell styles (xl/styles.xml), as much as the grid shows and the bar changes:
 * number format, bold, italic, underline, colour, fill, alignment and wrapping.
 *
 * The file's own XML stays the model. A change never edits a style other cells share: it adds a
 * new one, like the old with the change, and returns its index — once per distinct result, so
 * bolding a column adds one style, not one per cell. Nothing else in styles.xml is touched.
 */

import { BUILTIN } from './sheetFormat.js';

export const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const STRICT = 'http://purl.oclc.org/ooxml/spreadsheetml/main';

/** A theme or indexed colour we cannot resolve is left to the default; an ARGB one becomes CSS. */
function cssColor(node) {
  const rgb = node?.getAttribute('rgb');
  if (!rgb || !/^[0-9a-f]{8}$/i.test(rgb)) return null;
  // Lower case, as every colour value of this app's own is (deckModel.js's `color()`): a file Excel
  // wrote carries `FFC00000` upper case, and a swatch a person picked does not.
  return `#${rgb.slice(2).toLowerCase()}`;
}

export class XlsxStyles {
  /** `doc` is styles.xml parsed, or null for a workbook without one (a blank one is made). */
  constructor(doc, parseXml) {
    this.doc = doc || parseXml(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="${S}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>`);
    this.ns = this.doc.documentElement.namespaceURI === STRICT ? STRICT : S;
    this.changed = !doc;
    this.cache = new Map();
    this.derived = new Map();
  }

  #list(name) {
    let list = this.doc.getElementsByTagNameNS(this.ns, name)[0];
    if (!list) {
      list = this.doc.createElementNS(this.ns, name);
      // numFmts must come first in the style sheet; the rest are always present in a real file.
      this.doc.documentElement.insertBefore(list, this.doc.documentElement.firstChild);
    }
    return list;
  }
  #items(listName, itemName) { return [...this.#list(listName).childNodes].filter((n) => n.nodeType === 1 && n.localName === itemName); }
  #child(node, name) { return node ? [...node.childNodes].find((n) => n.nodeType === 1 && n.localName === name) : null; }
  #add(listName, node) {
    const list = this.#list(listName);
    list.appendChild(node);
    list.setAttribute('count', String(this.#items(listName, node.localName).length));
    this.changed = true;
    return this.#items(listName, node.localName).length - 1;
  }

  codeOf(id) {
    if (BUILTIN[id] !== undefined) return BUILTIN[id];
    const fmt = this.#items('numFmts', 'numFmt').find((n) => Number(n.getAttribute('numFmtId')) === id);
    return fmt?.getAttribute('formatCode') || 'General';
  }

  /** What style `s` looks like. */
  xf(s = 0) {
    if (this.cache.has(s)) return this.cache.get(s);
    const xf = this.#items('cellXfs', 'xf')[s] || this.#items('cellXfs', 'xf')[0];
    const font = this.#items('fonts', 'font')[Number(xf?.getAttribute('fontId') || 0)];
    const fill = this.#items('fills', 'fill')[Number(xf?.getAttribute('fillId') || 0)];
    const pattern = this.#child(fill, 'patternFill');
    const align = this.#child(xf, 'alignment');
    const flag = (name) => { const n = this.#child(font, name); return Boolean(n) && n.getAttribute('val') !== '0' && n.getAttribute('val') !== 'false'; };
    const look = {
      numFmt: this.codeOf(Number(xf?.getAttribute('numFmtId') || 0)),
      bold: flag('b'), italic: flag('i'), underline: Boolean(this.#child(font, 'u')) && this.#child(font, 'u').getAttribute('val') !== 'none', strike: flag('strike'),
      color: cssColor(this.#child(font, 'color')),
      fill: pattern?.getAttribute('patternType') === 'solid' ? cssColor(this.#child(pattern, 'fgColor')) : null,
      align: ['left', 'center', 'right'].includes(align?.getAttribute('horizontal')) ? align.getAttribute('horizontal') : null,
      wrap: align?.getAttribute('wrapText') === '1',
    };
    this.cache.set(s, look);
    return look;
  }

  /** The index of a style like `s` with `change` ({ numFmt, bold, italic, underline, color, fill, align, wrap }) applied. */
  derive(s = 0, change) {
    const id = `${s}|${JSON.stringify(change)}`;
    if (this.derived.has(id)) return this.derived.get(id);
    const xfs = this.#items('cellXfs', 'xf');
    const xf = (xfs[s] || xfs[0]).cloneNode(true);
    if ('numFmt' in change) {
      let fmtId = Number(Object.entries(BUILTIN).find(([, code]) => code === change.numFmt)?.[0]);
      if (Number.isNaN(fmtId)) {
        const known = this.#items('numFmts', 'numFmt');
        const same = known.find((n) => n.getAttribute('formatCode') === change.numFmt);
        if (same) fmtId = Number(same.getAttribute('numFmtId'));
        else {
          fmtId = Math.max(163, ...known.map((n) => Number(n.getAttribute('numFmtId')))) + 1;
          const fmt = this.doc.createElementNS(this.ns, 'numFmt');
          fmt.setAttribute('numFmtId', String(fmtId));
          fmt.setAttribute('formatCode', change.numFmt);
          this.#add('numFmts', fmt);
        }
      }
      xf.setAttribute('numFmtId', String(fmtId));
      xf.setAttribute('applyNumberFormat', '1');
    }
    const marks = ['bold', 'italic', 'underline'].filter((m) => m in change);
    if (marks.length) {
      const fonts = this.#items('fonts', 'font');
      const font = (fonts[Number(xf.getAttribute('fontId') || 0)] || fonts[0]).cloneNode(true);
      for (const m of marks) {
        const tag = { bold: 'b', italic: 'i', underline: 'u' }[m];
        const old = this.#child(font, tag);
        if (old) font.removeChild(old);
        // CT_Font's children may come in any order; Excel writes b, i and u first, so they go first.
        if (change[m]) font.insertBefore(this.doc.createElementNS(this.ns, tag), font.firstChild);
      }
      xf.setAttribute('fontId', String(this.#add('fonts', font)));
      xf.setAttribute('applyFont', '1');
    }
    if ('color' in change) {
      const fonts = this.#items('fonts', 'font');
      const font = (fonts[Number(xf.getAttribute('fontId') || 0)] || fonts[0]).cloneNode(true);
      const old = this.#child(font, 'color');
      if (old) font.removeChild(old);
      if (change.color) {
        // CT_Font's order: color after sz, before name, family and scheme.
        const node = this.doc.createElementNS(this.ns, 'color');
        node.setAttribute('rgb', `FF${change.color.replace('#', '').toUpperCase()}`);
        const sz = this.#child(font, 'sz');
        font.insertBefore(node, sz ? sz.nextSibling : ['name', 'family', 'charset', 'scheme'].map((n) => this.#child(font, n)).find(Boolean) || null);
      }
      xf.setAttribute('fontId', String(this.#add('fonts', font)));
      xf.setAttribute('applyFont', '1');
    }
    if ('fill' in change) {
      let fillId = 0;
      if (change.fill) {
        const fill = this.doc.createElementNS(this.ns, 'fill');
        const pattern = this.doc.createElementNS(this.ns, 'patternFill');
        pattern.setAttribute('patternType', 'solid');
        const fg = this.doc.createElementNS(this.ns, 'fgColor');
        fg.setAttribute('rgb', `FF${change.fill.replace('#', '').toUpperCase()}`);
        const bg = this.doc.createElementNS(this.ns, 'bgColor');
        bg.setAttribute('indexed', '64');
        pattern.appendChild(fg);
        pattern.appendChild(bg);
        fill.appendChild(pattern);
        fillId = this.#add('fills', fill);
      }
      xf.setAttribute('fillId', String(fillId));
      xf.setAttribute('applyFill', '1');
    }
    if ('wrap' in change) {
      let align = this.#child(xf, 'alignment');
      if (!align) { align = this.doc.createElementNS(this.ns, 'alignment'); xf.insertBefore(align, xf.firstChild); }
      if (change.wrap) align.setAttribute('wrapText', '1'); else align.removeAttribute('wrapText');
      xf.setAttribute('applyAlignment', '1');
    }
    if ('align' in change) {
      let align = this.#child(xf, 'alignment');
      if (!align) { align = this.doc.createElementNS(this.ns, 'alignment'); xf.insertBefore(align, xf.firstChild); }
      if (change.align) align.setAttribute('horizontal', change.align); else align.removeAttribute('horizontal');
      xf.setAttribute('applyAlignment', '1');
    }
    const index = this.#add('cellXfs', xf);
    this.derived.set(id, index);
    return index;
  }
}
