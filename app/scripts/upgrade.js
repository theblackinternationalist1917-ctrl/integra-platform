#!/usr/bin/env node
'use strict';
/*
 * Upgrade Integra's dependencies, rebuild, test everything, and stage the new app — or change nothing.
 *
 *   node scripts/upgrade.js --harness <Experimental Harness repo> --stage <folder> [--log <file>]
 *
 * Run by Settings → Updates → Upgrade (src/main/updates.js), or by hand. Both repositories must be
 * on `main` with nothing uncommitted. What it upgrades, each to its newest release:
 *   Electron; the editor (CodeMirror) and the signing tool; ripgrep, pinned to the checksums its
 *   release publishes; the engine's libraries (numpy, sentencepiece, Jev's SDK).
 * The two models are never upgraded: the verifier's thresholds were measured on these exact weights.
 *
 * All work happens on a branch named upgrade/<date> in both repositories. The engine's tests, the
 * app's checks and tests, both smoke tests, and a smoke test of the packaged app must all pass; then
 * both branches are merged into main and this Mac's new Integra.app is copied to --stage, where the
 * app picks it up on its next restart. If anything fails, both repositories return to main exactly
 * as they were (and the dev environment to its old libraries), and the report names the step.
 *
 * Progress: one JSON object per line on stdout, {step, status: 'start'|'done'|'failed', detail}.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const GUI = path.resolve(__dirname, '..');
const ENGINE_LIBRARIES = ['numpy', 'sentencepiece', 'typesafe-sdk'];
const APP_PACKAGES = ['electron', '@electron/osx-sign', '@codemirror/commands', '@codemirror/lang-markdown',
  '@codemirror/language', '@codemirror/state', '@codemirror/view', '@lezer/highlight'];

/** -1, 0 or 1, comparing dotted version numbers ("15.10.0" is newer than "15.9.1"). */
function compareVersions(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  }
  return 0;
}

/** fetch-ripgrep.js with a new version and new pins; throws if its shape has changed. */
function repinRipgrep(source, version, pins) {
  let out = source.replace(/const VERSION = '[^']+';/, `const VERSION = '${version}';`);
  for (const [arch, digest] of Object.entries(pins)) {
    out = out.replace(new RegExp(`('${arch}': )'[0-9a-f]{64}'`), `$1'${digest}'`);
  }
  if (out === source || !out.includes(`'${version}'`) || !Object.values(pins).every(d => out.includes(d))) {
    throw new Error('fetch-ripgrep.js no longer has the expected VERSION and PINNED lines');
  }
  return out;
}

function parse(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) opts[argv[i].replace(/^--/, '')] = argv[i + 1];
  if (!opts.harness || !opts.stage) throw new Error('Usage: node scripts/upgrade.js --harness <repo> --stage <folder> [--log <file>]');
  return opts;
}

function main() {
  const opts = parse(process.argv.slice(2));
  const harness = path.resolve(opts.harness), python = path.join(harness, '.venv/bin/python');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const branch = `upgrade/${stamp}`;
  const log = opts.log || path.join(os.tmpdir(), `integra-upgrade-${stamp}.log`);
  const engineDir = path.join(harness, 'dist/runtime/integra-engine');
  const kind = process.arch === 'arm64' ? 'apple-silicon' : 'intel';
  const out = path.join(GUI, 'dist', `upgrade-${stamp}`);

  const report = (step, status, detail) =>
    process.stdout.write(JSON.stringify({ step, status, ...(detail ? { detail } : {}) }) + '\n');
  const sh = (cwd, cmd, args, env = {}) => {
    fs.appendFileSync(log, `\n$ (${path.basename(cwd)}) ${cmd} ${args.join(' ')}\n`);
    const r = spawnSync(cmd, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 256 << 20 });
    fs.appendFileSync(log, (r.stdout || '') + (r.stderr || ''));
    if (r.status !== 0) throw new Error(`${path.basename(cmd)} ${args.slice(0, 2).join(' ')} failed (exit ${r.status}); see ${log}`);
    return (r.stdout || '').trim();
  };
  const step = async (name, fn) => {
    report(name, 'start');
    try { const detail = await fn(); report(name, 'done', detail); return detail; }
    catch (error) { report(name, 'failed', error.message); throw error; }
  };
  const pipVersions = () => Object.fromEntries(ENGINE_LIBRARIES.map(name =>
    [name, /Version: (\S+)/.exec(sh(harness, python, ['-m', 'pip', 'show', name]))[1]]));
  const appVersions = () => Object.fromEntries(APP_PACKAGES.map(name =>
    [name, JSON.parse(fs.readFileSync(path.join(GUI, 'node_modules', name, 'package.json'), 'utf8')).version]));
  const changes = (before, after) => Object.keys(after).filter(k => before[k] !== after[k]).map(k => `${k} ${before[k]} → ${after[k]}`);

  const state = { branched: false, libraries: null, ripgrep: false, engineBackup: null };
  const rollback = () => {
    for (const repo of state.branched ? [GUI, harness] : []) {
      try { sh(repo, 'git', ['reset', '--hard']); sh(repo, 'git', ['switch', 'main']); sh(repo, 'git', ['branch', '-D', branch]); }
      catch (error) { report('Undoing', 'failed', error.message); }
    }
    try { if (state.branched) sh(GUI, 'npm', ['ci']); } catch (error) { report('Undoing', 'failed', error.message); }
    try { if (state.ripgrep) sh(GUI, 'node', ['scripts/fetch-ripgrep.js']); } catch (error) { report('Undoing', 'failed', error.message); }
    try {
      if (state.libraries) sh(harness, python, ['-m', 'pip', 'install', '--quiet', ...Object.entries(state.libraries).map(([n, v]) => `${n}==${v}`)]);
    } catch (error) { report('Undoing', 'failed', error.message); }
    if (state.engineBackup && fs.existsSync(state.engineBackup)) {
      fs.rmSync(engineDir, { recursive: true, force: true }); fs.renameSync(state.engineBackup, engineDir);
    }
    fs.rmSync(out, { recursive: true, force: true });
  };

  return (async () => {
    const summary = [];
    try {
      await step('Checking the repositories', () => {
        for (const repo of [GUI, harness]) {
          if (sh(repo, 'git', ['branch', '--show-current']) !== 'main') throw new Error(`${repo} is not on main`);
          if (sh(repo, 'git', ['status', '--porcelain', '--untracked-files=no'])) throw new Error(`${repo} has uncommitted changes`);
        }
        if (!fs.existsSync(python)) throw new Error(`No Python environment at ${python}`);
      });
      await step('Creating the upgrade branches', () => {
        for (const repo of [GUI, harness]) sh(repo, 'git', ['switch', '-c', branch]);
        state.branched = true;
        return branch;
      });
      summary.push(...await step("Upgrading the app's packages", () => {
        const before = appVersions();
        sh(GUI, 'npm', ['install', '--save-dev', ...APP_PACKAGES.map(name => `${name}@latest`)]);
        sh(GUI, 'npm', ['run', 'importmap']);
        return changes(before, appVersions());
      }));
      summary.push(...await step('Upgrading ripgrep', async () => {
        const fetcher = path.join(GUI, 'scripts/fetch-ripgrep.js'), source = fs.readFileSync(fetcher, 'utf8');
        const current = /const VERSION = '([^']+)'/.exec(source)[1];
        const release = await (await fetch('https://api.github.com/repos/BurntSushi/ripgrep/releases/latest')).json();
        const latest = String(release.tag_name || '').replace(/^v/, '');
        if (!latest || compareVersions(latest, current) <= 0) return [];
        const pins = {};
        for (const arch of ['aarch64-apple-darwin', 'x86_64-apple-darwin']) {
          const url = `https://github.com/BurntSushi/ripgrep/releases/download/${latest}/ripgrep-${latest}-${arch}.tar.gz.sha256`;
          pins[arch] = (await (await fetch(url)).text()).trim().split(/\s+/)[0];
        }
        fs.writeFileSync(fetcher, repinRipgrep(source, latest, pins));
        state.ripgrep = true;
        sh(GUI, 'node', ['scripts/fetch-ripgrep.js']);
        return [`ripgrep ${current} → ${latest}`];
      }));
      summary.push(...await step("Upgrading the engine's libraries", () => {
        const before = pipVersions(); state.libraries = before;
        sh(harness, python, ['-m', 'pip', 'install', '--quiet', '--upgrade', ...ENGINE_LIBRARIES]);
        return changes(before, pipVersions());
      }));
      await step('Testing the engine', () => {
        sh(harness, python, ['-m', 'pytest', '-q', '-o', 'addopts=']);
        // The verifier's real-model tests, on the models the engine ships.
        sh(harness, python, ['-m', 'pytest', '-q', '-o', 'addopts=', 'tests/test_runtime_verifiers.py'],
          { INTEGRA_MODELS_DIR: path.join(harness, 'build/runtime/models'), INTEGRA_VERIFIER_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'integra-v-')) });
      });
      await step('Building the engine', () => {
        if (fs.existsSync(engineDir)) { state.engineBackup = engineDir + '.before-upgrade'; fs.renameSync(engineDir, state.engineBackup); }
        sh(harness, python, ['ops/package_runtime.py']);
      });
      await step('Testing the app', () => {
        const engine = { INTEGRA_ENGINE: path.join(engineDir, 'integra-engine') };
        for (const script of ['check', 'test', 'smoke', 'smoke:assistant']) sh(GUI, 'npm', ['run', script], engine);
      });
      await step('Packaging and testing the installers', () => {
        sh(GUI, 'node', ['scripts/package-app.js', engineDir, out]);
        sh(GUI, 'npm', ['run', 'smoke:assistant'], { INTEGRA_APP: path.join(out, `${kind}.noindex`, 'Integra.app/Contents/MacOS/Integra') });
        return fs.readdirSync(out).filter(name => name.endsWith('.dmg')).map(name => path.join(out, name));
      });
      await step('Saving the upgrade', () => {
        const message = `build: upgrade dependencies\n\n${summary.length ? summary.map(line => '- ' + line).join('\n') : '- nothing newer; rebuilt and re-verified'}\n\nMade by Settings → Updates → Upgrade (scripts/upgrade.js), after the full test suite passed.\n`;
        // Commit in both before merging either, so a failure cannot leave one repository upgraded.
        for (const repo of [GUI, harness]) {
          if (sh(repo, 'git', ['status', '--porcelain', '--untracked-files=no'])) sh(repo, 'git', ['commit', '-qam', message]);
        }
        for (const repo of [GUI, harness]) {
          sh(repo, 'git', ['switch', 'main']); sh(repo, 'git', ['merge', '--ff-only', branch]); sh(repo, 'git', ['branch', '-d', branch]);
        }
        state.branched = false;
        if (state.engineBackup) fs.rmSync(state.engineBackup, { recursive: true, force: true });
      });
      await step('Staging the new version', () => {
        const staged = path.join(opts.stage, 'Integra.app');
        fs.rmSync(staged, { recursive: true, force: true }); fs.mkdirSync(opts.stage, { recursive: true });
        sh(GUI, '/usr/bin/ditto', [path.join(out, `${kind}.noindex`, 'Integra.app'), staged]);
        return staged;
      });
      report('Finished', 'done', summary.length ? summary : ['Everything was already up to date; rebuilt and re-verified']);
    } catch (error) {
      rollback();
      report('Finished', 'failed', `${error.message}. Nothing was changed.`);
      process.exitCode = 1;
    }
  })();
}

if (require.main === module) main();
module.exports = { compareVersions, repinRipgrep };
