'use strict';
/*
 * `integra-media://vault/<path>` — files from the open vault, and only from it.
 *
 * Served here rather than handed to `net.fetch(file://…)`, which answers every request with
 * the whole file: a video could play from the start but never seek, because seeking asks for
 * a byte range and needs a `206 Partial Content` back. This answers ranges, says it does
 * (`Accept-Ranges`), and names each file's type, which the PDF viewer depends on.
 *
 * The path goes through `vault.resolve`, which refuses anything outside the vault.
 */
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { FILE } = require('./assistantMedia');
const { capture, assertCurrent } = require('./vaultBoundary');

const TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.avif': 'image/avif', '.bmp': 'image/bmp',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac',
  '.weba': 'audio/webm', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
};

/** `bytes=a-b`, `bytes=a-`, `bytes=-n` against a file of `size` bytes; null if unsatisfiable. */
function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!m || (!m[1] && !m[2])) return null;
  let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  let end = m[1] && m[2] ? Number(m[2]) : size - 1;
  end = Math.min(end, size - 1);
  if (start > end || start >= size) return null;
  return { start, end };
}

/** The handler, for `protocol.handle('integra-media', …)`. */
function mediaHandler(vault, resolvePath = async rel => rel, { assistantDir = null } = {}) {
  return async (request) => {
    try {
      const url = new URL(request.url);
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      let file, root, owner;
      if (url.hostname === 'assistant' && assistantDir && FILE.test(rel)) {
        root = await fs.promises.realpath(assistantDir);
        file = await fs.promises.realpath(path.join(root, rel));
      } else if (url.hostname === 'vault' && vault.isOpen && rel) {
        owner = capture(vault);
        vault.resolve(rel);
        const target = await resolvePath(rel, { from: url.searchParams.get('from'), link: url.searchParams.get('link') });
        assertCurrent(vault, owner);
        vault.resolve(target);
        // Sealed: the logical path is the file; there is no disk path to resolve or contain.
        file = vault.sealed ? target : await fs.promises.realpath(vault.resolve(target));
        root = vault.sealed ? '' : await fs.promises.realpath(owner.root);
        assertCurrent(vault, owner);
      } else return new Response('not found', { status: 404 });
      if (!(owner && vault.sealed) && !file.startsWith(root + path.sep)) return new Response('forbidden', { status: 403 });
      const { size } = owner && vault.sealed ? await vault.stat(file) : await fs.promises.stat(file);
      if (owner) assertCurrent(vault, owner);
      const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
      const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff', ...(url.hostname === 'assistant' ? { 'Cache-Control': 'private, max-age=31536000, immutable' } : {}) };
      // An SVG is a document that can hold script; opened as a page, it runs none.
      if (type === 'image/svg+xml') base['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
      const asked = request.headers.get('range');
      if (!asked) {
        return new Response(Readable.toWeb(guardedStream(file, undefined, vault, owner)), { headers: { ...base, 'Content-Length': String(size) } });
      }
      const range = parseRange(asked, size);
      if (!range) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      return new Response(Readable.toWeb(guardedStream(file, range, vault, owner)), {
        status: 206,
        headers: { ...base, 'Content-Range': `bytes ${range.start}-${range.end}/${size}`, 'Content-Length': String(range.end - range.start + 1) },
      });
    } catch (err) {
      return new Response(err?.code === 'ENOENT' ? 'not found' : 'forbidden', { status: err?.code === 'ENOENT' ? 404 : 403 });
    }
  };
}

module.exports = { mediaHandler, parseRange };

function guardedStream(file, options, vault, owner) {
  const { Transform } = require('node:stream');
  // Sealed: decrypt only the 64 KiB chunks the range touches.
  const source = owner && vault.sealed ? Readable.from(vault.readStream(file, options?.start ?? 0, options ? options.end + 1 : Infinity)) : fs.createReadStream(file, options);
  return source.pipe(new Transform({ transform(chunk, _encoding, done) {
    try { if (owner) assertCurrent(vault, owner); done(null, chunk); } catch (error) { done(error); }
  } }));
}
