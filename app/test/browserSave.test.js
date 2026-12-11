'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const { relativeFolder } = require('../src/main/browserSave');
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'browser-save-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'Research'));
  const vault = { root, plainRoot: () => root, checkPath(p) { return this.resolve(p) && p; }, generation: 1, isOpen: true, assertReadable() {}, assertWritable() { return { policyHash: 'one' }; }, resolve(p) { relativeFolder(root, path.resolve(root, p)); return path.resolve(root, p); },
    exists: p => fs.access(path.resolve(root, p)).then(() => true, () => false), importFrom: (src, rel) => fs.cp(src, path.resolve(root, rel), { recursive: true, errorOnExist: true, force: false }) };
  let selected = path.join(root, 'Research');
  const contents = new EventEmitter(); contents.getURL = () => 'https://example.org/article'; contents.getTitle = () => 'An article'; contents.printToPDF = async () => Buffer.from('%PDF-test');
  const file = path.resolve(__dirname, '../src/main/browserSave.js'), local = createRequire(file), module = { exports: {} };
  vm.runInNewContext(await fs.readFile(file, 'utf8'), { module, exports: module.exports, URL, Buffer, setTimeout, clearTimeout, require: name => name === 'electron' ? { dialog: { showOpenDialog: async () => ({ canceled: !selected, filePaths: selected ? [selected] : [] }) } } : local(name) });
  const session = new EventEmitter();
  const saver = module.exports.browserSave({ vault, contents, session, getWindow: () => ({ webContents: { send() {} } }) });
  return { root, vault, contents, saver, session, select: value => { selected = value; } };
}
test('page PDF saves into the selected folder without replacing an existing file', async t => {
  const f = await fixture(t);
  assert.equal(await f.saver.save('pdf'), 'Research/An article.pdf');
  assert.equal(await f.saver.save('pdf'), 'Research/An article 2.pdf');
  assert.equal(await fs.readFile(path.join(f.root, 'Research/An article.pdf'), 'utf8'), '%PDF-test');
});
test('external folder, cancellation and vault changes cannot publish a page', async t => {
  const f = await fixture(t);
  f.select(path.dirname(f.root)); await assert.rejects(f.saver.save('pdf'), /inside/);
  f.select(null); assert.equal(await f.saver.save('pdf'), null);
  f.select(path.join(f.root, 'Research'));
  f.contents.printToPDF = async () => { f.vault.generation++; return Buffer.from('pdf'); };
  await assert.rejects(f.saver.save('pdf'), /Vault changed/);
  assert.deepEqual(await fs.readdir(path.join(f.root, 'Research')), []);
});
test('downloader refuses executable URL schemes before choosing a destination', async t => {
  const f = await fixture(t);
  await assert.rejects(f.saver.save('download', 'file:///etc/passwd'), /HTTP/);
  await assert.rejects(f.saver.save('download', 'javascript:alert(1)'), /HTTP/);
});

test('PDF options reach Chromium and Markdown options affect saved content', async t => {
  const f = await fixture(t); let pdfOptions;
  f.contents.printToPDF = async options => { pdfOptions = options; return Buffer.from('pdf'); };
  await f.saver.save('pdf', { paper: 'Letter', orientation: 'landscape', margin: 'wide', background: false });
  assert.equal(pdfOptions.pageSize, 'Letter'); assert.equal(pdfOptions.landscape, true);
  assert.equal(pdfOptions.printBackground, false); assert.equal(pdfOptions.margins.top, 1);
  f.contents.executeJavaScript = async () => '<h1>Article</h1><p>Body<img src="https://example.org/a.png"></p>';
  const file = await f.saver.save('markdown', { headings: 'setext', images: false, source: false });
  const text = await fs.readFile(path.join(f.root, file), 'utf8');
  assert.match(text, /Article\n=+/); assert.match(text, /Body/);
  assert.doesNotMatch(text, /Source:|!\[/);
  await assert.rejects(f.saver.save('pdf', { paper: 'wrong' }), /Invalid paper/);
});
test('a completed direct video is imported from private staging into the selected folder', async t => {
  const f = await fixture(t); let staged;
  f.contents.downloadURL = url => {
    const item = new EventEmitter();
    item.getURLChain = () => [url]; item.setSavePath = target => { staged = target; };
    f.session.emit('will-download', { preventDefault() { assert.fail('authorized download rejected'); } }, item, f.contents);
    fs.writeFile(staged, 'video bytes').then(() => item.emit('done', {}, 'completed'));
  };
  const file = await f.saver.save('download', { url: 'https://example.org/video.mp4' });
  assert.equal(file, 'Research/video.mp4');
  assert.equal(await fs.readFile(path.join(f.root, file), 'utf8'), 'video bytes');
  await assert.rejects(fs.access(staged));
});
test('a sealed vault has no folder to choose: saves go to one folder made for them', async t => {
  const f = await fixture(t);
  f.vault.sealed = {}; f.vault.plainRoot = () => null;
  f.vault.mkdirp = p => fs.mkdir(path.join(f.root, p), { recursive: true });
  f.select(null); // a chooser would cancel; none is shown
  assert.equal(await f.saver.save('pdf'), 'Saved from the web/An article.pdf');
});
