import { el, button, field } from './networkElements.js';
import { networkIcon } from './networkIcons.js';
import { KIND } from './networkPlaces.js';
import { renderMarkdown } from './chatMarkdown.js';
import { loadPdf, pdfDocumentOptions } from './pdfText.js';
// What a preview opens on: the shallowest note, a read-me or index before others.
const named = f => /^(read ?me|index|start|welcome|overview)\b/i.test(f.path.split('/').at(-1)) ? 0 : 1;
const opening = files => files.filter(f => f.type === 'markdown' || /\.(md|markdown)$/i.test(f.path)).sort((a, b) => a.path.split('/').length - b.path.split('/').length || named(a) - named(b) || a.path.localeCompare(b.path))[0];
const size = n => n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`;

/** A read-only preview. Import is a separate, explicit action after the content is visible. */
export function networkPreview({ host, api, network, item, back, backLabel = 'Back', notify = () => {}, manage = [] }) {
  const root = el('section', 'net-preview'), head = el('header', 'net-preview-head');
  const title = el('div'), eyebrow = el('span', 'net-preview-eyebrow', KIND[item.kind] || 'File'); title.append(eyebrow, el('h2', null, item.title));
  const out = button('', back, 'net-back'); out.append(networkIcon('back'), el('span', null, backLabel)); head.append(out, title);
  const actions = el('div', 'net-preview-actions'), status = el('p', 'net-preview-status'); status.setAttribute('role', 'status');
  const layout = el('div', 'net-preview-layout'), tree = el('nav', 'net-preview-tree'), stage = el('div', 'net-preview-stage');
  tree.setAttribute('aria-label', 'Files'); layout.append(tree, stage); root.append(head, actions, status, layout); host.replaceChildren(root);
  let destroyed = false, fileTicket = 0, loading = null, pdf = null, renderTask = null;
  const say = text => { status.textContent = text || ''; };
  async function releasePdf() { renderTask?.cancel(); renderTask = null; await pdf?.destroy().catch(() => {}); pdf = null; loading?.destroy().catch(() => {}); loading = null; }
  let revision = item.revision;
  async function showFile(file) {
    const mine = ++fileTicket; await releasePdf();
    if (destroyed || mine !== fileTicket) return;
    stage.replaceChildren();
    if (file.type === 'pending') {
      // A template on demand: this one file comes over now, from whichever member has it.
      stage.append(el('p', 'net-preview-loading', `Fetching ${file.path.split('/').at(-1)}…`));
      const loaded = await api.previewFile(network, item.id, { path: file.path, revision });
      if (destroyed || mine !== fileTicket) return;
      Object.assign(file, loaded); stage.replaceChildren();
    }
    for (const entry of tree.querySelectorAll('button')) entry.setAttribute('aria-current', String(entry.dataset.path === file.path));
    const bar = el('div', 'net-preview-filebar'); bar.append(el('span', null, file.path), el('span', null, size(file.bytes))); stage.append(bar);
    if (file.type === 'markdown') {
      const page = el('article', 'net-preview-prose'); renderMarkdown(page, file.text); page.addEventListener('click', e => { if (e.target.closest('a')) e.preventDefault(); }); stage.append(page);
    } else if (file.type === 'text') stage.append(el('pre', 'net-preview-text', file.text));
    else if (file.type === 'image') { const img = el('img', 'net-preview-image'); img.alt = file.path; img.src = `data:${file.mime};base64,${file.base64}`; stage.append(img); }
    else if (file.type === 'pdf') {
      const lib = await loadPdf(); if (destroyed || mine !== fileTicket) return;
      const bytes = Uint8Array.from(atob(file.base64), ch => ch.charCodeAt(0));
      loading = lib.getDocument({ ...pdfDocumentOptions({ pdfFile: { asset: api.pdfAsset } }, bytes), enableXfa: false, verbosity: 0 });
      const document = await loading.promise;
      if (destroyed || mine !== fileTicket) { await document.destroy(); return; }
      pdf = document; let page = 1;
      const controls = el('div', 'net-preview-pdf-controls'), count = el('span'), canvas = el('canvas', 'net-preview-pdf');
      const draw = async () => {
        count.textContent = `${page} / ${document.numPages}`; previous.disabled = page === 1; next.disabled = page === document.numPages;
        renderTask?.cancel(); const current = page, sheet = await document.getPage(current);
        if (destroyed || mine !== fileTicket || current !== page) return;
        const initial = sheet.getViewport({ scale: 1 }), width = Math.max(180, Math.min(stage.clientWidth - 36, 900));
        const viewport = sheet.getViewport({ scale: width / initial.width }); canvas.width = viewport.width; canvas.height = viewport.height;
        renderTask = sheet.render({ canvasContext: canvas.getContext('2d'), viewport });
        try { await renderTask.promise; } catch (e) { if (e.name !== 'RenderingCancelledException') throw e; }
      };
      const previous = button('←', () => { page--; draw().catch(e => say(e.message)); }); previous.setAttribute('aria-label', 'Previous page');
      const next = button('→', () => { page++; draw().catch(e => say(e.message)); }); next.setAttribute('aria-label', 'Next page');
      controls.append(previous, count, next); stage.append(controls, canvas); await draw();
    } else { const fileIcon = el('div', 'net-preview-binary'); fileIcon.append(networkIcon('work'), el('strong', null, file.path), el('span', null, size(file.bytes))); stage.append(fileIcon); }
  }
  function fileTree(files) {
    tree.replaceChildren(); const folders = new Map([['', tree]]);
    for (const file of files) {
      const parts = file.path.split('/'); let prefix = '', parent = tree;
      for (const part of parts.slice(0, -1)) {
        prefix = prefix ? `${prefix}/${part}` : part;
        if (!folders.has(prefix)) { const folder = el('details', 'net-preview-folder'); folder.open = true; folder.append(el('summary', null, part)); const children = el('div'); folder.append(children); parent.append(folder); folders.set(prefix, children); }
        parent = folders.get(prefix);
      }
      const entry = button('', () => showFile(file).catch(e => say(e.message))); entry.dataset.path = file.path;
      entry.append(networkIcon(/\.pdf$/i.test(file.path) ? 'core' : 'work'), el('span', null, parts.at(-1))); parent.append(entry);
    }
  }
  async function load(input = {}) {
    say('Loading…'); actions.replaceChildren(); tree.replaceChildren(); stage.replaceChildren();
    const data = await api.preview(network, item.id, input); if (destroyed || !root.isConnected) return;
    say(''); revision = data.revision ?? revision;
    if (item.files.length) actions.append(button('Download', async () => { try { await api.export(network, item.id); } catch (e) { say(e.message); } }));
    for (const action of manage) actions.append(button(action.label, action.run));
    if (data.locked) {
      const form = el('form', 'net-preview-unlock'), passphrase = field('Passphrase', { type: 'password', max: 1024 });
      const unlock = el('button', 'net-primary', 'Unlock preview'); unlock.type = 'submit'; form.append(passphrase.wrapper, unlock); stage.append(form);
      form.addEventListener('submit', e => { e.preventDefault(); unlock.disabled = true; load({ passphrase: passphrase.input.value }).catch(error => { stage.replaceChildren(form); say(error.message); unlock.disabled = false; }); }); return;
    }
    if (data.token) {
      const add = button(`Add to ${data.localVault}`, async () => {
        add.disabled = true; if (data.template) add.textContent = `Fetching ${data.template.files} files…`;
        try { const result = await api.addToVault(data.token); add.textContent = `Added to ${result.vault}`; notify(`${result.files} ${result.files === 1 ? 'file' : 'files'} added`); }
        catch (e) { say(e.message); add.disabled = false; add.textContent = `Add to ${data.localVault}`; }
      }, 'net-primary'); actions.prepend(add);
    }
    if (data.template) eyebrow.replaceChildren(`${KIND[item.kind]} · `, el('span', 'net-preview-size', `${data.template.files} ${data.template.files === 1 ? 'file' : 'files'} · ${size(data.template.bytes)}`));
    if (data.body) { const description = el('div', 'net-preview-description'); renderMarkdown(description, data.body); actions.after(description); }
    fileTree(data.files);
    tree.hidden = data.files.length < 2;
    if (data.files.length) await showFile(opening(data.files) || data.files[0]);
    else if (item.body) { const page = el('article', 'net-preview-prose'); renderMarkdown(page, item.body); stage.append(page); }
  }
  load().catch(e => say(e.message));
  return { destroy() { destroyed = true; fileTicket++; releasePdf().catch(() => {}); } };
}
