'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { Unzip, UnzipInflate, zipSync } = require('fflate');
const { DOMParser } = require('@xmldom/xmldom');
const LIMIT = 64 * 1024 * 1024;

const CRC = Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function directory(bytes) {
  const data = Buffer.from(bytes); let end = data.length - 22;
  while (end >= Math.max(0, data.length - 65557)) {
    if (data.readUInt32LE(end) === 0x06054b50 && end + 22 + data.readUInt16LE(end + 20) === data.length) break;
    end--;
  }
  if (end < 0 || end < data.length - 65557 || data.readUInt16LE(end + 4) || data.readUInt16LE(end + 6)
    || data.readUInt16LE(end + 8) !== data.readUInt16LE(end + 10)) throw new Error('Malformed document archive');
  const count = data.readUInt16LE(end + 10), offset = data.readUInt32LE(end + 16);
  if (!count || count > 10000 || offset + data.readUInt32LE(end + 12) !== end) throw new Error('Malformed document archive');
  const entries = new Map(); let pos = offset, expanded = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || data.readUInt32LE(pos) !== 0x02014b50) throw new Error('Malformed document archive');
    const nameLength = data.readUInt16LE(pos + 28), next = pos + 46 + nameLength + data.readUInt16LE(pos + 30) + data.readUInt16LE(pos + 32);
    if (next > end || data.readUInt16LE(pos + 8) & 1 || ![0, 8].includes(data.readUInt16LE(pos + 10)))
      throw new Error('Unsupported document archive');
    const name = data.subarray(pos + 46, pos + 46 + nameLength).toString('utf8'), size = data.readUInt32LE(pos + 24);
    if (!name || name.includes('\\') || name.includes('\0') || name.startsWith('/') || name.split('/').includes('..') || entries.has(name))
      throw new Error('Invalid document archive path');
    if ((expanded += size) > LIMIT) throw new Error('The document archive expands beyond the size limit');
    entries.set(name, { size, crc: data.readUInt32LE(pos + 16) }); pos = next;
  }
  if (pos !== end) throw new Error('Malformed document archive');
  return entries;
}

function archive(bytes) {
  const expected = directory(bytes), entries = Object.create(null), started = new Set(); let expanded = 0;
  const unzip = new Unzip(file => {
    const meta = expected.get(file.name);
    if (!meta || started.has(file.name)) throw new Error('Malformed document archive');
    started.add(file.name);
    const chunks = []; let size = 0, crc = 0xffffffff;
    file.ondata = (error, chunk, final) => {
      if (error) throw error;
      expanded += chunk.length; size += chunk.length;
      if (expanded > LIMIT || size > meta.size) throw new Error('The document archive expands beyond the size limit');
      for (const byte of chunk) crc = CRC[(crc ^ byte) & 255] ^ (crc >>> 8);
      chunks.push(Buffer.from(chunk));
      if (final) {
        if (size !== meta.size || ((crc ^ 0xffffffff) >>> 0) !== meta.crc) throw new Error('Corrupt document archive');
        entries[file.name] = Buffer.concat(chunks);
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  for (let offset = 0; offset < bytes.length; offset += 16384)
    unzip.push(bytes.subarray(offset, offset + 16384), offset + 16384 >= bytes.length);
  if (Object.keys(entries).length !== expected.size) throw new Error('Truncated document archive');
  return entries;
}

function xmlText(bytes) {
  const source = Buffer.from(bytes).toString('utf8');
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('Document entities are unsupported');
  const doc = new DOMParser({ onError: level => { if (level !== 'warning') throw new Error('Malformed document XML'); } }).parseFromString(source, 'text/xml');
  const out = [];
  function walk(node) {
    if (node.nodeType === 3) { out.push(node.nodeValue); return; }
    if (node.localName === 'line-break') out.push('\n');
    else if (node.localName === 'tab') out.push('\t');
    else {
      for (let child = node.firstChild; child; child = child.nextSibling) walk(child);
      if (['p', 'h'].includes(node.localName)) out.push('\n\n');
    }
  }
  const body = doc.getElementsByTagNameNS('urn:oasis:names:tc:opendocument:xmlns:office:1.0', 'text')[0];
  if (!body) throw new Error('ODT has no text body');
  walk(body); return out.join('').trim();
}

async function extract(name, bytes) {
  const extension = name.split('.').pop().toLowerCase();
  if (extension === 'docx') {
    const checked = archive(bytes);
    if (!checked['word/document.xml']) throw new Error('DOCX has no document');
    for (const [file, data] of Object.entries(checked))
      if (/\.(xml|rels)$/i.test(file) && /<!DOCTYPE|<!ENTITY/i.test(data.toString('utf8'))) throw new Error('Document entities are unsupported');
    return (await require('mammoth').extractRawText({ buffer: Buffer.from(zipSync(checked, { level: 0 })) })).value;
  }
  if (extension === 'odt') {
    const files = archive(bytes);
    if (!files['content.xml']) throw new Error('ODT has no content');
    return xmlText(files['content.xml']);
  }
  if (extension === 'rtf') {
    const source = Buffer.from(bytes).toString('latin1');
    if (!/^\s*\{\\rtf\d/.test(source)) throw new Error('Malformed RTF document');
    const doc = await new Promise((resolve, reject) => require('rtf-parser').string(source, (error, value) => error ? reject(error) : resolve(value)));
    const text = node => typeof node.value === 'string' ? node.value : (node.content || []).map(text).join('');
    return doc.content.map(text).join('\n\n');
  }
  // Domino builds an inert DOM: scripts do not execute and external resources are not fetched.
  const doc = require('@mixmark-io/domino').createDocument(Buffer.from(bytes).toString('utf8'));
  for (const node of doc.querySelectorAll('script,style,head,noscript,template')) node.parentNode.removeChild(node);
  for (const node of doc.querySelectorAll('br,p,div,li,h1,h2,h3,h4,h5,h6,tr')) node.appendChild(doc.createTextNode('\n'));
  return doc.body.textContent.trim();
}

if (parentPort) extract(workerData.name, workerData.bytes).then(
  text => parentPort.postMessage({ text: text.slice(0, 400000) }),
  error => parentPort.postMessage({ error: error.message }),
);
module.exports = { archive, extract };
