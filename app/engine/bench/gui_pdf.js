#!/usr/bin/env node
'use strict';
/*
 * Integra GUI's Export to PDF, end to end, in the real app over CDP.
 *
 *   node bench/gui_pdf.js [--label <name>]
 *
 * Runs on a throwaway vault and profile (nothing reaches the user's Application Support) with a
 * throwaway keychain. The PDFs are read back with the app's own PDF.js, so the checks are about
 * the file, not the page it was made from:
 *   ⇧⌘P opens the dialog with the note's real pages; settings change the file and are remembered;
 *   bookmarks match the headings exactly (no doubled titles after a forced page break); web
 *   links and [[#Heading]] links work; a long note is rendered to the end (no raw `## `); the
 *   title steps aside for a matching `# ` heading; properties, header and page numbers appear
 *   when asked; the explorer offers Export for notes only; Export writes the previewed bytes
 *   (the save dialog is stubbed through the main process's inspector); closing the dialog
 *   closes the hidden print window; no renderer errors.
 * Screenshots go to bench/results/gui-pdf-<label>/.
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
const LABEL = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? process.argv[i + 1] : 'demo'; })();
const OUT = path.join(HARNESS, 'bench', 'results', `gui-pdf-${LABEL}`);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = async () => {
  const server = net.createServer(); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address(); await new Promise((r) => server.close(r)); return port;
};

const ENZYMES = `---
tags: [biology, kinetics]
author: Sam
---
# Enzymes

Enzymes are **biological catalysts**. See [the Wikipedia article](https://en.wikipedia.org/wiki/Enzyme). Jump to [[#Inhibition]].

> [!note] Key idea
> The Michaelis constant $K_m$ is the substrate concentration at half $V_{max}$.

$$v = \\frac{V_{max}[S]}{K_m + [S]}$$

## Kinetics

| Inhibitor | Km | Vmax |
|---|---|---|
| Competitive | up | same |

\`\`\`python
def rate(s, vmax, km):
    return vmax * s / (km + s)
\`\`\`

\`\`\`mermaid
graph LR
  E[Enzyme] --> C[Complex] --> P[Product]
\`\`\`

![[Glossary#Terms]]

## Inhibition

Competitive inhibitors raise the apparent Km.[^1]

# Appendix

Extra material.

[^1]: Lehninger, chapter 6.
`;
const GLOSSARY = '# Glossary\n\n## Terms\n\n- **Substrate** — what the enzyme acts on.\n- **Km** — the Michaelis constant.\n';
const WORDS = 'the enzyme binds substrate forming complex which then releases product and regenerates free enzyme'.split(' ');
const LONG = (() => {
  const lines = ['# Long note', ''];
  for (let s = 0; s < 8; s++) {
    lines.push(`## Section ${s + 1}`, '');
    for (let p = 0; p < 6; p++) lines.push(`${Array.from({ length: 90 }, (_, w) => WORDS[(s * 7 + p * 3 + w) % WORDS.length]).join(' ')}.`, '');
  }
  return lines.join('\n');
})();

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-gui-pdf-'));
  const vault = path.join(scratch, 'vault');
  await fsp.mkdir(path.join(vault, 'media'), { recursive: true });
  await fsp.writeFile(path.join(vault, 'Enzymes.md'), ENZYMES);
  await fsp.writeFile(path.join(vault, 'Glossary.md'), GLOSSARY);
  await fsp.writeFile(path.join(vault, 'Long.md'), LONG);
  await fsp.copyFile(path.join(GUI, 'assets/brand/logo.png'), path.join(vault, 'media', 'logo.png'));
  await fsp.copyFile(path.join(GUI, 'assets/brand/logo.png'), path.join(vault, 'Picture.png'));
  const saveTo = path.join(scratch, 'exports', 'Exported');
  await fsp.mkdir(path.dirname(saveTo));
  const profile = path.join(scratch, 'profile');
  await fsp.mkdir(profile);
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: {} }));
  const keychain = path.join(scratch, 'pdf.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'pdf', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'pdf', keychain]);

  const port = await freePort();
  const inspect = await freePort();
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'),
    [process.env.INTEGRA_PDF_APP || '.', '--vault', vault, '--open', 'Enzymes.md', '--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--inspect=' + inspect],
    { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, INTEGRA_KEYCHAIN: keychain } });
  let output = ''; child.stdout.on('data', (d) => { output += d; }); child.stderr.on('data', (d) => { output += d; });
  const results = [];
  const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${String(detail).slice(0, 160)}` : ''}`); };
  const sockets = [];
  const connect = async (url) => {
    const socket = new WebSocket(url); sockets.push(socket);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let seq = 0; const pending = new Map();
    socket.onmessage = (e) => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    const send = async (method, params = {}) => { const id = ++seq; const r = new Promise((res) => pending.set(id, res)); socket.send(JSON.stringify({ id, method, params })); return (await r).result; };
    const js = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true });
      if (r?.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
      return r?.result?.value;
    };
    return { send, js };
  };
  try {
    let target;
    for (let n = 0; n < 150 && !target; n++) {
      await delay(100);
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.includes('index.html')); } catch { /* launching */ }
    }
    if (!target) throw new Error('renderer never appeared');
    const { send, js } = await connect(target.webSocketDebuggerUrl);
    const [mainTarget] = await (await fetch(`http://127.0.0.1:${inspect}/json`)).json();
    const main = await connect(mainTarget.webSocketDebuggerUrl);
    const until = async (expression, ms = 10000) => { for (let t = 0; t < ms; t += 100) { if (await js(expression)) return true; await delay(100); } return false; };
    const shot = async (name) => { await delay(500); const { data } = await send('Page.captureScreenshot', { format: 'png' }); await fsp.writeFile(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64')); };
    const printWindowOpen = async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).some((x) => x.url.includes('print.html'));
    const idle = () => until("!!document.querySelector('.pdf-sheet canvas') && !document.querySelector('.pdf-dialog').classList.contains('is-busy')", 20000);

    // A PDF made for `note` with `options`, read back with PDF.js: pages, sizes, text, bookmarks, links.
    await js(`window.__readPdf = async (bytes) => {
      const lib = await import('./vendor/pdfjs/pdf.min.mjs');
      lib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', location.href).href;
      const doc = await lib.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
      const flat = (items) => items.flatMap((i) => [i.title, ...flat(i.items || [])]);
      const pages = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const { width, height } = page.getViewport({ scale: 1 });
        const text = (await page.getTextContent()).items.map((i) => i.str).join(' ');
        const links = (await page.getAnnotations()).filter((a) => a.subtype === 'Link').map((a) => a.url || (a.dest ? 'internal' : '?'));
        pages.push({ width, height, text, links });
      }
      const out = { pages, outline: flat((await doc.getOutline()) || []) };
      await doc.destroy();
      return out;
    }; true`);
    const pdf = (note, options) => js(`integra.pdf.preview(${JSON.stringify(note)}, ${JSON.stringify(options)}).then(__readPdf)`);

    await until("!!document.querySelector('.cm-content')", 15000);
    await send('Page.enable');
    await delay(2500); // the keymap attaches after preferences load

    // --- the dialog ----------------------------------------------------------------------------
    await js("document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: 'P', metaKey: true, shiftKey: true, bubbles: true })); true");
    check('⇧⌘P opens Export to PDF, from inside the note', await until("!!document.querySelector('.pdf-dialog[open]')", 5000));
    check('the preview shows the PDF\'s own pages', await idle(), await js("document.querySelector('.pdf-status')?.textContent"));
    check('the preview has visible paper beside the settings', await js(`(() => {
      const sheet = document.querySelector('.pdf-sheet').getBoundingClientRect();
      const side = document.querySelector('.pdf-export-side').getBoundingClientRect();
      return sheet.width > 250 && sheet.height > 150 && sheet.right <= side.left;
    })()`));
    check('a hidden print window exists while the dialog is open', await printWindowOpen());
    await shot('01-dialog');
    await js(`(() => { const s = [...document.querySelectorAll('.pdf-row select')][1]; s.value = 'true'; s.dispatchEvent(new Event('change')); [...document.querySelectorAll('.pdf-check input')][4].click(); return true; })()`);
    await delay(400); await idle();
    const status = await js("document.querySelector('.pdf-status').textContent");
    check('landscape and a page per top-level heading change the file', /landscape/.test(status) && /^3 pages/.test(status), status);
    await shot('02-landscape-breaks');
    await delay(300);
    const remembered = await js('integra.prefs.get().then((p) => p.pdfExport)');
    check('the settings are remembered', remembered?.landscape === true && remembered?.breakH1 === true, JSON.stringify(remembered));

    // --- saving: the save dialog stubbed in the main process --------------------------------------
    await main.js(`(() => { const { dialog } = require('electron'); dialog.showSaveDialog = async (_w, o) => { globalThis.__asked = o; return { canceled: false, filePath: ${JSON.stringify(saveTo)} }; }; return true; })()`);
    const previewHash = await js(`integra.pdf.preview('Enzymes.md', ${JSON.stringify(remembered)}).then((b) => crypto.subtle.digest('SHA-256', b)).then((h) => [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, '0')).join(''))`);
    await js("document.querySelector('.pdf-export').click(); true");
    const savedShown = await until("!document.querySelector('.pdf-done').hidden", 8000);
    const file = `${saveTo}.pdf`;
    const savedHash = fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
    check('Export writes the previewed bytes, with .pdf added', savedShown && savedHash === previewHash, await js("document.querySelector('.pdf-done').textContent"));
    const asked = JSON.parse(await main.js('JSON.stringify(globalThis.__asked)'));
    check('the save dialog offers the note\'s name', path.basename(asked.defaultPath) === 'Enzymes.pdf', asked.defaultPath);
    await shot('03-saved');
    const immediate = await js(`(() => {
      const font = document.querySelector('[name="font"]'); font.value = 'serif'; font.dispatchEvent(new Event('change'));
      const size = document.querySelector('[name="fontSize"]'); size.value = '14'; size.dispatchEvent(new Event('input'));
      const spacing = document.querySelector('[name="lineHeight"]'); spacing.value = '1.5'; spacing.dispatchEvent(new Event('change'));
      return document.querySelector('.pdf-export').disabled;
    })()`);
    check('changing typography disables Export before the debounce elapses', immediate);
    await delay(400); await idle();
    await js(`(() => {
      const margins = document.querySelector('[name="margins"]'); margins.value = 'custom'; margins.dispatchEvent(new Event('change'));
      for (const [edge, value] of Object.entries({ top: 15, right: 25.4, bottom: 15, left: 12.7 })) {
        const input = document.querySelector('[name="margin-' + edge + '"]'); input.value = value; input.dispatchEvent(new Event('input'));
      }
      return true;
    })()`);
    await delay(400);
    check('custom margins render a real PDF preview', await idle(), await js("document.querySelector('.pdf-status').textContent"));
    const printTarget = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.url.includes('print.html'));
    const print = await connect(printTarget.webSocketDebuggerUrl);
    const typeStyle = await print.js(`(() => { const s = getComputedStyle(document.querySelector('#page .cm-content')); return { font: s.fontFamily, size: parseFloat(s.fontSize), leading: parseFloat(s.lineHeight) }; })()`);
    check('typography reaches the actual print layout', /Georgia/.test(typeStyle.font) && Math.abs(typeStyle.size - 14 * 96 / 72) < 0.01 && Math.abs(typeStyle.leading - 28) < 0.1, JSON.stringify(typeStyle));
    const typeset = await js(`(() => { const p = document.querySelector('[name="fontSize"]'); p.value = '99'; p.dispatchEvent(new Event('input')); return document.querySelector('.pdf-export').disabled && !p.checkValidity(); })()`);
    check('invalid typography cannot be exported', typeset);
    await js(`(() => { const p = document.querySelector('[name="fontSize"]'); p.value = '14'; p.dispatchEvent(new Event('input')); return true; })()`);
    await delay(400); await idle();
    const customPrefs = await js('integra.prefs.get().then(p => p.pdfExport)');
    check('typography and individual margins are remembered', customPrefs.font === 'serif' && customPrefs.fontSize === 14 && customPrefs.customMargins.left === 12.7, JSON.stringify(customPrefs));
    await shot('04-custom-typography');
    await send('Emulation.setDeviceMetricsOverride', { width: 600, height: 700, deviceScaleFactor: 1, mobile: false });
    await delay(500);
    check('the compact export dialog keeps its actions within the window', await js(`(() => { const r = document.querySelector('.pdf-export').getBoundingClientRect(); return r.bottom <= innerHeight && r.right <= innerWidth; })()`));
    await shot('05-compact');
    await send('Emulation.clearDeviceMetricsOverride');
    await js("document.querySelector('.pdf-close').click(); true");
    await delay(500);
    check('closing the dialog closes the print window', !(await js("!!document.querySelector('.pdf-dialog')")) && !(await printWindowOpen()));

    // --- the file's contents ---------------------------------------------------------------------
    const plain = await pdf('Enzymes.md', { breakH1: false, header: false, pageNumbers: true, title: true, properties: false });
    check('bookmarks follow the headings', JSON.stringify(plain.outline) === JSON.stringify(['Enzymes', 'Kinetics', 'Inhibition', 'Appendix']), JSON.stringify(plain.outline));
    const links = plain.pages.flatMap((p) => p.links);
    check('web links are links in the PDF', links.includes('https://en.wikipedia.org/wiki/Enzyme'), JSON.stringify(links));
    check('[[#Inhibition]] is a link within the PDF', links.includes('internal'));
    const all = plain.pages.map((p) => p.text).join(' ');
    // Twice: the heading, and the first word of the text. The title would make it three.
    check('the title steps aside for a matching # heading', (all.match(/Enzymes/g) || []).length === 2, `${(all.match(/Enzymes/g) || []).length} times`);
    check('embeds, maths, diagrams and footnotes are drawn', /Substrate/.test(all) && /Complex/.test(all) && /Lehninger/.test(all), '');
    check('page numbers at the foot', plain.pages.every((p, i) => p.text.includes(`${i + 1} / ${plain.pages.length}`)));
    const broken = await pdf('Enzymes.md', { breakH1: true, header: true, properties: true, landscape: true });
    check('no doubled bookmark after a forced page break', JSON.stringify(broken.outline) === JSON.stringify(['Enzymes', 'Kinetics', 'Inhibition', 'Appendix']), JSON.stringify(broken.outline));
    check('landscape pages are wider than tall', broken.pages.every((p) => p.width > p.height));
    check('the running header names the note on every page', broken.pages.every((p) => p.text.includes('Enzymes')));
    check('properties print as a table, a [list] without brackets', /biology, kinetics/.test(broken.pages[0].text) && !/\[biology/.test(broken.pages[0].text));
    check('Appendix starts its own page', broken.pages[broken.pages.length - 1].text.trim().startsWith('Enzymes Appendix') || /^\s*(Enzymes\s+)?Appendix/.test(broken.pages.at(-1).text), broken.pages.at(-1).text.slice(0, 60));
    const long = await pdf('Long.md', {});
    const longText = long.pages.map((p) => p.text).join(' ');
    check('a long note is rendered to its end: no raw markdown', !longText.includes('## ') && /Section 8/.test(longText) && long.pages.length > 5, `${long.pages.length} pages`);
    check('a long note\'s bookmarks reach its last heading', long.outline.at(-1) === 'Section 8' && long.outline[0] === 'Long', JSON.stringify(long.outline));
    let refused = '';
    try { await js("integra.pdf.preview('../outside.md', {})"); } catch (e) { refused = e.message; }
    check('a path outside the vault is refused', /escapes the vault/.test(refused));

    // --- the explorer's menu --------------------------------------------------------------------
    const menuFor = async (file) => {
      await js(`(() => { const i = document.querySelector('.ex-item[data-path="${file}"]'); i.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); const r = i.getBoundingClientRect(); i.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 10, clientY: r.top + 10 })); return true; })()`);
      await delay(250);
      const items = await js("[...document.querySelectorAll('.ex-menu-item span')].map((s) => s.textContent)");
      await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true");
      return items;
    };
    await js("document.getElementById('toggle-explorer').click(); true");
    await until(`!!document.querySelector('.ex-item[data-path="Enzymes.md"]')`, 5000);
    check('the explorer offers Export to PDF for a note', (await menuFor('Enzymes.md')).includes('Export to PDF…'));
    const onImage = await until(`!!document.querySelector('.ex-item[data-path="Picture.png"]')`, 3000);
    check('…and not for a picture', onImage && !(await menuFor('Picture.png')).includes('Export to PDF…'));

    const errors = output.split('\n').filter((l) => /\[(renderer|print):(error|warning)\]/.test(l));
    check('no renderer errors or warnings', !errors.length, errors.slice(0, 3).join(' | '));
  } catch (e) {
    check('run completed', false, e.message);
  } finally {
    sockets.forEach((s) => s.close());
    try { process.kill(-child.pid); } catch { /* gone */ }
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    await fsp.rm(scratch, { recursive: true, force: true });
    const failed = results.filter((r) => !r.ok).length;
    await fsp.writeFile(path.join(HARNESS, 'bench', 'results', `gui-pdf-${LABEL}.jsonl`), results.map((r) => JSON.stringify(r)).join('\n') + '\n');
    console.log(`\n${results.length - failed}/${results.length} passed · screenshots in ${path.relative(HARNESS, OUT)}`);
    process.exit(failed ? 1 : 0);
  }
})();
