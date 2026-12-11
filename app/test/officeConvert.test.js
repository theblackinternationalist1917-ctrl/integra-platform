'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { zipSync, strToU8 } = require('fflate');
const { archive } = require('../src/main/officeExtract');
const { convert } = require('../src/main/officeConvert');

const zip = files => zipSync(Object.fromEntries(Object.entries(files).map(([name, value]) => [name, strToU8(value)])));
test('bounded workers extract DOCX, ODT, RTF and inert HTML', async () => {
  const docx = zip({ '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello DOCX</w:t></w:r></w:p></w:body></w:document>' });
  assert.match(await convert('sample.docx', docx), /Hello DOCX/);
  const odt = zip({ 'content.xml': '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Hello ODT</text:p></office:text></office:body></office:document-content>' });
  assert.equal(await convert('sample.odt', odt), 'Hello ODT');
  assert.match(await convert('sample.rtf', strToU8('{\\rtf1\\ansi Hello RTF\\par Second line}')), /Hello RTF/);
  assert.equal(await convert('sample.html', strToU8('<head><title>Hidden</title></head><p>Hello HTML</p><script>throw 1</script>')), 'Hello HTML');
});

test('legacy formats, oversized input, malformed XML and malformed/expanded archives fail', async () => {
  for (const name of ['old.doc', 'old.rtfd', 'old.webarchive']) await assert.rejects(convert(name, strToU8('x')), /not supported/i);
  await assert.rejects(convert('x.html', new Uint8Array(25 * 1024 * 1024 + 1)), /25 MB/);
  const valid = zip({ 'content.xml': 'x' });
  assert.throws(() => archive(valid.subarray(0, valid.length - 5)), /archive/);
  assert.throws(() => archive(zip({ '../outside': 'x' })), /path/);
  const corrupt = Buffer.from(valid); corrupt[30 + 'content.xml'.length] ^= 1;
  assert.throws(() => archive(corrupt), /archive|data|EOF|size/);
  const inflated = Buffer.from(valid); const central = inflated.indexOf(Buffer.from([80, 75, 1, 2]));
  inflated.writeUInt32LE(65 * 1024 * 1024, central + 24);
  assert.throws(() => archive(inflated), /size limit/);
  await assert.rejects(convert('x.odt', zip({ 'content.xml': '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>' })), /entities/);
});
