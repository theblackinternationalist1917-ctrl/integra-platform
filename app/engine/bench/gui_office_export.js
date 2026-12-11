#!/usr/bin/env node
'use strict';
/*
 * Integra GUI's office exports, end to end in the real app over CDP: every format on the Export
 * button of the Word editor, the spreadsheet and the slide editor (PDF, print, Word, OpenDocument,
 * RTF, HTML, Markdown, text, Excel, CSV, TSV, PowerPoint, PNG, JPEG), and the same choices in each
 * bar's ⋯ menu. The save dialog is answered from the main process; every file is read back from disk
 * and checked for what it should hold — PowerPoint's by macOS Quick Look drawing it.
 *
 *   node bench/gui_office_export.js [--label name]
 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { session, freePort, delay, GUI } = require('./gui_cdp');
const { wordFixture } = require('./docx_fixture');
const { unzipSync, strFromU8 } = require(path.join(GUI, 'node_modules/fflate'));

const HARNESS = path.resolve(__dirname, '..');
const LABEL = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? process.argv[i + 1] : 'demo'; })();
const OUT = path.join(HARNESS, 'bench', 'results', `gui-office-export-${LABEL}`);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEklEQVR4nGP4z8CAB+GTG8HSALfKY52fTcuYAAAAAElFTkSuQmCC', 'base64');

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const { excelLikeWorkbook } = await import(path.join(GUI, 'test/xlsxFixture.mjs'));
  const { newDeck, serialize, textBox, newId } = await import(path.join(GUI, 'src/renderer/js/deckModel.js'));
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-gui-export-'));
  const vault = path.join(scratch, 'vault');
  const saveDir = path.join(scratch, 'exports');
  await fsp.mkdir(path.join(vault, 'media'), { recursive: true });
  await fsp.mkdir(saveDir);
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n\nA scratch vault.\n');
  await fsp.writeFile(path.join(vault, 'Report.docx'), wordFixture());
  await fsp.writeFile(path.join(vault, 'Budget.xlsx'), excelLikeWorkbook());
  await fsp.writeFile(path.join(vault, 'Scores.csv'), 'Name,Score\nAda,90\nBo,85\nAverage,=AVERAGE(B2:B3)\n');
  await fsp.writeFile(path.join(vault, 'media', 'red.png'), PNG);
  const deck = newDeck('Field notes');
  deck.slides[0].notes = 'Say hello';
  const second = { id: newId(), background: '#1f2a36', notes: '', elements: [
    textBox('title', 80, 50, 1120, 100, { paras: [{ runs: [{ text: 'Findings', b: true }] }] }),
    textBox('body', 80, 175, 700, 400, { paras: [{ runs: [{ text: 'First point' }] }, { runs: [{ text: 'Second ', i: true }, { text: 'point', u: true, color: '#c8102e' }] }] }),
    { id: newId(), type: 'image', src: 'media/red.png', x: 820, y: 200, w: 300, h: 200 },
    { id: newId(), type: 'shape', shape: 'ellipse', x: 900, y: 450, w: 120, h: 120, fill: '#cdac6a', stroke: null, radius: 0 },
    { id: newId(), type: 'shape', shape: 'rect', x: 820, y: 600, w: 200, h: 60, fill: null, stroke: '#000000', radius: 16 },
    { id: newId(), type: 'shape', shape: 'line', x: 80, y: 660, w: 600, h: 4, fill: null, stroke: null, radius: 0 },
  ] };
  deck.slides.push(second);
  await fsp.writeFile(path.join(vault, 'Deck.slides'), serialize(deck));

  const profile = path.join(scratch, 'profile');
  await fsp.mkdir(profile);
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: {} }));
  const keychain = path.join(scratch, 'export.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'export', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'export', keychain]);
  const [port, inspect] = [await freePort(), await freePort()];
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'),
    ['.', '--vault', vault, '--open', 'Welcome.md', '--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--inspect=' + inspect],
    { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, INTEGRA_KEYCHAIN: keychain } });
  let output = ''; child.stdout.on('data', (d) => { output += d; }); child.stderr.on('data', (d) => { output += d; });
  const results = [];
  const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${String(detail).slice(0, 300)}` : ''}`); };
  try {
    let page, main;
    for (let n = 0; n < 150 && !(page && main); n++) {
      await delay(100);
      try { page = page || (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.includes('index.html')); } catch { /* launching */ }
      try { main = main || (await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0]; } catch { /* launching */ }
    }
    if (!page || !main) throw new Error('the app never appeared');
    const mainJs = (await session(main.webSocketDebuggerUrl)).js;
    // The save dialog answers with a file in `saveDir`; printing records that it was asked for.
    await mainJs(`(() => {
      const { dialog, webContents } = process.mainModule.require('electron');
      const path = process.mainModule.require('node:path');
      globalThis.__asked = [];
      dialog.showSaveDialog = async (_w, o) => { __asked.push({ kind: 'save', title: o.title, name: path.basename(o.defaultPath) }); return { canceled: false, filePath: path.join(${JSON.stringify(saveDir)}, path.basename(o.defaultPath)) }; };
      const proto = Object.getPrototypeOf(webContents.getAllWebContents()[0]);
      proto.print = function (options, done) { __asked.push({ kind: 'print', url: this.getURL() }); done(true, ''); };
      return true;
    })()`);
    const { js, send } = await session(page.webSocketDebuggerUrl);
    const until = async (e, ms = 15000) => { for (let t = 0; t < ms; t += 100) { if (await js(e).catch(() => false)) return true; await delay(100); } return false; };
    const shot = async (name) => { await delay(300); const { data } = await send('Page.captureScreenshot', { format: 'png' }); await fsp.writeFile(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64')); };
    const click = async ([x, y]) => {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    };
    const center = (sel) => js(`(() => { const r = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return r && r.width ? [r.left + r.width / 2, r.top + r.height / 2] : null; })()`);
    const menuItems = () => js("[...document.querySelectorAll('.ex-menu .ex-menu-item > span:first-child')].map((s) => s.textContent)");
    const pick = async (label) => {
      await until("document.querySelector('.ex-menu')");
      const at = await js(`(() => { const b = [...document.querySelectorAll('.ex-menu .ex-menu-item')].find((x) => x.querySelector('span').textContent.startsWith(${JSON.stringify(label)})); if (!b) return null; const r = b.getBoundingClientRect(); return [r.left + 20, r.top + r.height / 2]; })()`);
      if (!at) return false;
      await click(at);
      return true;
    };
    const status = () => js("document.querySelector('#status, .status, .statusbar-message')?.textContent || ''");
    const file = (name) => path.join(saveDir, name);
    /** Export `label` from the bar's Export button and wait for `name` to be written. */
    const exportAs = async (scope, label, name) => {
      await fsp.rm(file(name), { force: true });
      await click(await center(`${scope} .office-export`));
      if (!(await pick(label))) return `no "${label}" in ${JSON.stringify(await menuItems())}`;
      for (let t = 0; t < 300 && !fs.existsSync(file(name)); t++) await delay(100);
      await delay(200);
      return fs.existsSync(file(name)) ? fs.readFileSync(file(name)) : `nothing written — status: ${await status()}`;
    };
    const zipOf = (buf) => { try { return unzipSync(new Uint8Array(buf)); } catch { return null; } };
    const open = async (p, ready) => { await js(`document.querySelector('.row[data-path="${p}"]').click()`); return until(ready); };
    await until("document.querySelector('.row[data-path=\"Report.docx\"]')");

    // --- the Word editor ---------------------------------------------------------------------------------
    const DX = '.media-viewer .docx-reader';
    check('a Word document opens with an Export button on its bar', await open('Report.docx', `document.querySelector('${DX}')?.docx?.state && document.querySelector('${DX} .office-export')`));
    await click(await center(`${DX} .office-export`));
    await until("document.querySelector('.ex-menu')");
    const docItems = await menuItems();
    check('the Word export menu: PDF, print, then Word, Word 97–2003, OpenDocument, RTF, web page, Markdown, text',
      ['Export as PDF…', 'Print…', 'Word document (.docx)…', 'Word 97–2003 document (.doc)…', 'OpenDocument text (.odt)…', 'Rich text (.rtf)…', 'Web page (.html)…', 'Markdown (.md)…', 'Plain text (.txt)…'].every((l) => docItems.includes(l)), docItems.join(' | '));
    await shot('01-docx-export-menu');
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    let out = await exportAs(DX, 'Export as PDF', 'Report.pdf');
    check('Export as PDF writes the document as a PDF', Buffer.isBuffer(out) && out.subarray(0, 5).toString() === '%PDF-' && out.length > 3000, Buffer.isBuffer(out) ? out.length : out);
    if (Buffer.isBuffer(out)) {
      const text = (() => { try { return execFileSync('/usr/bin/mdls', ['-name', 'kMDItemNumberOfPages', file('Report.pdf')], { encoding: 'utf8' }); } catch { return ''; } })();
      check('the PDF has pages', /\d/.test(text) || out.toString('latin1').includes('/Type /Page'), text.trim());
    }
    out = await exportAs(DX, 'Word document', 'Report.docx');
    check('Word document (.docx) is the file itself', Buffer.isBuffer(out) && out.equals(fs.readFileSync(path.join(vault, 'Report.docx'))));
    out = await exportAs(DX, 'Word 97–2003', 'Report.doc');
    check('Word 97–2003 (.doc) is a Word binary document', Buffer.isBuffer(out) && out.subarray(0, 4).toString('hex') === 'd0cf11e0', Buffer.isBuffer(out) ? out.subarray(0, 4).toString('hex') : out);
    out = await exportAs(DX, 'OpenDocument text', 'Report.odt');
    const odt = Buffer.isBuffer(out) && zipOf(out);
    check('OpenDocument text (.odt) holds the document\'s words', odt && strFromU8(odt.mimetype || new Uint8Array()) === 'application/vnd.oasis.opendocument.text' && /Harvest Records/.test(strFromU8(odt['content.xml'] || new Uint8Array())));
    out = await exportAs(DX, 'Rich text', 'Report.rtf');
    check('Rich text (.rtf) holds the document\'s words', Buffer.isBuffer(out) && out.toString('latin1').startsWith('{\\rtf') && /Harvest Records/.test(out.toString('latin1')));
    out = await exportAs(DX, 'Web page', 'Report.html');
    check('Web page (.html) is the pages, picture inlined', Buffer.isBuffer(out) && /Harvest Records/.test(out.toString()) && /src="data:image\/png;base64,/.test(out.toString()) && !/blob:/.test(out.toString()));
    out = await exportAs(DX, 'Markdown', 'Report.md');
    check('Markdown (.md) has the title, bold and the list', Buffer.isBuffer(out) && /^# Harvest Records/m.test(out.toString()) && /\*\*bold\*\*/.test(out.toString()) && /^- First item in a list/m.test(out.toString()), Buffer.isBuffer(out) ? out.toString().slice(0, 300) : out);
    out = await exportAs(DX, 'Plain text', 'Report.txt');
    check('Plain text (.txt) has every paragraph', Buffer.isBuffer(out) && /Harvest Records\nIntroduction\n/.test(out.toString()), Buffer.isBuffer(out) ? out.toString().slice(0, 120) : out);
    await mainJs('globalThis.__asked.length = 0, true');
    await click(await center(`${DX} .office-export`));
    await pick('Print…');
    check('Print… lays the document out and opens the print dialog', await until('true', 100) && await (async () => { for (let t = 0; t < 100; t++) { if ((await mainJs('globalThis.__asked.some((a) => a.kind === "print")'))) return true; await delay(100); } return false; })());
    await click(await center(`${DX} .pdf-bar-right button[aria-label="More"]`));
    await until("document.querySelector('.ex-menu')");
    const docMore = await menuItems();
    check('the ⋯ menu also holds Export as PDF, Export as… and Print (as Obsidian\'s More options)', ['Export as PDF…', 'Export as…', 'Print…'].every((l) => docMore.includes(l)), docMore.join(' | '));
    await pick('Export as…');
    check('⋯ Export as… opens the export choices', await until("[...document.querySelectorAll('.ex-menu .ex-menu-item')].some((b) => b.textContent.includes('OpenDocument text'))"));
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });

    // --- the spreadsheet -----------------------------------------------------------------------------------
    const SX = '.media-viewer .sheet-reader';
    check('a workbook opens with an Export button', await open('Budget.xlsx', `document.querySelector('${SX}')?.sheet?.book && document.querySelector('${SX} .office-export')`));
    await click(await center(`${SX} .office-export`));
    await until("document.querySelector('.ex-menu')");
    const sheetItems = await menuItems();
    check('the spreadsheet export menu: PDF, print, Excel, OpenDocument, CSV, TSV, web page',
      ['Export as PDF…', 'Print…', 'Excel workbook (.xlsx)…', 'OpenDocument spreadsheet (.ods)…', 'CSV, this sheet (.csv)…', 'Tab-separated values, this sheet (.tsv)…', 'Web page, this sheet (.html)…'].every((l) => sheetItems.includes(l)), sheetItems.join(' | '));
    await shot('02-sheet-export-menu');
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    out = await exportAs(SX, 'Export as PDF', 'Budget.pdf');
    check('the sheet as a PDF', Buffer.isBuffer(out) && out.subarray(0, 5).toString() === '%PDF-');
    out = await exportAs(SX, 'Excel workbook', 'Budget.xlsx');
    check('Excel workbook (.xlsx) is the file itself', Buffer.isBuffer(out) && out.equals(fs.readFileSync(path.join(vault, 'Budget.xlsx'))));
    out = await exportAs(SX, 'OpenDocument spreadsheet', 'Budget.ods');
    const ods = Buffer.isBuffer(out) && zipOf(out);
    const content = ods ? strFromU8(ods['content.xml'] || new Uint8Array()) : '';
    check('OpenDocument (.ods): every sheet, values, a formula in OpenFormula', ods && strFromU8(ods.mimetype) === 'application/vnd.oasis.opendocument.spreadsheet' && /table:name="Budget"/.test(content) && /table:name="Rates"/.test(content) && /table:formula="of:=SUM\(\[\.B3:\.B5\]\)"/.test(content) && /office:value="1200"/.test(content), content.slice(0, 300));
    out = await exportAs(SX, 'CSV', 'Budget.csv');
    check('CSV (.csv) is the sheet as shown', Buffer.isBuffer(out) && /^Household budget/.test(out.toString()) && /Rent,"\$1,200\.00"/.test(out.toString()), Buffer.isBuffer(out) ? out.toString().slice(0, 200) : out);
    out = await exportAs(SX, 'Tab-separated', 'Budget.tsv');
    check('TSV (.tsv) is tab-separated', Buffer.isBuffer(out) && /Rent\t\$1,200\.00/.test(out.toString()));
    out = await exportAs(SX, 'Web page', 'Budget.html');
    check('Web page (.html) is the sheet as a table', Buffer.isBuffer(out) && /<table>/.test(out.toString()) && /\$1,200\.00/.test(out.toString()));
    // --- the spreadsheet's new tools: fill, merge, AutoSum, from the bar ----------------------------------
    const SS = `document.querySelector('${SX}').sheet`;
    await js(`${SS}.editing.select(2, 1); ${SS}.editing.select(4, 1, true); true`);
    await click(await center(`${SX} .docx-color`));
    await until("document.querySelector('.office-swatch')");
    await click(await center('.office-swatch[title="#fff2cc"]'));
    check('Fill colours the selected cells', await until(`${SS}.book.styles.xf(${SS}.sheet().cells.get(2 * 16384 + 1).s).fill === '#fff2cc'`));
    await js(`${SS}.editing.select(10, 0); ${SS}.editing.select(10, 2, true); true`);
    await click(await center(`${SX} .sheet-merge`));
    check('Merge joins the selection', await until(`${SS}.sheet().merges.some((m) => m.r1 === 10 && m.c1 === 0 && m.c2 === 2)`));
    await js(`${SS}.editing.select(2, 2); ${SS}.editing.select(4, 2, true); true`);
    await click(await center(`${SX} .sheet-insert`));
    await pick('Average');
    check('Insert ▸ Average puts AutoSum under the column', await until(`${SS}.sheet().cells.get(5 * 16384 + 2)?.f === 'AVERAGE(C3:C5)'`), await js(`${SS}.sheet().cells.get(5 * 16384 + 2)?.f`));
    await shot('04-sheet-tools');

    check('a CSV file opens', await open('Scores.csv', `document.querySelector('${SX}')?.sheet?.path === 'Scores.csv'`));
    out = await exportAs(SX, 'Excel workbook', 'Scores.xlsx');
    const made = Buffer.isBuffer(out) && zipOf(out);
    const sheetXml = made ? strFromU8(made['xl/worksheets/sheet1.xml'] || new Uint8Array()) : '';
    check('a CSV exported as Excel becomes a real workbook, its formula kept', made && /Ada/.test(sheetXml + strFromU8(made['xl/sharedStrings.xml'] || new Uint8Array())) && /<f>AVERAGE\(B2:B3\)<\/f>/.test(sheetXml), sheetXml.slice(0, 300));
    const ql = (f) => { const dir = fs.mkdtempSync(path.join(scratch, 'ql-')); try { execFileSync('/usr/bin/qlmanage', ['-t', '-s', '800', '-o', dir, f], { stdio: 'ignore', timeout: 60000 }); } catch { /* checked below */ } const png = fs.readdirSync(dir).find((n) => n.endsWith('.png')); if (png) fs.copyFileSync(path.join(dir, png), path.join(OUT, `ql-${path.basename(f)}.png`)); return Boolean(png); };
    if (made) check('Quick Look draws the made workbook', ql(file('Scores.xlsx')));

    // --- the slide editor ---------------------------------------------------------------------------------
    const KX = '.media-viewer .deck-reader';
    check('a presentation opens with an Export button', await open('Deck.slides', `document.querySelector('${KX}')?.deck?.deck && document.querySelector('${KX} .office-export')`));
    await click(await center(`${KX} .office-export`));
    await until("document.querySelector('.ex-menu')");
    const deckItems = await menuItems();
    check('the presentation export menu: PDF, print, PowerPoint, OpenDocument, PNG, JPEG, text',
      ['Export as PDF…', 'Print…', 'PowerPoint presentation (.pptx)…', 'OpenDocument presentation (.odp)…', 'PNG image, this slide (.png)…', 'JPEG image, this slide (.jpg)…', 'Plain text (.txt)…'].every((l) => deckItems.includes(l)), deckItems.join(' | '));
    await shot('03-deck-export-menu');
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    out = await exportAs(KX, 'Export as PDF', 'Deck.pdf');
    check('the slides as a PDF', Buffer.isBuffer(out) && out.subarray(0, 5).toString() === '%PDF-');
    out = await exportAs(KX, 'PowerPoint', 'Deck.pptx');
    const pptx = Buffer.isBuffer(out) && zipOf(out);
    const slide2 = pptx ? strFromU8(pptx['ppt/slides/slide2.xml'] || new Uint8Array()) : '';
    check('PowerPoint (.pptx): two slides, the text, the picture, the shapes, the notes', pptx && pptx['ppt/slides/slide1.xml'] && /Findings/.test(slide2) && /r:embed="rId2"/.test(slide2) && /prst="ellipse"/.test(slide2) && /prst="roundRect"/.test(slide2) && /prst="line"/.test(slide2) && pptx['ppt/media/image1.png'] && /Say hello/.test(strFromU8(pptx['ppt/notesSlides/notesSlide1.xml'] || new Uint8Array())));
    if (pptx) check('Quick Look draws the PowerPoint file', ql(file('Deck.pptx')));
    out = await exportAs(KX, 'OpenDocument presentation', 'Deck.odp');
    const odp = Buffer.isBuffer(out) && zipOf(out);
    const odpXml = odp ? strFromU8(odp['content.xml'] || new Uint8Array()) : '';
    check('OpenDocument (.odp): pages, text, picture, shapes', odp && strFromU8(odp.mimetype) === 'application/vnd.oasis.opendocument.presentation' && (odpXml.match(/<draw:page /g) || []).length === 2 && /Findings/.test(odpXml) && /Pictures\/image1\.png/.test(odpXml) && /<draw:ellipse/.test(odpXml) && odp['Pictures/image1.png']);
    for (const ext of ['png', 'jpg']) {
      out = await exportAs(KX, ext === 'png' ? 'PNG image' : 'JPEG image', `Deck.${ext}`);
      const sig = Buffer.isBuffer(out) ? out.subarray(0, 3).toString('hex') : '';
      const dims = Buffer.isBuffer(out) ? execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file(`Deck.${ext}`)], { encoding: 'utf8' }) : '';
      const [w, h] = [Number(/pixelWidth: (\d+)/.exec(dims)?.[1]), Number(/pixelHeight: (\d+)/.exec(dims)?.[1])];
      check(`the slide as ${ext.toUpperCase()}, 16:9`, (ext === 'png' ? sig === '89504e' : sig === 'ffd8ff') && w >= 1280 && Math.abs(w / h - 16 / 9) < 0.01, `${w}×${h}`);
      if (Buffer.isBuffer(out)) fs.copyFileSync(file(`Deck.${ext}`), path.join(OUT, `slide.${ext}`));
    }
    out = await exportAs(KX, 'Plain text', 'Deck.txt');
    check('Plain text (.txt): each slide\'s words and notes', Buffer.isBuffer(out) && /Slide 1\nField notes/.test(out.toString()) && /Notes: Say hello/.test(out.toString()));
    await click(await center(`${KX} .pdf-bar-right button[aria-label="More"]`));
    await until("document.querySelector('.ex-menu')");
    const deckMore = await menuItems();
    check('the deck\'s ⋯ menu holds the exports too', ['Export as PDF…', 'Export as…', 'Print…'].every((l) => deckMore.includes(l)), deckMore.join(' | '));
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    const errors = output.split('\n').filter((l) => /\[renderer:error\]|Uncaught/.test(l));
    check('no renderer errors', !errors.length, errors.slice(0, 3).join(' / '));
  } catch (error) {
    check('the bench ran to the end', false, `${error.stack || error}`);
    console.log(output.slice(-2000));
  } finally {
    try { process.kill(-child.pid); } catch { /* gone */ }
    await delay(500);
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    await fsp.writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
    // The exported files, kept for looking at.
    await fsp.cp(saveDir, path.join(OUT, 'files'), { recursive: true }).catch(() => {});
    await fsp.rm(scratch, { recursive: true, force: true });
    const passed = results.filter((r) => r.ok).length;
    console.log(`\n${passed}/${results.length} checks passed — ${OUT}`);
    process.exit(passed === results.length ? 0 : 1);
  }
})();
