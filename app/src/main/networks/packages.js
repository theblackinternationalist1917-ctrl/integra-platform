'use strict';
// Activate portable artifacts through the existing feature parsers, stores and workflow runtime.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
async function activate(scope, item, resource) {
  if (!item.files.length) throw new Error('Publish a package or document first');
  const file = item.files[0], bytes = Buffer.from(file.base64, 'base64'), ext = path.extname(file.path).toLowerCase();
  const runtime = scope.shared.workflows;
  const check = () => { if (scope.shared.disabled || !scope.shared.permissions.ready || scope.shared.permissions.locked || !scope.shared.permissions.isAdmin()) throw new Error('Network permissions changed'); };
  check();
  if (ext === '.integraatlas') {
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-network-atlas-'));
    try { const temp = path.join(scratch, 'import.integraatlas'); await fs.writeFile(temp, bytes, { mode: 0o600 }); await scope.atlas.files.importAtlas(temp); return { view: 'atlas' }; }
    finally { await fs.rm(scratch, { recursive: true, force: true }); }
  }
  if (ext === '.integracourse') {
    const raw = JSON.parse(bytes.toString('utf8')); raw.id = crypto.randomBytes(12).toString('hex');
    const added = await scope.courses.add(raw, check);
    await scope.curricula.publish({ operationId: crypto.randomBytes(12).toString('hex'), course: added.id }, check);
    return { view: 'curriculum' };
  }
  if (ext === '.integraboard') {
    const raw = JSON.parse(bytes.toString('utf8'));
    if (raw.format !== 'integra.board' || raw.version !== 1) throw new Error('Unsupported board package');
    const plan = structuredClone(raw.plan); plan.id = crypto.randomBytes(12).toString('hex');
    runtime.domain.workflow(plan);
    if (plan.type !== 'goal' || plan.overview.kind !== 'inline') throw new Error('Use an exported board with an inline Overview');
    await runtime.apply({ operationId: crypto.randomUUID(), action: 'import', expectedRevision: null, plan }, check);
    return { view: 'goals' };
  }
  if (ext === '.integraplan') return legacyPlan(scope, bytes, check);
  const feeds = require('../news/feedSetParse');
  if (['.opml', '.xml'].includes(ext) || (ext === '.md' && feeds.isFeedSet(bytes.toString('utf8')))) {
    const sets = require('../news/newsSets').newsSets({ vault: scope.vault, index: scope.index });
    const text = bytes.toString('utf8');
    if (ext === '.md') {
      const parsed = feeds.parse(text); const made = await sets.create(parsed.title || item.title);
      await scope.vault.write(made.path, text); return { view: 'news' };
    }
    const sources = require('../news/newsOpml').opmlSources(text);
    if (!sources.length) throw new Error('This package contains no feed sources');
    const made = await sets.create(item.title); await sets.addSources(made.path, sources); return { view: 'news' };
  }
  if (!require('../collab/paths').kindOf(file.path)) throw new Error('This file stays available as a shared library asset. Save a copy to open it with its existing importer.');
  const rel = `Published/${resource}/${file.path}`;
  await scope.vault.mkdirp(`Published/${resource}`); check();
  if (!await scope.vault.exists(rel)) await scope.vault.createBytes(rel, bytes);
  return { view: 'goals', path: rel };
}
async function legacyPlan(scope, bytes, check) {
  const pkg = require('../goals/share').unpack(bytes), id = crypto.randomBytes(12).toString('hex');
  const root = `Materials/${id}`, source = { ...pkg.input, id, created: new Date().toISOString(), updated: new Date().toISOString() };
  if ([...pkg.extras.values()].some(extra => extra.sets.length)) throw new Error('This legacy package contains practice. Import it in a solo vault and publish the practice as an .integracourse before activating its goals.');
  await scope.vault.mkdirp(root);
  const paths = [];
  for (const [n, file] of pkg.files.entries()) {
    const rel = `${root}/${n}-${file.name}`;
    if (!require('../collab/paths').cleanPath(rel)) throw new Error('This package contains a material that cannot be shared');
    check(); await scope.vault.createBytes(rel, file.data); paths.push(rel);
  }
  for (const [n, text] of pkg.sources.entries()) await scope.vault.create(`${root}/Source-${n + 1}.md`, `# ${text.name}\n\n${text.text}`);
  for (const { node } of require('../goals/store').walk(source.children)) {
    const extra = pkg.extras.get(node.id);
    node.materials = (extra?.files || []).map(n => ({ path: paths[n], name: pkg.files[n].name }));
    for (const ref of extra?.references || []) node.materials.push({ path: ref.reference, name: ref.title });
    if (extra?.sets.length) throw new Error('This legacy package contains practice. Import it in a solo vault and publish the practice as an .integracourse; its goals have not been activated.');
  }
  const converted = require('../workflows/legacy').convert([{ kind: 'plan', content: source }], scope.shared.id);
  for (const plan of converted.targets) await scope.shared.workflows.apply({ operationId: crypto.randomUUID(), action: 'import', expectedRevision: null, plan }, check);
  return { view: 'goals' };
}
module.exports = { activate };
