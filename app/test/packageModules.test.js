'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runtimeModules } = require('../scripts/package-common');

// A packaged app that leaves out a library the page imports fails only when that view opens (the Atlas map did).
test('every package the renderer import map serves is copied into the app', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  const map = JSON.parse(/<script type="importmap">\s*([\s\S]*?)\s*<\/script>/.exec(html)[1]).imports;
  const wanted = new Set(Object.values(map).map((url) => /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(url)?.[1]).filter(Boolean));
  for (const css of html.matchAll(/node_modules\/((?:@[^/]+\/)?[^/]+)\/[^"]+\.css/g)) wanted.add(css[1]);
  const shipped = new Set(runtimeModules());
  assert.deepEqual([...wanted].filter((name) => !shipped.has(name)), []);
});
