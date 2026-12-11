#!/usr/bin/env node
'use strict';
// Invoked explicitly by the manual release workflow, after native assets pass validation.
const fs = require('node:fs'), path = require('node:path'), { execFileSync } = require('node:child_process');
const { validate } = require('./validate-release');
function draft(manifest, run = (args) => execFileSync('gh', args, { encoding: 'utf8' })) {
  const report = JSON.parse(fs.readFileSync(manifest, 'utf8')), dir = path.dirname(path.resolve(manifest));
  const checked = validate(dir, report.version);
  if (!checked.complete || JSON.stringify(checked) !== JSON.stringify(report)) throw new Error('Release assets changed after validation');
  const repository = JSON.parse(run(['api', `repos/${checked.repository}`]));
  // The feed is private now, and an installed copy reads it with the token it holds (releaseApi.js),
  // so "must be public" no longer holds. What must hold is that this is the repository installed
  // copies are pointed at: published anywhere else, they would never see the update.
  const feed = require('../src/main/releaseFeed');
  if (repository.full_name !== `${feed.owner}/${feed.repo}`) {
    throw new Error(`The release must go to ${feed.owner}/${feed.repo}, the repository installed copies read`);
  }
  const files = checked.assets.map(a => path.join(dir, a.name));
  return run(['release', 'create', checked.tag, ...files, '--repo', checked.repository, '--draft', '--title', `Integra ${checked.version}`,
    '--notes', 'Native installers and update metadata validated. Review platform smoke results and release notes before publishing.']);
}
if (require.main === module) {
  try { console.log(draft(path.resolve(process.argv[2]))); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
module.exports = { draft };
