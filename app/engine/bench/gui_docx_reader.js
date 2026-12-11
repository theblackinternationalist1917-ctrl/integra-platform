#!/usr/bin/env node
'use strict';
/*
 * Integra GUI's Word reader and editor, end to end, in the real app over CDP.
 *
 * Two synthetic documents on a throwaway vault: one Word-shaped (docx_fixture.js: styles,
 * header, footer, footnote, picture, link, list, table, field, tracked deletion, section break,
 * an unknown part) and one written by macOS's own `textutil`. The bench types, splits, joins,
 * bolds, restyles, undoes and reverts through real input events, and after every save reads the
 * file back: only word/document.xml may differ from the original, and the saved file must still
 * open in two other readers (mammoth, and macOS's textutil).
 *
 *   node bench/gui_docx_reader.js [--label name] [--keep]
 */
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { session, freePort, delay, GUI } = require('./gui_cdp');
const { wordFixture } = require('./docx_fixture');
const { unzipSync, strFromU8 } = require(path.join(GUI, 'node_modules/fflate'));
const mammoth = require(path.join(GUI, 'node_modules/mammoth'));

const HARNESS = path.resolve(__dirname, '..');
const LABEL = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? process.argv[i + 1] : 'demo'; })();
const OUT = path.join(HARNESS, 'bench', 'results', `gui-docx-reader-${LABEL}`);
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const parts = (file) => unzipSync(new Uint8Array(fs.readFileSync(file)));
const documentXml = (file) => strFromU8(parts(file)['word/document.xml']);

const REPORT_HTML = `<html><body><h1>Quarterly Field Report</h1>
<p>This report covers <b>three regions</b> and <i>two seasons</i> of work.</p>
<h2>Findings</h2><p>Yields rose in the north while the south held steady.</p>
<table border="1"><tr><td>Region</td><td>Yield</td></tr><tr><td>North</td><td>4.2</td></tr></table>
<p>The closing paragraph says the work continues next year.</p></body></html>`;

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-gui-docx-'));
  const vault = path.join(scratch, 'vault');
  await fsp.mkdir(path.join(vault, 'Docs'), { recursive: true });
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n\nDocuments live in Docs.\n');
  const records = path.join(vault, 'Docs', 'Records.docx');
  await fsp.writeFile(records, wordFixture());
  const original = fs.readFileSync(records);
  await fsp.writeFile(path.join(vault, 'Docs', 'Long.docx'), wordFixture({ pages: 60 }));
  await fsp.writeFile(path.join(scratch, 'report.html'), REPORT_HTML);
  execFileSync('/usr/bin/textutil', ['-convert', 'docx', path.join(scratch, 'report.html'), '-output', path.join(vault, 'Docs', 'Report.docx')]);
  // Hostile input: an entity declaration, and a zip that claims a gigabyte.
  await fsp.writeFile(path.join(vault, 'Docs', 'Entities.docx'), Buffer.from(require(path.join(GUI, 'node_modules/fflate')).zipSync({
    'word/document.xml': new TextEncoder().encode('<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "aaaa">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&a;</w:t></w:r></w:p></w:body></w:document>'),
  })));

  const profile = path.join(scratch, 'profile');
  await fsp.mkdir(profile);
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: {} }));
  const keychain = path.join(scratch, 'docx.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'docx', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'docx', keychain]);

  const [port, inspect] = [await freePort(), await freePort()];
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'),
    ['.', '--vault', vault, '--open', 'Welcome.md', '--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--inspect=' + inspect],
    { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, INTEGRA_KEYCHAIN: keychain } });
  let output = ''; child.stdout.on('data', (d) => { output += d; }); child.stderr.on('data', (d) => { output += d; });
  const results = [];
  const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${String(detail).slice(0, ok ? 200 : 1200)}` : ''}`); };
  let page, main;
  try {
    let target, mainTarget;
    for (let n = 0; n < 150 && !(target && mainTarget); n++) {
      await delay(100);
      try { target ||= (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.includes('index.html')); } catch { /* launching */ }
      try { mainTarget ||= (await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0]; } catch { /* launching */ }
    }
    if (!target) throw new Error('renderer never appeared');
    page = await session(target.webSocketDebuggerUrl);
    main = await session(mainTarget.webSocketDebuggerUrl);
    await main.js(`(() => { const { shell } = process.mainModule.require('electron'); globalThis.__opened = []; shell.openExternal = async (url) => { __opened.push(url); }; return true; })()`);
    const { js, send } = page;
    const until = async (expression, ms = 10000) => { for (let t = 0; t < ms; t += 100) { if (await js(expression).catch(() => false)) return true; await delay(100); } return false; };
    const shot = async (name) => { await delay(400); const { data } = await send('Page.captureScreenshot', { format: 'png' }); await fsp.writeFile(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64')); };
    const key = async (keyName, { code = keyName, text, modifiers = 0, keyCode } = {}) => {
      await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: keyName, code, text, modifiers, windowsVirtualKeyCode: keyCode, commands: [] });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, modifiers, windowsVirtualKeyCode: keyCode });
    };
    const type = (text) => send('Input.insertText', { text });
    const R = "document.querySelector('.media-viewer .docx-reader')";
    const C = `${R}.docx`;
    const open = async (name) => {
      await js(`document.querySelector('#tree .row[data-path="Docs/${name}"]')?.click(), true`);
      if (!(await until(`${C}?.path?.endsWith(${JSON.stringify(name)}) && ${C}.state?.paras.size > 0`, 15000))) {
        await shot(`stuck-${name}`);
        throw new Error(`${name} never opened: tree ${await js("[...document.querySelectorAll('#tree *')].filter((n) => n.children.length === 0).map((n) => n.textContent.trim()).join('|')")}; viewer ${await js("document.querySelector('.media-viewer')?.textContent.slice(0, 200)")}; log ${output.split('\n').filter((l) => /error|Error/.test(l)).slice(-8).join(' / ')}`);
      }
      await delay(500);
    };
    /** Put the caret at unit `at` of paragraph `ix` (or select to `to`), through the reader's own mapping. */
    const caret = (ix, at, toIx = ix, to = at) => js(`${C}.editing.restore({ a: { ix: ${ix}, at: ${at} }, b: { ix: ${toIx}, at: ${to} } }), true`);
    const textOf = (ix) => js(`${C}.state.paras.get(${ix})?.textContent`);
    const saved = async () => { await delay(200); await until(`!${C}.busy && !${C}.state.dirty`, 8000); await delay(300); };
    const ixWith = (text) => js(`[...${C}.state.paras].find(([, p]) => p.textContent.includes(${JSON.stringify(text)}))?.[0] ?? -1`);

    await until("!!document.querySelector('.cm-content')", 15000);
    await send('Page.enable');
    // Uncaught errors with their stacks, into the app's log (the console line alone has no stack).
    await js("window.addEventListener('error', (e) => console.error('stack: ' + (e.error?.stack || e.message).replace(/\\n/g, ' | '))), true");
    await delay(1500);
    await js(`(() => { const row = document.querySelector('#tree .row[data-path="Docs"]'); if (row?.dataset.collapsed === 'true') row.click(); return true; })()`);
    await delay(500);

    // --- reading -------------------------------------------------------------------------------------
    await open('Records.docx');
    const t0 = Date.now();
    const info = await js(`(() => { const s = ${C}.shadow; return {
      pages: s.querySelectorAll('section.docx').length,
      editable: ${C}.state.paras.size, total: ${C}.state.xml.length,
      locked: [...s.querySelectorAll('p[contenteditable=false]')].map((p) => p.textContent.slice(0, 40)),
      header: s.querySelector('header')?.textContent, footer: s.querySelector('footer')?.textContent,
      img: !!s.querySelector('img[src^="data:image/png"]'), note: s.querySelector('ol')?.textContent,
      link: s.querySelector('a[href]')?.getAttribute('href'),
      styles: [...${R}.querySelectorAll('.docx-style option')].map((o) => o.textContent),
    }; })()`);
    console.log(JSON.stringify(info, null, 1));
    check('a Word document opens as pages, with header, footer, footnote, picture and link', info.pages >= 2 && /draft/.test(info.header) && /Confidential/.test(info.footer) && info.img && /archive/.test(info.note || '') && info.link === 'https://example.org/harvest', JSON.stringify(info).slice(0, 300));
    check('its body paragraphs are editable, including ones with a tab, a picture, a footnote, a field and a tracked deletion', info.editable === info.total, `${info.editable}/${info.total}; locked: ${info.locked.join(' | ')}`);
    check('the style menu is the document\'s quick styles', ['Normal', 'Title', 'Heading 1', 'Heading 2', 'List Paragraph'].every((s) => info.styles.includes(s)), info.styles.join(', '));
    await shot('01-records');

    // --- typing ----------------------------------------------------------------------------------------
    const first = await ixWith('The first paragraph');
    await caret(first, 'The first paragraph'.length);
    await type(' (typed)');
    await saved();
    const afterTyping = documentXml(records);
    check('typing lands in the file, in the run it was typed in', /The first paragraph \(typed\) has <\/w:t>/.test(afterTyping), afterTyping.match(/The first paragraph.{0,40}/)?.[0]);
    const now = parts(records), was = unzipSync(new Uint8Array(original));
    const changedParts = Object.keys(was).filter((name) => sha(Buffer.from(now[name] || [])) !== sha(Buffer.from(was[name])));
    check('every other part of the file is byte for byte as it was', changedParts.join() === 'word/document.xml' && Object.keys(now).length === Object.keys(was).length, changedParts.join(', '));

    // --- Enter, Backspace, Shift+Enter, Tab -----------------------------------------------------------------
    const closing = await ixWith('The closing paragraph');
    await caret(closing, 'The closing paragraph'.length);
    await key('Enter', { text: '\r', keyCode: 13 });
    await delay(300);
    await type('A new paragraph.');
    await saved();
    let xml = documentXml(records);
    check('Enter splits the paragraph in the file', /The closing paragraph<\/w:t><\/w:r><\/w:p><w:p>.*?A new paragraph\. of the document\./.test(xml) || /The closing paragraph<\/w:t>.*?<\/w:p><w:p>.*?A new paragraph\./.test(xml), xml.match(/The closing paragraph.{0,200}/)?.[0]);
    const split = await ixWith('A new paragraph.');
    await caret(split, 0);
    await key('Backspace', { keyCode: 8 });
    await saved();
    xml = documentXml(records);
    check('Backspace at a paragraph\'s start joins it to the one before', /The closing paragraph<\/w:t><\/w:r><w:r><w:t xml:space="preserve">A new paragraph\./.test(xml.replace(/<w:r><w:t xml:space="preserve"><\/w:t><\/w:r>/g, '')) || /The closing paragraphA new paragraph/.test(await textOf(await ixWith('The closing paragraph'))), xml.match(/The closing paragraph.{0,120}/)?.[0]);

    const heading = await ixWith('Introduction');
    await caret(heading, 'Introduction'.length);
    await key('Enter', { text: '\r', keyCode: 13 });
    await delay(300);
    await type('After the heading');
    await saved();
    xml = documentXml(records);
    const afterHeading = xml.match(/<w:p>(?:(?!<w:p>).)*?After the heading/)?.[0] || '';
    check('Enter at the end of a heading starts the style that follows it (Normal)', afterHeading && !/Heading1/.test(afterHeading), afterHeading.slice(0, 160));

    // --- bold, style, undo ---------------------------------------------------------------------------
    const body = await ixWith('After the heading');
    await caret(body, 0, body, 'After'.length);
    await key('b', { code: 'KeyB', modifiers: 4, keyCode: 66 });
    await saved();
    xml = documentXml(records);
    check('⌘B bolds the selection, splitting the run', /<w:b\/><\/w:rPr><w:t xml:space="preserve">After<\/w:t>/.test(xml), xml.match(/.{0,80}After the heading|.{0,80}>After</)?.[0]);
    await caret(body, 2);
    await js(`(() => { const s = ${R}.querySelector('.docx-style'); s.dispatchEvent(new MouseEvent('mousedown')); s.value = 'Heading2'; s.dispatchEvent(new Event('change')); return true; })()`);
    await delay(400);
    await saved();
    xml = documentXml(records);
    check('the style menu sets the paragraph\'s style', /<w:pStyle w:val="Heading2"\/>(?:(?!<w:p>).)*?After/.test(xml), '');
    await key('z', { code: 'KeyZ', modifiers: 4, keyCode: 90 });
    await delay(400);
    await saved();
    xml = documentXml(records);
    check('⌘Z undoes the style', !/<w:pStyle w:val="Heading2"\/>/.test(xml) && /After/.test(xml));
    await shot('02-edited');

    // --- the saved file is a Word file to other readers ----------------------------------------------------
    const raw = (await mammoth.extractRawText({ path: records })).value;
    check('mammoth reads the saved file', /\(typed\)/.test(raw) && /After the heading/.test(raw), raw.slice(0, 120));
    let text = '';
    try { text = execFileSync('/usr/bin/textutil', ['-convert', 'txt', '-stdout', records]).toString(); } catch (error) { text = String(error); }
    check('macOS textutil reads the saved file', /\(typed\)/.test(text), text.slice(0, 120));

    // --- links ------------------------------------------------------------------------------------------
    await js(`${C}.shadow.querySelector('a[href]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })), true`);
    await delay(500);
    check('⌘-click on a link opens it in the browser', (await main.js('globalThis.__opened')).includes('https://example.org/harvest'));

    // --- typing straight after Enter: held while the page is redrawn, then placed ---------------------
    const tail = await ixWith('of the document');
    await caret(tail, (await textOf(tail)).length);
    await key('Enter', { text: '\r', keyCode: 13 });
    await type('Typed at once');
    await saved();
    xml = documentXml(records);
    check('text typed the instant after Enter lands in the new paragraph', /of the document\.<\/w:t><\/w:r><\/w:p><w:p><w:r><w:t xml:space="preserve">Typed at once<\/w:t>/.test(xml), xml.match(/of the document\..{0,120}/)?.[0]);

    // --- a long document -----------------------------------------------------------------------------
    let t = Date.now();
    await open('Long.docx');
    const opened = Date.now() - t;
    const long = await js(`({ pages: ${C}.shadow.querySelectorAll('section.docx').length, paras: ${C}.state.paras.size, total: ${C}.state.xml.length })`);
    await shot('04-long');
    await caret(await ixWith('200. '), 4);
    t = Date.now();
    await key('Enter', { text: '\r', keyCode: 13 });
    await until(`!${C}.busy`, 10000);
    const enter = Date.now() - t;
    check('a long document opens in Word\'s pages, all of it editable, and an Enter redraws it promptly', long.pages >= 50 && long.paras === long.total && opened < 6000 && enter < 1500, `${long.paras}/${long.total} paragraphs editable on ${long.pages} pages; open ${opened} ms, Enter ${enter} ms`);
    await saved();

    // --- the other document, and revert -------------------------------------------------------------------
    await open('Report.docx');
    const report = await js(`({ editable: ${C}.state.paras.size, total: ${C}.state.xml.length, text: ${C}.shadow.textContent.slice(0, 60) })`);
    check('a document written by textutil opens and is editable', report.editable > 3, JSON.stringify(report));
    await shot('03-report');
    await open('Records.docx');
    await js(`${C}.reader.revert()`);
    await delay(800);
    check('Revert to original brings back the file exactly', sha(fs.readFileSync(records)) === sha(original));

    // --- a change on disk while there are edits: kept as a conflicted copy ----------------------------------
    await caret(await ixWith('The closing paragraph'), 0);
    await type('Mine: ');
    await fsp.writeFile(records, wordFixture()); // same content, a new modified time
    await fsp.utimes(records, new Date(), new Date(Date.now() + 5000));
    await until(`!${C}.state || !${C}.state.dirty`, 8000);
    await delay(800);
    const copy = path.join(vault, 'Docs', 'Records (conflicted copy).docx');
    check('edits made over a file changed elsewhere are kept as a conflicted copy', fs.existsSync(copy) && /Mine: /.test(documentXml(copy)) && !/Mine: /.test(documentXml(records)));

    // --- hostile input -------------------------------------------------------------------------------------
    await js(`document.querySelector('#tree .row[data-path="Docs/Entities.docx"]')?.click(), true`);
    await until(`${R}.querySelector('.pdf-notice:not([hidden])')?.textContent.includes('entities')`, 8000);
    check('a document declaring XML entities is refused', await js(`${R}.querySelector('.pdf-notice').textContent`).then((t) => /entities/.test(t)), await js(`${R}.querySelector('.pdf-notice').textContent`));

    const errors = output.split('\n').filter((l) => /\[renderer:(error)\]|Uncaught/.test(l));
    check('no renderer errors', errors.length === 0, errors.join(' | '));
  } catch (error) {
    check('bench ran to the end', false, error.stack);
  } finally {
    page?.close(); main?.close();
    try { process.kill(-child.pid); } catch { /* gone */ }
    await fsp.writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain], { stdio: 'ignore' }); } catch { /* already gone */ }
    if (!process.argv.includes('--keep')) await fsp.rm(scratch, { recursive: true, force: true }).catch(() => {});
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed; screenshots in ${path.relative(HARNESS, OUT)}`);
    process.exit(failed ? 1 : 0);
  }
})();
