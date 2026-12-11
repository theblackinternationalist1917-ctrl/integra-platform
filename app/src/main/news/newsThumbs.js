'use strict';
/*
 * Feed thumbnails and site icons (plan 01 §5.4, §5.7, N-a). The page never fetches, so an item's picture reaches it
 * as `integra-news://thumb/<key>` and its site's icon as `integra-news://icon/<key>`, answered here. Only pictures the river was just handed have a key, so the page
 * cannot make main fetch an address of its choosing. Each is fetched like a feed (no cookies, no referrer, local
 * and private addresses refused), decoded and re-encoded as a small JPEG, so the page only decodes our own bytes.
 */
const crypto = require('node:crypto');
const { safeFetch } = require('../net/safeFetch');

const WIDTH = 240;
const ICON = 32;
// A site's icon: the touch icon is a PNG almost everywhere; favicon.ico is the fallback macOS can decode.
const ICON_PATHS = ['/apple-touch-icon.png', '/favicon.ico'];
const KEEP = 400;

function newsThumbs({ allowLocal = false, nativeImage = require('electron').nativeImage } = {}) {
  const known = new Map(); // key -> picture address (or, for an icon, the site's origin), newest last
  const made = new Map(); // key -> Promise<Buffer | null>
  const cap = (map) => { while (map.size > KEEP) map.delete(map.keys().next().value); };

  const remember = (kind, value) => {
    const key = crypto.createHash('sha256').update(`${kind}:${value}`).digest('hex').slice(0, 32);
    known.delete(key); known.set(key, { kind, value }); cap(known);
    return `integra-news://${kind}/${key}`;
  };

  /** The page address for picture `url`, or null when it is not a plain web address. */
  function urlFor(url) {
    return /^https?:\/\//i.test(String(url || '')) ? remember('thumb', url) : null;
  }

  /** The page address for the icon of the site `link` is on, or null. */
  function iconFor(link) {
    try { const { protocol, origin } = new URL(link); return /^https?:$/.test(protocol) ? remember('icon', origin) : null; } catch { return null; }
  }

  async function picture(url) {
    const res = await safeFetch(url, { accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/x-icon,image/vnd.microsoft.icon', allowLocal, maxBytes: 4 * 1024 * 1024, timeout: 10000 });
    if (res.status !== 200 || !/^image\//i.test(res.contentType)) return null;
    const image = nativeImage.createFromBuffer(res.body);
    return image.isEmpty() ? null : image; // SVG and anything else Chromium's decoder in main will not take
  }

  async function make({ kind, value }) {
    if (kind === 'thumb') { const image = await picture(value); return image && (image.getSize().width > WIDTH ? image.resize({ width: WIDTH, quality: 'good' }) : image).toJPEG(80); }
    for (const at of ICON_PATHS) {
      const image = await picture(value + at).catch(() => null);
      if (image) return image.resize({ width: ICON, height: ICON, quality: 'best' }).toPNG();
    }
    return null;
  }

  /** For `protocol.handle('integra-news', …)`. */
  async function handle(request) {
    const [, kind, key] = /^integra-news:\/\/(thumb|icon)\/([0-9a-f]{32})$/.exec(request.url) || [];
    const entry = key && known.get(key);
    if (!entry || entry.kind !== kind) return new Response(null, { status: 404 });
    if (!made.has(key)) { made.set(key, make(entry).catch(() => null)); cap(made); }
    const bytes = await made.get(key);
    return bytes ? new Response(bytes, { headers: { 'content-type': kind === 'icon' ? 'image/png' : 'image/jpeg' } }) : new Response(null, { status: 404 });
  }

  return { urlFor, iconFor, handle };
}

module.exports = { newsThumbs };
