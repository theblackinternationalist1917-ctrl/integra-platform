'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { destination } = require('../src/main/browser');
const { allowed } = require('../src/main/ipcSecurity');
test('browser resolves addresses and encoded searches without executing local schemes', () => {
  assert.equal(destination('example.org/path'), 'https://example.org/path');
  assert.equal(destination('https://example.org/a?q=x'), 'https://example.org/a?q=x');
  assert.equal(destination('a question & answer'), 'https://duckduckgo.com/?q=a%20question%20%26%20answer');
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hello', 'integra-media://vault/private', 'https://user:secret@example.org', '', 'x'.repeat(8193)]) assert.throws(() => destination(url));
});
test('remote browser pages cannot use the application IPC bridge', () => {
  for (const channel of ['vault:read', 'assistant:send', 'browser:go', 'browser:show']) {
    assert.equal(allowed(channel, 'https://example.org'), false);
    assert.equal(allowed(channel, 'about:blank'), false);
  }
});
