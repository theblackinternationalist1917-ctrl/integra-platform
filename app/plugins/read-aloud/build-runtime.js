#!/usr/bin/env node
'use strict';
/*
 * Builds runtime/ for ONE platform: the Kokoro worker (bundled, so kokoro-js and its text front end ride
 * inside one file) and the matching onnxruntime-node binary. Run on each build machine before packaging:
 *
 *   node plugins/read-aloud/build-runtime.js [darwin|win32|linux] [arm64|x64|all]   (all: both chips, for a universal Mac app)
 *
 * Uses a scratch folder and npm; nothing is written outside plugins/read-aloud/runtime.
 */
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), { execFileSync } = require('node:child_process');
const platform = process.argv[2] || process.platform, arch = process.argv[3] || process.arch;
const here = __dirname, runtime = path.join(here, 'runtime'), work = fs.mkdtempSync(path.join(os.tmpdir(), 'read-aloud-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
fs.writeFileSync(path.join(work, 'package.json'), '{"private":true}');
execFileSync(npm, ['install', '--no-audit', '--no-fund', 'kokoro-js@1.2.1', 'esbuild@0.25.0'], { cwd: work, stdio: 'inherit' });
fs.mkdirSync(path.join(runtime, 'bin'), { recursive: true });
fs.copyFileSync(path.join(runtime, 'worker-src.mjs'), path.join(work, 'worker-src.mjs'));
fs.copyFileSync(path.join(runtime, 'sharp-stub.cjs'), path.join(work, 'sharp-stub.cjs'));
execFileSync(path.join(work, 'node_modules', '.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild'),
  ['worker-src.mjs', '--bundle', '--platform=node', '--format=cjs', '--external:onnxruntime-node', '--alias:sharp=./sharp-stub.cjs', `--outfile=${path.join(runtime, 'bin', 'worker.cjs')}`, '--log-level=warning'], { cwd: work, stdio: 'inherit' });
const dest = path.join(runtime, 'node_modules');
fs.rmSync(dest, { recursive: true, force: true });
for (const name of ['onnxruntime-node', 'onnxruntime-common']) fs.cpSync(path.join(work, 'node_modules', name), path.join(dest, name), { recursive: true });
const bins = path.join(dest, 'onnxruntime-node', 'bin', 'napi-v3');
for (const p of fs.readdirSync(bins)) {
  if (p !== platform) { fs.rmSync(path.join(bins, p), { recursive: true, force: true }); continue; }
  for (const a of fs.readdirSync(path.join(bins, p))) if (arch !== 'all' && a !== arch) fs.rmSync(path.join(bins, p, a), { recursive: true, force: true });
}
fs.rmSync(work, { recursive: true, force: true });
console.log(`runtime ready for ${platform}-${arch}`);
