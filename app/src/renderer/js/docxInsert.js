/*
 * Word's Insert tab, and lists, on the document's own XML — the edits that also need another part
 * of the file: a list needs its definition in word/numbering.xml, a picture its bytes in word/media
 * and a relationship, a link a relationship to its address. Parts are added the way Word adds them
 * (a relationship in word/_rels/document.xml.rels, a content type), and nothing already there changes.
 */

import { W, layout, isW, elements, prefix } from './docxModel.js';
import { splitAt } from './docxFormat.js';
import { scanXml, localName, applyEdits } from './xmlScan.js';
import { escXml as esc } from './officeXml.js';

const PKG = 'http://schemas.openxmlformats.org/package/2006';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const RELS = 'word/_rels/document.xml.rels';
const XMLDECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';

/** A relationship from the document to `target`; returns its id. */
export function addRelationship(parts, type, target, external = false) {
  let rels = parts.text(RELS) || `${XMLDECL}<Relationships xmlns="${PKG}/relationships"></Relationships>`;
  const ids = new Set([...rels.matchAll(/Id="([^"]+)"/g)].map((m) => m[1]));
  let n = ids.size + 1;
  while (ids.has(`rId${n}`)) n += 1;
  const id = `rId${n}`;
  rels = rels.replace(/<\/Relationships>\s*$/, `<Relationship Id="${id}" Type="${REL}/${type}" Target="${esc(target)}"${external ? ' TargetMode="External"' : ''}/></Relationships>`);
  parts.set(RELS, rels);
  return id;
}
function contentType(parts, { extension, part, type }) {
  let types = parts.text('[Content_Types].xml');
  if (extension && new RegExp(`Extension="${extension}"`, 'i').test(types)) return;
  if (part && types.includes(`PartName="/${part}"`)) return;
  const entry = extension ? `<Default Extension="${extension}" ContentType="${type}"/>` : `<Override PartName="/${part}" ContentType="${type}"/>`;
  types = types.replace(/<\/Types>\s*$/, `${entry}</Types>`);
  parts.set('[Content_Types].xml', types);
}

// --- lists -------------------------------------------------------------------------------------------
const BULLETS = ['•', '◦', '▪'];
const NUMBERS = ['decimal', 'lowerLetter', 'lowerRoman'];
function abstractXml(id, kind) {
  const levels = Array.from({ length: 9 }, (_, i) => {
    const fmt = kind === 'bullet' ? 'bullet' : NUMBERS[i % 3];
    const text = kind === 'bullet' ? BULLETS[i % 3] : `%${i + 1}.`;
    const font = kind === 'bullet' && i % 3 === 1 ? '<w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr>' : '';
    return `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr>${font}</w:lvl>`;
  }).join('');
  return `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/>${levels}</w:abstractNum>`;
}

/** An attribute's value by its local name, whatever prefix the file gives it ("w:val" → "val"). */
const attr = (element, name) => Object.entries(element.attrs).find(([key]) => localName(key) === name)?.[1];

/** numbering.xml's root element, the ids its lists already use, and where its first <w:num> is. */
function numberingOutline(xml) {
  const outline = { root: null, abstracts: [], nums: [], firstNum: null };
  scanXml(xml, {
    open(element) {
      if (element.depth !== 1) return;
      if (element.name === 'abstractNum') outline.abstracts.push(Number(attr(element, 'abstractNumId')) || 0);
      if (element.name === 'num') {
        outline.nums.push(Number(attr(element, 'numId')) || 0);
        outline.firstNum ??= element;
      }
    },
    close(element) { if (element.depth === 0) outline.root = element; },
  });
  return outline;
}

/**
 * The list id (numId) for a new bullet or numbered list, adding a definition to numbering.xml
 * (made, with its relationship, if the document has none). Each call starts a new list; `reuse`
 * gives the id of an adjacent list of the same kind, to continue it.
 */
export function listId(parts, kind) {
  const NAME = 'word/numbering.xml';
  let xml = parts.text(NAME);
  if (!xml) {
    xml = `${XMLDECL}<w:numbering xmlns:w="${W}"></w:numbering>`;
    addRelationship(parts, 'numbering', 'numbering.xml');
    contentType(parts, { part: NAME, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml' });
  }
  const { root, abstracts, nums, firstNum } = numberingOutline(xml);
  const p = root.prefix ? root.prefix.slice(0, -1) : 'w';
  const a = Math.max(-1, ...abstracts) + 1;
  const n = Math.max(0, ...nums) + 1;
  const abstract = abstractXml(a, kind).replace(/<w:/g, `<${p}:`).replace(/<\/w:/g, `</${p}:`).replace(/ w:/g, ` ${p}:`);
  const num = `<${p}:num ${p}:numId="${n}"><${p}:abstractNumId ${p}:val="${a}"/></${p}:num>`;
  if (root.end === root.openEnd) {
    // An empty <w:numbering/>: open it up around the new definitions.
    const opening = xml.slice(root.start, root.openEnd).replace(/\s*\/>$/, '>');
    xml = applyEdits(xml, [{ start: root.start, end: root.end, text: `${opening}${abstract}${num}</${p}:numbering>` }]);
  } else {
    const closing = xml.lastIndexOf('</', root.end);
    // abstractNum elements all come before num elements (the schema's order).
    const abstractAt = firstNum ? firstNum.start : closing;
    xml = applyEdits(xml, [
      { start: abstractAt, end: abstractAt, text: abstract },
      { start: closing, end: closing, text: num },
    ]);
  }
  parts.set(NAME, xml);
  return String(n);
}
/** Whether list `numId` is bullets, from its first level's format. */
export function listKind(parts, numId) {
  const xml = parts.text('word/numbering.xml') || '';
  const abs = new RegExp(`numId="${numId}"[^>]*>\\s*<\\w+:abstractNumId \\w+:val="(\\d+)"`).exec(xml)?.[1];
  if (abs == null) return null;
  const block = new RegExp(`abstractNumId="${abs}"[\\s\\S]*?<\\w+:numFmt \\w+:val="(\\w+)"`).exec(xml);
  return block?.[1] === 'bullet' ? 'bullet' : 'number';
}

// --- tables, pictures, links -------------------------------------------------------------------------
const node = (doc, xml) => {
  const p = prefix(doc);
  const wrapped = new DOMParser().parseFromString(`<x xmlns:${p}="${W}" xmlns:r="${REL}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">${xml.replace(/<w:/g, `<${p}:`).replace(/<\/w:/g, `</${p}:`).replace(/ w:/g, ` ${p}:`)}</x>`, 'application/xml');
  return doc.importNode(wrapped.documentElement.firstElementChild || elements(wrapped.documentElement)[0], true);
};
/** The text width of the page in twips (page width less margins). */
function textWidth(doc) {
  const sect = [...doc.getElementsByTagNameNS(W, 'sectPr')].pop();
  const sz = sect && [...sect.childNodes].find((c) => isW(c, 'pgSz')), mar = sect && [...sect.childNodes].find((c) => isW(c, 'pgMar'));
  const w = Number(sz?.getAttributeNS(W, 'w')) || 12240;
  return w - (Number(mar?.getAttributeNS(W, 'left')) || 1440) - (Number(mar?.getAttributeNS(W, 'right')) || 1440);
}

/** A table of `rows` × `cols` after paragraph `p`, with an empty paragraph after it to carry on typing; returns its first cell's paragraph. */
export function insertTable(p, rows, cols) {
  const doc = p.ownerDocument;
  const width = Math.floor(textWidth(doc) / cols);
  const border = (side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`;
  const cell = `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr><w:p/></w:tc>`;
  const xml = `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders><w:tblLook w:val="04A0"/></w:tblPr>`
    + `<w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(cols)}</w:tblGrid>${`<w:tr>${cell.repeat(cols)}</w:tr>`.repeat(rows)}</w:tbl>`;
  const table = node(doc, xml);
  const after = doc.createElementNS(W, `${prefix(doc)}:p`);
  p.parentNode.insertBefore(after, p.nextSibling);
  p.parentNode.insertBefore(table, after);
  return table.getElementsByTagNameNS(W, 'p')[0];
}

const EMU = 9525; // per pixel at 96 dpi
/** A picture inline at unit `at` of `p`: its bytes in word/media, sized to fit the text width. Returns the units it takes (1). */
export function insertPicture(parts, p, at, { bytes, ext, width, height, name }) {
  const doc = p.ownerDocument;
  let n = 1;
  while (parts.has(`word/media/image${n}.${ext}`)) n += 1;
  parts.set(`word/media/image${n}.${ext}`, bytes);
  contentType(parts, { extension: ext, type: ext === 'jpg' ? 'image/jpeg' : `image/${ext}` });
  const rid = addRelationship(parts, 'image', `media/image${n}.${ext}`);
  const max = textWidth(doc) / 1440 * 96;
  const scale = Math.min(1, max / width);
  const cx = Math.round(width * scale * EMU), cy = Math.round(height * scale * EMU);
  const id = 1000 + Math.floor(Math.random() * 100000);
  const run = node(doc, `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="${esc(name)}"/>`
    + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${esc(name)}"/><pic:cNvPicPr/></pic:nvPicPr>`
    + `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>`
    + '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>');
  placeRun(p, at, run);
}

/** A run placed at unit `at` of `p`, splitting the run there if it falls inside one. */
function placeRun(p, at, run) {
  splitAt(p, at);
  const before = layout(p).pieces.filter((x) => x.start + x.len <= at && x.len).pop();
  let r = before?.node;
  while (r && !isW(r, 'r')) r = r.parentNode;
  if (r) r.parentNode.insertBefore(run, r.nextSibling);
  else {
    const pPr = elements(p).find((c) => isW(c, 'pPr'));
    p.insertBefore(run, pPr ? pPr.nextSibling : p.firstChild);
  }
}

/** The runs covering `runs` wrapped in a link to `url`, drawn as Word draws one (blue, underlined). */
export function wrapLink(parts, runs, url) {
  if (!runs.length) return;
  const doc = runs[0].ownerDocument;
  const rid = addRelationship(parts, 'hyperlink', url, true);
  const link = doc.createElementNS(W, `${prefix(doc)}:hyperlink`);
  link.setAttributeNS(REL, 'r:id', rid);
  runs[0].parentNode.insertBefore(link, runs[0]);
  for (const r of runs) link.appendChild(r);
}
