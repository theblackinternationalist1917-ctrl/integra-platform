'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readPackage } = require('../packages/container');
const LIMITS = { entries: 500, entry: 5 * 1024 ** 2, total: 25 * 1024 ** 2 };
const TEXT = /\.(md|markdown|txt|csv|json|xml|opml|yaml|yml|org|tex|rst)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;
const cleanTitle = title => title.replace(/[/\\:*?"<>|\x00-\x1f]/g, ' ').trim().replace(/^\.+|\.+$/g, '').slice(0, 100) || 'Untitled';
async function unpack(item, passphrase) {
  const files = [];
  for (const file of item.files) {
    const bytes = Buffer.from(file.base64, 'base64');
    if (/\.integravault$/i.test(file.path)) {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-network-preview-'));
      try {
        const packageFile = path.join(dir, 'vault.integravault'); await fs.writeFile(packageFile, bytes, { mode: 0o600 });
        await readPackage(packageFile, { expectKind: 'vault', ...(passphrase ? { secret: { passphrase } } : {}), limits: LIMITS,
          onEntry: async (entry, data) => { if (!entry.path.split('/').some(p => p.startsWith('.'))) files.push({ path: entry.path, data }); } });
      } finally { await fs.rm(dir, { recursive: true, force: true }); }
    } else files.push({ path: file.path, data: bytes });
  }
  if (!files.length && item.kind === 'core') files.push({ path: cleanTitle(item.title) + '.md', data: Buffer.from(item.body) });
  if (files.length > LIMITS.entries || files.reduce((n, f) => n + f.data.length, 0) > LIMITS.total) throw new Error('Submission is too large to preview');
  const paths = new Set();
  for (const file of files) {
    if (require('../collab/paths').cleanPath(file.path) !== file.path || paths.has(file.path)) throw new Error('Submission has invalid or repeated file names');
    paths.add(file.path);
  }
  return files;
}
async function describe(file) {
  const result = { path: file.path, bytes: file.data.length };
  if (TEXT.test(file.path)) return { ...result, type: /\.(md|markdown)$/i.test(file.path) ? 'markdown' : 'text', text: file.data.toString('utf8').slice(0, 250000) };
  if (/\.pdf$/i.test(file.path)) return { ...result, type: 'pdf', base64: file.data.toString('base64') };
  if (IMAGE.test(file.path)) return { ...result, type: 'image', base64: file.data.toString('base64'), mime: 'image/' + ({ jpg: 'jpeg', svg: 'svg+xml' }[path.extname(file.path).slice(1).toLowerCase()] || path.extname(file.path).slice(1).toLowerCase()) };
  return { ...result, type: 'file' };
}
module.exports = { unpack, describe, cleanTitle };
