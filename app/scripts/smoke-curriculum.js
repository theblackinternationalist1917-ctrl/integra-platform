'use strict';
// Curriculum in the real renderer and host, in an isolated app profile, through Electron's CDP port.
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const net = require('node:net');
const root = path.resolve(__dirname, '..');
const pause = ms => new Promise(r => setTimeout(r, ms));
async function main() {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-curriculum-smoke-'));
  const vault = path.join(scratch, 'vault'); await fs.mkdir(vault);
  await fs.writeFile(path.join(vault, 'Reading list.md'), '# Reading list\n\nRatios first, then rates.');
  const server = net.createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); const port = server.address().port; await new Promise(r => server.close(r));
  const child = spawn(require('electron'), ['.', '--use-mock-keychain', '--vault', vault,
    `--user-data-dir=${path.join(scratch, 'profile')}`, `--remote-debugging-port=${port}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  let socket, sequence = 0; const requests = new Map(), errors = [];
  child.stderr.on('data', bytes => { if (/\[renderer:error\]/.test(bytes.toString())) { errors.push(bytes.toString()); if (process.env.SHOW_ERRORS) console.log(bytes.toString().slice(0, 600)); } });
  child.stdout.resume();
  const command = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; requests.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const result = await command('Runtime.evaluate', { expression: `(async()=>{return (${expression})})()`, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(`${expression.slice(0, 160)} :: ${result.exceptionDetails.exception?.description?.split('\n')[0] || JSON.stringify(result.exceptionDetails).slice(0, 200)}`);
    return result.result?.value;
  };
  const until = async expression => { const start = Date.now(); while (Date.now() - start < 15000) { if (await evaluate(expression)) return; await pause(60); } throw new Error(`Timed out: ${expression}`); };
  const shot = async name => {
    const file = path.join(root, 'node_modules/.cache', name); await fs.mkdir(path.dirname(file), { recursive: true });
    const image = await command('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(file, Buffer.from(image.data, 'base64')); return file;
  };
  const key = (k, extra = {}) => evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(k)},bubbles:true,...${JSON.stringify(extra)}}))`);
  const curriculum = `document.querySelector('.goals.curriculum')`;
  try {
    let target;
    for (let i = 0; i < 150; i++) {
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.type === 'page' && p.url.endsWith('index.html')); } catch { /* starting */ }
      if (target) break; await pause(100);
    }
    assert.ok(target, 'app page became available'); socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => socket.addEventListener('open', r, { once: true }));
    socket.addEventListener('message', event => { const m = JSON.parse(event.data), pending = requests.get(m.id); if (pending) { requests.delete(m.id); m.error ? pending.reject(new Error(m.error.message)) : pending.resolve(m.result); } });
    await until('!!window.integra && !!document.querySelector(".cm-editor")');
    const derivation = [
      String.raw`\begin{aligned}`,
      String.raw`\frac{6x}{2} &= 3x \\`,
      '',
      String.raw`&= 9\quad\text{if }x=3.`,
      String.raw`\end{aligned}`,
    ].join('\n');
    const explanation = `Divide each term by $2$.\n\n$$${derivation}$$\n\nCheck by multiplying by $2$.`;
    const mathLayout = await evaluate(`(async () => {
      const { prose } = await import('./js/goalsQuiz.js');
      const { feedback } = await import('./js/courseQuestion.js');
      const lesson = prose(${JSON.stringify(explanation)});
      const answer = feedback({ correct: false, shown: ${JSON.stringify(String.raw`$\frac{9}{2}$`)} }, { reveal: true });
      document.body.appendChild(lesson);
      const verticalOverflow = getComputedStyle(lesson.querySelector('.is-display')).overflowY;
      lesson.remove();
      return {
        blocks: [...lesson.children].map(node => node.tagName),
        rows: lesson.querySelectorAll('.is-display math mtr').length,
        stackedAnswer: Boolean(answer.querySelector('.cq-right math mfrac')),
        plainCurrency: prose('It costs $5.').textContent,
        verticalOverflow,
      };
    })()`);
    assert.deepEqual(mathLayout, { blocks: ['P', 'DIV', 'P'], rows: 2, stackedAnswer: true, plainCurrency: 'It costs $5.', verticalOverflow: 'hidden' });
    await until(`!!document.querySelector('.row[data-path="Reading list.md"]')`);
    await evaluate(`document.querySelector('.row[data-path="Reading list.md"]').click()`);
    await until(`document.getElementById('crumb').textContent.includes('Reading list')`);
    const sides = `JSON.stringify([document.getElementById('panel-left').dataset.open, document.getElementById('panel-right').dataset.open])`;
    const sidesBefore = await evaluate(sides);

    // ⇧C opens Curriculum in the note's place; Goals has no course shelf any more.
    await evaluate(`document.activeElement?.blur()`);
    await key('C', { shiftKey: true });
    await until(`!${curriculum}.hidden && ${sides} === '["false","false"]' && document.getElementById('crumb').textContent === 'Curriculum'`);
    assert.ok(await evaluate(`document.getElementById('toggle-curriculum').classList.contains('is-on') && !document.getElementById('toggle-goals').classList.contains('is-on')`));
    await until(`[...${curriculum}.querySelectorAll('.gh-new')].some(b => b.textContent === 'Try the sample course')`);
    const libraryShot = await shot('curriculum-library-empty.png');
    // The book switches straight to Goals and back, without restoring the note in between.
    await evaluate(`document.getElementById('toggle-goals').click()`);
    await until(`!document.querySelector('.goals:not(.curriculum)').hidden && ${curriculum}.hidden && document.getElementById('crumb').textContent.startsWith('Goals')`);
    assert.equal(await evaluate(`!!document.querySelector('.goals:not(.curriculum) .cs')`), false, 'courses left Goals');
    await evaluate(`document.getElementById('toggle-curriculum').click()`);
    await until(`!${curriculum}.hidden`);

    // The sample: a course page with its units beside it, Fixed, studied without AI.
    await evaluate(`[...${curriculum}.querySelectorAll('.gh-new')].find(b => b.textContent === 'Try the sample course').click()`);
    await until(`${curriculum}.querySelector('.ch-title')?.textContent.includes('Ratios')`);
    assert.match(await evaluate(`${curriculum}.querySelector('.ch-kicker').textContent`), /^Fixed/);
    assert.equal(await evaluate(`${curriculum}.querySelectorAll('.ch-nav-link').length`), 3);
    assert.match(await evaluate(`document.getElementById('crumb').textContent`), /^Curriculum › Ratios/);
    await evaluate(`${curriculum}.querySelector('.ch-go').click()`);
    await until(`!!${curriculum}.querySelector('.cl:not([hidden]) .cl-title')`);
    await evaluate(`${curriculum}.querySelector('.cl:not([hidden]) .cl-go').click()`);
    await until(`(window.__steps = await window.integra.courses.open('sample-ratios-rates-growth')).progress.lessons['ratio-balance']?.step >= 1`);
    // Escape: lesson, then course, then the library — then the whole destination.
    await key('Escape');
    await until(`!${curriculum}.querySelector('.cl:not([hidden])')`);
    const courseShot = await shot('curriculum-course.png');
    await key('Escape');
    await until(`${curriculum}.querySelector('.ch-host').hidden && !!${curriculum}.querySelector('.cu-hero')`);
    const libraryFull = await shot('curriculum-library.png');
    if (process.env.PROBE) console.log('PROBE', await evaluate(`JSON.stringify([...${curriculum}.querySelectorAll('.cu-library, .cu-column, .cu-section, .cu-continue, .cu-hero')].map(e => [e.className, Math.round(e.getBoundingClientRect().top), Math.round(e.getBoundingClientRect().height), getComputedStyle(e).display, getComputedStyle(e).paddingTop]))`));
    await key('Escape');
    await until(`${curriculum}.hidden && ${sides} === ${JSON.stringify(sidesBefore)} && document.getElementById('crumb').textContent.includes('Reading list')`);

    // Learning, in the right panel: the course last opened, your share, and what only you see.
    await evaluate(`document.getElementById('panel-right').dataset.open = 'true'`);
    await evaluate(`document.getElementById('view-learn').click()`);
    await until(`document.querySelector('.lp-title')?.textContent.includes('Ratios') && document.querySelectorAll('.lp-unit').length === 3 && document.querySelector('.lp-h')?.textContent === 'Only you see this'`);
    const learnShot = await shot('curriculum-learning.png');
    // A narrow panel tucks the buttons that do not fit behind ⋯ instead of clipping them; a wide one shows them all.
    const clipped = () => evaluate(`(() => { const head = document.querySelector('.assistant-head').getBoundingClientRect();
      return [...document.querySelectorAll('.assistant-head button')].filter(b => !b.hidden && b.offsetParent && b.getBoundingClientRect().right > head.right + 0.5).map(b => b.title); })()`);
    for (const width of ['200px', '']) {
      if (width) await evaluate(`document.documentElement.style.setProperty('--right-width', '${width}')`); else await evaluate(`document.documentElement.style.removeProperty('--right-width')`);
      await until(`!document.querySelector('.assistant-more').hidden`);
      assert.deepEqual(await clipped(), []);
    }
    await evaluate(`document.querySelector('.assistant-more').click()`);
    await until(`!!document.querySelector('.ex-menu')`);
    const tucked = await evaluate(`[...document.querySelectorAll('.ex-menu [role=menuitem], .ex-menu button')].map(b => b.textContent.trim()).filter(Boolean)`);
    assert.ok(tucked.length >= 1, 'the menu lists the tucked pages');
    await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await evaluate(`document.documentElement.style.setProperty('--right-width', '420px')`);
    await until(`document.querySelector('.assistant-more').hidden`);
    assert.deepEqual(await clipped(), []);
    await evaluate(`document.documentElement.style.removeProperty('--right-width')`);
    // The command palette offers Curriculum, and typing a capital C in a note types it.
    assert.ok(await evaluate(`(await import('./js/keys.js')).ACTIONS.some(a => a.id === 'toggleCurriculum')`));
    await evaluate(`document.querySelector('.cm-content').focus()`);
    await evaluate(`document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown',{key:'C',shiftKey:true,bubbles:true}))`);
    await pause(300);
    assert.ok(await evaluate(`${curriculum}.hidden`), 'Shift+C is suppressed while typing');
    assert.deepEqual(errors, []);
    console.log(`Curriculum smoke passed: Shift+C and the title-bar book, switching with Goals, sample course page with unit contents, lesson progress kept, Escape order, note and panels restored, Learning page, header overflow, typing guard. Screenshots: ${[libraryShot, libraryFull, courseShot, learnShot].join(', ')}`);
  } finally {
    socket?.close(); child.kill('SIGTERM'); await new Promise(resolve => { if (child.exitCode !== null) return resolve(); child.once('exit', resolve); setTimeout(resolve, 3000); });
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
