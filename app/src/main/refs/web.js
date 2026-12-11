'use strict';
/* http(s) addresses. Shows only the domain: this never fetches a page, so resolving leaks nothing. */
const { reference } = require('../boards/references');

const webResolver = {
  /** `ref` is `{ kind: 'web', url }`. Only plain http(s) without credentials passes. */
  resolve(ref) {
    if (!reference(ref.url) || ref.url.startsWith('curriculum:')) return { access: 'missing', glyph: 'web' };
    const url = new URL(ref.url);
    return { access: 'ok', glyph: 'web', title: url.hostname.replace(/^www\./, ''), where: 'Web', excerpt: url.pathname === '/' ? '' : url.pathname.slice(0, 120) };
  },
  open: (ref) => ({ view: 'browser', args: { url: ref.url } }),
};
module.exports = { webResolver };
