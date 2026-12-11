'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { browserBlocker } = require('../src/main/browserBlocker');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-blocker-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let handler, url = 'https://example.org/page';
  const options = { session: { webRequest: { onBeforeRequest: (_filter, callback) => { handler = callback; } } }, getURL: () => url, settingsPath: path.join(dir, 'settings.json') };
  return { create: () => browserBlocker(options), site: value => { url = value; }, request(target, resourceType = 'script') { let result; handler({ url: target, resourceType }, r => { result = r; }); return result.cancel; } };
}
test('bundled rules block ads and third-party trackers while allowing page navigation and ordinary assets', t => {
  const f = fixture(t), blocker = f.create();
  assert.equal(f.request('https://ad.doubleclick.net/ad.js'), true);
  assert.equal(f.request('https://www.google-analytics.com/analytics.js'), true);
  assert.equal(f.request('https://example.org/app.js'), false);
  assert.equal(f.request('https://ad.doubleclick.net/', 'mainFrame'), false);
  assert.equal(blocker.state().blocked, 2);
  blocker.reset(); assert.equal(blocker.state().blocked, 0);
});
test('site exceptions persist, stay confined to the selected hostname and can be reversed', t => {
  const f = fixture(t); let blocker = f.create();
  blocker.toggle(); assert.equal(f.request('https://ad.doubleclick.net/ad.js'), false);
  blocker = f.create(); assert.equal(blocker.state().enabled, false);
  f.site('https://another.example.org'); assert.equal(f.request('https://ad.doubleclick.net/ad.js'), true);
  f.site('https://example.org/other'); blocker.toggle(); assert.equal(f.request('https://ad.doubleclick.net/ad.js'), true);
});
