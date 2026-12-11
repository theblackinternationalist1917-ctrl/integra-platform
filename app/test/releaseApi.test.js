const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createReleaseApi, newerVersion, ReleaseError } = require('../src/main/releaseApi');
const { isPrivate } = require('../src/main/privateAcl');
const feed = require('../src/main/releaseFeed');

const yaml = require('js-yaml');

/** A release as GitHub's REST API sends it, with the metadata file's own text. */
function fakeGitHub({ release, channel, status = 200, channelStatus = 200 } = {}) {
  const seen = [];
  const fetch = async (url, options) => {
    seen.push({ url, headers: options.headers, redirect: options.redirect });
    if (/\/releases\/latest$/.test(url)) {
      return new Response(JSON.stringify(release), { status, headers: { 'content-type': 'application/json' } });
    }
    if (/\/releases\/assets\/\d+$/.test(url)) {
      const body = typeof channel === 'string' ? channel : yaml.dump(channel);
      return new Response(body, { status: channelStatus });
    }
    throw new Error('unexpected request ' + url);
  };
  return { fetch, seen };
}

const RELEASE = {
  tag_name: 'v0.2.0', body: 'Faster sync', html_url: 'https://github.com/o/r/releases/tag/v0.2.0',
  published_at: '2026-10-25T00:00:00Z',
  assets: [
    { id: 1, name: 'Integra-0.2.0-apple-silicon.dmg', size: 10, digest: null },
    { id: 2, name: 'latest-mac.yml', size: 100, digest: null },
  ],
};
const CHANNEL = { version: '0.2.0', path: 'Integra-0.2.0-apple-silicon.dmg', sha512: 'abc',
  files: [{ url: 'Integra-0.2.0-apple-silicon.dmg', sha512: 'abc', size: 10 }] };

test('a newer version is compared by number, not by text', () => {
  assert.equal(newerVersion('0.2.0', '0.1.10'), true);      // 2 > 1 in the minor, where text would say 0.2.0 < 0.1.10
  assert.equal(newerVersion('0.1.10', '0.1.9'), true);
  assert.equal(newerVersion('0.1.9', '0.1.10'), false);
  assert.equal(newerVersion('0.1.10', '0.1.10'), false);
  assert.equal(newerVersion('0.2.0-beta.1', '0.1.0'), true); // the numeric part decides; prereleases are never offered
  assert.equal(newerVersion('not a version', '0.1.0'), false);
  assert.equal(newerVersion('', '0.1.0'), false);
});

test('the private release is read with the token, and its metadata names the installers', async () => {
  const { fetch, seen } = fakeGitHub({ release: RELEASE, channel: CHANNEL });
  const api = createReleaseApi({ feed, fetch });
  const info = await api.updateInfo('gh-token', 'darwin');
  assert.equal(info.version, '0.2.0');
  assert.equal(info.tag, 'v0.2.0');
  assert.equal(info.releaseNotes, 'Faster sync');
  assert.equal(info.page, 'https://github.com/o/r/releases/tag/v0.2.0');
  assert.deepEqual(info.files, CHANNEL.files);
  // Both requests carry the token, and the metadata is fetched as an asset, not a web page.
  assert.equal(seen.length, 2);
  for (const request of seen) assert.equal(request.headers.authorization, 'Bearer gh-token');
  assert.match(seen[0].url, new RegExp(`/repos/${feed.owner}/${feed.repo}/releases/latest$`));
  assert.match(seen[1].url, /\/releases\/assets\/2$/);
});

test('no token is a refusal before any request goes out', async () => {
  const { fetch, seen } = fakeGitHub({ release: RELEASE, channel: CHANNEL });
  const api = createReleaseApi({ feed, fetch });
  await assert.rejects(() => api.updateInfo(null, 'darwin'), error => {
    assert.ok(error instanceof ReleaseError);
    assert.match(error.message, /Settings → Updates/);
    return true;
  });
  assert.equal(seen.length, 0);
});

test('a refused request says what to do about it, in GitHub’s terms', async () => {
  for (const [status, pattern] of [[401, /not valid any more/], [403, /no read access/], [404, /was not found/]]) {
    const { fetch } = fakeGitHub({ release: RELEASE, channel: CHANNEL, status });
    await assert.rejects(() => createReleaseApi({ feed, fetch }).updateInfo('t', 'darwin'), pattern);
  }
});

test('a release whose metadata disagrees with it is refused, not staged', async () => {
  const { fetch } = fakeGitHub({ release: RELEASE, channel: { ...CHANNEL, version: '0.1.9' } });
  await assert.rejects(() => createReleaseApi({ feed, fetch }).updateInfo('t', 'darwin'), /says 0\.1\.9/);
});

test('a release with no metadata for this platform, or no sha512, cannot be trusted', async () => {
  const noAsset = { ...RELEASE, assets: [{ id: 1, name: 'Integra-0.2.0-apple-silicon.dmg' }] };
  const { fetch } = fakeGitHub({ release: noAsset, channel: CHANNEL });
  await assert.rejects(() => createReleaseApi({ feed, fetch }).updateInfo('t', 'darwin'), /carries no latest-mac\.yml/);

  const unsigned = fakeGitHub({ release: RELEASE, channel: { ...CHANNEL, files: [{ url: 'Integra-0.2.0-apple-silicon.dmg' }] } });
  await assert.rejects(() => createReleaseApi({ feed, fetch: unsigned.fetch }).updateInfo('t', 'darwin'), /no sha512/);
});

test('an unreadable metadata file is refused rather than guessed at', async () => {
  const { fetch } = fakeGitHub({ release: RELEASE, channel: 'not: [yaml' });
  await assert.rejects(() => createReleaseApi({ feed, fetch }).updateInfo('t', 'darwin'), /not readable/);
});

test('an asset downloads as bytes into a private file, on each platform’s terms', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-asset-'));
  const fetch = async () => new Response(Buffer.from('dmg-bytes'));
  const api = createReleaseApi({ feed, fetch });
  const dest = path.join(dir, 'Integra.dmg');
  await api.bytes('gh-token', 1, dest);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'dmg-bytes');
  // Windows has no mode bits (Node reports 0666 whatever the ACL says): privacy there is the DACL.
  const stat = fs.statSync(dest);
  assert.equal(await isPrivate(dest, stat), true, 'the downloaded installer is owner-only');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('every platform has a metadata file the updater knows how to read', async () => {
  await assert.rejects(() => createReleaseApi({ feed }).updateInfo('t', 'freebsd'), /cannot check for updates/);
});
