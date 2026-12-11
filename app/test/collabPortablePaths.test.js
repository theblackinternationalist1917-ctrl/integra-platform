const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cleanPath, cleanFolder, whyNotCarried } = require('../src/main/collab/paths');

test('shared paths reject names that Windows cannot create on every platform', () => {
  for (const name of ['CON.md', 'aux.txt', 'NUL.md', 'COM1.md', 'LPT9.txt', 'Folder./Note.md',
    'What?.md', 'A*B.md', 'a|b.txt', 'a<b>.md', 'a"b.md']) {
    assert.equal(cleanPath(name), null, name);
    assert.match(whyNotCarried(name), /Windows/, name);
  }
  assert.equal(cleanFolder('NUL'), null);
  assert.equal(cleanPath('Notes/Café.md'), 'Notes/Café.md');
  assert.equal(cleanPath('Notes/Meeting.md'), 'Notes/Meeting.md');
  assert.equal(cleanPath('Notes/COM10.md'), 'Notes/COM10.md');
});

test('portable policy reserves device-like basenames and bounds expanded Unicode casing', () => {
  const { portablePath } = require('../src/main/collab/paths');
  for (const raw of ['NUL .md', 'CONIN$.txt', 'CONOUT$.txt', `${'İ'.repeat(120)}.md`]) {
    const rel = portablePath(raw); assert.ok(cleanPath(rel), raw); assert.ok(Buffer.byteLength(rel) <= 255);
  }
});
