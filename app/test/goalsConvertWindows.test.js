'use strict';
// Goals reads Word and RTF sources through macOS's textutil; Windows (like Linux) has none and uses officeConvert.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { zipSync, strToU8 } = require('fflate');
const { convert } = require('../src/main/goals/ai');

test('on Windows, Goals reads a Word file without textutil and names Windows when a format is refused', async (t) => {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(() => Object.defineProperty(process, 'platform', real));
  const docx = zipSync({ 'word/document.xml': strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello Windows</w:t></w:r></w:p></w:body></w:document>') });
  assert.match(await convert('reading.docx', docx), /Hello Windows/);
  await assert.rejects(convert('old.doc', strToU8('x')), /not supported on Windows/);
});
