'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const yaml = require('js-yaml');
const { sha512 } = require('../scripts/updateInfo');
const { validate } = require('../scripts/validate-release');
const { draft } = require('../scripts/draft-release');
const { configuration } = require('../scripts/package-linux');
const feed = require('../src/main/releaseFeed');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [meta, names] of Object.entries({ 'latest-mac.yml': ['Integra-1.2.3-apple-silicon.dmg', 'Integra-1.2.3-intel.dmg'],
    'latest-linux.yml': ['Integra-1.2.3-linux-x64.AppImage'], 'latest.yml': ['Integra-1.2.3-Setup.exe'] })) {
    const files = names.map(name => { const file = path.join(dir, name); fs.writeFileSync(file, 'fixture ' + name); return { url: name, sha512: sha512(file), size: fs.statSync(file).size }; });
    fs.writeFileSync(path.join(dir, meta), yaml.dump({ version: '1.2.3', files, path: files[0].url, sha512: files[0].sha512 }));
  }
  return dir;
}
test('all platform metadata, integrity and the Linux publication target agree with the updater', t => {
  const dir = fixture(t), report = validate(dir, '1.2.3');
  assert.equal(report.complete, true); assert.equal(report.assets.length, 7);
  assert.deepEqual(configuration('/tmp/output', '44.4.5').publish, [feed]);
  assert.equal(validate(dir, '1.2.3', ['mac']).complete, false);
  fs.appendFileSync(path.join(dir, 'Integra-1.2.3-Setup.exe'), 'tampered');
  assert.throws(() => validate(dir, '1.2.3'), /checksum/);
});
test('a missing architecture, version mismatch or escaping metadata path blocks release', t => {
  const dir = fixture(t);
  assert.throws(() => validate(dir, '1.2.4'), /version/);
  const file = path.join(dir, 'latest-mac.yml'), info = yaml.load(fs.readFileSync(file, 'utf8'));
  info.files.pop(); fs.writeFileSync(file, yaml.dump(info)); assert.throws(() => validate(dir, '1.2.3'), /Missing installer/);
  info.files[0].url = '../outside.dmg'; fs.writeFileSync(file, yaml.dump(info)); assert.throws(() => validate(dir, '1.2.3'), /plain filename/);
});
test('draft publication rechecks hashes, names the feed repository, and always prepares a draft', t => {
  const dir = fixture(t), manifest = path.join(dir, 'release-manifest.json');
  fs.writeFileSync(manifest, JSON.stringify(validate(dir, '1.2.3')));
  const feed = require('../src/main/releaseFeed');
  const calls = [];
  const repo = JSON.stringify({ full_name: `${feed.owner}/${feed.repo}`, private: true });
  const result = draft(manifest, args => { calls.push(args); return args[0] === 'api' ? repo : 'draft-url'; });
  assert.equal(result, 'draft-url'); assert(calls[1].includes('--draft'));
  // A private repository is fine now: the installed app reads it with the token it holds.
  assert.throws(() => draft(manifest, () => JSON.stringify({ full_name: 'someone/elsewhere', private: true })), /installed copies read/);
  fs.appendFileSync(path.join(dir, 'Integra-1.2.3-intel.dmg'), 'changed');
  assert.throws(() => draft(manifest, () => { throw Error('should not dispatch'); }), /checksum/);
});
