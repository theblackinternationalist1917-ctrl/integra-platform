// Lazy, read-only first-page previews. They never create import tokens or fetch remote images.
import { el } from './networkElements.js';
import { networkIcon } from './networkIcons.js';
import { loadPdf, pdfDocumentOptions } from './pdfText.js';

export function galleryPreviews(api, network) {
  let destroyed = false, running = 0;
  const jobs = [], pending = new Map();
  function paper(frame, title, text) {
    const page = el('span', 'net-cover-paper');
    page.append(el('b', null, title));
    for (const line of String(text || '').split(/\n+/).filter(line => line.trim() && line.replace(/^#+\s*/, '').trim() !== title).slice(0, 22)) {
      page.append(el('span', /^#{1,4}\s/.test(line) ? 'net-cover-heading' : '', line.replace(/^#+\s*/, '').slice(0, 260)));
    }
    frame.replaceChildren(page);
  }
  async function draw({ frame, item }) {
    try {
      const data = await api.preview(network, item.id, { thumbnail: true });
      if (destroyed || !frame.isConnected) return;
      if (data.locked) { frame.dataset.locked = 'true'; return; }
      const files = data.files || [], file = files.find(f => ['markdown', 'text', 'image', 'pdf'].includes(f.type));
      if (!file) return;
      if (file.type === 'image') {
        const image = el('img'); image.alt = ''; image.src = `data:${file.mime};base64,${file.base64}`; frame.replaceChildren(image);
      } else if (file.type === 'pdf') {
        const lib = await loadPdf(); if (destroyed || !frame.isConnected) return;
        const bytes = Uint8Array.from(atob(file.base64), ch => ch.charCodeAt(0));
        const task = lib.getDocument({ ...pdfDocumentOptions({ pdfFile: { asset: api.pdfAsset } }, bytes), verbosity: 0 });
        try {
          const pdf = await task.promise, page = await pdf.getPage(1);
          if (destroyed || !frame.isConnected) return;
          const natural = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: 360 / natural.width });
          const canvas = el('canvas'); canvas.width = viewport.width; canvas.height = viewport.height;
          await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
          if (!destroyed && frame.isConnected) frame.replaceChildren(canvas);
        } finally { await task.destroy(); }
      } else paper(frame, item.title, file.text);
    } catch { /* Keep the honest title/type fallback; the reader reports detailed failures. */ }
  }
  function pump() {
    while (!destroyed && running < 2 && jobs.length) {
      const job = jobs.shift(); running++;
      draw(job).finally(() => { running--; pump(); });
    }
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      observer.unobserve(entry.target); const job = pending.get(entry.target); pending.delete(entry.target);
      if (job) jobs.push(job);
    }
    pump();
  }, { rootMargin: '100px' });
  return {
    cover(item, glyph) {
      const frame = el('span', 'net-card-cover'); frame.setAttribute('aria-hidden', 'true');
      if (item.body || item.preview) paper(frame, item.title, item.preview || item.body);
      else { const fallback = el('span', 'net-cover-fallback'); fallback.append(networkIcon(glyph), el('span', null, item.title)); frame.append(fallback); }
      pending.set(frame, { frame, item }); observer.observe(frame); return frame;
    },
    destroy() { destroyed = true; jobs.length = 0; pending.clear(); observer.disconnect(); },
  };
}
