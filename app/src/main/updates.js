'use strict';
/*
 * Settings → Updates: what Integra is built on, what is newer, and the Upgrade button.
 *
 * Checking only reads public version lists (npm, GitHub, PyPI). Upgrading runs this Mac's source
 * checkout of Integra through scripts/upgrade.js, which upgrades on a branch, tests everything and
 * stages a new Integra.app only if all of it passes; it is offered only where the source folders in
 * `<userData>/source.json` exist ({"gui": ".../Integra GUI", "harness": ".../Experimental Harness"}).
 * A copy of Integra given to someone else has no such file: it shows its versions, and new
 * versions of the app come from its releases instead (appUpdates.js, which stages them here too).
 *
 * The staged app replaces the running one on restart, by a small script that waits for this
 * process to exit; the replaced app is kept in `<userData>/updates.noindex/previous` so it can be
 * restored. The `.noindex` suffix keeps Spotlight, and so the macOS app list, from showing these
 * copies as more Integras.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { readCapped } = require('./goals/community');

/** How many Electron majors receive fixes: the newest three (electronjs.org/docs/latest/tutorial/electron-timelines). */
const SUPPORTED_MAJORS = 3;
const ENGINE_LIBRARIES = ['numpy', 'sentencepiece', 'typesafe-sdk'];

/** The engine's own libraries, from the versions.json its build writes (ops/package_runtime.py). */
function engineLibraries(file) {
  try {
    const all = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Object.fromEntries(ENGINE_LIBRARIES.filter(name => all[name]).map(name => [name, all[name]]));
  } catch { return {}; }
}

/** Whether an Electron version still gets fixes, given the newest release. */
function electronSupported(current, latest) {
  return Number(String(current).split('.')[0]) > Number(String(latest).split('.')[0]) - SUPPORTED_MAJORS;
}

/** The shell script that, once process `pid` has exited, puts $FROM where $APP is (keeping the
    old $APP as $KEEP) and then runs `then`. Nothing moves until the old app has quit. */
function swapScript(pid, then = 'open "$APP"') {
  return [
    `while kill -0 ${pid} 2>/dev/null; do sleep 0.2; done`,
    '[ ! -e "$KEEP.tmp" ] || exit 1',
    'mv "$APP" "$KEEP.tmp" || exit 1',
    'if ! mv "$FROM" "$APP"; then rm -rf "$APP"; mv "$KEEP.tmp" "$APP"; exit 1; fi',
    'rm -rf "$KEEP" && mv "$KEEP.tmp" "$KEEP" || exit 1',
    then,
  ].join('\n');
}

class Updates {
  constructor({ app, resources, root, platform = process.platform }) {
    this.app = app;
    this.resources = resources;            // Contents/Resources when packaged
    this.root = root;                      // the app's own folder (Resources/app, or the checkout)
    this.platform = platform;
    this.dir = path.join(app.getPath('userData'), 'updates.noindex');
    this.running = null;
  }

  source() {
    if (this.platform !== 'darwin') return null;
    try {
      const { gui, harness } = JSON.parse(fs.readFileSync(path.join(this.app.getPath('userData'), 'source.json'), 'utf8'));
      if (fs.existsSync(path.join(gui, 'scripts/upgrade.js')) && fs.existsSync(path.join(harness, 'ops/package_runtime.py'))) return { gui, harness };
    } catch { /* no source checkout on this Mac */ }
    return null;
  }

  /** The .app bundle this process runs from, when packaged. */
  bundle() {
    if (this.platform !== 'darwin') return null;
    const exe = this.app.getPath('exe'), at = exe.indexOf('.app/');
    return this.app.isPackaged && at > 0 ? exe.slice(0, at + 4) : null;
  }

  status() {
    const read = file => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return null; } };
    const pkg = name => { try { return JSON.parse(fs.readFileSync(path.join(this.root, 'node_modules', name, 'package.json'), 'utf8')).version; } catch { return null; } };
    const ripgrep = this.app.isPackaged ? path.join(this.resources, 'ripgrep/VERSION') : path.join(this.root, 'vendor/ripgrep/VERSION');
    const engine = this.app.isPackaged ? path.join(this.resources, 'engine/versions.json') : null;
    return {
      versions: { electron: process.versions.electron, codemirror: pkg('@codemirror/view'), ripgrep: read(ripgrep),
        ...(engine ? engineLibraries(engine) : {}) },
      canUpgrade: Boolean(this.source()) && Boolean(this.bundle()),
      running: Boolean(this.running),
      staged: this.platform === 'darwin' && fs.existsSync(path.join(this.dir, 'staged/Integra.app')),
      previous: this.platform === 'darwin' && fs.existsSync(path.join(this.dir, 'previous/Integra.app')),
    };
  }

  /** Newest releases, from public version lists; a list that cannot be reached is left out. */
  async check() {
    const json = async url => {
      try {
        const r = await fetch(url, { headers: { 'User-Agent': 'Integra' }, redirect: 'error', signal: AbortSignal.timeout(15000) });
        return r.ok ? JSON.parse((await readCapped(r, 8 * 1024 * 1024, 'Update response')).toString('utf8')) : null;
      } catch { return null; }
    };
    const [electron, codemirror, ripgrep, ...python] = await Promise.all([
      json('https://registry.npmjs.org/electron/latest'), json('https://registry.npmjs.org/@codemirror/view/latest'),
      json('https://api.github.com/repos/BurntSushi/ripgrep/releases/latest'),
      ...['numpy', 'sentencepiece', 'typesafe-sdk'].map(name => json(`https://pypi.org/pypi/${name}/json`)),
    ]);
    const latest = { electron: electron?.version, codemirror: codemirror?.version, ripgrep: ripgrep?.tag_name?.replace(/^v/, ''),
      numpy: python[0]?.info?.version, sentencepiece: python[1]?.info?.version, 'typesafe-sdk': python[2]?.info?.version };
    const { versions } = this.status();
    return { latest, electronSupported: latest.electron ? electronSupported(versions.electron, latest.electron) : null };
  }

  /** Run scripts/upgrade.js; `onProgress` gets each {step, status, detail}. Resolves when it ends. */
  upgrade(onProgress) {
    const source = this.source();
    if (!source) return Promise.reject(new Error('Upgrading needs the Integra source folders on this Mac'));
    if (this.running) return Promise.reject(new Error('An upgrade is already running'));
    fs.mkdirSync(this.dir, { recursive: true });
    const log = path.join(this.dir, `upgrade-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.log`);
    const quote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
    // A login shell, so node, npm and git are found the way they are in Terminal.
    const command = `exec node scripts/upgrade.js --harness ${quote(source.harness)} --stage ${quote(path.join(this.dir, 'staged'))} --log ${quote(log)}`;
    return new Promise((resolve) => {
      const child = spawn('/bin/zsh', ['-lc', command], { cwd: source.gui, stdio: ['ignore', 'pipe', 'pipe'] });
      this.running = child;
      let buffer = '', last = null;
      child.stdout.on('data', chunk => {
        buffer += chunk;
        for (let at; (at = buffer.indexOf('\n')) >= 0;) {
          const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
          try { last = JSON.parse(line); onProgress(last); } catch { /* not a progress line */ }
        }
      });
      child.stderr.on('data', chunk => fs.appendFileSync(log, chunk));
      child.on('close', code => { this.running = null; resolve({ ok: code === 0, last, log }); });
    });
  }

  /** Quit, move `from` over the running app (keeping the old one in `keep`), and open it again.
      `reopen: false` is for a quit already under way: the swap waits for it and opens nothing. */
  swap(from, keep, { reopen = true } = {}) {
    const app = this.bundle();
    if (!app || !fs.existsSync(from)) throw new Error('Nothing to install');
    fs.mkdirSync(path.dirname(keep), { recursive: true });
    spawn('/bin/sh', ['-c', swapScript(process.pid, reopen ? undefined : 'true')], { detached: true, stdio: 'ignore', env: { APP: app, FROM: from, KEEP: keep } }).unref();
    if (reopen) this.app.quit();
  }

  /** As Integra quits: the staged app goes in once this process has exited (appUpdates.js). */
  installOnQuit() { this.swap(path.join(this.dir, 'staged/Integra.app'), path.join(this.dir, 'previous/Integra.app'), { reopen: false }); }

  restart() { this.swap(path.join(this.dir, 'staged/Integra.app'), path.join(this.dir, 'previous/Integra.app')); }

  restore() {
    // The previous version comes back; the one it replaces becomes "previous" in turn.
    const previous = path.join(this.dir, 'previous/Integra.app');
    this.swap(previous, previous);
  }
}

module.exports = { Updates, engineLibraries, electronSupported, swapScript };
