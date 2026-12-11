'use strict';
/*
 * Integra's releases live in a private repository, so electron-updater's GitHub provider cannot be
 * used: it reads github.com's public web endpoints (`releases.atom`, `/releases/latest`,
 * `/releases/download/…`), which answer 404 to an unauthenticated request and ignore a bearer
 * token. This module reads the same releases through GitHub's REST API with a read-only token
 * saved on this computer (Settings → Updates → Integra), and returns the `updateInfo` shape
 * electron-updater would have produced, so every check after it — the sha512, the staged swap,
 * the assistant-quiet wait — is unchanged.
 *
 * The token is the person's own: it never ships in an installer, and revoking it on GitHub stops
 * every copy at once. It is stored by localCredentials.js beside the assistant's keys.
 */
const fs = require('node:fs');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const yaml = require('js-yaml');
const { makePrivate } = require('./privateAcl');

const API = 'https://api.github.com';
const JSON_MS = 20_000;
const BYTES_MS = 15 * 60_000;
const CHANNEL_TEXT_MAX = 1024 * 1024;
/** The metadata file electron-updater would have read, per platform. */
const CHANNEL = { darwin: 'latest-mac.yml', win32: 'latest.yml', linux: 'latest-linux.yml' };

/** A failure a person can act on: what is wrong, and where to fix it. */
class ReleaseError extends Error {
  constructor(message, code = 'ERR_INTEGRA_RELEASE') { super(message); this.name = 'ReleaseError'; this.code = code; }
}

function channelName(platform) {
  const name = CHANNEL[platform];
  if (!name) throw new ReleaseError(`Integra cannot check for updates on ${platform}`);
  return name;
}

/** `0.2.0` is newer than `0.1.10`; anything unreadable is never newer. Prereleases are not offered. */
function newerVersion(candidate, current) {
  const parts = value => String(value || '').split('-')[0].split('.').map(part => (/^\d+$/.test(part) ? Number(part) : NaN));
  const a = parts(candidate), b = parts(current);
  if (!a.length || !b.length || a.some(Number.isNaN) || b.some(Number.isNaN)) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const left = a[i] || 0, right = b[i] || 0;
    if (left !== right) return left > right;
  }
  return false;
}

/** What each refusal means, in the words of the thing the person has to do about it. */
const REFUSAL = {
  401: () => new ReleaseError('The saved release token is not valid any more. Save a new one in Settings → Updates.', 'ERR_INTEGRA_RELEASE_TOKEN'),
  403: () => new ReleaseError('GitHub refused the saved release token: it has no read access to the release repository, or its rate limit is spent.', 'ERR_INTEGRA_RELEASE_TOKEN'),
  404: () => new ReleaseError('The release repository or the release was not found. A token without access to it reads exactly like this.', 'ERR_INTEGRA_RELEASE_NOT_FOUND'),
};

function createReleaseApi({ feed, fetch: doFetch = globalThis.fetch, jsonMs = JSON_MS, bytesMs = BYTES_MS } = {}) {
  if (!feed || !feed.owner || !feed.repo) throw new ReleaseError('No release repository is configured');

  const url = (pathname) => `${API}/repos/${encodeURIComponent(feed.owner)}/${encodeURIComponent(feed.repo)}${pathname}`;
  const auth = (token) => {
    if (typeof token !== 'string' || !token.trim()) {
      throw new ReleaseError('Integra’s releases are private, so checking for a new version needs a GitHub token. '
        + 'Save one in Settings → Updates → Integra.', 'ERR_INTEGRA_RELEASE_TOKEN');
    }
    return { authorization: `Bearer ${token.trim()}` };
  };

  /** One request; `parse` reads the body, and the timer covers the body too, not just the headers. */
  async function request(pathname, token, { accept, parse, ms }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      let response;
      try {
        response = await doFetch(url(pathname), {
          headers: { accept, 'x-github-api-version': '2022-11-28', 'user-agent': 'Integra', ...auth(token) },
          redirect: 'follow', signal: controller.signal,
        });
      } catch (error) {
        throw new ReleaseError(error?.name === 'AbortError'
          ? 'GitHub did not answer in time. Check the connection and try again.'
          : `Could not reach GitHub: ${error.message}`, 'ERR_INTEGRA_RELEASE_NETWORK');
      }
      if (!response.ok) {
        const refusal = REFUSAL[response.status];
        throw refusal ? refusal() : new ReleaseError(`GitHub answered ${response.status} for ${pathname}`);
      }
      return await parse(response);
    } finally { clearTimeout(timer); }
  }

  const json = (pathname, token, what) => request(pathname, token,
    { accept: 'application/vnd.github+json', ms: jsonMs, parse: async response => {
      try { return await response.json(); } catch { throw new ReleaseError(`GitHub sent no readable ${what}`); }
    } });

  /** A release as this module needs it: the tag, its notes, its page, and the assets' ids. */
  function normalize(release) {
    if (!release || typeof release.tag_name !== 'string') throw new ReleaseError('GitHub sent no readable release');
    return {
      tag: release.tag_name,
      version: release.tag_name.replace(/^v/, ''),
      notes: typeof release.body === 'string' ? release.body : '',
      page: typeof release.html_url === 'string' ? release.html_url : null,
      published: release.published_at || null,
      assets: (Array.isArray(release.assets) ? release.assets : [])
        .filter(asset => asset && typeof asset.name === 'string' && Number.isInteger(asset.id))
        .map(asset => ({ id: asset.id, name: asset.name, size: asset.size ?? null, digest: asset.digest || null })),
    };
  }

  return {
    /** The newest published, non-prerelease release (GitHub's own definition of `latest`). */
    async latest(token) { return normalize(await json('/releases/latest', token, 'release')); },

    /** What an installed copy needs to decide: is there a newer version, and what changes. */
    async updateInfo(token, platform) {
      const name = channelName(platform);   // named first: a platform with no metadata fails before any request
      const release = await this.latest(token);
      const asset = release.assets.find(entry => entry.name === name);
      if (!asset) {
        throw new ReleaseError(`Integra ${release.version} carries no ${name}, so this copy cannot check for updates. `
          + 'The release was published before that platform was packaged.', 'ERR_INTEGRA_RELEASE_INCOMPLETE');
      }
      const text = await request(`/releases/assets/${asset.id}`, token,
        { accept: 'application/octet-stream', ms: jsonMs, parse: async response => {
          const body = await response.text();
          if (body.length > CHANNEL_TEXT_MAX) throw new ReleaseError(`${name} is implausibly large`);
          return body;
        } });
      let channel;
      try { channel = yaml.load(text); } catch { throw new ReleaseError(`${name} in Integra ${release.version} is not readable`); }
      if (!channel || typeof channel.version !== 'string') throw new ReleaseError(`${name} in Integra ${release.version} names no version`);
      // The metadata and the release must agree: a mismatch is a release that was not finished.
      if (channel.version !== release.version) {
        throw new ReleaseError(`${name} says ${channel.version}, but the release is ${release.version}`);
      }
      const files = (Array.isArray(channel.files) ? channel.files : []).filter(file => file && typeof file.url === 'string');
      if (!files.length) throw new ReleaseError(`${name} in Integra ${release.version} lists no installers`);
      for (const file of files) {
        if (typeof file.sha512 !== 'string' || !file.sha512) {
          throw new ReleaseError(`${name} gives no sha512 for ${file.url}, so the download could not be checked`);
        }
      }
      return {
        tag: release.tag,
        version: release.version,
        releaseName: release.tag,
        releaseNotes: release.notes,
        page: release.page,
        published: release.published,
        path: typeof channel.path === 'string' ? channel.path : files[0].url,
        sha512: typeof channel.sha512 === 'string' ? channel.sha512 : files[0].sha512,
        files,
        assets: release.assets,
      };
    },

    /** An asset's bytes, to `dest`, owner-only on every platform (privateAcl.js). */
    async bytes(token, assetId, dest) {
      return request(`/releases/assets/${assetId}`, token,
        { accept: 'application/octet-stream', ms: bytesMs, parse: async response => {
          if (!response.body) throw new ReleaseError('GitHub sent no download');
          await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(dest, { mode: 0o600 }));
          // Windows has no mode bits, so the installer this app will open gets its own DACL.
          await makePrivate(dest);
          return dest;
        } });
    },
  };
}

module.exports = { createReleaseApi, channelName, newerVersion, ReleaseError, CHANNEL };
