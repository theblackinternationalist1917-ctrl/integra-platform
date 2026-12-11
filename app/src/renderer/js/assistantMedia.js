/* Media is served by Integra after retrieval. Markdown never starts arbitrary remote requests. */
const TYPES = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', avif: 'image', svg: 'image', bmp: 'image',
  mp3: 'audio', m4a: 'audio', aac: 'audio', wav: 'audio', ogg: 'audio', oga: 'audio', opus: 'audio', flac: 'audio', weba: 'audio',
  mp4: 'video', m4v: 'video', webm: 'video', mov: 'video', ogv: 'video',
};

export function mediaSource(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\u0000-\u001f\\]/.test(value)) return null;
  let source = value;
  if (!source.includes('://')) {
    if (source.startsWith('/') || source.split('/').some(part => part === '..' || part === '.') || /^[a-z]+:/i.test(source)) return null;
    source = 'integra-media://vault/' + source.split('/').map(encodeURIComponent).join('/');
  }
  let url;
  try {
    if (decodeURIComponent(source).split('/').some(part => part === '..' || part === '.')) return null;
    url = new URL(source);
  } catch { return null; }
  if (url.protocol !== 'integra-media:' || !['vault', 'assistant'].includes(url.hostname) || url.port || url.username || url.password || url.search || url.hash) return null;
  let path;
  try { path = decodeURIComponent(url.pathname).slice(1); } catch { return null; }
  if (!path || path.split('/').some(part => part === '..' || part === '.') || /[\u0000-\u001f\\]/.test(path)) return null;
  if (url.hostname === 'assistant' && !/^[a-f0-9]{64}\.[a-z0-9]+$/.test(path)) return null;
  const kind = TYPES[path.split('.').at(-1).toLowerCase()];
  return kind ? { kind, url: url.href } : null;
}

export function mediaTree(value, caption = '') {
  const media = mediaSource(value);
  if (!media) return null;
  const label = String(caption || media.kind).slice(0, 500);
  const attrs = media.kind === 'image'
    ? { src: media.url, alt: label, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' }
    : { src: media.url, controls: '', preload: 'none', 'aria-label': label, ...(media.kind === 'video' ? { playsinline: '' } : {}) };
  return { tag: 'span', attrs: { class: 'chat-media', role: 'figure', 'aria-label': label }, children: [
    { tag: media.kind === 'image' ? 'img' : media.kind, attrs, children: [] },
    { tag: 'span', attrs: { class: 'chat-media-caption' }, children: [{ text: label }] },
  ] };
}

export function mediaFallback(element) {
  if (!['IMG', 'AUDIO', 'VIDEO'].includes(element.tagName)) return;
  element.addEventListener('error', () => {
    element.hidden = true;
    const caption = element.parentElement?.querySelector('.chat-media-caption');
    if (caption) caption.textContent = 'Preview unavailable · ' + caption.textContent;
  }, { once: true });
}

export function renderMedia(src, caption) {
  const tree = mediaTree(src, caption);
  if (!tree) {
    const fallback = document.createElement('span'); fallback.textContent = 'Media preview unavailable'; return fallback;
  }
  const make = node => {
    if ('text' in node) return document.createTextNode(node.text);
    const el = document.createElement(node.tag);
    for (const [key, value] of Object.entries(node.attrs || {})) el.setAttribute(key, value);
    for (const child of node.children || []) el.append(make(child));
    mediaFallback(el); return el;
  };
  return make(tree);
}
