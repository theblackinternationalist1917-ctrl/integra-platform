#!/usr/bin/env node
'use strict';
/*
 * Integra GUI's own PDF reader, end to end, in the real app over CDP.
 *
 *   node bench/gui_pdf_reader.js [--label <name>]
 *
 * Throwaway vault, profile and keychain; nothing reaches the user's Application Support. The text
 * PDF is made by the app's own Export to PDF from a note (headings → outline, a web link, a mail
 * link); the scanned PDF is a COPY of the Tauger article from the user's library when it is there.
 * Checks: a PDF embedded in a note is the compact reader at its page; a [[x.pdf#page=N]] link opens
 * the full reader at N; the text layer sits on the drawn page; the outline, ⌘F, the page box, ⌘+/⌘0,
 * rotation and thumbnails work; web links open in the browser and other schemes are refused;
 * highlights (freehand on a scan), text boxes and drawings are saved into the file and the original
 * kept; a text box being typed is committed when you switch files; pen strokes save without leaving
 * the pen; pages can be deleted (and undone) and saved out; Revert restores the original bytes
 * exactly; each PDF reopens where it was left; a newer version from elsewhere (a shared vault's
 * member) is shown in place, and marks it lacks are kept as a conflicted copy; no renderer errors. Screenshots go to bench/results/gui-pdf-reader-<label>/.
 */
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

const GUI = '/Users/anonymous/Documents/Integra GUI';
const HARNESS = path.resolve(__dirname, '..');
const SCAN = '/Users/anonymous/Documents/Communist Association/4 - Library/History/Tauger - Soviet Peasants and Collectivization.pdf';
const LABEL = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? process.argv[i + 1] : 'demo'; })();
const OUT = path.join(HARNESS, 'bench', 'results', `gui-pdf-reader-${LABEL}`);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const freePort = async () => {
  const server = net.createServer(); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address(); await new Promise((r) => server.close(r)); return port;
};

const WORDS = 'capital accumulation proceeds unevenly across regions as land rent absorbs surplus value and the frontier closes'.split(' ');
const para = (seed, n = 110) => Array.from({ length: n }, (_, w) => WORDS[(seed * 5 + w) % WORDS.length]).join(' ') + '.';
const ARTICLE = ['# Land and rent', '', `See [the source](https://example.org/rent) or write to [the author](mailto:author@example.org). ${para(1)}`, '',
  ...[1, 2, 3, 4].flatMap((s) => [`# Section ${s}`, '', para(s), '', para(s + 7), '', para(s + 11), '', `## Part ${s}.1`, '', para(s + 3), '', para(s + 5), '']),
  'The phrase frontier closes appears here as well.', ''].join('\n');
const READING = '# Reading\n\nArticle, page 2: [[Article.pdf#page=2]]\n\n![[Article.pdf#page=2]]\n\nAfter the embed.\n';

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-gui-pdf-reader-'));
  const vault = path.join(scratch, 'vault');
  await fsp.mkdir(path.join(vault, 'Library'), { recursive: true });
  await fsp.writeFile(path.join(vault, 'Article.md'), ARTICLE);
  const hasScan = fs.existsSync(SCAN);
  if (hasScan) await fsp.copyFile(SCAN, path.join(vault, 'Library', 'Scan.pdf'));
  const profile = path.join(scratch, 'profile');
  await fsp.mkdir(profile);
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: {} }));
  const keychain = path.join(scratch, 'reader.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'reader', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'reader', keychain]);

  const port = await freePort();
  const inspect = await freePort();
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'),
    ['.', '--vault', vault, '--open', 'Article.md', '--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--inspect=' + inspect],
    { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, INTEGRA_KEYCHAIN: keychain } });
  let output = ''; child.stdout.on('data', (d) => { output += d; }); child.stderr.on('data', (d) => { output += d; });
  const results = [];
  const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${String(detail).slice(0, 160)}` : ''}`); };
  let socket;
  try {
    let target;
    for (let n = 0; n < 150 && !target; n++) {
      await delay(100);
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.includes('index.html')); } catch { /* launching */ }
    }
    if (!target) throw new Error('renderer never appeared');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let seq = 0; const pending = new Map();
    socket.onmessage = (e) => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    const send = async (method, params = {}) => { const id = ++seq; const r = new Promise((res) => pending.set(id, res)); socket.send(JSON.stringify({ id, method, params })); return (await r).result; };
    const js = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r?.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
      return r?.result?.value;
    };
    const until = async (expression, ms = 10000) => { for (let t = 0; t < ms; t += 100) { if (await js(expression).catch(() => false)) return true; await delay(100); } return false; };
    const shot = async (name) => { await delay(400); const { data } = await send('Page.captureScreenshot', { format: 'png' }); await fsp.writeFile(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64')); };
    const mouse = (type, x, y, buttons = 0) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
    const click = async (x, y) => { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, 1); await mouse('mouseReleased', x, y); };
    const drag = async ([x1, y1], [x2, y2]) => {
      await mouse('mouseMoved', x1, y1); await mouse('mousePressed', x1, y1, 1);
      for (let i = 1; i <= 12; i++) await mouse('mouseMoved', x1 + ((x2 - x1) * i) / 12, y1 + ((y2 - y1) * i) / 12 + Math.sin(i) * 2, 1);
      await mouse('mouseReleased', x2, y2);
    };
    const R = "document.querySelector('.media-viewer .pdf-reader')";
    const C = `${R}.pdf`;
    const openFile = async (name) => {
      await js(`[...document.querySelectorAll('#tree *')].find((n) => n.children.length === 0 && n.textContent.trim() === ${JSON.stringify(name)})?.click(), true`);
      await until(`!!${R}?.pdf?.doc && ${C}.path.endsWith(${JSON.stringify(name)})`, 15000);
      await delay(800);
    };
    const CHIP = "[...document.querySelectorAll('.cm-chip-wikilink')].find((c) => c.dataset.target === 'Article.pdf#page=2')";
    const followLink = async () => {
      if (!(await until(`!!${CHIP}`, 8000))) throw new Error(`no link chip: ${await js("[...document.querySelectorAll('.cm-content [data-target]')].map((c) => c.className + ' ' + c.dataset.target).join(' | ')")}`);
      await js(`${CHIP}.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })), true`); // chips open on mousedown
    };
    const pageBox = (n) => js(`(() => { const b = ${R}.querySelector('.page[data-page-number="${n}"]').getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; })()`);
    const annotations = (rel) => js(`(async () => { const { openDocument } = await import('./js/pdfLib.js'); const f = await integra.pdfFile.read(${JSON.stringify(rel)});
      const d = await (await openDocument(integra, f.bytes)).promise; const out = [];
      for (let n = 1; n <= d.numPages; n++) for (const a of await (await d.getPage(n)).getAnnotations()) if (a.subtype !== 'Link') out.push(n + ':' + a.subtype + ':' + (a.textContent || []).join(' '));
      const pages = d.numPages; await d.destroy(); return { pages, out }; })()`);

    await until("!!document.querySelector('.cm-content')", 15000);
    await send('Page.enable');
    await delay(2500);

    // --- a text PDF, made by the app's own Export to PDF -----------------------------------------
    const b64 = await js("integra.pdf.defaults().then((o) => integra.pdf.preview('Article.md', o)).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); })");
    const articleFile = path.join(vault, 'Library', 'Article.pdf');
    await fsp.writeFile(articleFile, Buffer.from(b64, 'base64'));
    const articleSha = sha(articleFile);
    const articleBytes = fs.readFileSync(articleFile);
    await fsp.writeFile(path.join(vault, 'Reading.md'), READING);
    await until(`[...document.querySelectorAll('#tree *')].some((n) => n.textContent.trim() === 'Reading')`, 8000);
    await js(`[...document.querySelectorAll('#tree *')].find((n) => n.children.length === 0 && n.textContent.trim() === 'Reading').click(), true`);

    // --- in a note ---------------------------------------------------------------------------------
    const embedded = await until("document.querySelectorAll('.cm-embed .pdf-reader.is-compact .page canvas').length > 0", 15000);
    await delay(1200);
    const embed = await js("(() => { const r = document.querySelector('.cm-embed .pdf-reader'); return { page: r.querySelector('.pdf-page').value, tools: !!r.querySelector('.pdf-tool'), side: !r.querySelector('.pdf-side').hidden }; })()");
    check('a PDF embedded in a note is the compact reader, at the page the link names', embedded && embed.page === '2' && !embed.tools && !embed.side, JSON.stringify(embed));
    await shot('01-embed');

    await followLink();
    await until(`!!${C}.doc`, 15000); await delay(1200);
    check('[[Article.pdf#page=2]] opens the full reader at page 2', await js(`${C}.viewer.currentPageNumber === 2 && ${C}.path === 'Library/Article.pdf'`), await js(`${C}?.viewer.currentPageNumber`));

    // --- reading -----------------------------------------------------------------------------------
    const layers = await js(`(() => { const p = ${R}.querySelector('.page[data-page-number="2"]'); return { text: p.querySelectorAll('.textLayer span').length, tl: p.querySelector('.textLayer').offsetWidth, cv: p.querySelector('.canvasWrapper').offsetWidth }; })()`);
    check('the text layer is there and sits exactly on the drawn page', layers.text > 20 && layers.tl === layers.cv, JSON.stringify(layers));
    await js(`${C}.sidebar.toggle(true), true`);
    await until(`${R}.querySelectorAll('.pdf-thumb canvas').length >= 2`, 8000);
    check('the sidebar draws page thumbnails', await js(`${R}.querySelectorAll('.pdf-thumb canvas').length >= 2`));
    await js(`${R}.querySelectorAll('.pdf-side-tab')[1].click(), true`);
    const outline = await js(`[...${R}.querySelectorAll('.pdf-outline-link')].map((l) => l.textContent)`);
    check('Contents lists the PDF\'s outline', ['Section 1', 'Section 4', 'Part 2.1'].every((t) => outline.includes(t)), outline.join(' | '));
    await js(`[...${R}.querySelectorAll('.pdf-outline-link')].find((l) => l.textContent === 'Section 4').click(), true`);
    await delay(800);
    check('an outline entry goes to its page', await js(`${C}.viewer.currentPageNumber > 2`), await js(`${C}.viewer.currentPageNumber`));
    await js(`${R}.querySelectorAll('.pdf-side-tab')[0].click(), true`);

    await js(`${C}.scroll.focus(); ${C}.scroll.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })); true`);
    const findOpen = await js(`!${R}.querySelector('.pdf-find').hidden && document.activeElement === ${R}.querySelector('.pdf-find-field')`);
    await send('Input.insertText', { text: 'frontier closes' });
    await until(`/ of \\d+/.test(${R}.querySelector('.pdf-find-count').textContent)`, 8000);
    const first = await js(`${R}.querySelector('.pdf-find-count').textContent`);
    await js(`${R}.querySelector('.pdf-find-field').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })), true`);
    await delay(500);
    const second = await js(`${R}.querySelector('.pdf-find-count').textContent`);
    // It searches from the page in view, so the first match shown need not be the document's first.
    const [a, total] = (first.match(/(\d+) of (\d+)/) || []).slice(1).map(Number);
    check('⌘F finds in the PDF, and Enter goes to the next match', findOpen && total > 4 && second === `${a % total + 1} of ${total}`, `${first} → ${second}`);
    await shot('02-find');
    await js(`${R}.querySelector('.pdf-find-field').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true`);

    await js(`(() => { const b = ${R}.querySelector('.pdf-page'); b.focus(); b.value = '3'; b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
    await delay(500);
    check('the page box goes to a page', await js(`${C}.viewer.currentPageNumber === 3`));
    const scale0 = await js(`${C}.viewer.currentScale`);
    await js(`${C}.scroll.dispatchEvent(new KeyboardEvent('keydown', { key: '=', metaKey: true, bubbles: true, cancelable: true })), true`);
    await delay(500);
    const scale1 = await js(`${C}.viewer.currentScale`);
    await js(`${C}.scroll.dispatchEvent(new KeyboardEvent('keydown', { key: '0', metaKey: true, bubbles: true, cancelable: true })), true`);
    await delay(500);
    check('⌘+ zooms the PDF (not the app), ⌘0 fits the width again', scale1 > scale0 && (await js(`${C}.viewer.currentScaleValue`)) === 'page-width', `${scale0} → ${scale1}`);
    await js(`${R}.querySelector('button[aria-label="Rotate clockwise"]').click(), true`);
    await delay(1500);
    const turned = await js(`(() => { const f = ${R}.querySelector('.pdf-thumb canvas'); return { rotation: ${C}.viewer.pagesRotation, wide: f ? f.width > f.height : null }; })()`);
    check('rotate turns the pages and their thumbnails', turned.rotation === 90 && turned.wide === true, JSON.stringify(turned));
    await shot('03-rotated');
    await js(`${C}.viewer.pagesRotation = 0, true`);

    const links = await js(`[...${R}.querySelectorAll('.annotationLayer a[href]')].map((a) => a.getAttribute('href') + ' ' + a.target)`);
    check('web and mail links open outside the app (a new window, which main hands to the browser)', links.some((l) => l === 'https://example.org/rent _blank') && links.some((l) => l.startsWith('mailto:author@example.org')), links.join(' | '));
    await js(`(() => { const a = document.createElement('a'); a.href = 'file:///System/Applications/Calculator.app'; ${R}.querySelector('.annotationLayer').append(a); window.__opened = false; const o = window.open; window.open = () => { window.__opened = true; }; a.click(); window.open = o; a.remove(); })()`);
    check('any other link scheme is refused', !(await js('window.__opened')) && /Only web and mail links/.test(await js("document.getElementById('save-state').textContent")));

    // --- marking up ----------------------------------------------------------------------------------
    await js(`${C}.viewer.currentPageNumber = 1, true`); await delay(600);
    await js(`${R}.querySelector('.pdf-tool[aria-label^="Draw"]').click(), true`); await delay(600);
    let [px, py, pw, ph] = await pageBox(1);
    await drag([px + pw * 0.2, py + ph * 0.5], [px + pw * 0.6, py + ph * 0.55]);
    await js(`${R}.querySelector('.pdf-tool[aria-label^="Add text"]').click(), true`); await delay(600);
    [px, py, pw, ph] = await pageBox(1);
    await click(px + pw * 0.5, py + ph * 0.7); await delay(500);
    await send('Input.insertText', { text: 'A note in the margin' });
    const placed = await js(`(() => { const e = ${R}.querySelector('.freeTextEditor'); return e ? [parseFloat(e.style.left), parseFloat(e.style.top)] : null; })()`);
    check('a text box lands where you click', placed && Math.abs(placed[0] - 50) < 3 && Math.abs(placed[1] - 70) < 6, JSON.stringify(placed));
    // Switching to another file while still typing: the box is committed and saved, not lost.
    await js(`[...document.querySelectorAll('#tree *')].find((n) => n.children.length === 0 && n.textContent.trim() === 'Reading').click(), true`);
    await delay(3000);
    const marked = await annotations('Library/Article.pdf');
    check('marks are saved into the PDF itself, a text box being typed included', marked.out.some((a) => a.startsWith('1:Ink')) && marked.out.includes('1:FreeText:A note in the margin'), marked.out.join(' | '));
    check('the original is kept the first time a PDF is changed', Boolean(await js("integra.pdfFile.original('Library/Article.pdf')")));

    await followLink();
    await until(`!!${C}.doc`, 15000); await delay(1000);
    const pages = await js(`${C}.doc.numPages`);
    await js(`${C}.editing.deletePages([1])`); await delay(1500);
    const afterDelete = await js(`${C}.doc.numPages`);
    const undoShown = await js(`!${R}.querySelector('.pdf-undo').hidden && ${R}.querySelector('.pdf-undo').textContent`);
    await shot('04-deleted');
    await js(`${R}.querySelector('.pdf-undo-btn').click(), true`); await delay(1500);
    check('deleting a page is written at once and can be undone', afterDelete === pages - 1 && /Deleted page 1/.test(undoShown) && (await js(`${C}.doc.numPages`)) === pages, `${pages} → ${afterDelete} → ${await js(`${C}.doc.numPages`)}`);
    await js(`${C}.editing.extractPages([2, 3])`); await delay(1000);
    const extracted = path.join(vault, 'Library', 'Article (pages 2–3).pdf');
    check('pages can be saved out as a new PDF beside it', fs.existsSync(extracted) && (await annotations('Library/Article (pages 2–3).pdf')).pages === 2);

    const menuAt = await js(`(() => { const b = ${R}.querySelector('button[aria-label="More"]'); b.click(); return true; })()`);
    await delay(300);
    await js("[...document.querySelectorAll('.ex-menu-item')].find((b) => b.textContent.startsWith('Revert to original')).click(), true"); await delay(300);
    await js("[...document.querySelectorAll('.ex-menu-item')].find((b) => b.textContent.startsWith('Remove every mark')).click(), true"); await delay(2500);
    check('Revert to original restores the file byte for byte', menuAt && sha(articleFile) === articleSha && !(await js("integra.pdfFile.original('Library/Article.pdf')")));

    // --- the place is remembered ------------------------------------------------------------------------
    await js(`${C}.viewer.currentPageNumber = 4, true`); await delay(800);
    await js(`[...document.querySelectorAll('#tree *')].find((n) => n.children.length === 0 && n.textContent.trim() === 'Reading').click(), true`);
    await delay(1500);
    await openFile('Article.pdf');
    check('a PDF reopens where it was left', await js(`${C}.viewer.currentPageNumber === 4`), await js(`${C}.viewer.currentPageNumber`));

    // --- the pen alone, and a newer version arriving from elsewhere (a shared vault's member) ----------
    const inks = async () => (await annotations('Library/Article.pdf')).out.filter((a) => a.startsWith('4:Ink')).length;
    const drawOn4 = async (y) => {
      // The pen stays on across a reload; clicking it again would put it down.
      await js(`(() => { const b = ${R}.querySelector('.pdf-tool[aria-label^="Draw"]'); if (!b.classList.contains('is-on')) b.click(); })()`); await delay(500);
      [px, py, pw, ph] = await pageBox(4);
      await drag([px + pw * 0.2, py + ph * y], [px + pw * 0.6, py + ph * (y + 0.04)]);
      await delay(2500);
    };
    await drawOn4(0.3);
    check('pen strokes are saved without leaving the pen', (await inks()) === 1);
    // A member's version made on top of ours: PDF.js saves by appending, so it begins with our bytes.
    await fsp.appendFile(articleFile, '\n% a member\'s update\n');
    await until(`/newer version/.test(document.getElementById('save-state').textContent)`, 6000);
    const conflicted = path.join(vault, 'Library', 'Article (conflicted copy).pdf');
    check('a newer version that has our marks is shown in place, at the same page', !fs.existsSync(conflicted) && (await js(`${C}.viewer.currentPageNumber`)) === 4 && (await inks()) === 1);
    await drawOn4(0.5);
    // A member's version made without ours (the original): ours is kept beside it, nothing dropped.
    await fsp.writeFile(articleFile, articleBytes);
    await until(`/conflicted copy/.test(document.getElementById('save-state').textContent)`, 6000);
    await delay(800);
    const kept = fs.existsSync(conflicted) ? (await annotations('Library/Article (conflicted copy).pdf')).out.filter((a) => a.startsWith('4:Ink')).length : 0;
    check('a newer version without our marks is shown, and ours are kept as a conflicted copy', sha(articleFile) === articleSha && kept === 2 && (await inks()) === 0, `kept ${kept} strokes`);
    await shot('05-conflicted');

    // --- a scanned PDF: no text, still marked up ------------------------------------------------------------
    if (hasScan) {
      await openFile('Scan.pdf');
      await js(`${C}.viewer.currentPageNumber = 8, true`); await delay(1500);
      const drawn = await js(`(() => { const c = ${R}.querySelector('.page[data-page-number="8"] canvas'); if (!c) return 0; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let ink = 0; for (let i = 0; i < d.length; i += 400) if (d[i] < 128) ink++; return ink; })()`);
      check('a scanned page is drawn (CCITT/JBIG2 decoders load)', drawn > 50, `${drawn} dark samples`);
      await js(`${R}.querySelector('.pdf-tool[aria-label^="Highlight"]').click(), true`); await delay(600);
      [px, py, pw, ph] = await pageBox(8);
      await drag([px + pw * 0.15, py + ph * 0.3], [px + pw * 0.8, py + ph * 0.3]);
      await delay(2500);
      await shot('06-scan-highlight');
      const scanMarks = await annotations('Library/Scan.pdf');
      check('a freehand highlight on a scan is saved into the file', scanMarks.out.some((a) => a.startsWith('8:')), scanMarks.out.join(' | '));
    } else check('scanned PDF (skipped: the library copy of Tauger is not on this Mac)', true);

    const errors = output.split('\n').filter((l) => /\[renderer:(error|warning)\]/.test(l));
    check('no renderer errors or warnings', !errors.length, errors.slice(0, 3).join(' | '));
  } catch (e) {
    console.error(e.message); check('run completed', false, e.message);
  } finally {
    socket?.close();
    try { process.kill(-child.pid); } catch { /* gone */ }
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    await fsp.rm(scratch, { recursive: true, force: true });
    const failed = results.filter((r) => !r.ok).length;
    await fsp.writeFile(path.join(HARNESS, 'bench', 'results', `gui-pdf-reader-${LABEL}.jsonl`), results.map((r) => JSON.stringify(r)).join('\n') + '\n');
    console.log(`\n${results.length - failed}/${results.length} passed · screenshots in ${path.relative(HARNESS, OUT)}`);
    process.exit(failed ? 1 : 0);
  }
})();
