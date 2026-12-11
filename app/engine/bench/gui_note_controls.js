#!/usr/bin/env node
'use strict';
/* Note toolbar and native title editing, with real coordinate clicks and keystrokes. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { launch, delay } = require('./gui_cdp');

async function main() {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-note-controls-'));
  const vault = path.join(scratch, 'vault'), profile = path.join(scratch, 'profile');
  const out = path.join(__dirname, 'results/gui-note-controls');
  await fs.mkdir(vault); await fs.mkdir(profile); await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n\nA paragraph for layout and title editing.\n\nAnother paragraph.');
  await fs.writeFile(path.join(vault, 'Links.md'), '[[Welcome]] [[Welcome#Part]]');
  await fs.writeFile(path.join(vault, 'Other.md'), '# Other\n\nOther body.');
  await fs.writeFile(path.join(vault, 'Filename.md'), 'Body without a matching heading.');
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: {} }));
  const keychain = path.join(scratch, 'controls.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'controls', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'controls', keychain]);
  let app;
  const check = (ok, name) => { assert.ok(ok, name); console.log('ok  ' + name); };
  try {
    app = await launch('note-controls', { vault, profile, out, keychain, appPath: process.env.INTEGRA_PDF_APP || '.' });
    const { js, send } = app.page;
    await send('Page.bringToFront');
    check(await app.until("document.querySelector('.inline-title')?.offsetWidth > 0"), 'the matching H1 has a native title field');
    await js(`(async () => {
      const { EditorView } = await import('@codemirror/view');
      window.noteView = () => EditorView.findFromDOM(document.querySelector('.cm-editor'));
      return true;
    })()`);
    const click = async selector => {
      if (await js(`document.querySelector(${JSON.stringify(selector)}).tagName === 'BUTTON'`)) {
        await js(`document.querySelector(${JSON.stringify(selector)}).click(); true`);
        return;
      }
      await send('Page.bringToFront');
      const r = await js(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...r });
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...r, button: 'left', clickCount: 1 });
    };
    const key = async (key, code = key, modifiers = 0) => {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers });
    };
    const typeTitle = async text => {
      await click('.inline-title');
      await js("document.querySelector('.inline-title').select(); true");
      await send('Input.insertText', { text });
    };
    const choose = label => js(`(() => { const b = [...document.querySelectorAll('.ex-menu-item')].find(b => b.querySelector('span')?.textContent === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`);

    check(await js(`(() => { const format = document.querySelector('.tb-title'), read = document.querySelector('.tb-read'), more = document.querySelector('.tb-more');
      return format.parentElement.classList.contains('tb-groups') && read.nextElementSibling === more; })()`), 'layout sits with formatting; note actions sit beside the view toggle');
    await click('.tb-more');
    check(await app.until("[...document.querySelectorAll('.ex-menu-item')].some(b => b.textContent.includes('Export to PDF'))") && await choose('Export to PDF…'), 'the note actions menu offers PDF export');
    check(await app.until("!!document.querySelector('.pdf-sheet canvas') && !document.querySelector('.pdf-dialog').classList.contains('is-busy')", 20000), 'toolbar PDF export renders its preview');
    await js("document.querySelector('.pdf-close').click(); true");

    await typeTitle('Renamed title');
    check(await js("document.activeElement.classList.contains('inline-title') && noteView().state.doc.toString().startsWith('# Welcome\\n')"), 'typing a title stays in the field and leaves the body in place');
    await key('Enter');
    const renamed = await app.until("document.getElementById('crumb').textContent === 'Renamed title.md'");
    if (!renamed) console.log(await js("({ crumb: document.getElementById('crumb').textContent, status: document.getElementById('save-state').textContent, title: document.querySelector('.inline-title')?.value, body: noteView().state.doc.toString(), readonly: document.querySelector('.inline-title')?.readOnly })"), await fs.readdir(vault));
    check(renamed, 'Enter renames the file');
    check((await fs.readFile(path.join(vault, 'Renamed title.md'), 'utf8')).startsWith('# Renamed title\n\nA paragraph'), 'rename updates the matching H1 without inserting a line');
    check((await fs.readFile(path.join(vault, 'Links.md'), 'utf8')) === '[[Renamed title]] [[Renamed title#Part]]', 'title rename updates backlinks');

    await typeTitle('Cancelled title'); await key('Escape');
    check(await js("document.querySelector('.inline-title').value === 'Renamed title'"), 'Escape cancels title changes');
    await typeTitle('Other'); await key('Enter'); await delay(500);
    check((await fs.readFile(path.join(vault, 'Other.md'), 'utf8')).startsWith('# Other\n'), 'a title collision preserves the existing note');
    check(await js("document.querySelector('.inline-title').value === 'Renamed title'"), 'a rejected title resets to the actual filename');

    await click('.tb-title'); check(await choose('Right'), 'note text exposes alignment controls');
    check(await choose('Large'), 'note text exposes size controls');
    check(await choose('Balance the lines'), 'note text exposes wrapping controls');
    await key('Escape');
    check(await js(`(() => { const line = [...document.querySelectorAll('.cm-line')].find(l => l.textContent.startsWith('A paragraph')); return getComputedStyle(line).textAlign === 'right' && getComputedStyle(line).textWrapStyle === 'balance'; })()`), 'layout applies to body paragraphs');
    check(await js("getComputedStyle(document.querySelector('.inline-title')).textAlign === 'center'"), 'title alignment stays independent');
    check(await js("integra.prefs.get().then(p => p.textFormat?.align === 'right' && p.textFormat?.size === 'large')"), 'body layout is remembered');
    await app.shot('01-toolbar-layout');

    await click('.tb-read');
    await app.until("!!document.querySelector('.cm-note-title')");
    check(await js("!document.querySelector('.inline-title') && document.querySelector('.cm-note-title')?.textContent.includes('Renamed title')"), 'reading shows the real heading exactly once');
    await click('.tb-title');
    check(await choose('Left'), 'the text layout menu also works while reading');
    await key('Escape'); await click('.tb-read');
    await app.until("!!document.querySelector('.inline-title')");

    const long = 'A long renamed title which wraps over several lines to exercise stable native editing and measured pointer positions';
    await typeTitle(long); await key('Enter');
    check(await app.until(`document.getElementById('crumb').textContent === ${JSON.stringify(long + '.md')}`), 'a wrapped title commits to the correct filename');
    await delay(400);
    const geo = await js(`(() => { const line = [...document.querySelectorAll('.cm-line')].find(l => l.textContent.startsWith('A paragraph')); const r = line.getBoundingClientRect(); return { x: r.left + 10, y: r.top + r.height / 2 }; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...geo, button: 'left', clickCount: 1 });
    check(await js("noteView().state.doc.lineAt(noteView().state.selection.main.head).text.startsWith('A paragraph')"), 'a body click after a wrapped title lands on the correct line');
    await app.shot('02-wrapped-title');
    check(await js(`(() => { const name = document.getElementById('crumb').getBoundingClientRect(), status = document.getElementById('save-state').getBoundingClientRect(); return name.right <= status.left; })()`), 'long filenames do not overlap the save status');

    await typeTitle('Blur committed');
    await click('.tb-read');
    check(await app.until("document.getElementById('crumb').textContent === 'Blur committed.md' && !!document.querySelector('.cm-note-title')"), 'switching to reading commits a pending title before changing modes');
    check((await fs.readFile(path.join(vault, 'Blur committed.md'), 'utf8')).startsWith('# Blur committed\n'), 'blur commit keeps the source heading and filename together');
    await click('.tb-read'); await app.until("!!document.querySelector('.inline-title')");

    await typeTitle('Navigation committed');
    await js("document.querySelector('.row[data-path=\"Other.md\"]').click(); true");
    check(await app.until("document.getElementById('crumb').textContent === 'Other.md'"), 'switching notes waits for the pending title commit');
    check((await fs.readFile(path.join(vault, 'Navigation committed.md'), 'utf8')).startsWith('# Navigation committed\n'), 'navigation preserves the title edit on its original note');

    await js("document.querySelector('.row[data-path=\"Filename.md\"]').click(); true");
    check(await app.until("document.getElementById('crumb').textContent === 'Filename.md'"), 'a note without a matching H1 opens');
    await typeTitle('Filename renamed'); await key('Enter');
    check(await app.until("document.getElementById('crumb').textContent === 'Filename renamed.md'"), 'filename-only titles rename too');
    check((await fs.readFile(path.join(vault, 'Filename renamed.md'), 'utf8')) === 'Body without a matching heading.', 'filename-only rename leaves the body intact');
    check(!app.errors().length, 'no renderer warnings or errors');
  } catch (error) {
    console.log(app?.errors());
    throw error;
  } finally {
    app?.page.close(); app?.main.close();
    if (app) { try { process.kill(-app.child.pid, 'SIGTERM'); } catch { /* exited */ } }
    execFileSync('/usr/bin/security', ['delete-keychain', keychain]);
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
