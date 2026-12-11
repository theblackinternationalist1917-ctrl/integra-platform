/*
 * A presentation as an OpenDocument presentation (.odp), the other format Google Slides and
 * LibreOffice Impress write: the same slides as the PowerPoint copy (deckPptx.js) — backgrounds,
 * text boxes with their bullets and run formatting, pictures, shapes and lines — and the speaker notes.
 */

import { zipSync, strToU8 } from 'fflate';
import { W, H, THEMES } from './deckModel.js';
import { TYPEFACE } from './deckPptx.js';
import { escXml as esc } from './officeXml.js';

const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"';
const MIME = 'application/vnd.oasis.opendocument.presentation';
const PICTURE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const DECL = '<?xml version="1.0" encoding="UTF-8"?>\n';
const cm = (px) => `${((px / 96) * 2.54).toFixed(3)}cm`;
const pt = (px) => `${(px * 0.75).toFixed(1)}pt`;
const box = (e) => `svg:x="${cm(e.x)}" svg:y="${cm(e.y)}" svg:width="${cm(e.w)}" svg:height="${cm(e.h)}"`;

/** The deck as .odp bytes. `pictures(path)` resolves to a picture's bytes, or null. */
export async function odpDeck(deck, pictures) {
  const t = THEMES[deck.theme] || THEMES.paper;
  const styles = new Map(); // style XML → name, so equal styles are written once
  const counts = {};
  /** The name of an automatic style with this body (`gr1`, `P2`…), written once however often it is used. */
  const named = (prefix, body) => {
    if (!styles.has(body)) { counts[prefix] = (counts[prefix] || 0) + 1; styles.set(body, `${prefix}${counts[prefix]}`); }
    return styles.get(body);
  };
  const files = {};
  const media = new Map();
  for (const s of deck.slides) for (const e of s.elements) {
    if (e.type !== 'image' || media.has(e.src)) continue;
    const ext = (e.src.split('.').pop() || '').toLowerCase();
    const bytes = PICTURE[ext] ? await pictures(e.src) : null;
    if (!bytes) continue;
    media.set(e.src, `Pictures/image${media.size + 1}.${ext}`);
    files[media.get(e.src)] = bytes;
  }

  const text = (e) => {
    const face = TYPEFACE[e.role === 'body' ? t.body : t.heading] || 'Georgia';
    const colour = e.color || (e.role === 'subtitle' ? t.muted : t.text);
    const valign = { top: 'top', middle: 'middle', bottom: 'bottom' }[e.valign] || 'top';
    const frame = named('gr', `<style:graphic-properties draw:stroke="none" draw:fill="none" draw:textarea-vertical-align="${valign}" fo:padding-top="${cm(6)}" fo:padding-bottom="${cm(6)}" fo:padding-left="${cm(10)}" fo:padding-right="${cm(10)}" draw:auto-grow-height="false"/>`);
    const para = named('P', `<style:paragraph-properties fo:text-align="${{ left: 'start', center: 'center', right: 'end' }[e.align] || 'start'}" fo:line-height="122%"${e.bullets ? ` fo:margin-bottom="${pt(e.size * 0.3)}"` : ''}/>`);
    const runs = (p) => p.runs.filter((r) => r.text).map((r) => {
      const span = named('T', `<style:text-properties fo:font-family="${face}" fo:font-size="${pt(e.size)}" fo:color="${r.color || colour}"${e.role === 'title' || r.b ? ' fo:font-weight="bold"' : ''}${r.i ? ' fo:font-style="italic"' : ''}${r.u ? ' style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"' : ''}/>`);
      return `<text:span text:style-name="${span}">${esc(r.text).replace(/\n/g, '<text:line-break/>')}</text:span>`;
    }).join('');
    const body = e.paras.map((p) => {
      const line = `<text:p text:style-name="${para}">${runs(p)}</text:p>`;
      if (!e.bullets || !p.runs.some((r) => r.text)) return line;
      const list = named('L', `<text:list-level-style-bullet text:level="1" text:bullet-char="•"><style:list-level-properties text:space-before="0cm" text:min-label-width="${cm(e.size * 1.15)}"/><style:text-properties fo:color="${t.accent}"/></text:list-level-style-bullet>`);
      return `<text:list text:style-name="${list}"><text:list-item>${line}</text:list-item></text:list>`;
    }).join('');
    return `<draw:frame draw:style-name="${frame}" ${box(e)}><draw:text-box>${body}</draw:text-box></draw:frame>`;
  };
  const element = (e) => {
    if (e.type === 'text') return text(e);
    if (e.type === 'image') return media.has(e.src) ? `<draw:frame ${box(e)}><draw:image xlink:href="${media.get(e.src)}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame>` : '';
    if (e.shape === 'line') {
      const g = named('gr', `<style:graphic-properties draw:stroke="solid" svg:stroke-color="${e.stroke || t.accent}" svg:stroke-width="${cm(4)}" draw:fill="none"/>`);
      return `<draw:line draw:style-name="${g}" svg:x1="${cm(e.x)}" svg:y1="${cm(e.y)}" svg:x2="${cm(e.x + e.w)}" svg:y2="${cm(e.y + e.h)}"/>`;
    }
    const g = named('gr', `<style:graphic-properties draw:fill="solid" draw:fill-color="${e.fill || t.accent}" ${e.stroke ? `draw:stroke="solid" svg:stroke-color="${e.stroke}" svg:stroke-width="${cm(3)}"` : 'draw:stroke="none"'}/>`);
    if (e.shape === 'ellipse') return `<draw:ellipse draw:style-name="${g}" ${box(e)}/>`;
    return `<draw:rect draw:style-name="${g}" ${box(e)}${e.radius ? ` draw:corner-radius="${cm(e.radius)}"` : ''}/>`;
  };
  const pages = deck.slides.map((s, i) => {
    const bg = named('dp', `<style:drawing-page-properties draw:fill="solid" draw:fill-color="${s.background || t.bg}" presentation:background-visible="true" draw:background-size="full"/>`);
    const notes = s.notes ? `<presentation:notes><draw:frame presentation:class="notes" svg:x="2cm" svg:y="14cm" svg:width="17cm" svg:height="12cm"><draw:text-box>${s.notes.split('\n').map((l) => `<text:p>${esc(l)}</text:p>`).join('')}</draw:text-box></draw:frame></presentation:notes>` : '';
    return `<draw:page draw:name="Slide ${i + 1}" draw:style-name="${bg}" draw:master-page-name="Default">${s.elements.map(element).join('')}${notes}</draw:page>`;
  }).join('');

  const family = { gr: 'graphic', P: 'paragraph', T: 'text', dp: 'drawing-page' };
  const automatic = [...styles].map(([body, name]) => {
    const prefix = /^[A-Za-z]+?(?=\d)/.exec(name)[0];
    return prefix === 'L' ? `<text:list-style style:name="${name}">${body}</text:list-style>` : `<style:style style:name="${name}" style:family="${family[prefix]}">${body}</style:style>`;
  }).join('');
  const content = `${DECL}<office:document-content ${NS} office:version="1.2"><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:presentation>${pages}</office:presentation></office:body></office:document-content>`;
  const stylesXml = `${DECL}<office:document-styles ${NS} office:version="1.2"><office:automatic-styles><style:page-layout style:name="PM1"><style:page-layout-properties fo:margin-top="0cm" fo:margin-bottom="0cm" fo:margin-left="0cm" fo:margin-right="0cm" fo:page-width="${cm(W)}" fo:page-height="${cm(H)}" style:print-orientation="landscape"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="PM1"/></office:master-styles></office:document-styles>`;
  const entries = [['/', MIME], ['content.xml', 'text/xml'], ['styles.xml', 'text/xml'], ...[...media.values()].map((m) => [m, PICTURE[m.split('.').pop()]])];
  const manifest = `${DECL}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">${entries.map(([p, type]) => `<manifest:file-entry manifest:full-path="${p}"${p === '/' ? ' manifest:version="1.2"' : ''} manifest:media-type="${type}"/>`).join('')}</manifest:manifest>`;
  return zipSync({ mimetype: [strToU8(MIME), { level: 0 }], 'META-INF/manifest.xml': strToU8(manifest), 'content.xml': strToU8(content), 'styles.xml': strToU8(stylesXml), ...files });
}
