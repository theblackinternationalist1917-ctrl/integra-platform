'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parse } = require('../src/main/plugins/manifest');
const { PluginHost } = require('../src/main/plugins/host');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'plugins-'));
const make = (dir, id, extra = {}, main = '') => {
  const root = path.join(dir, id); fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'plugin.json'), JSON.stringify({ id, name: id, version: '1.0.0', main: main ? 'main.js' : undefined, ...extra }));
  if (main) fs.writeFileSync(path.join(root, 'main.js'), main);
  return root;
};
const host = (dirs, extra = {}) => new PluginHost({ dirs, dataDir: path.join(tmp(), 'data'), stateFile: path.join(tmp(), 'state.json'), vault: () => ({ read: async p => `note:${p}` }), ...extra }).scan();

test('a manifest must name itself like its folder and ask only for known permissions', () => {
  assert.equal(parse('{"id":"abc","name":"A","version":"1.0.0"}', 'abc').id, 'abc');
  assert.throws(() => parse('{"id":"abc","name":"A","version":"1.0.0"}', 'other'), /folder name/);
  assert.throws(() => parse('{"id":"abc","name":"A","version":"1.0.0","permissions":["root"]}', 'abc'), /unknown permission/);
  assert.throws(() => parse('{"id":"abc","name":"A","version":"1.0.0","main":"../x.js"}', 'abc'), /plain relative file/);
  assert.throws(() => parse('nope', 'abc'), /valid JSON/);
});

test('plugins start only when enabled, and a broken one is listed with its error', async () => {
  const dir = tmp();
  make(dir, 'quiet', {}, "exports.activate = c => c.handle('hi', n => `hi ${n}`);");
  make(dir, 'boom', { defaultEnabled: true }, "exports.activate = () => { throw new Error('bad start'); };");
  fs.mkdirSync(path.join(dir, 'broken')); fs.writeFileSync(path.join(dir, 'broken', 'plugin.json'), '{');
  const h = host([dir]); await h.start();
  const list = Object.fromEntries(h.list().map(p => [p.id, p]));
  assert.equal(list.quiet.enabled, false);
  await assert.rejects(h.invoke('quiet', 'hi', ['x']), /no "hi"/);
  assert.match(list.broken.error, /valid JSON/);
  assert.equal(list.boom.error, 'bad start');
  await h.setEnabled('quiet', true);
  assert.equal(await h.invoke('quiet', 'hi', ['there']), 'hi there');
  await h.setEnabled('quiet', false);
  await assert.rejects(h.invoke('quiet', 'hi', []), /no "hi"/);
});

test('the host hands a plugin only the permissions its manifest declares', async () => {
  const dir = tmp();
  make(dir, 'reader', { permissions: ['vault.read'], defaultEnabled: true }, "exports.activate = c => { c.handle('read', p => c.vault.read(p)); c.handle('write', () => c.vault.write('a', 'b')); c.handle('dir', () => c.dataDir); };");
  const h = host([dir]); await h.start();
  assert.equal(await h.invoke('reader', 'read', ['n.md']), 'note:n.md');
  await assert.rejects(h.invoke('reader', 'write', []), /vault\.write/);
  assert.equal(await h.invoke('reader', 'dir', []), null);
});

test('an installed plugin replaces a bundled one with the same id; files never leave the folder', () => {
  const bundled = tmp(), installed = tmp();
  make(bundled, 'same', { version: '1.0.0', defaultEnabled: true }); make(installed, 'same', { version: '2.0.0', defaultEnabled: true });
  fs.writeFileSync(path.join(installed, 'same', 'a.js'), 'x'); fs.writeFileSync(path.join(installed, 'secret.txt'), 'no');
  const h = host([bundled, installed]);
  assert.equal(h.list()[0].version, '2.0.0');
  assert.ok(h.fileFor('same', 'a.js'));
  assert.equal(h.fileFor('same', '../secret.txt'), null);
  assert.equal(h.fileFor('missing', 'a.js'), null);
});

test('read aloud: markdown becomes speakable chunks that know where they came from', async () => {
  const { chunks, chunkAt, noteChunks, speakable } = await import('../plugins/read-aloud/text.js');
  assert.equal(speakable('See [[Other note|the other one]] and [a link](https://x.y) at https://example.com/a.'), 'See the other one and a link at link.');
  const md = '---\ntitle: x\n---\n# Heading\n\nFirst **bold** sentence. Second sentence here that is long enough to stand a while by itself.\n\n```js\ncode();\n```\n\n- item one\n- [x] item two\n';
  const list = chunks(md);
  const spoken = list.map(c => c.text).join(' | ');
  assert.ok(!/code\(\)|title|---|\*\*/.test(spoken), spoken);
  assert.equal(list[0].text, 'Heading.');
  assert.ok(list.some(c => c.text === 'item two.'));
  assert.equal(list[chunkAt(list, md.indexOf('item one'))].text, 'item one.');
  assert.ok(chunks('word, '.repeat(200)).every(c => c.text.length <= 400));
  const note = 'First paragraph\ncontinues here.\n# Heading\n\nNext paragraph.';
  const [paragraph, heading] = chunks(note);
  assert.equal(note.slice(paragraph.start, paragraph.end), 'First paragraph\ncontinues here.');
  assert.equal(note.slice(heading.start, heading.end), '# Heading');
  const [selection] = noteChunks({ text: note, selection: 'continues', selectionStart: note.indexOf('continues') });
  assert.equal(selection.text, 'continues');
  assert.equal(selection.start, paragraph.start);
  assert.equal(selection.end, paragraph.end);
});

test('read aloud preserves amounts, table headers, and authored visual descriptions', async () => {
  const { blocks, chunks, speakable } = await import('../plugins/read-aloud/text.js');
  assert.equal(speakable('The price changed from $12 to $18.'), 'The price changed from $12 to $18.');
  assert.equal(speakable('The area is $x^2$.'), 'The area is formula.');
  const note = [
    'Day | Visits | Note', '--- | ---: | ---', 'Tuesday | 25 | `a|b`', 'Wednesday | 12 | late\\|entry', '',
    '![The highest bar is Tuesday.](visits.png)', '![[diagram.svg|200x180]]', '',
    '```mermaid', 'flowchart LR', 'accTitle: Returns', 'accDescr {', '  Late returns trigger a notice.', '}', 'A --> B', '```',
    '```js', 'const hidden = 1;', '```', '', '[^1]: Count first visits only.', 'Next paragraph.',
  ].join('\n');
  assert.deepEqual(blocks(note).map(({ text, kind }) => [text, kind]), [
    ['Table. Columns: Day, Visits, Note.', 'table'],
    ['Day, Tuesday. Visits, 25. Note, a|b.', 'table'],
    ['Day, Wednesday. Visits, 12. Note, late|entry. End of table.', 'table'],
    ['Image description. The highest bar is Tuesday. End of description.', 'image'],
    ['Diagram description. Returns. Late returns trigger a notice. End of description.', 'image'],
    ['Footnote 1. Count first visits only. End of footnote.', 'footnote'],
    ['Next paragraph.', undefined],
  ]);
  assert.ok(chunks(note).filter(chunk => chunk.kind === 'table').every(chunk => chunk.group === 0));
});

test('read aloud main: a voice is only used once its files are there, and the worker is reused', async () => {
  const dir = tmp(); const handlers = new Map(); const sent = []; let spawned = 0;
  const spawn = () => { spawned++; let fn; return { send: m => { sent.push(m); setImmediate(() => fn({ id: m.id, rate: 24000, pcm: 'AAA=' })); }, on: f => { fn = f; setImmediate(() => f({ ready: true })); }, kill() {} }; };
  const root = path.resolve(__dirname, '../plugins/read-aloud');
  const ctx = { root, dataDir: dir, platform: 'darwin', handle: (c, f) => handlers.set(c, f), emit() {}, onDispose() {} };
  require('../plugins/read-aloud/main').activate(ctx, { spawn });
  const status = await handlers.get('status')();
  assert.equal(status.engines.natural.installed, false);
  assert.ok(status.engines.natural.voices.length >= 8 && status.engines.light.voices.length === 8);
  await assert.rejects(handlers.get('synth')('Hello there.', 'af_heart', 1), /Download this voice first/);
  await assert.rejects(handlers.get('synth')('   ', 'af_heart', 1), /Nothing to read/);
  // pretend the light voice is installed (right sizes): synthesis goes to one worker, with the engine and a plain voice name.
  const kitten = require('../plugins/read-aloud/models').KITTEN.files[0];
  const target = path.join(dir, 'models', 'kitten', kitten.path); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.closeSync(fs.openSync(target, 'w')); fs.truncateSync(target, kitten.bytes);
  if (fs.existsSync(path.join(root, 'runtime', 'node_modules', 'onnxruntime-node'))) {
    await handlers.get('synth')('Hello there.', 'k:expr-voice-5-f', 9);
    await handlers.get('synth')('Again.', 'k:expr-voice-5-f', 0.1);
    assert.equal(spawned, 1);
    assert.deepEqual([sent[0].engine, sent[0].voice, sent[0].speed, sent[1].speed], ['light', 'expr-voice-5-f', 2, 0.6]);
  }
});

test('optional plugins stay out of the installers and package on their own', () => {
  const { shipped, OPTIONAL_PLUGINS } = require('../scripts/package-common');
  const root = path.resolve(__dirname, '..');
  assert.ok(OPTIONAL_PLUGINS.includes('read-aloud'));
  assert.equal(shipped(path.join(root, 'plugins/read-aloud')), false);
  assert.equal(shipped(path.join(root, 'plugins/read-aloud/runtime/bin/worker.cjs')), false);
  assert.equal(shipped(path.join(root, 'plugins/goals')) || !fs.existsSync(path.join(root, 'plugins/goals')), true);
  assert.equal(shipped(path.join(root, 'src/main/plugins/host.js')), true);
  // the copy the packagers make has no Read aloud in it
  const app = tmp(); fs.cpSync(path.join(root, 'plugins'), path.join(app, 'plugins'), { recursive: true, filter: shipped });
  assert.equal(fs.existsSync(path.join(app, 'plugins/read-aloud')), false);
});
