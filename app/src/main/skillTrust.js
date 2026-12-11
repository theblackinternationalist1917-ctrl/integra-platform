'use strict';
const fs = require('node:fs/promises');
const constants = require('node:fs').constants;
const path = require('node:path');
const crypto = require('node:crypto');
const { openNoFollow } = require('./noFollow');
const { isPrivate, makePrivate, placePrivate } = require('./privateAcl');
const { capture, assertCurrent } = require('./vaultBoundary');
const { displayAction } = require('./securityPolicy');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

function dependencies(content) {
  const header = /^---\n([\s\S]*?)\n---\n?/.exec(content);
  if (!header) throw new Error('Skill needs properties');
  const refs = [], seen = new Set();
  for (const line of header[1].split('\n')) {
    const match = /^(instructions|template):\s?(.*)$/.exec(line);
    if (!match) continue;
    if (seen.has(match[1])) throw new Error('Duplicate skill dependency');
    seen.add(match[1]);
    let value = match[2].trim();
    if (value.startsWith('"')) value = JSON.parse(value);
    else if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    if (['', '~', 'null'].includes(value)) continue;
    if (typeof value !== 'string' || !value.endsWith('.md') || /[\0\r\n]/.test(value)) throw new Error('Invalid skill dependency');
    refs.push(value);
  }
  return refs;
}

/** Local revision approvals, never placed in or synchronized with a vault. */
class SkillTrust {
  constructor(file) { this.file = file; this.queue = Promise.resolve(); }
  async prepare(request, host) {
    if (!request || Object.keys(request).some(k => !['kind', 'files'].includes(k)) || request.kind !== 'skill' ||
        !Array.isArray(request.files) || !request.files.length || request.files.length > 3) throw new Error('Invalid skill review');
    const owner = capture(host.vault), generation = host.generation;
    const primary = request.files[0]?.path;
    if (typeof primary !== 'string' || !primary.startsWith('Integra/Skills/') || primary.includes('\\') ||
        primary.split('/').some(p => !p || p.startsWith('.')) || !primary.endsWith('.md')) throw new Error('Invalid skill folder');
    const files = [], seen = new Set();
    for (const item of request.files) {
      if (!item || Object.keys(item).sort().join(',') !== 'path,revision' || typeof item.path !== 'string' ||
          !/^[a-f0-9]{64}$/.test(item.revision) || seen.has(item.path)) throw new Error('Invalid skill dependency');
      seen.add(item.path);
      const note = await host.read(item.path);
      if (note.revision !== item.revision) throw new Error('Skill changed before review; try again');
      files.push({ path: item.path, revision: note.revision, content: note.content });
    }
    const expected = [...new Set([primary, ...dependencies(files[0].content)])];
    if (expected.length !== files.length || expected.some(p => !seen.has(p))) throw new Error('Skill review must include all dependencies');
    const detail = files.map(f => `${displayAction(f.path)}\n\n${displayAction(f.content)}`).join('\n\n────────\n\n');
    if (detail.length > 48000) throw new Error('Skill is too large to review safely; shorten its instructions');
    const root = host.vault.realRoot || owner.root;
    const review = { owner, generation, files, detail, key: hash(JSON.stringify([root, primary])),
      digest: hash(JSON.stringify([...files].sort((a, b) => a.path.localeCompare(b.path)).map(f => [f.path, f.revision]))) };
    this.current(review, host); return review;
  }
  current(review, host) {
    assertCurrent(host.vault, review.owner);
    if (host.generation !== review.generation) throw new Error('Assistant session changed during skill review');
  }
  async unchanged(review, host) {
    this.current(review, host);
    for (const file of review.files) {
      if ((await host.read(file.path)).revision !== file.revision) throw new Error('Skill changed during review; try again');
      this.current(review, host);
    }
  }
  async read() {
    let handle;
    try {
      handle = await openNoFollow(this.file, constants.O_RDONLY | constants.O_NONBLOCK);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || !await isPrivate(this.file, stat) || stat.size > 1024 * 1024) throw new Error('Invalid private skill approvals');
      const data = JSON.parse(await handle.readFile('utf8'));
      if (!data || typeof data !== 'object' || Array.isArray(data) || Object.entries(data).some(([k, v]) => !/^[a-f0-9]{64}$/.test(k) || !/^[a-f0-9]{64}$/.test(v)))
        throw new Error('Invalid private skill approvals');
      return data;
    } catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
    finally { await handle?.close(); }
  }
  async trusted(review) { return (await this.read())[review.key] === review.digest; }
  forget() {
    this.queue = this.queue.catch(() => {}).then(() => fs.rm(this.file, { force: true }));
    return this.queue;
  }
  async remember(review, host) {
    const save = async () => {
      const data = await this.read(); await this.unchanged(review, host); data[review.key] = review.digest;
      await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const temp = `${this.file}.${crypto.randomUUID()}.tmp`;
      try {
        await fs.writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
        await makePrivate(temp);
        await this.unchanged(review, host); await placePrivate(temp, this.file);
      } finally { await fs.rm(temp, { force: true }); }
    };
    this.queue = this.queue.catch(() => {}).then(save); return this.queue;
  }
  async approve(request, host, dialog, window) {
    const review = await this.prepare(request, host);
    if (!await this.trusted(review)) {
      this.current(review, host);
      const { response } = await dialog.showMessageBox(window, { type: 'warning',
        buttons: ['Cancel', 'Trust these revisions'], defaultId: 0, cancelId: 0,
        message: 'Allow this vault skill to instruct the assistant?',
        detail: 'Review the skill and every instruction/template below. Approval stays on this computer and is requested again when they change.\n\n' + review.detail });
      if (response !== 1) return { approved: false };
      await this.remember(review, host);
    }
    await this.unchanged(review, host); return { approved: true };
  }
}
module.exports = { SkillTrust, dependencies };
