/*
 * A Word file's parts, in and out of its zip — and the little of JSZip that docx-preview uses.
 *
 * docx-preview imports `jszip`, which ships no ES module, so the import map points that name
 * here (scripts/make-importmap.js) and fflate, already a dependency, does the work. A part is
 * inflated only when asked for, into a buffer of its declared size: a file that claims more than
 * the limits below is refused before anything is inflated, and one that lies cannot grow past
 * its claim.
 */

import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';

const PART_MAX = 100 * 1024 * 1024;
const TOTAL_MAX = 300 * 1024 * 1024;
const COUNT_MAX = 10000;
// Already compressed: stored as they are rather than deflated again on every save.
const STORED = /\.(png|jpe?g|gif|webp|emf|wmf|tiff?|bmp|wdp|mp4|m4a|mp3|bin|odttf|ttf|otf)$/i;

/** The parts of a zip, inflated lazily. `bytes` is the file as read. */
export class Parts {
  constructor(bytes, { required = 'word/document.xml', kind = 'a Word document' } = {}) {
    this.bytes = bytes;
    this.names = [];
    this.cache = new Map();
    let total = 0;
    unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        total += originalSize;
        if (this.names.length >= COUNT_MAX || originalSize > PART_MAX || total > TOTAL_MAX) throw new Error('This document expands beyond the size limit');
        if (!name.endsWith('/')) this.names.push(name);
        return false;
      },
    });
    if (!this.names.includes(required)) throw new Error(`This is not ${kind}`);
  }

  has(name) { return this.cache.has(name) || this.names.includes(name); }

  bytesOf(name) {
    if (!this.cache.has(name)) {
      if (!this.names.includes(name)) return null;
      this.cache.set(name, unzipSync(this.bytes, { filter: (file) => file.name === name })[name]);
    }
    return this.cache.get(name);
  }

  text(name) { const b = this.bytesOf(name); return b ? strFromU8(b) : null; }

  /** Replace one part's contents (a string or bytes). */
  set(name, value) {
    this.cache.set(name, typeof value === 'string' ? strToU8(value) : value);
    if (!this.names.includes(name)) this.names.push(name);
  }

  /** Leave a part out of the file. */
  remove(name) { this.cache.delete(name); this.names = this.names.filter((n) => n !== name); }

  /** The whole file again, every part as it is now, in the original order. */
  zip() {
    const files = {};
    for (const name of this.names) files[name] = [this.bytesOf(name), { level: STORED.test(name) ? 0 : 6 }];
    return zipSync(files);
  }

  /** A view for docx-preview with some parts swapped (the tagged document), the rest shared. */
  withParts(overrides) {
    const view = Object.create(this);
    view.cache = new Map(this.cache);
    for (const [name, value] of Object.entries(overrides)) view.cache.set(name, strToU8(value));
    // Inflated parts are kept by the original too, so the next render does not inflate them again.
    view.bytesOf = (name) => {
      if (!view.cache.has(name)) { const b = this.bytesOf(name); if (b) view.cache.set(name, b); }
      return view.cache.get(name) ?? null;
    };
    return view;
  }
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', tif: 'image/tiff', tiff: 'image/tiff' };

/** One part as JSZip's ZipObject: `async(type)`. */
function entry(parts, name) {
  return {
    name,
    async async(type) {
      const bytes = parts.bytesOf(name);
      if (type === 'string' || type === 'text') return strFromU8(bytes);
      if (type === 'uint8array') return bytes;
      if (type === 'arraybuffer') return bytes.slice().buffer;
      if (type === 'blob') return new Blob([bytes], { type: MIME[name.split('.').pop().toLowerCase()] || '' });
      throw new Error(`Unsupported part type ${type}`);
    },
  };
}

/** What docx-preview calls JSZip: `loadAsync(parts)` and `.files[name].async(type)`. */
export default class JSZipShim {
  static async loadAsync(input) {
    const parts = input instanceof Parts || Object.getPrototypeOf(input) instanceof Parts ? input : new Parts(new Uint8Array(input instanceof Blob ? await input.arrayBuffer() : input));
    const zip = new JSZipShim();
    zip.files = Object.fromEntries(parts.names.map((name) => [name, entry(parts, name)]));
    return zip;
  }
  file() { throw new Error('Read-only'); }
  generateAsync() { throw new Error('Read-only'); }
}
