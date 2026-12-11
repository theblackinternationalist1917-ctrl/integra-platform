'use strict';
/*
 * Vault files, with the anchors of plan 07 (section 5.1). `ref` is `{ kind: 'file', path, anchor }`
 * where `path` is relative to the open vault. A trailing slash means a folder. Notes give a short
 * excerpt; every other file gives its name and folder only.
 */
const { capture, assertCurrent } = require('../vaultBoundary');

const clean = (p) => typeof p === 'string' && p.length <= 1024 && !p.startsWith('/') && !p.split('/').includes('..') && !p.includes('\0');
const glyphOf = (p) => (/\.atlas\/?$/i.test(p) ? 'atlas' : p.endsWith('/') ? 'folder' : /\.pdf$/i.test(p) ? 'pdf' : /\.(xlsx|csv)$/i.test(p) ? 'sheet' : /\.slides$/i.test(p) ? 'slides' : /\.docx$/i.test(p) ? 'doc' : 'note');

function filesResolver(vault) {
  return {
    async resolve(ref) {
      if (!clean(ref.path) || !vault.isOpen) return { access: 'missing', glyph: 'note' };
      const folder = ref.path.endsWith('/'), name = ref.path.replace(/\/$/, '').split('/').pop();
      const where = ref.path.replace(/\/$/, '').split('/').slice(0, -1).join('/') || 'Vault';
      const owner = capture(vault);
      // Through the vault, so a sealed vault (no plain files on disk) answers too; checkPath refuses escapes.
      try { vault.checkPath(ref.path.replace(/\/$/, '')); if (!(await vault.exists(ref.path.replace(/\/$/, '')))) throw new Error('absent'); }
      catch { return { access: 'missing', glyph: glyphOf(ref.path) }; }
      assertCurrent(vault, owner);
      const atlas = /\.atlas\/?$/i.test(ref.path);
      const out = { access: 'ok', glyph: glyphOf(ref.path), title: atlas ? name.replace(/\.atlas$/i, '') : folder ? name : name.replace(/\.md$/i, ''), where, excerpt: '' };
      if (/\.md$/i.test(ref.path)) {
        const text = (await vault.read(ref.path).catch(() => ({ content: '' }))).content || '';
        out.excerpt = text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && l !== '---').slice(0, 1).join('').slice(0, 160);
      }
      return out;
    },
    open: (ref) => (/\.atlas\/?$/i.test(ref.path)
      ? { view: 'atlas', args: { path: ref.path.replace(/\/$/, ''), anchor: ref.anchor || null } }
      : { view: 'file', args: { path: ref.path, anchor: ref.anchor || null } }),
  };
}
module.exports = { filesResolver, glyphOf };
