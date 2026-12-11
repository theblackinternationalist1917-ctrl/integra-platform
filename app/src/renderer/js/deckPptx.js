/*
 * A presentation as a PowerPoint file (.pptx), as Google Slides downloads one: each slide at 16:9,
 * its background, text boxes (paragraphs, bullets, alignment, bold, italic, underline, colours, sizes),
 * pictures (cropped as the slide crops them) and shapes (rectangles, rounded ones, circles, lines),
 * each where it sits on the slide, and the speaker notes as the notes PowerPoint shows under a slide.
 *
 * The package is the smallest one PowerPoint opens without repair: a master, one blank layout, a
 * theme, the slides, and a notes master for the notes. `pictures(path)` gives a picture's bytes.
 */

import { zipSync, strToU8 } from 'fflate';
import { W, H, THEMES } from './deckModel.js';
import { escXml as esc } from './officeXml.js';

const EMU = 9525; // per pixel at 96 dpi: the slide's 1280 × 720 is PowerPoint's 13.333 × 7.5 in
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.presentationml';
const ROOT = `xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"`;
export const TYPEFACE = { serif: 'Georgia', sans: 'Arial', mono: 'Courier New' };
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

const hex = (c) => String(c || '#000000').replace('#', '').toUpperCase();
const emu = (px) => Math.round(px * EMU);
const fill = (c) => `<a:solidFill><a:srgbClr val="${hex(c)}"/></a:solidFill>`;
const xfrm = (e) => `<a:xfrm><a:off x="${emu(e.x)}" y="${emu(e.y)}"/><a:ext cx="${emu(e.w)}" cy="${emu(e.h)}"/></a:xfrm>`;
const rels = (list) => `${DECL}<Relationships xmlns="${PKG}/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
const group = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

/** A text element's body: its paragraphs and runs as PowerPoint draws them. */
function textBody(e, t) {
  const face = TYPEFACE[e.role === 'body' ? t.body : t.heading] || 'Georgia';
  const colour = e.color || (e.role === 'subtitle' ? t.muted : t.text);
  const sz = Math.round(e.size * 75); // px → hundredths of a point
  const algn = { left: 'l', center: 'ctr', right: 'r' }[e.align] || 'l';
  const bullet = e.bullets ? `<a:buClr><a:srgbClr val="${hex(t.accent)}"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="•"/>` : '<a:buNone/>';
  const indent = e.bullets ? ` marL="${emu(e.size * 1.15)}" indent="${-emu(e.size * 1.15)}"` : ' marL="0" indent="0"';
  const after = e.bullets ? `<a:spcAft><a:spcPts val="${Math.round(e.size * 0.3 * 75)}"/></a:spcAft>` : '';
  const rPr = (r = {}) => `<a:rPr lang="en-US" sz="${sz}"${e.role === 'title' || r.b ? ' b="1"' : ''}${r.i ? ' i="1"' : ''}${r.u ? ' u="sng"' : ''} dirty="0">${fill(r.color || colour)}<a:latin typeface="${face}"/><a:cs typeface="${face}"/></a:rPr>`;
  const paras = e.paras.map((p) => {
    const runs = p.runs.filter((r) => r.text);
    const body = runs.map((r) => r.text.split('\n').map((line, i) => `${i ? `<a:br>${rPr(r)}</a:br>` : ''}<a:r>${rPr(r)}<a:t>${esc(line)}</a:t></a:r>`).join('')).join('');
    return `<a:p><a:pPr algn="${algn}"${indent}><a:lnSpc><a:spcPct val="122000"/></a:lnSpc>${after}${runs.length ? bullet : '<a:buNone/>'}</a:pPr>${body}<a:endParaRPr lang="en-US" sz="${sz}" dirty="0"/></a:p>`;
  }).join('');
  const anchor = { top: 't', middle: 'ctr', bottom: 'b' }[e.valign] || 't';
  return `<p:txBody><a:bodyPr wrap="square" lIns="${emu(10)}" tIns="${emu(6)}" rIns="${emu(10)}" bIns="${emu(6)}" anchor="${anchor}" rtlCol="0"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paras || '<a:p/>'}</p:txBody>`;
}

/** One slide's XML, and the pictures it uses (`[{ rid, path }]`). */
function slideXml(slide, t, sizes) {
  let id = 2;
  const used = [];
  const shapes = slide.elements.map((e) => {
    const name = `${e.type} ${id}`;
    const nv = (kind, extra = '') => `<p:nv${kind}Pr><p:cNvPr id="${id++}" name="${esc(name)}"/><p:cNv${kind}Pr${extra}/><p:nvPr/></p:nv${kind}Pr>`;
    if (e.type === 'text') return `<p:sp>${nv('Sp', ' txBox="1"')}<p:spPr>${xfrm(e)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>${textBody(e, t)}</p:sp>`;
    if (e.type === 'image') {
      const rid = `rId${used.length + 2}`;
      used.push({ rid, path: e.src });
      // The slide fills the box and crops the overflow (object-fit: cover); so does the picture here.
      const size = sizes.get(e.src);
      let crop = '';
      if (size) {
        const over = (size.w / size.h) / (e.w / e.h);
        if (over > 1.001) { const k = Math.round(((1 - 1 / over) / 2) * 100000); crop = `<a:srcRect l="${k}" r="${k}"/>`; }
        else if (over < 0.999) { const k = Math.round(((1 - over) / 2) * 100000); crop = `<a:srcRect t="${k}" b="${k}"/>`; }
      }
      const pic = `<p:nvPicPr><p:cNvPr id="${id++}" name="${esc(name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>`;
      return `<p:pic>${pic}<p:blipFill><a:blip r:embed="${rid}"/>${crop}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(e)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
    }
    if (e.shape === 'line') return `<p:cxnSp>${nv('Cxn')}<p:spPr>${xfrm(e)}<a:prstGeom prst="line"><a:avLst/></a:prstGeom><a:ln w="${emu(4)}" cap="rnd">${fill(e.stroke || t.accent)}</a:ln></p:spPr></p:cxnSp>`;
    const round = e.shape === 'rect' && e.radius > 0;
    const geom = e.shape === 'ellipse' ? 'ellipse' : round ? 'roundRect' : 'rect';
    const adj = round ? `<a:gd name="adj" fmla="val ${Math.min(50000, Math.round((e.radius / Math.min(e.w, e.h)) * 100000))}"/>` : '';
    const line = e.stroke ? `<a:ln w="${emu(3)}">${fill(e.stroke)}</a:ln>` : '<a:ln><a:noFill/></a:ln>';
    return `<p:sp>${nv('Sp')}<p:spPr>${xfrm(e)}<a:prstGeom prst="${geom}"><a:avLst>${adj}</a:avLst></a:prstGeom>${fill(e.fill || t.accent)}${line}</p:spPr></p:sp>`;
  }).join('');
  const bg = `<p:bg><p:bgPr>${fill(slide.background || t.bg)}<a:effectLst/></p:bgPr></p:bg>`;
  return { xml: `${DECL}<p:sld ${ROOT}><p:cSld>${bg}<p:spTree>${group}${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`, used };
}

function notesXml(text) {
  const paras = text.split('\n').map((line) => `<a:p><a:r><a:rPr lang="en-US" dirty="0"/><a:t>${esc(line)}</a:t></a:r></a:p>`).join('');
  return `${DECL}<p:notes ${ROOT}><p:cSld><p:spTree>${group}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide image"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paras}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
}

const CLR_MAP = 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';
function themeXml(t) {
  const c = (name, v) => `<a:${name}><a:srgbClr val="${hex(v)}"/></a:${name}>`;
  const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  return `${DECL}<a:theme xmlns:a="${NS_A}" name="Integra"><a:themeElements><a:clrScheme name="Integra">${c('dk1', '#000000')}${c('lt1', '#FFFFFF')}${c('dk2', t.text)}${c('lt2', t.bg)}${c('accent1', t.accent)}${c('accent2', t.muted)}${c('accent3', '#A5A5A5')}${c('accent4', '#FFC000')}${c('accent5', '#5B9BD5')}${c('accent6', '#70AD47')}${c('hlink', '#0563C1')}${c('folHlink', '#954F72')}</a:clrScheme>`
    + `<a:fontScheme name="Integra"><a:majorFont><a:latin typeface="${TYPEFACE[t.heading]}"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="${TYPEFACE[t.body]}"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>`
    + `<a:fmtScheme name="Integra"><a:fillStyleLst>${solid}${solid}${solid}</a:fillStyleLst><a:lnStyleLst>${[6350, 12700, 19050].map((w) => `<a:ln w="${w}">${solid}</a:ln>`).join('')}</a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst>${solid}${solid}${solid}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

/** The deck as .pptx bytes. `pictures(path)` resolves to a picture's bytes, or null. */
export async function pptxDeck(deck, pictures) {
  const t = THEMES[deck.theme] || THEMES.paper;
  const files = {};
  const put = (name, text) => { files[name] = strToU8(text); };
  // Each picture once, under ppt/media, with its size for cropping.
  const media = new Map(), sizes = new Map();
  for (const s of deck.slides) for (const e of s.elements) {
    if (e.type !== 'image' || media.has(e.src)) continue;
    const ext = (e.src.split('.').pop() || '').toLowerCase();
    const bytes = MIME[ext] ? await pictures(e.src) : null;
    if (!bytes) continue;
    media.set(e.src, `image${media.size + 1}.${ext === 'jpeg' ? 'jpg' : ext}`);
    files[`ppt/media/${media.get(e.src)}`] = bytes;
    try { const b = await createImageBitmap(new Blob([bytes], { type: MIME[ext] })); sizes.set(e.src, { w: b.width, h: b.height }); b.close(); } catch { /* drawn uncropped */ }
  }
  const slides = deck.slides.map((slide, i) => {
    const kept = { ...slide, elements: slide.elements.filter((e) => e.type !== 'image' || media.has(e.src)) };
    const { xml, used } = slideXml(kept, t, sizes);
    put(`ppt/slides/slide${i + 1}.xml`, xml);
    const list = [['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ...used.map((u) => [u.rid, 'image', `../media/${media.get(u.path)}`])];
    if (slide.notes) {
      const n = `rId${list.length + 1}`;
      list.push([n, 'notesSlide', `../notesSlides/notesSlide${i + 1}.xml`]);
      put(`ppt/notesSlides/notesSlide${i + 1}.xml`, notesXml(slide.notes));
      put(`ppt/notesSlides/_rels/notesSlide${i + 1}.xml.rels`, rels([['rId1', 'notesMaster', '../notesMasters/notesMaster1.xml'], ['rId2', 'slide', `../slides/slide${i + 1}.xml`]]));
    }
    put(`ppt/slides/_rels/slide${i + 1}.xml.rels`, rels(list));
    return Boolean(slide.notes);
  });
  const notes = slides.some(Boolean);
  const exts = [...new Set([...media.values()].map((m) => m.split('.').pop()))];
  put('[Content_Types].xml', `${DECL}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${exts.map((x) => `<Default Extension="${x}" ContentType="${MIME[x]}"/>`).join('')}`
    + `<Override PartName="/ppt/presentation.xml" ContentType="${CT}.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${CT}.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${CT}.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>`
    + (notes ? `<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="${CT}.notesMaster+xml"/><Override PartName="/ppt/theme/theme2.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` : '')
    + slides.map((n, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="${CT}.slide+xml"/>${n ? `<Override PartName="/ppt/notesSlides/notesSlide${i + 1}.xml" ContentType="${CT}.notesSlide+xml"/>` : ''}`).join('') + '</Types>');
  put('_rels/.rels', rels([['rId1', 'officeDocument', 'ppt/presentation.xml']]));
  const slideRels = slides.map((_, i) => [`rId${i + 3}`, 'slide', `slides/slide${i + 1}.xml`]);
  put('ppt/_rels/presentation.xml.rels', rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'theme', 'theme/theme1.xml'], ...slideRels, ...(notes ? [[`rId${slides.length + 3}`, 'notesMaster', 'notesMasters/notesMaster1.xml']] : [])]));
  put('ppt/presentation.xml', `${DECL}<p:presentation ${ROOT} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>${notes ? `<p:notesMasterIdLst><p:notesMasterId r:id="rId${slides.length + 3}"/></p:notesMasterIdLst>` : ''}<p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${emu(W)}" cy="${emu(H)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
  put('ppt/slideMasters/slideMaster1.xml', `${DECL}<p:sldMaster ${ROOT}><p:cSld><p:bg><p:bgPr>${fill(t.bg)}<a:effectLst/></p:bgPr></p:bg><p:spTree>${group}</p:spTree></p:cSld><p:clrMap ${CLR_MAP}/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`);
  put('ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']]));
  put('ppt/slideLayouts/slideLayout1.xml', `${DECL}<p:sldLayout ${ROOT} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${group}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
  put('ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]));
  put('ppt/theme/theme1.xml', themeXml(t));
  if (notes) {
    // The notes page as PowerPoint lays it out: the slide's picture above, the notes below.
    const ph = (id, name, type, x, y, w, h, extra = '') => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="${type}"${extra}/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>${type === 'body' ? '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody>' : ''}</p:sp>`;
    put('ppt/notesMasters/notesMaster1.xml', `${DECL}<p:notesMaster ${ROOT}><p:cSld><p:spTree>${group}${ph(2, 'Slide image', 'sldImg', 381000, 685800, 6096000, 3429000)}${ph(3, 'Notes', 'body', 685800, 4400550, 5486400, 3600450, ' idx="1"')}</p:spTree></p:cSld><p:clrMap ${CLR_MAP}/><p:notesStyle><a:lvl1pPr><a:defRPr sz="1200"/></a:lvl1pPr></p:notesStyle></p:notesMaster>`);
    put('ppt/notesMasters/_rels/notesMaster1.xml.rels', rels([['rId1', 'theme', '../theme/theme2.xml']]));
    put('ppt/theme/theme2.xml', themeXml(THEMES.chalk));
  }
  return zipSync(files);
}
