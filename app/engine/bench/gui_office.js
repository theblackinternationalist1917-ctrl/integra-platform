#!/usr/bin/env node
'use strict';
/*
 * Integra GUI's new note types, end to end, in the real app over CDP: the New menu and its keys,
 * the spreadsheet (typing, formulas, pointing, undo, bold, rows, saving an Excel-made workbook with
 * only what changed rewritten, CSV, the assistant reading it), a new Word document, and a
 * presentation played as slides.
 *
 * Every check drives real input events and reads what reached the screen or the disk.
 *
 *   node bench/gui_office.js [--label name]
 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { session, freePort, delay, GUI } = require('./gui_cdp');
const { unzipSync, strFromU8 } = require(path.join(GUI, 'node_modules/fflate'));

const HARNESS = path.resolve(__dirname, '..');
const LABEL = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? process.argv[i + 1] : 'demo'; })();
const OUT = path.join(HARNESS, 'bench', 'results', `gui-office-${LABEL}`);
const partsOf = (file) => unzipSync(new Uint8Array(fs.readFileSync(file)));
const today = new Date().toISOString().slice(0, 10);

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const { excelLikeWorkbook } = await import(path.join(GUI, 'test/xlsxFixture.mjs'));
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-gui-office-'));
  const vault = path.join(scratch, 'vault');
  await fsp.mkdir(vault, { recursive: true });
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n\nA scratch vault.\n');
  const budget = path.join(vault, 'Budget.xlsx');
  await fsp.writeFile(budget, excelLikeWorkbook());
  const original = partsOf(budget);
  await fsp.writeFile(path.join(vault, 'Scores.csv'), 'Name,Score\nAda,90\nBo,85\nCy,72\nAverage,=AVERAGE(B2:B4)\n');

  const profile = path.join(scratch, 'profile');
  await fsp.mkdir(profile);
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: {} }));
  const keychain = path.join(scratch, 'office.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'office', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'office', keychain]);

  const port = await freePort();
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'),
    ['.', '--vault', vault, '--open', 'Welcome.md', '--user-data-dir=' + profile, '--remote-debugging-port=' + port],
    { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, INTEGRA_KEYCHAIN: keychain } });
  let output = ''; child.stdout.on('data', (d) => { output += d; }); child.stderr.on('data', (d) => { output += d; });
  const results = [];
  const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${String(detail).slice(0, 300)}` : ''}`); };
  try {
    let target;
    for (let n = 0; n < 150 && !target; n++) {
      await delay(100);
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.includes('index.html')); } catch { /* launching */ }
    }
    if (!target) throw new Error('renderer never appeared');
    const { js, send } = await session(target.webSocketDebuggerUrl);
    const until = async (expression, ms = 10000) => { for (let t = 0; t < ms; t += 100) { if (await js(expression).catch(() => false)) return true; await delay(100); } return false; };
    const shot = async (name) => { await delay(400); const { data } = await send('Page.captureScreenshot', { format: 'png' }); await fsp.writeFile(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64')); };
    const MODS = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
    const key = async (keyName, { text, mods = [], code, keyCode } = {}) => {
      const modifiers = mods.reduce((m, x) => m | MODS[x], 0);
      await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: keyName, code: code || keyName, text, modifiers, windowsVirtualKeyCode: keyCode, commands: [] });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code: code || keyName, modifiers, windowsVirtualKeyCode: keyCode });
    };
    const typeKeys = async (text) => { for (const ch of text) await key(ch, { text: ch, code: /[a-z]/i.test(ch) ? `Key${ch.toUpperCase()}` : undefined }); };
    const enter = () => key('Enter', { text: '\r', keyCode: 13 });
    const click = async (x, y, { button = 'left', clickCount = 1, mods = [] } = {}) => {
      const modifiers = mods.reduce((m, k) => m | MODS[k], 0);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount, modifiers });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount, modifiers });
    };
    const center = (selector) => js(`(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r ? [r.left + r.width / 2, r.top + r.height / 2] : null; })()`);
    const press = async (selector) => click(...(await center(selector)));
    /**
     * Press a tool wherever the bar keeps it: on the line, or — when the window is narrow enough that
     * `fitLine` has folded its group into the » menu (`is-overflowed`, officeBar.js) — by opening »
     * and choosing it there. The » menu names every folded tool by its own label.
     */
    const pressTool = async (selector) => {
      const folded = await js(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); return !b || Boolean(b.closest('.is-overflowed')); })()`);
      if (!folded) { await press(selector); return; }
      const label = await js(`document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-label')`);
      await press('.office-overflow');
      await until("document.querySelector('.ex-menu')");
      await menuPick(label);
    };
    const S = "document.querySelector('.media-viewer .sheet-reader')?.sheet";
    /** The point on screen of a cell's centre. */
    const cellAt = (r, c) => js(`(() => { const g = ${S}.grid; const box = g.scroller.getBoundingClientRect(); const x = g.rect(${r}, ${c}); return [box.left + x.left + x.width / 2, box.top + x.top + x.height / 2]; })()`);
    const shown = (a) => js(`(() => { const s = ${S}; return s.shownText(${`(() => { const m = /^([A-Z]+)(\\d+)$/.exec('${a}'); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return (Number(m[2]) - 1) * 16384 + c - 1; })()`}); })()`);
    await until("document.querySelector('.cm-editor')");

    // --- the New menu ---------------------------------------------------------------------------------
    const plus = await center('#new-note');
    await click(...plus);
    await until("document.querySelector('.ex-menu')");
    const items = await js("[...document.querySelectorAll('.ex-menu .ex-menu-item')].map((b) => b.textContent)");
    check('the New button lists the four kinds with their keys', items.join('|') === 'New note⇧N|New document⇧D|New spreadsheet⇧S|New presentation⇧P', items.join(' | '));
    await shot('01-new-menu');
    const sheetItem = await js("(() => { const r = [...document.querySelectorAll('.ex-menu .ex-menu-item')][2].getBoundingClientRect(); return [r.left + 20, r.top + r.height / 2]; })()");
    await click(...sheetItem);
    const made = `Untitled ${today}.xlsx`;
    check('New spreadsheet makes a workbook and opens it in the grid', await until(`${S}?.book && ${S}.path === ${JSON.stringify(made)}`), made);
    check('the workbook is on disk', fs.existsSync(path.join(vault, made)));

    // --- typing, formulas, pointing, undo ---------------------------------------------------------------
    await click(...(await cellAt(0, 0)));
    await typeKeys('10'); await enter();
    await typeKeys('20'); await enter();
    await typeKeys('=SUM(A1:A2)'); await enter();
    check('typed numbers and a formula work out', (await shown('A3')) === '30', await shown('A3'));
    await click(...(await cellAt(0, 2)));
    await key('Tab', { mods: ['shift'], keyCode: 9, code: 'Tab' });
    check('Shift-Tab in a sheet moves back a cell', (await js(`${S}.grid.sel.c`)) === 1 && (await js("document.querySelector('#panel-left').dataset.open")) !== 'false');
    await click(...(await cellAt(0, 1)));
    await typeKeys('=');
    await click(...(await cellAt(1, 0)));
    await typeKeys('*2'); await enter();
    check('clicking a cell while writing a formula points it in', (await js(`${S}.book.sheets[0].cells.get(1)?.f`)) === 'A2*2' && (await shown('B1')) === '40', await js(`${S}.book.sheets[0].cells.get(1)?.f`));
    await key('z', { mods: ['meta'], code: 'KeyZ' });
    check('⌘Z undoes it', (await shown('B1')) === undefined || (await shown('B1')) === '', await shown('B1'));
    await key('z', { mods: ['meta', 'shift'], code: 'KeyZ' });
    check('⌘⇧Z does it again', (await shown('B1')) === '40');
    await click(...(await cellAt(0, 0)));
    await key('b', { mods: ['meta'], code: 'KeyB' });
    check('⌘B bolds the cell', await js(`${S}.book.styles.xf(${S}.book.sheets[0].cells.get(0).s).bold`));
    await click(...(await cellAt(1, 0)), { button: 'right' });
    await until("document.querySelector('.ex-menu')");
    const insert = await js("(() => { const b = [...document.querySelectorAll('.ex-menu .ex-menu-item')].find((x) => x.textContent.startsWith('Insert row above')); const r = b.getBoundingClientRect(); return [r.left + 20, r.top + r.height / 2]; })()");
    await click(...insert);
    check('Insert row above moves the cells and the formula follows', (await js(`${S}.book.sheets[0].cells.get(3 * 16384)?.f`)) === 'SUM(A1:A3)' && (await shown('A4')) === '30');
    await shot('02-new-sheet');
    await key('s', { mods: ['meta'], code: 'KeyS' });
    await until(`(${S}) && document.querySelector('#save-state')?.textContent === 'Saved'`, 5000);
    await delay(600);
    const sheet1 = strFromU8(partsOf(path.join(vault, made))['xl/worksheets/sheet1.xml']);
    check('saved: the formula with its value, the inserted row', /<c r="A4"><f>SUM\(A1:A3\)<\/f><v>30<\/v><\/c>/.test(sheet1) && /<c r="B1"><f>A3\*2<\/f><v>40<\/v><\/c>/.test(sheet1), sheet1.slice(sheet1.indexOf('<sheetData'), sheet1.indexOf('<sheetData') + 400));

    // --- an Excel-made workbook ------------------------------------------------------------------------
    await js("document.querySelector('.row[data-path=\"Budget.xlsx\"]').click()");
    check('an Excel workbook opens as Excel shows it', await until(`${S}?.path === 'Budget.xlsx' && ${S}.shownText(2 * 16384 + 1) === '$1,200.00'`));
    await click(...(await cellAt(2, 1)));
    await typeKeys('1300'); await enter();
    check('its total follows the edit', (await shown('B6')) === '$1,850.00', await shown('B6'));
    await shot('03-budget');
    await key('s', { mods: ['meta'], code: 'KeyS' });
    await delay(1500);
    const saved = partsOf(budget);
    const same = ['xl/worksheets/sheet2.xml', 'xl/sharedStrings.xml', 'xl/styles.xml', '[Content_Types].xml', 'docProps/app.xml']
      .filter((n) => Buffer.compare(Buffer.from(saved[n]), Buffer.from(original[n])) !== 0);
    check('saving left every other part byte for byte', !same.length, same.join(', ') || 'all identical');
    check('and wrote the new value and total', /<c r="B6" s="2"><f>SUM\(B3:B5\)<\/f><v>1850<\/v><\/c>/.test(strFromU8(saved['xl/worksheets/sheet1.xml'])));
    await click(...(await center('.sheet-tab:nth-child(2)')));
    check('the second sheet tab shows Rates', await until(`${S}.si === 1 && ${S}.shownText(1 * 16384 + 1) === '5%'`));

    // --- CSV -----------------------------------------------------------------------------------------------
    await js("document.querySelector('.row[data-path=\"Scores.csv\"]').click()");
    check('a CSV opens with its formula worked out', await until(`${S}?.path === 'Scores.csv' && ${S}.shownText(4 * 16384 + 1) === '82.33333333'`), await shown('B5'));
    await click(...(await cellAt(3, 1)));
    await typeKeys('75'); await enter();
    await key('s', { mods: ['meta'], code: 'KeyS' });
    await delay(1500);
    const csv = fs.readFileSync(path.join(vault, 'Scores.csv'), 'utf8');
    check('the CSV is written back as text, formula kept', csv === 'Name,Score\nAda,90\nBo,85\nCy,75\nAverage,=AVERAGE(B2:B4)\n', JSON.stringify(csv));
    check('no sheet tabs for a CSV', await js("document.querySelector('.sheet-tabs').hidden"));
    await click(...(await center('#crumb')));
    await until("document.querySelector('#crumb input')");
    check('clicking the name in the bar edits it, without its extension', (await js("document.querySelector('#crumb input').value")) === 'Scores');
    await key('a', { mods: ['meta'], code: 'KeyA' });
    await typeKeys('Grades');
    await enter();
    check('Enter renames the file on disk and the open sheet follows', await until(`${S}?.path === 'Grades.csv' && document.querySelector('#crumb').textContent === 'Grades.csv'`) && fs.existsSync(path.join(vault, 'Grades.csv')) && !fs.existsSync(path.join(vault, 'Scores.csv')));
    await click(...(await cellAt(1, 1)));
    await typeKeys('91'); await enter();
    await key('s', { mods: ['meta'], code: 'KeyS' });
    await delay(1500);
    check('and edits save to the new name', fs.readFileSync(path.join(vault, 'Grades.csv'), 'utf8').includes('Ada,91') && !fs.existsSync(path.join(vault, 'Scores.csv')));

    // --- the assistant reads spreadsheets ----------------------------------------------------------------
    const page = await js("window.integra.assistant.pdfPage('Budget.xlsx', 12)");
    check('the assistant reads a workbook as one page per sheet, and cites the second sheet', page === 2, String(page));

    // --- a document --------------------------------------------------------------------------------------
    await js("document.querySelector('.row[data-path=\"Welcome.md\"]').click()");
    await until("document.querySelector('.cm-editor') && !document.querySelector('.media-viewer:not([hidden])')");
    await js("document.querySelector('.tree')?.focus?.(); document.activeElement?.blur()");
    await key('D', { text: 'D', mods: ['shift'], code: 'KeyD' });
    check('⇧D makes a Word document and opens it in the Word editor', await until(`document.querySelector('.media-viewer .docx-reader')?.docx?.path === 'Untitled ${today}.docx' && document.querySelector('.docx-style')`));
    await until("document.querySelector('.docx-style .office-drop-text')?.textContent");
    await press('.docx-style');
    await until("document.querySelector('.ex-menu')");
    const styles = await js("[...document.querySelectorAll('.ex-menu .ex-menu-item > span:first-child')].map((o) => o.textContent)");
    await key('Escape', { keyCode: 27 });
    await until("!document.querySelector('.ex-menu')");
    check('its style menu offers headings', styles.includes('Heading 1') && styles.includes('Title'), styles.join(', '));
    await shot('04-document');

    // --- Word's Home tab on it -------------------------------------------------------------------------
    const D = "document.querySelector('.media-viewer .docx-reader').docx";
    const pick = (from, to, ix = 0, ix2 = ix) => js(`${D}.editing.restore({ a: { ix: ${ix}, at: ${from} }, b: { ix: ${ix2}, at: ${to} } })`);
    await js(`${D}.page.focus()`);
    await pick(0, 0);
    await typeKeys('Quarterly report');
    await enter();
    await typeKeys('First point');
    await enter();
    await typeKeys('Second point');
    await delay(400);
    check('typing into the new document', (await js(`${D}.state.xml.length`)) === 3, String(await js(`${D}.state.xml.length`)));
    const drawn = (ix) => js(`(() => { const p = ${D}.state.paras.get(${ix}); const n = p.querySelector('span') || p; const c = getComputedStyle(n); return c.fontSize + ' ' + c.fontFamily.split(',')[0].replace(/"/g, ''); })()`);
    check('typed text is drawn in the document\'s font and size at once', (await drawn(1)) === '16px Calibri', await drawn(1));
    // The bar's dropdowns and menus are Integra's own (officeBar.js): open one, then click the item by its words.
    const menuPick = async (label, exact = true) => {
      await until("document.querySelector('.ex-menu')");
      await click(...(await js(`(() => { const b = [...document.querySelectorAll('.ex-menu .ex-menu-item')].find((x) => { const t = x.querySelector('span').textContent; return ${exact} ? t === ${JSON.stringify(label)} : t.startsWith(${JSON.stringify(label)}); }); const r = b.getBoundingClientRect(); return [r.left + 20, r.top + r.height / 2]; })()`)));
    };
    const choose = async (sel, label) => { await press(sel); await menuPick(label); };
    await pick(3, 3, 2);
    await choose('.docx-size', '20');
    await until(`!${D}.busy`);
    check('a size with only the cursor in a word sizes that word, as in Word', /<w:sz w:val="40"\/><w:szCs w:val="40"\/><\/w:rPr><w:t xml:space="preserve">Second<\/w:t>/.test(await js(`${D}.serialize()`)));
    await js(`${D}.editing.undo()`);
    await until(`!${D}.busy`);
    await pick(0, 0, 0);
    await choose('.docx-style', 'Heading 1');
    await until(`!${D}.busy`);
    check('Heading 1 is drawn as the heading', (await drawn(0)) === '24px Calibri', await drawn(0));
    await js(`${D}.editing.undo()`);
    await until(`!${D}.busy`);
    await pick(0, 16);
    await choose('.docx-font', 'Georgia');
    await until(`!${D}.busy`);
    await pick(0, 16);
    await choose('.docx-size', '24');
    await until(`!${D}.busy`);
    await pick(0, 16);
    await press('.docx-align');
    await menuPick('Centre');
    await until(`!${D}.busy`);
    await pick(0, 12, 1, 2);
    await press('.docx-bullets');
    await until(`!${D}.busy`);
    const xmlP = (ix) => js(`new XMLSerializer().serializeToString(${D}.state.xml[${ix}])`);
    const panels = await js("document.querySelector('#panel-left').dataset.open");
    await pick(0, 0, 1);
    await key('Tab', { keyCode: 9, code: 'Tab' });
    await until(`!${D}.busy`);
    const deeper = /<w:ilvl w:val="1"\/>/.test(await xmlP(1));
    await key('Tab', { mods: ['shift'], keyCode: 9, code: 'Tab' });
    await until(`!${D}.busy`);
    check('Tab and Shift-Tab change a list item\'s level, and Shift-Tab no longer hides the panels', deeper && /<w:ilvl w:val="0"\/>/.test(await xmlP(1)) && (await js("document.querySelector('#panel-left').dataset.open")) === panels);
    await pick(12, 12, 2);
    await enter();
    await until(`!${D}.busy`);
    const newItem = /numPr/.test(await xmlP(3));
    await enter();
    await until(`!${D}.busy`);
    check('Enter continues a list, and Enter on the empty item ends it', newItem && !/numPr/.test(await xmlP(3)) && (await js(`${D}.state.xml.length`)) === 4);
    await key('Backspace', { keyCode: 8 });
    await until(`!${D}.busy`);
    await pick(0, 0, 2);
    await key('Backspace', { keyCode: 8 });
    await until(`!${D}.busy`);
    check('Backspace at a list item\'s start takes off its bullet first', !/numPr/.test(await xmlP(2)) && (await js(`${D}.state.xml[2].textContent`)) === 'Second point');
    await js(`${D}.editing.undo()`);
    await until(`!${D}.busy`);
    await pick(0, 5, 1);
    await press('.docx-color');
    await until("document.querySelector('.office-swatch')");
    await press('.office-swatch[title="#C00000"]');
    await until(`!${D}.busy`);
    await pick(12, 12, 2);
    await pressTool('.office-tools .docx-insert');
    await menuPick('Table…');
    await until("document.querySelector('.docx-grid-cell')");
    await click(...(await js("(() => { const r = document.querySelectorAll('.docx-grid-cell')[12].getBoundingClientRect(); return [r.left + 8, r.top + 8]; })()")));
    await until(`!${D}.busy`);
    await press('.docx-reader .pdf-bar-right button[aria-label="More"]');
    await menuPick('Landscape');
    await until(`!${D}.busy`);
    await shot('04b-document-ribbon');
    await js('window.__notReloaded = true');
    await pick(0, 5, 2);
    await key('r', { mods: ['meta'], code: 'KeyR' });
    await until(`!${D}.busy`);
    await delay(300);
    check('⌘R right-aligns the paragraph and does not reload the window', (await js('window.__notReloaded === true')) && /<w:jc w:val="right"\/>/.test(await js(`${D}.serialize()`)));
    await key('s', { mods: ['meta'], code: 'KeyS' });
    await delay(1500);
    const docParts = partsOf(path.join(vault, `Untitled ${today}.docx`));
    const body = strFromU8(docParts['word/document.xml']);
    check('the title is Georgia 24 pt, centred', /<w:jc w:val="center"\/>/.test(body) && /w:ascii="Georgia"/.test(body) && /<w:sz w:val="48"\/>/.test(body), body.slice(body.indexOf('<w:body>'), body.indexOf('<w:body>') + 500));
    check('the two points are a bulleted list, with numbering.xml added', /<w:numPr><w:ilvl w:val="0"\/><w:numId w:val="1"\/><\/w:numPr>/.test(body) && Boolean(docParts['word/numbering.xml']) && /numbering.xml/.test(strFromU8(docParts['word/_rels/document.xml.rels'])));
    check('a colour on "First"', /<w:color w:val="[0-9A-F]{6}"\/>/.test(body));
    check('a 3 × 2 table follows the list', (body.match(/<w:tc>/g) || []).length === 6);
    check('the page is landscape', /w:orient="landscape"/.test(body));
    check('Word would open it: the XML parses', (() => { try { new (require(path.join(GUI, 'node_modules/@xmldom/xmldom')).DOMParser)({ onError: (l) => { if (l !== 'warning') throw new Error(l); } }).parseFromString(body, 'text/xml'); return true; } catch { return false; } })());
    const textutil = (() => { try { return execFileSync('/usr/bin/textutil', ['-convert', 'txt', '-stdout', path.join(vault, `Untitled ${today}.docx`)], { encoding: 'utf8' }); } catch (e) { return `error: ${e.message}`; } })();
    check('macOS\'s own reader opens the saved document', /Quarterly report/.test(textutil) && /Second point/.test(textutil), textutil.slice(0, 120));

    // --- a presentation, made like Google Slides / Canva ----------------------------------------------------
    await js('document.activeElement?.blur()');
    await key('P', { text: 'P', mods: ['shift'], code: 'KeyP' });
    const DK = "document.querySelector('.media-viewer .deck-reader')?.deck";
    const deckFile = path.join(vault, `Untitled ${today}.slides`);
    check('⇧P makes a .slides deck and opens it in the slide editor', await until(`${DK}?.deck && ${DK}.path === 'Untitled ${today}.slides'`) && fs.existsSync(deckFile));
    /** The screen point of a slide position (slide pixels). */
    const onSlide = (x, y) => js(`(() => { const r = document.querySelector('.deck-frame').getBoundingClientRect(); const s = ${DK}.scale; return [r.left + ${x} * s, r.top + ${y} * s]; })()`);
    const elems = () => js(`${DK}.slide().elements.map((e) => ({ type: e.type, x: e.x, y: e.y, w: e.w, h: e.h, text: (e.paras || []).map((p) => p.runs.map((r) => r.text).join('')).join('\\n') }))`);
    // Double-click the title placeholder and write in it.
    await click(...(await onSlide(640, 300)), { clickCount: 1 });
    await click(...(await onSlide(640, 300)), { clickCount: 2 });
    await until("document.querySelector('.deck-text.is-writing')");
    await typeKeys('Field notes');
    await key('Escape', { keyCode: 27 });
    check('double-click a placeholder and type into it', (await elems())[0].text === 'Field notes', JSON.stringify((await elems())[0]));
    // A text box from the bar, then dragged: it snaps to the slide's centre.
    await press('.deck-tools button[aria-label="Text box"]');
    await until("document.querySelector('.deck-text.is-writing')");
    await typeKeys('A note');
    await key('Escape', { keyCode: 27 });
    const box = (await elems()).at(-1);
    const from = await onSlide(box.x + 20, box.y + 20);
    const dest = await onSlide(box.x + 20 + 3, box.y + 20 + 150);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from[0], y: from[1] });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from[0], y: from[1], button: 'left', clickCount: 1 });
    for (let i = 1; i <= 8; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from[0] + (dest[0] - from[0]) * i / 8, y: from[1] + (dest[1] - from[1]) * i / 8, button: 'left' });
    const guide = await js("!!document.querySelector('.deck-guide')");
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dest[0], y: dest[1], button: 'left', clickCount: 1 });
    const moved = (await elems()).at(-1);
    check('dragging a box shows a guide and snaps it to the slide\'s centre', guide && moved.x + moved.w / 2 === 640 && moved.y > box.y + 100, JSON.stringify(moved));
    // A resize from the right handle.
    const handle = await js("(() => { const r = document.querySelector('.deck-handle.is-e').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()");
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: handle[0], y: handle[1], button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handle[0] + 60, y: handle[1], button: 'left' });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handle[0] + 60, y: handle[1], button: 'left', clickCount: 1 });
    check('a handle resizes it', (await elems()).at(-1).w > moved.w + 40);
    check('the formatting row shows the text tools for a text box', await js("!document.querySelector('.deck-tools .deck-role').closest('.docx-group').hidden"));
    await press('.deck-tools button[aria-label="Larger text"]');
    check('larger text', (await js(`${DK}.slide().elements.at(-1).size`)) > 26);
    // A shape, the theme, a new slide from a layout.
    // With nothing selected the bar is about the deck again (as in Canva): Esc on the slide clears the selection.
    const deckBare = async () => {
      await js("document.querySelector('.deck-stage').focus()");
      await key('Escape', { keyCode: 27 });
      await until("!document.querySelector('.deck-tools button[aria-label=\"Shape\"]').closest('.docx-group').hidden");
    };
    await deckBare();
    await press('.deck-tools button[aria-label="Shape"]');
    await until("document.querySelector('.ex-menu')");
    await click(...(await js("(() => { const b = [...document.querySelectorAll('.ex-menu .ex-menu-item')].find((x) => x.textContent.startsWith('Circle')); const r = b.getBoundingClientRect(); return [r.left + 20, r.top + r.height / 2]; })()")));
    check('a shape is added', (await elems()).some((e) => e.type === 'shape'));
    await deckBare();
    await press('.deck-tools button[aria-label="Theme"]');
    await until("document.querySelector('.ex-menu')");
    await click(...(await js("(() => { const b = [...document.querySelectorAll('.ex-menu .ex-menu-item')].find((x) => x.textContent.startsWith('Ink')); const r = b.getBoundingClientRect(); return [r.left + 20, r.top + r.height / 2]; })()")));
    check('the theme changes every slide', (await js(`${DK}.deck.theme`)) === 'ink' && /rgb\(11, 11, 12\)/.test(await js("getComputedStyle(document.querySelector('.deck-frame .deck-slide')).backgroundColor")));
    await deckBare();
    await press('.deck-tools button[aria-label="New slide"]');
    await until("document.querySelector('.ex-menu')");
    await click(...(await js("(() => { const b = [...document.querySelectorAll('.ex-menu .ex-menu-item')].find((x) => x.textContent.startsWith('Title and body')); const r = b.getBoundingClientRect(); return [r.left + 20, r.top + r.height / 2]; })()")));
    check('a new slide from a layout, shown in the filmstrip', (await js(`${DK}.deck.slides.length`)) === 2 && (await js(`${DK}.at`)) === 1 && (await js("document.querySelectorAll('.deck-thumb').length")) === 2);
    await click(...(await center('.deck-notes')));
    await typeKeys('Say hello');
    await click(...(await center('.deck-thumb[data-index="0"]')));
    check('a thumbnail takes you to its slide', (await js(`${DK}.at`)) === 0);
    await key('z', { mods: ['meta'], code: 'KeyZ' });
    const notesUndone = (await js(`${DK}.deck.slides[1].notes`)) === '';
    await key('z', { mods: ['meta'], code: 'KeyZ' });
    check('⌘Z on the slide undoes the notes, then the new slide', notesUndone && (await js(`${DK}.deck.slides.length`)) === 1, String(await js(`${DK}.deck.slides.length`)));
    await key('z', { mods: ['meta', 'shift'], code: 'KeyZ' });
    check('⌘⇧Z brings it back', (await js(`${DK}.deck.slides.length`)) === 2);
    await shot('05-deck-editor');
    await key('Enter', { mods: ['meta', 'shift'], keyCode: 13 });
    check('⌘⇧Enter presents the deck', await until("document.querySelectorAll('.deck-show .deck-show-slide').length === 2 && document.querySelector('.deck-show-slide.is-current')"));
    await shot('06-deck-present');
    await key('ArrowRight', { keyCode: 39 });
    check('→ goes to the next slide', await until("document.querySelector('.deck-show-slide.is-current')?.dataset.index === '2'"));
    await key('n', { text: 'n', code: 'KeyN' });
    check('N shows the speaker notes', await until("!document.querySelector('.deck-show .slides-strip').hidden"));
    await key('Escape', { keyCode: 27 });
    check('Esc returns to the editor, on the slide it ended on', await until(`!document.querySelector('.deck-show') && ${DK}.at === 1`));
    await delay(1500);
    const deckSaved = JSON.parse(fs.readFileSync(deckFile, 'utf8'));
    check('the deck is saved as readable JSON', deckSaved.integra === 'slides' && deckSaved.theme === 'ink' && deckSaved.slides.length === 2 && deckSaved.slides[0].elements.some((e) => e.type === 'shape') && deckSaved.slides[0].elements[0].paras[0].runs[0].text === 'Field notes');
    const read = await js(`window.integra.assistant.pdfPage('Untitled ${today}.slides', 6)`);
    check('the assistant reads a deck, a page per slide', read === 2, String(read));

    // --- any note still plays as slides -----------------------------------------------------------------------
    await js("document.querySelector('.row[data-path=\"Welcome.md\"]').click()");
    await until("document.querySelector('.cm-editor') && document.querySelector('.media-viewer').hidden");
    await js("document.querySelector('.cm-content').focus()");
    await key('Enter', { mods: ['meta', 'shift'], keyCode: 13 });
    check('⌘⇧Enter on a note still presents it as slides', await until("document.querySelector('.slides .slide.is-current')"));
    await key('Escape', { keyCode: 27 });
    await until("!document.querySelector('.slides')");

    const errors = output.split('\n').filter((l) => /\[renderer:(error|warning)\]/.test(l));
    check('the renderer logged no errors', !errors.length, errors.slice(0, 3).join(' / '));
  } catch (error) {
    check('the bench ran to the end', false, error.stack || error.message);
  } finally {
    try { process.kill(-child.pid); } catch { /* gone */ }
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    await fsp.writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed — ${OUT}`);
    await fsp.rm(scratch, { recursive: true, force: true });
    process.exit(failed ? 1 : 0);
  }
})();
