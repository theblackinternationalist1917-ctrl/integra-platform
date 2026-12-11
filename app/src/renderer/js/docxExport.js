/*
 * The Word editor's exports (officeExport.js): the pages as drawn, for PDF, printing and a web page;
 * the document as Markdown and as plain text; and, as Word and Google Docs offer, the .docx itself
 * and (on macOS, by its own converter) Word 97–2003, OpenDocument and rich text.
 */

import { paragraphs, layout, styleOf, W, TAB, ATOM } from './docxModel.js';
import { listOf } from './docxFormat.js';
import { listKind } from './docxInsert.js';
import { inlined, printHtml } from './officeExport.js';

const bytes = (text) => new TextEncoder().encode(text);

/** The pages as the editor draws them: docx-preview's styles and sections, their pictures inlined. */
export async function docxPage(ctx) {
  const copy = ctx.page.cloneNode(true);
  const from = [...ctx.page.querySelectorAll('img')], to = [...copy.querySelectorAll('img')];
  for (let i = 0; i < to.length; i += 1) to[i].setAttribute('src', await inlined(from[i]));
  for (const n of copy.querySelectorAll('[contenteditable], [spellcheck]')) { n.removeAttribute('contenteditable'); n.removeAttribute('spellcheck'); }
  // The sheet's page size and margins, from the first section as drawn.
  const first = ctx.page.querySelector('section.docx');
  const css = first ? getComputedStyle(first) : null;
  const px = (v) => parseFloat(v) || 0;
  const wide = css ? (css.boxSizing === 'border-box' ? px(css.width) : px(css.width) + px(css.paddingLeft) + px(css.paddingRight)) : 816;
  const tall = (css && px(css.minHeight)) || 1056;
  const m = css ? [css.paddingTop, css.paddingRight, css.paddingBottom, css.paddingLeft].map(px) : [96, 96, 96, 96];
  // Office's faces where this Mac lacks them (docx.css), so the PDF is set as the page on screen is.
  const fontSheet = [...document.styleSheets].find((x) => /\/docx\.css$/.test(x.href || ''));
  const fonts = fontSheet ? [...fontSheet.cssRules].filter((r) => r instanceof CSSFontFaceRule).map((r) => r.cssText).join('\n') : '';
  return {
    css: `${fonts}
      @page { size: ${wide}px ${tall}px; margin: ${m.map((v) => `${v}px`).join(' ')}; }
      .docx-wrapper { background: #fff !important; padding: 0 !important; display: block !important; zoom: 1 !important; }
      .docx-wrapper > section.docx { box-shadow: none !important; margin: 0 !important; padding: 0 !important; width: auto !important; min-height: 0 !important; border: 0 !important; break-after: page; }
      .docx-wrapper > section.docx:last-child { break-after: auto; }
      @media screen { body { max-width: ${wide}px; box-sizing: border-box; margin: 0 auto; padding: ${m.map((v) => `${v}px`).join(' ')}; } }`,
    body: copy.innerHTML,
  };
}

/** The document as Markdown: headings from Title and Heading 1–6, lists, bold and italic. */
export function docxMarkdown(ctx) {
  const names = new Map(ctx.state.styles.list.map((s) => [s.id, s.name.toLowerCase()]));
  const out = [];
  let numbers = new Map();
  for (const p of paragraphs(ctx.state.doc)) {
    const text = runsMarkdown(p).trim();
    const style = names.get(styleOf(p)) || '';
    const list = listOf(p);
    const level = Number(p.getElementsByTagNameNS(W, 'ilvl')[0]?.getAttributeNS(W, 'val') || 0);
    const heading = style === 'title' ? 1 : Number(/^heading (\d)/.exec(style)?.[1] || 0);
    if (!list) numbers = new Map();
    if (!text) { if (out.length && out.at(-1) !== '') out.push(''); continue; }
    if (heading) out.push('', `${'#'.repeat(Math.min(6, heading))} ${text.replace(/\*\*/g, '')}`, '');
    else if (list) {
      const n = (numbers.get(`${list}:${level}`) || 0) + 1;
      numbers.set(`${list}:${level}`, n);
      out.push(`${'   '.repeat(level)}${listKind(ctx.state.parts, list) === 'number' ? `${n}.` : '-'} ${text}`);
    } else out.push(text, '');
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

/** A paragraph's runs in Markdown: bold as **, italic as *, links as [text](address). */
function runsMarkdown(p) {
  const on = (r, tag) => { const x = r.getElementsByTagNameNS(W, tag)[0]; return Boolean(x) && !['0', 'false', 'none'].includes(x.getAttributeNS(W, 'val')); };
  const pieces = [];
  for (const r of p.getElementsByTagNameNS(W, 'r')) {
    let text = '';
    for (const n of r.childNodes) {
      if (n.namespaceURI !== W) continue;
      if (n.localName === 't') text += n.textContent;
      else if (n.localName === 'tab') text += ' ';
      else if (n.localName === 'br') text += '  \n';
    }
    if (!text) continue;
    text = text.replace(/([\\`*_[\]#])/g, '\\$1');
    const b = on(r, 'b'), i = on(r, 'i');
    const last = pieces.at(-1);
    if (last && last.b === b && last.i === i) last.text += text; else pieces.push({ text, b, i });
  }
  return pieces.map(({ text, b, i }) => {
    const mark = `${b ? '**' : ''}${i ? '*' : ''}`;
    const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    return core && mark ? `${lead}${mark}${core}${[...mark].reverse().join('')}${trail}` : text;
  }).join('');
}

/** The document as plain text, a line per paragraph. */
export function docxText(ctx) {
  return `${paragraphs(ctx.state.doc).map((p) => layout(p).text.split(ATOM).join('').split(TAB).join('\t')).join('\n')}\n`;
}

/** The Export menu's copies, in Word's and Google Docs' order. */
export function docxCopies(ctx) {
  const mac = ctx.api.platform === 'darwin';
  return [
    { label: 'Word document', ext: 'docx', make: async () => null },
    ...(mac ? [
      { label: 'Word 97–2003 document', ext: 'doc', convert: true },
      { label: 'OpenDocument text', ext: 'odt', convert: true },
      { label: 'Rich text', ext: 'rtf', convert: true },
    ] : []),
    '-',
    { label: 'Web page', ext: 'html', make: async () => bytes(printHtml({ title: (ctx.path || '').split('/').pop(), ...(await docxPage(ctx)) })) },
    { label: 'Markdown', ext: 'md', make: async () => bytes(docxMarkdown(ctx)) },
    { label: 'Plain text', ext: 'txt', make: async () => bytes(docxText(ctx)) },
  ];
}
