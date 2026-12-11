'use strict';
/**
 * Attachments: content-addressed files in the vault's own `media/` folder.
 *
 * The bytes stay real files on disk, because that is the whole argument against inlining
 * them — a vault you can open in any other tool is the point, and base64 in the markdown
 * would put a 2 MB screenshot on a single line for CodeMirror, search and every future
 * retrieval pass to walk past. What changes is that the *app* owns their lifecycle, which is
 * the part Obsidian leaves undone: it writes `Pasted image 20250320103045.png` into your
 * folder and then forgets the file exists.
 *
 * Content addressing does the work. The name is a hash of the bytes, so pasting the same
 * diagram into six notes writes one file and the sixth paste is a no-op. It also means an
 * attachment has no identity apart from its contents: nothing to rename, nothing to collide.
 */

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { capture, assertCurrent } = require('./vaultBoundary');
const { writeGuard } = require('./writeGuard');

/** The folder, at the vault root. Visible on disk; the tree hides it by default. */
const MEDIA_DIR = 'media';

/**
 * Enough hash to never collide in a vault, short enough to read in a link.
 *
 * 16 hex characters is 64 bits. At a million attachments the chance of any collision is
 * about one in 500 million, and a vault with a million attachments has other problems.
 */
const HASH_CHARS = 16;

/*
 * What we will write, and what we will call it.
 *
 * An allow-list rather than a sniff: the extension is taken from this table and never from
 * the filename, so a `.png` that is actually something else is stored as what it is. Formats
 * outside the table are stored under their declared extension but never rendered inline.
 */
const IMAGE_TYPES = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
  ['image/svg+xml', 'svg'],
  ['image/avif', 'avif'],
  ['image/bmp', 'bmp'],
]);

/** Extensions we will render inline in the editor. */
const RENDERABLE = new Set([...IMAGE_TYPES.values(), 'jpeg']);

const isRenderable = (relPath) =>
  RENDERABLE.has(path.extname(relPath).slice(1).toLowerCase());

/**
 * A link from one note to a stored file, as markdown should spell it.
 *
 * Relative to the *note*, not to the vault root: a note in `meetings/` linking a file in
 * `media/` has to say `../media/x.png` or every other markdown tool resolves it to
 * `meetings/media/x.png` and shows a broken image. Always POSIX separators — a backslash in
 * a markdown link is not a path separator anywhere except Windows.
 */
function linkFrom(notePath, mediaPath) {
  const noteDir = path.posix.dirname(notePath.split(path.sep).join('/'));
  const rel = path.posix.relative(noteDir === '.' ? '' : noteDir, mediaPath);
  // `./x.png` and `x.png` mean the same thing; the bare form is what people write.
  return rel.startsWith('.') ? rel : rel;
}

/** Resolve a link found in a note back to a vault-relative path. */
function resolveLink(notePath, link) {
  const noteDir = path.posix.dirname(notePath.split(path.sep).join('/'));
  const joined = path.posix.normalize(
    path.posix.join(noteDir === '.' ? '' : noteDir, decodeURIComponent(link)),
  );
  return joined.replace(/^\.\//, '');
}

class Media {
  constructor(vault) {
    this.vault = vault;
  }

  /** Absolute path of the media folder for the open vault. */
  get dir() {
    return this.vault.resolve(MEDIA_DIR);
  }

  /**
   * Store bytes and return the link to write into `notePath`.
   *
   * @param {Uint8Array|Buffer} bytes
   * @param {string} mimeType from the clipboard or the dropped file
   * @param {string} notePath the note the link will live in, for the relative path
   * @returns {Promise<{path:string, link:string, bytes:number, deduped:boolean}>}
   */
  async store(bytes, mimeType, notePath) {
    if (!this.vault.isOpen) throw new Error('no vault is open');
    const owner = capture(this.vault);
    const noteWritable = notePath ? writeGuard(this.vault, notePath) : () => {};
    if (!bytes || bytes.byteLength > 25 * 1024 * 1024) throw new Error('Attachment is larger than 25 MB');
    const buffer = Buffer.from(bytes);
    if (!buffer.length) throw new Error('nothing to store');

    const ext = IMAGE_TYPES.get(String(mimeType || '').toLowerCase());
    if (!ext) throw new Error(`unsupported attachment type: ${mimeType || 'unknown'}`);

    const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, HASH_CHARS);
    const relPath = `${MEDIA_DIR}/${hash}.${ext}`;
    const abs = this.vault.resolve(relPath);
    const writable = writeGuard(this.vault, relPath, { create: true });

    // Same bytes, same name: the file is already there and writing it again would be the
    // same file. This is what makes pasting one diagram into six notes cost one file.
    const deduped = await this.vault.exists(relPath);
    if (!deduped) {
      noteWritable(); writable();
      if (this.vault.sealed) {
        assertCurrent(this.vault, owner); noteWritable(); writable();
        await this.vault.writeBytes(relPath, buffer); // one sealed write is already atomic
        assertCurrent(this.vault, owner);
        return { path: relPath, link: linkFrom(notePath || '', relPath), bytes: buffer.length, deduped };
      }
      await fs.mkdir(path.dirname(abs), { recursive: true });
      // Written via a temporary name in the same directory and renamed into place, so a
      // half-written file can never be found under a hash that claims to describe it.
      assertCurrent(this.vault, owner); this.vault.resolve(relPath); noteWritable(); writable();
      const temp = `${abs}.${crypto.randomUUID()}.tmp`;
      try {
        await fs.writeFile(temp, buffer, { flag: 'wx', mode: 0o600 });
        assertCurrent(this.vault, owner); this.vault.resolve(relPath); noteWritable(); writable();
        await fs.rename(temp, abs);
      } finally { await fs.rm(temp, { force: true }); }
    }

    assertCurrent(this.vault, owner);
    return { path: relPath, link: linkFrom(notePath || '', relPath), bytes: buffer.length, deduped };
  }

  /** Every file in `media/`, with its size. Empty when the folder does not exist yet. */
  async list() {
    if (!this.vault.isOpen) return [];
    let nodes = [];
    try { nodes = await this.vault.tree(MEDIA_DIR); } catch { return []; }
    return nodes.filter((n) => n.kind === 'file' && !n.name.endsWith('.tmp')).map((n) => ({ path: n.path, bytes: n.size }));
  }
}

module.exports = { Media, MEDIA_DIR, IMAGE_TYPES, isRenderable, linkFrom, resolveLink };
