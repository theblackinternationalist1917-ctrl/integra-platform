'use strict';
// Signed bundles, cloned into disposable paths. Never replaces the installed application.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { createHash } = require('node:crypto'), { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const GUI = '/Users/anonymous/Documents/Integra GUI';
const { swapScript } = require(path.join(GUI, 'src/main/updates'));
const old = '/Users/anonymous/Applications/Integra.app', fresh = path.join(GUI, 'dist/chunk2-20261021/apple-silicon.noindex/Integra.app');
const out = path.join(__dirname, '../ops/probes/chunk2-20261021');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-bundle-roundtrip-'));
const APP = path.join(work, 'Applications/Integra.app'), FROM = path.join(work, 'staged/Integra.app'), KEEP = path.join(work, 'previous/Integra.app');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const engine = bundle => path.join(bundle, 'Contents/Resources/engine/integra-engine');
const result = { mode: 'disposable APFS clones of installed and freshly built signed bundles', credentialAccessTested: false, failure: null };
function verify(bundle) {
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio:'pipe' });
  const signature = require('node:child_process').spawnSync('/usr/bin/codesign', ['-dvv', engine(bundle)], {encoding:'utf8'}).stderr;
  assert(signature.includes('Identifier=ai.integra.engine'));
  return hash(engine(bundle));
}
try {
  for (const p of [APP, FROM, KEEP]) fs.mkdirSync(path.dirname(p), {recursive:true});
  execFileSync('/bin/cp', ['-cR', old, APP]); execFileSync('/bin/cp', ['-cR', fresh, FROM]);
  const before = verify(APP), after = verify(FROM); assert.notEqual(before, after);
  execFileSync('/bin/sh', ['-c', swapScript(99999999, 'true')], {env:{APP,FROM,KEEP}});
  assert.equal(verify(APP), after); assert.equal(verify(KEEP), before);
  execFileSync('/bin/sh', ['-c', swapScript(99999999, 'true')], {env:{APP,FROM:KEEP,KEEP}});
  assert.equal(verify(APP), before); assert.equal(verify(KEEP), after);
  assert.equal(hash(engine(old)), before, 'original installed app was not modified');
  Object.assign(result,{passed:true,oldEngineSha256:before,newEngineSha256:after,identifier:'ai.integra.engine',installedAppUnchanged:true});
} catch(e) { result.failure=e.stack; process.exitCode=1; }
finally { fs.rmSync(work,{recursive:true,force:true}); fs.writeFileSync(path.join(out,'update-roundtrip.json'),JSON.stringify(result,null,2)); }
console.log(JSON.stringify(result));
