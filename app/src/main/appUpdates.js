'use strict';
/*
 * Settings → Updates → Integra: new versions of the app itself, from its GitHub releases, for every
 * installed copy (updates.js's Upgrade is the other path, for the Mac that holds the source).
 *
 * electron-updater finds the release, compares versions and reads its notes; nothing here parses
 * a feed. What happens next depends on how this copy was installed:
 *   - Windows (NSIS) and a Linux AppImage: electron-updater downloads the installer, checks its
 *     sha512 against the release's latest*.yml, and installs it when Integra quits or restarts.
 *   - macOS: Squirrel.Mac, electron-updater's Mac installer, accepts only a Developer ID–signed app,
 *     and Integra is signed locally (scripts/package-app.js, identity "-"). So the DMG named in the
 *     release's latest-mac.yml is downloaded by electron-updater's own downloader with that sha512,
 *     checked again here, opened read-only, and its Integra.app is staged only if its signature is
 *     intact and it is this app (bundle identifier), the version announced, for this Mac's processor.
 *     updates.js then swaps it in on restart and keeps the replaced app, so Restore brings it back.
 *   - Linux .deb or Flatpak: a notice with a link; the system's package tools install those.
 *
 * Installing waits for a quiet moment: never while an assistant turn is running (engineIpc's
 * `busy`). Restart asks, then waits for the turn to end; with automatic updates on, a downloaded
 * update also installs when Integra quits.
 *
 * A model on this computer may write a short "what changes for you" from the notes (the engine's
 * updates.explain: Apple Intelligence, else a downloaded LFM2.5). It is only shown, beside the notes;
 * no decision here reads it, and its failure only means the notes are shown alone.
 *
 * Off unless switched on in Settings: the choice lives in `<userData>/updates.noindex/releases.json`.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

/** Where releases come from. Private: read through GitHub's API with the saved token (releaseApi.js). */
const RELEASES = require('./releaseFeed');
const { createReleaseApi, newerVersion } = require('./releaseApi');
const CHECK_EVERY_MS = 6 * 3600 * 1000;
const FIRST_CHECK_MS = 60 * 1000;
const QUIET_POLL_MS = 5000;
/** The Mac installers' names (package-app.js): one per processor. */
const MAC_KIND = { arm64: 'apple-silicon', x64: 'intel' };
const MAC_LIPO = { arm64: 'arm64', x64: 'x86_64' };
const SUMMARY_MODEL = 'lfm2.5-2.6b';

/** How this copy installs an update: 'install' (electron-updater), 'stage' (the Mac swap), 'notice'. */
function installMode(platform, env = process.env) {
  if (platform === 'darwin') return 'stage';
  if (platform === 'win32') return 'install';
  return platform === 'linux' && env.APPIMAGE ? 'install' : 'notice';
}

/** GitHub's release notes (HTML, or one entry per version with fullChangelog) as plain text. */
function notesOf(info) {
  const notes = info?.releaseNotes;
  const html = Array.isArray(notes) ? notes.map(n => n.note || '').join('\n\n') : String(notes || '');
  return html.replace(/<(br|\/p|\/li|\/h\d)\s*\/?>/gi, '\n').replace(/<li[^>]*>/gi, '- ').replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n').trim();
}

/** The DMG for this Mac's processor in a latest-mac.yml, and where to fetch it from. */
function macFile(info, arch, feed) {
  const kind = MAC_KIND[arch];
  const file = (info.files || []).find(f => /\.dmg$/.test(f.url) && f.url.includes(kind) && f.sha512);
  if (!file) throw new Error(`This release has no installer for ${kind === 'intel' ? 'Intel' : 'Apple silicon'} Macs`);
  const url = /^https:\/\//.test(file.url) ? new URL(file.url)
    : feed.provider === 'generic' ? new URL(file.url, feed.url.replace(/\/?$/, '/'))
      : new URL(`https://github.com/${feed.owner}/${feed.repo}/releases/download/v${info.version}/${encodeURIComponent(file.url)}`);
  // `filename` is the asset's name in the release, which is how a private feed finds its bytes.
  return { ...file, filename: file.url, url };
}

async function sha512(file) {
  const hash = crypto.createHash('sha512');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('base64');
}

/** Run `act` once `busy()` is false, checking every `every` ms; resolves to act's result. */
function whenQuiet(busy, act, { every = QUIET_POLL_MS, onWait = () => {} } = {}) {
  if (!busy()) return Promise.resolve().then(act);
  onWait();
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (busy()) return;
      clearInterval(timer);
      Promise.resolve().then(act).then(resolve, reject);
    }, every);
  });
}

class AppUpdates {
  /**
   * `updates`: updates.js's Updates (its folder, bundle, swap and restore). `busy()`: whether an
   * assistant turn is running. `explain({notes, version, modelPath})`: the engine's summary.
   * `modelsDir`: where Settings → AI keeps downloaded models. `token()`: the saved read-only GitHub
   * token for the private release repository, or null. `updater`, `releaseApi`, `run` and `quietEvery`
   * are for tests.
   */
  constructor({ app, updates, busy, explain = null, modelsDir = null, onChange = () => {},
    platform = process.platform, arch = process.arch, env = process.env, updater = null, run = null,
    token = null, releaseApi = null, quietEvery = QUIET_POLL_MS }) {
    Object.assign(this, { app, updates, busy, explain, modelsDir, onChange, platform, arch, env, quietEvery });
    Object.assign(this, { token, releaseApi });
    this.feedValue = this.feed();
    this.mode = installMode(platform, env);
    // A private feed is read through the API, which cannot hand electron-updater an installer to
    // run: on Windows and Linux the new version is announced with its release page instead.
    if (this.feedValue.private && this.mode !== 'stage') this.mode = 'notice';
    this.file = path.join(updates.dir, 'releases.json');
    this.run = run || ((cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    this.injected = updater;
    this.state = { state: 'idle' };
    this.timer = null;
    this.ready = false;            // electron-updater has a downloaded installer
  }

  /** The release feed: RELEASES, or for an unpackaged build `INTEGRA_UPDATE_FEED` (a local test server). */
  feed() {
    const local = !this.app.isPackaged && this.env.INTEGRA_UPDATE_FEED;
    return local ? { provider: 'generic', url: local } : RELEASES;
  }

  /** The API reader for a private feed, built once. */
  api() {
    if (!this.client) this.client = (this.releaseApi || createReleaseApi)({ feed: this.feedValue });
    return this.client;
  }

  /** The saved token, read fresh each time: it can be replaced or revoked between checks. */
  async tokenValue() {
    try { return this.token ? await this.token() : null; } catch { return null; }
  }

  updater() {
    if (this.configured) return this.configured;
    const updater = this.injected || require('electron-updater').autoUpdater;
    updater.autoDownload = false;          // only after a check this module asked for
    updater.autoInstallOnAppQuit = false;  // set by `automatic`, below
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.logger = null;
    updater.forceDevUpdateConfig = !this.app.isPackaged && Boolean(this.env.INTEGRA_UPDATE_FEED);
    updater.setFeedURL(this.feed());
    updater.on?.('download-progress', p => this.set({ progress: Math.round(p.percent || 0) }));
    return (this.configured = updater);
  }

  automatic() {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')).automatic === true; } catch { return false; }
  }

  status() {
    // `staged`: a Mac app waiting in updates.noindex, from here or from the source Upgrade.
    // `private`: the feed is a private repository, so a check needs the saved token.
    return { ...this.state, automatic: this.automatic(), mode: this.mode, private: Boolean(this.feedValue.private),
      current: this.app.getVersion(), staged: this.mode === 'stage' && Boolean(this.updates.status().staged) };
  }

  set(change) { this.state = { ...this.state, ...change }; this.onChange(this.status()); }

  /** Switch automatic checks on or off; on starts one now. */
  setAutomatic(on) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ automatic: Boolean(on) }) + '\n');
    if (this.mode === 'install' && this.configured) this.configured.autoInstallOnAppQuit = Boolean(on);
    this.schedule(on ? 0 : null);
    this.onChange(this.status());
    return this.status();
  }

  /** At launch: with automatic updates on, a first check a minute in, then every six hours. */
  start() { if (this.automatic()) this.schedule(FIRST_CHECK_MS); }
  stop() { clearTimeout(this.timer); this.timer = null; }

  schedule(delay) {
    this.stop();
    if (delay === null) return;
    this.timer = setTimeout(async () => {
      try { if ((await this.check()).available && this.mode !== 'notice') await this.download(); } catch { /* shown in status */ }
      if (this.automatic()) this.schedule(CHECK_EVERY_MS);
    }, delay);
    this.timer.unref?.();
  }

  /** Is a newer Integra released? {available, version, notes}. The summary follows on its own. */
  async check() {
    if (['checking', 'downloading'].includes(this.state.state)) return this.status();
    this.set({ state: 'checking', error: null });
    try {
      const info = this.feedValue.private ? await this.privateInfo() : await this.publicInfo();
      if (!info) {
        this.set({ state: 'current', version: null, notes: null, summary: null, checked: new Date().toISOString() });
        return { available: false, ...this.status() };
      }
      if (this.state.version !== info.version) this.ready = false;
      const notes = notesOf(info);
      this.info = info;
      this.set({ state: this.ready ? 'ready' : 'available', version: info.version, notes, checked: new Date().toISOString(),
        summary: this.state.version === info.version ? this.state.summary : null, page: info.page || null });
      if (!this.state.summary) this.summarize(info.version, notes);
      return { available: true, ...this.status() };
    } catch (error) {
      this.set({ state: 'failed', error: `Could not check for updates: ${error.message}` });
      return { available: false, ...this.status() };
    }
  }

  /**
   * The private feed, read through GitHub's API with the saved token (releaseApi.js). Null when this
   * copy is already current — the API names the release either way, so the comparison is ours.
   */
  async privateInfo() {
    const info = await this.api().updateInfo(await this.tokenValue(), this.platform);
    return newerVersion(info.version, this.app.getVersion()) ? info : null;
  }

  /** A public feed, which electron-updater reads itself. Null when this copy is already current. */
  async publicInfo() {
    const result = await this.updater().checkForUpdates();
    const info = result?.updateInfo;
    if (!result || !result.isUpdateAvailable || !info) return null;
    return { ...info, page: this.feedValue.provider === 'github'
      ? `https://github.com/${RELEASES.owner}/${RELEASES.repo}/releases/tag/v${info.version}` : null };
  }

  /** The advisory summary; any failure leaves the notes to speak for themselves. */
  async summarize(version, notes) {
    if (!this.explain || !notes.trim()) return;
    try {
      const { text, by } = await this.explain({ notes, version, modelPath: this.summaryModel() }) || {};
      if (text && this.state.version === version) this.set({ summary: { text, by } });
    } catch { /* no model on this computer: the notes alone */ }
  }

  /** The downloaded LFM2.5 file, if Settings → AI → Local models has all of it. */
  summaryModel() {
    if (!this.modelsDir) return null;
    const entry = require('./localModels').CATALOG.find(m => m.id === SUMMARY_MODEL);
    const file = path.join(this.modelsDir, entry.file);
    try { return fs.statSync(file).size === entry.bytes ? file : null; } catch { return null; }
  }

  /** Fetch and verify the update; afterwards it is ready to install. */
  async download() {
    if (!this.info) throw new Error('Check for updates first');
    if (this.mode === 'notice') throw new Error(this.feedValue.private
      ? 'This release is private, so Integra can only point you at it: open the release page and install the new version yourself'
      : 'Install this version with your system’s software updater');
    if (this.state.state === 'downloading') return this.status();
    this.set({ state: 'downloading', progress: 0, error: null });
    try {
      if (this.mode === 'install') {
        await this.updater().downloadUpdate();
        this.updater().autoInstallOnAppQuit = this.automatic();
      } else {
        await this.stage(this.info);
      }
      this.ready = true;
      this.set({ state: 'ready', progress: 100 });
    } catch (error) {
      this.set({ state: 'failed', error: `The update was not installed: ${error.message}` });
    }
    return this.status();
  }

  /** macOS: download the DMG, check it, and stage its Integra.app for updates.js's swap. */
  async stage(info) {
    const file = macFile(info, this.arch, this.feed());
    const work = path.join(this.updates.dir, 'download');
    fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true });
    const dmg = path.join(work, 'Integra.dmg');
    try {
      if (this.feedValue.private) {
        // A private release's assets are only reachable with the token: the API hands over the bytes.
        const asset = (info.assets || []).find(entry => entry.name === file.filename);
        if (!asset) throw new Error(`${file.filename} is not an asset of this release`);
        await this.api().bytes(await this.tokenValue(), asset.id, dmg);
      } else {
        const { CancellationToken } = require('builder-util-runtime');
        await this.updater().httpExecutor.download(file.url, dmg, { sha512: file.sha512, cancellationToken: new CancellationToken(),
          onProgress: p => this.set({ progress: Math.round(p.percent || 0) }) });
      }
      if (await sha512(dmg) !== file.sha512) throw new Error('the download does not match the release');
      this.stageFrom(dmg, info.version);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  /** Copy Integra.app out of `dmg` into updates.noindex/staged, only if it is this app at `version`. */
  stageFrom(dmg, version) {
    const mount = fs.mkdtempSync(path.join(this.updates.dir, 'mount-'));
    const incoming = path.join(this.updates.dir, 'incoming.noindex', 'Integra.app');
    fs.rmSync(path.dirname(incoming), { recursive: true, force: true }); fs.mkdirSync(path.dirname(incoming), { recursive: true });
    this.run('/usr/bin/hdiutil', ['attach', dmg, '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount]);
    try {
      this.run('/usr/bin/ditto', [path.join(mount, 'Integra.app'), incoming]);
    } finally {
      try { this.run('/usr/bin/hdiutil', ['detach', mount, '-force']); } catch { /* already gone */ }
      fs.rmSync(mount, { recursive: true, force: true });
    }
    try {
      this.run('/usr/bin/codesign', ['--verify', '--deep', '--strict', incoming]);
      const plist = path.join(incoming, 'Contents/Info.plist');
      const key = name => this.run('/usr/bin/plutil', ['-extract', name, 'raw', '-o', '-', plist]).trim();
      const ours = this.updates.bundle() ? this.run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-',
        path.join(this.updates.bundle(), 'Contents/Info.plist')]).trim() : 'com.integra.gui';
      if (key('CFBundleIdentifier') !== ours) throw new Error('the download is not Integra');
      if (key('CFBundleShortVersionString') !== version) throw new Error(`the download is not version ${version}`);
      const archs = this.run('/usr/bin/lipo', ['-archs', path.join(incoming, 'Contents/MacOS', key('CFBundleExecutable'))]).trim().split(/\s+/);
      if (!archs.includes(MAC_LIPO[this.arch])) throw new Error('the download is for another kind of Mac');
      const staged = path.join(this.updates.dir, 'staged/Integra.app');
      fs.rmSync(path.dirname(staged), { recursive: true, force: true }); fs.mkdirSync(path.dirname(staged), { recursive: true });
      fs.renameSync(incoming, staged);
      return staged;
    } finally {
      fs.rmSync(path.dirname(incoming), { recursive: true, force: true });
    }
  }

  /** Install now, or as soon as no assistant turn is running; Integra restarts. */
  install() {
    if (this.state.state !== 'ready' && !(this.mode === 'stage' && this.updates.status().staged)) throw new Error('No update is ready to install');
    return whenQuiet(this.busy, () => {
      this.set({ state: 'installing' });
      if (this.mode === 'install') this.updater().quitAndInstall(false, true);
      else this.updates.restart();
    }, { every: this.quietEvery, onWait: () => this.set({ state: 'waiting' }) })
      .catch(error => this.set({ state: 'failed', error: `The update was not installed: ${error.message}` }));
  }

  /** On quit, with automatic updates on: a staged Mac update goes in without reopening. */
  quitting() {
    this.stop();
    if (this.mode === 'stage' && this.automatic() && this.ready && this.updates.status().staged) this.updates.installOnQuit();
  }
}

module.exports = { AppUpdates, RELEASES, installMode, notesOf, macFile, whenQuiet, sha512 };
