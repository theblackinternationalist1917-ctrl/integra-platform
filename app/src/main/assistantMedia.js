'use strict';
// Public media fetched by the engine lives in the app cache, never in the user's notes.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const MAX_BYTES = 16 * 1024 * 1024;
const TYPES = {
  'image/png': ['png', 'image'], 'image/jpeg': ['jpg', 'image'], 'image/gif': ['gif', 'image'],
  'image/webp': ['webp', 'image'], 'image/avif': ['avif', 'image'], 'image/svg+xml': ['svg', 'image'],
  'image/bmp': ['bmp', 'image'], 'audio/mpeg': ['mp3', 'audio'], 'audio/mp4': ['m4a', 'audio'],
  'audio/aac': ['aac', 'audio'], 'audio/wav': ['wav', 'audio'], 'audio/ogg': ['ogg', 'audio'],
  'audio/flac': ['flac', 'audio'], 'video/mp4': ['mp4', 'video'], 'video/webm': ['webm', 'video'],
  'audio/webm': ['weba', 'audio'], 'video/quicktime': ['mov', 'video'], 'video/ogg': ['ogv', 'video'],
};
const FILE = /^[a-f0-9]{64}\.(png|jpg|gif|webp|avif|svg|bmp|mp3|m4a|aac|wav|ogg|flac|mp4|webm|weba|mov|ogv)$/;

function signatureMatches(bytes, mime) {
  const head = bytes.subarray(0, 1024), ascii = head.toString('latin1');
  if (mime === 'image/png') return head.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (mime === 'image/jpeg') return head[0] === 255 && head[1] === 216 && head[2] === 255;
  if (mime === 'image/gif') return /^GIF8[79]a/.test(ascii);
  if (mime === 'image/webp') return ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP';
  if (mime === 'image/bmp') return ascii.startsWith('BM');
  if (mime === 'image/svg+xml') return /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)?<svg[\s>]/i.test(head.toString('utf8'));
  if (mime === 'image/avif') return ascii.slice(4, 8) === 'ftyp' && /avif|avis/.test(ascii.slice(8, 40));
  if (mime.endsWith('/webm')) return head.subarray(0, 4).equals(Buffer.from([26,69,223,163]));
  if (mime.endsWith('/ogg')) return ascii.startsWith('OggS');
  if (mime === 'audio/wav') return ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WAVE';
  if (mime === 'audio/flac') return ascii.startsWith('fLaC');
  if (mime === 'audio/mpeg') return ascii.startsWith('ID3') || head[0] === 255 && (head[1] & 224) === 224;
  if (mime === 'audio/aac') return head[0] === 255 && (head[1] & 246) === 240;
  return ascii.slice(4, 8) === 'ftyp' || mime === 'video/quicktime' && /^(moov|mdat)$/.test(ascii.slice(4, 8));
}

function assistantMediaDir(base) { return path.join(base, 'assistant-media'); }

function createAssistantMedia(base) {
  const dir = assistantMediaDir(base);
  async function store(args, guard = () => {}) {
    const mime = String(args.mime || '').split(';')[0].trim().toLowerCase();
    if (!TYPES[mime]) throw new Error('This media format cannot be displayed');
    if (typeof args.data !== 'string' || !args.data || args.data.length > Math.ceil(MAX_BYTES / 3) * 4
        || !/^[A-Za-z0-9+/]*={0,2}$/.test(args.data)) throw new Error('Invalid or oversized media data');
    const bytes = Buffer.from(args.data, 'base64');
    if (!bytes.length || bytes.length > MAX_BYTES || !signatureMatches(bytes, mime)) throw new Error('Media content does not match its format');
    const [ext, kind] = TYPES[mime];
    const name = crypto.createHash('sha256').update(bytes).digest('hex') + '.' + ext;
    guard(); await fs.mkdir(dir, { recursive: true, mode: 0o700 }); guard();
    // The final file is immutable. Exclusive temporary bytes are never served under the hash.
    const temporary = path.join(dir, '.' + crypto.randomUUID() + '.tmp');
    try {
      await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 }); guard();
      await fs.rename(temporary, path.join(dir, name));
    } finally { await fs.rm(temporary, { force: true }); }
    return { url: `integra-media://assistant/${name}`, kind, mime, bytes: bytes.length };
  }
  return { dir, hostCalls: { 'media.store': store } };
}
module.exports = { createAssistantMedia, assistantMediaDir, FILE, MAX_BYTES, signatureMatches };
