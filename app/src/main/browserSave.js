'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {makePrivate}=require('./privateAcl');
const { capture, assertCurrent } = require('./vaultBoundary');
const { writeGuard } = require('./writeGuard');
const files = require('./vaultFiles');

const SEALED_FOLDER = 'Saved from the web';
const safeName = name => String(name || 'Web page').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/g, '').slice(0, 100) || 'Web page';
function relativeFolder(root, selected) {
  const rel = path.relative(root, selected);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error('Choose a folder inside the current vault');
  return rel.split(path.sep).join('/');
}
function formatting(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) input = {};
  const pick = (key, values, fallback) => {
    if (input[key] === undefined) return fallback;
    if (!values.includes(input[key])) throw new Error(`Invalid ${key}`);
    return input[key];
  };
  return { paper: pick('paper', ['A4', 'Letter', 'Legal'], 'A4'), orientation: pick('orientation', ['portrait', 'landscape'], 'portrait'),
    margin: pick('margin', ['normal', 'narrow', 'wide'], 'normal'), background: pick('background', [true, false], true),
    headings: pick('headings', ['atx', 'setext'], 'atx'), code: pick('code', ['fenced', 'indented'], 'fenced'),
    images: pick('images', [true, false], true), source: pick('source', [true, false], true) };
}
function browserSave({ vault, getWindow, contents, session, saveFolder = async () => '', onClip = null }) {
  const { dialog } = require('electron');
  let busy = false, pending, active;
  const onDownload = (event, item, source) => {
    if (!pending || source !== contents || item.getURLChain()[0] !== pending.url) { event.preventDefault(); return; }
    const job = pending; pending = null; active = job;
    item.setSavePath(job.target);
    const cancel = () => {
      try { assertCurrent(vault, job.owner); job.guard(); } catch { item.cancel(); }
      if (item.getReceivedBytes() > 1024 ** 3) item.cancel();
    };
    item.on('updated', cancel);
    item.once('done', (_e, state) => {
      active = null;
      item.removeListener('updated', cancel);
      clearTimeout(job.timer);
      if (state === 'completed') job.resolve(); else job.reject(new Error('Download cancelled or interrupted'));
    });
    job.cancel = () => item.cancel();
  };
  session.on('will-download', onDownload);
  contents.once('destroyed', () => {
    session.removeListener('will-download', onDownload);
    const job = active || pending;
    if (job) { clearTimeout(job.timer); job.cancel?.(); job.reject(new Error('Browser closed')); }
  });
  async function save(kind, input) {
    if (busy) throw new Error('A browser save is already in progress');
    busy = true;
    let temp;
    try {
      const options = formatting(input);
      const owner = capture(vault), url = contents.getURL(), title = contents.getTitle();
      let download;
      if (kind === 'download') {
        download = new URL(String(typeof input === 'string' ? input : input?.url));
        if (!['https:', 'http:'].includes(download.protocol) || download.username || download.password) throw new Error('Enter a direct HTTP or HTTPS file URL');
      } else if (!/^https?:/.test(url)) throw new Error('Open a web page first');
      // The folder from Settings, unless the person asked to choose; with none, a sealed vault (no folder on disk to
      // point the chooser at) saves to one folder, moved from the tree, and a plain vault asks.
      const preset = input?.folder === 'choose' ? '' : await saveFolder();
      let folder = preset || SEALED_FOLDER;
      if (!preset && !vault.sealed) {
        const root = vault.plainRoot();
        const picked = await dialog.showOpenDialog(getWindow(), { title: 'Choose a destination folder in this vault', defaultPath: root, properties: ['openDirectory', 'createDirectory'] });
        assertCurrent(vault, owner);
        if (picked.canceled || !picked.filePaths[0]) return null;
        const selected = await fs.realpath(picked.filePaths[0]);
        folder = relativeFolder(await fs.realpath(root), selected);
      }
      vault.checkPath(folder || '.');
      const name = kind === 'download' ? safeName(decodeURIComponent(path.posix.basename(download.pathname)) || 'Download') : safeName(title) + (kind === 'pdf' ? '.pdf' : '.md');
      const target = await files.freeName(vault, folder, name);
      const guard = writeGuard(vault, target, { create: true, metadata: true, tree: true });
      assertCurrent(vault, owner); guard();
      if (vault.sealed || preset) await vault.mkdirp(folder);
      temp = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-browser-save-'));
      await makePrivate(temp);
      const staged = path.join(temp, path.basename(target));
      if (kind === 'download') {
        await new Promise((resolve, reject) => {
          const job = { url: download.href, target: staged, owner, guard, resolve, reject };
          job.timer = setTimeout(() => { if (pending === job) pending = null; job.cancel?.(); reject(new Error('Download timed out')); }, 10 * 60 * 1000);
          pending = job;
          try { contents.downloadURL(download.href); } catch (error) { pending = null; clearTimeout(job.timer); reject(error); }
        });
      } else if (kind === 'pdf') {
        const bytes = await contents.printToPDF({ pageSize: options.paper, landscape: options.orientation === 'landscape', printBackground: options.background, preferCSSPageSize: false, margins: Object.fromEntries(['top', 'bottom', 'left', 'right'].map(edge => [edge, { normal: 0.6, narrow: 0.25, wide: 1 }[options.margin]])) });
        if (bytes.length > 100 * 1024 ** 2) throw new Error('Page PDF is too large');
        await fs.writeFile(staged, bytes, { mode: 0o600 });
      } else {
        const html = await contents.executeJavaScript(`(() => {
          const node = (document.querySelector('article') || document.querySelector('main') || document.body).cloneNode(true);
          for (const e of node.querySelectorAll('script,style,noscript,nav,form,iframe')) e.remove();
          for (const e of node.querySelectorAll('[href],[src]')) for (const attr of ['href','src']) {
            const value = e.getAttribute(attr); if (!value) continue;
            try { const u = new URL(value, document.baseURI); if (['http:','https:'].includes(u.protocol)) e.setAttribute(attr,u.href); else e.removeAttribute(attr); } catch { e.removeAttribute(attr); }
          }
          const html = node.outerHTML; if (html.length > 5000000) throw new Error('Page is too large'); return html;
        })()`);
        const Turndown = require('turndown');
        const converter = new Turndown({ headingStyle: options.headings, codeBlockStyle: options.code });
        converter.remove(['script', 'style', 'iframe', 'form', 'button', 'input']);
        if (!options.images) converter.addRule('omitImages', { filter: 'img', replacement: () => '' });
        const text = converter.turndown(html);
        await fs.writeFile(staged, `${options.source ? `Source: <${url}>\n\n` : ''}${text}\n`, { mode: 0o600 });
        if (typeof onClip === 'function') {
          Promise.resolve(onClip({ url, title, text, html })).catch(() => {});
        }
      }
      assertCurrent(vault, owner); guard();
      if (kind !== 'download' && contents.getURL() !== url) throw new Error('Page changed while saving; try again');
      const imported = await files.importFiles(vault, [staged], folder);
      getWindow()?.webContents.send('vault:changed');
      return imported[0];
    } finally { pending = null; busy = false; if (temp) await fs.rm(temp, { recursive: true, force: true }); }
  }
  return { save };
}
module.exports = { browserSave, safeName, relativeFolder, formatting };
