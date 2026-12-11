#!/usr/bin/env node
'use strict';
/*
 * Integra GUI's assistant-panel pages in the expanded view (assistantView.js), live: Up next,
 * Reminders, Scheduled tasks, Edits, AI activity and Quick notes, each with something in it.
 *
 *   node bench/gui_wide_pages.js [--label <name>]
 *
 * Checks: expanded, every page's scroll area spans the panel while its content keeps to one centred
 * column, with nothing scrolling sideways; a day's rows sit on the raised ground, the side panel's do
 * not; quick notes stand in rows of cards, and a note dragged to the right half of another lands
 * after it; an opened chat in AI activity shows its own rows, not its turns' bodies; no renderer errors.
 * Throwaway vault and profile (the histories are seeded on disk, the rest through the app's API).
 * Screenshots go to bench/results/gui-wide-pages-<label>/.
 */
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { session, freePort, delay, GUI } = require('./gui_cdp');

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const LABEL = arg('--label') || new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const OUT = path.join(__dirname, 'results', `gui-wide-pages-${LABEL}`);
const results = [];
function check(name, ok, detail = '') {
  results.push({ check: name, ok: Boolean(ok), detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex').slice(0, 32);

/** The two histories, as history.js keeps them for a vault: logs and the versions they point at. */
async function seedHistory(profile, root) {
  const dir = path.join(profile, 'history', hash(root));
  await fsp.mkdir(path.join(dir, 'snaps'), { recursive: true });
  const snap = async (t) => { await fsp.writeFile(path.join(dir, 'snaps', `${hash(t)}.md`), t); return hash(t); };
  const now = Date.now(), H = 3600000;
  const before = '# Chapter one\n\nThe household.\n', after = '# Chapter one\n\nThe household as a unit of production.\n';
  const edits = [
    { id: 'f1', kind: 'create', path: 'Chapter one.md', start: now - 26 * H, end: now - 26 * H },
    { id: 'e1', kind: 'edit', path: 'Chapter one.md', start: now - 3 * H, end: now - 2.5 * H, before: await snap(before), after: await snap(after), saves: 12, added: 1, removed: 1 },
    { id: 'e2', kind: 'edit', path: 'Welcome.md', start: now - H, end: now - H, before: await snap('# Welcome\n'), after: await snap('# Welcome\n\nHello.\n'), saves: 2, added: 2, removed: 0 },
  ];
  const ai = [
    { id: 'a1', start: now - 4 * H, end: now - 4 * H, kind: 'chat', chat: 'c1', prompt: 'What is chapter one about?', answer: 'The household.', sources: ['Chapter one.md'], tools: ['vault.read'], proposals: [], applied: [], status: 'done' },
    { id: 'a2', start: now - 4 * H + 60000, end: now - 4 * H + 60000, kind: 'chat', chat: 'c1', prompt: 'Say more', answer: 'As a unit of production.', sources: ['Chapter one.md'], tools: [], proposals: [], applied: [], status: 'done' },
  ];
  await fsp.writeFile(path.join(dir, 'edits.json'), JSON.stringify(edits));
  await fsp.writeFile(path.join(dir, 'ai.json'), JSON.stringify(ai));
}

/** The page's layout, measured: its scroll area against the panel, and its content's column within it. */
const LAYOUT = `(() => {
  const panel = document.getElementById('panel-right').getBoundingClientRect();
  const body = document.querySelector('.activity-body'), box = body.getBoundingClientRect();
  const kids = [...body.firstElementChild.querySelectorAll(':scope > *, :scope > * > *')].filter((n) => n.offsetParent && n.getBoundingClientRect().width > 0);
  const left = Math.min(...kids.map((n) => n.getBoundingClientRect().left)), right = Math.max(...kids.map((n) => n.getBoundingClientRect().right));
  return { spans: Math.abs(box.width - panel.width) < 2, sideways: body.scrollWidth > body.clientWidth + 1,
    width: Math.round(right - left), skew: Math.round(Math.abs((left - box.left) - (box.right - right))) };
})()`;

async function run() {
  await fsp.mkdir(OUT, { recursive: true });
  const base = await fsp.mkdtemp(path.join(fs.realpathSync('/private/tmp'), 'integra-wide-pages-'));
  const root = path.join(base, 'Reading group'), profile = path.join(base, 'profile');
  await fsp.mkdir(root, { recursive: true });
  await fsp.writeFile(path.join(root, 'Welcome.md'), '# Welcome\n\nHello.\n');
  await fsp.writeFile(path.join(root, 'Chapter one.md'), '# Chapter one\n\nThe household as a unit of production.\n');
  await seedHistory(profile, root);
  const [port, inspect] = [await freePort(), await freePort()];
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'), ['.', '--vault', root, '--open', 'Chapter one.md', '--user-data-dir=' + profile, '--use-mock-keychain', '--assistant-demo', '--remote-debugging-port=' + port, '--inspect=' + inspect],
    { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let output = '';
  child.stdout.on('data', (d) => { output += d; }); child.stderr.on('data', (d) => { output += d; });
  const quit = async () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } await Promise.race([new Promise((r) => child.once('exit', r)), delay(6000)]); try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
  try {
    let page;
    for (let n = 0; n < 200 && !page; n++) { await delay(150); try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.endsWith('/index.html')); } catch { /* launching */ } }
    if (!page) throw new Error('the app never appeared');
    const s = await session(page.webSocketDebuggerUrl);
    await s.send('Page.enable');
    const js = (e) => s.js(e);
    const until = async (e, ms = 10000) => { for (let t = 0; t < ms; t += 100) { if (await js(e).catch(() => false)) return true; await delay(100); } return false; };
    const shot = async (name) => { await delay(500); const { data } = await s.send('Page.captureScreenshot', { format: 'png' }); await fsp.writeFile(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64')); };
    await until("!!document.querySelector('.cm-content')", 20000);
    await js(`(async () => {
      const at = (h) => Date.now() + h * 3600000;
      await integra.reminders.add('Send chapter two to the printer', at(2));
      await integra.reminders.add('Book the hall', at(26));
      await integra.tasks.save({ name: 'Morning digest', prompt: 'Summarise yesterday.', schedule: '0 8 * * 1-5', enabled: true, catchUp: true, saveTo: '' });
      for (const t of ['First', 'Second', 'Third']) await integra.quickNotes.save(null, t);
      await integra.goals.save({ title: 'Spring fair', children: [{ title: 'Book the hall' }, { title: 'Print posters' }] });
      return true;
    })()`);
    await s.send('Page.reload'); // Up next reads the plans as they load
    await until("!!document.querySelector('.cm-content')", 20000);
    const show = (id) => js(`(() => { const b = document.getElementById('view-${id}'); if (b.getAttribute('aria-pressed') !== 'true') b.click(); return true; })()`);
    const expand = (on) => js(`(() => { const t = document.getElementById('assistant-expand'); if ((t.getAttribute('aria-pressed') === 'true') !== ${on}) t.click(); return true; })()`);

    // The side panel first: rows as they always were.
    await show('reminders');
    await until("!!document.querySelector('.rm-item')");
    check('in the side panel, rows stay flat on the panel', await js("getComputedStyle(document.querySelector('.rm-item')).backgroundColor === 'rgba(0, 0, 0, 0)'"));

    await expand(true);
    await until("document.querySelector('.body-row').classList.contains('is-assistant-wide')");
    await delay(700); // the columns trade places
    const bad = [];
    for (const [id, ready] of [['path', '.gp-stop'], ['reminders', '.rm-item'], ['tasks', '.tk-item'], ['edits', '.hx-item'], ['ai', '.hx-item'], ['notes', '.qn-card']]) {
      await show(id);
      await until(`!!document.querySelector('.activity-body ${ready}')`);
      const l = await js(LAYOUT);
      if (!l.spans || l.sideways || l.skew > 4 || l.width > 724) bad.push(`${id} ${JSON.stringify(l)}`);
      await shot(`expanded-${id}`);
    }
    check('expanded, each page scrolls across the panel with its content in one centred column', !bad.length, bad.join('; '));

    await show('edits');
    await until("!!document.querySelector('.hx-day + .hx-item')");
    check('a day’s rows sit together on the raised ground, rounded at the ends', await js(`(() => {
      const first = getComputedStyle(document.querySelector('.hx-day + .hx-item'));
      return first.backgroundColor !== 'rgba(0, 0, 0, 0)' && parseFloat(first.borderTopLeftRadius) > 0;
    })()`));

    await show('ai');
    await until("!!document.querySelector('.hx-chat .hx-head')");
    await js("document.querySelector('.hx-chat .hx-head').click(), true");
    check('an opened chat shows its turns closed, their bodies hidden', await until(`(() => {
      const turns = [...document.querySelectorAll('.hx-chat-turns > .hx-item')];
      return turns.length === 2 && turns.every((t) => getComputedStyle(t.querySelector(':scope > .hx-body')).display === 'none');
    })()`, 3000));

    await show('notes');
    await until("document.querySelectorAll('.qn-card').length === 3");
    check('quick notes stand in rows of cards', await js("getComputedStyle(document.querySelector('.qn-list')).gridTemplateColumns.split(' ').length > 1"));
    // Third (first in the list, newest) dragged onto the right half of Second lands after it.
    const order = () => js("[...document.querySelectorAll('.qn-card .qn-text')].map((t) => t.textContent.trim()).join(',')");
    const before = await order();
    await js(`(() => {
      const cards = [...document.querySelectorAll('.qn-card')], [from, onto] = [cards[0], cards[1]], r = onto.getBoundingClientRect();
      const data = new DataTransfer(), at = { clientX: r.right - 8, clientY: r.top + r.height / 2, bubbles: true, cancelable: true, dataTransfer: data };
      from.dispatchEvent(new DragEvent('dragstart', at));
      onto.dispatchEvent(new DragEvent('dragover', at));
      onto.dispatchEvent(new DragEvent('drop', at));
      from.dispatchEvent(new DragEvent('dragend', at));
      return true;
    })()`);
    check('a note dropped on the right half of another lands after it', await until(`${JSON.stringify(before.split(',').slice(1, 2).concat(before.split(',')[0], before.split(',').slice(2)).join(','))} === [...document.querySelectorAll('.qn-card .qn-text')].map((t) => t.textContent.trim()).join(',')`, 3000), `${before} → ${await order()}`);
    await shot('expanded-notes-dragged');

    const errors = output.split('\n').filter((l) => /\[renderer:error\]|Uncaught/.test(l));
    check('no renderer errors', !errors.length, errors.join(' | ').slice(0, 300));
    s.close();
  } catch (error) {
    check('the run finished', false, error.message);
  } finally {
    await fsp.writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
    await quit();
    await fsp.rm(base, { recursive: true, force: true });
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed`);
    process.exit(failed ? 1 : 0);
  }
}

run().catch((error) => { console.error(error); process.exit(1); });
