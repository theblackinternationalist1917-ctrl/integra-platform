'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { indexKey } = require('../src/main/sealed/indexKey');

test('a sealed vault sends a 32-byte index key derived from its key; a plain one sends none', () => {
  const a = indexKey({ sealed: { vbk: Buffer.alloc(32, 1) } }), b = indexKey({ sealed: { vbk: Buffer.alloc(32, 2) } });
  assert.equal(Buffer.from(a, 'base64').length, 32);
  assert.notEqual(a, b);
  assert.notEqual(Buffer.from(a, 'base64').toString('hex'), Buffer.alloc(32, 1).toString('hex'), 'not the vault key itself');
  assert.equal(indexKey({ sealed: null }), undefined);
  assert.equal(indexKey(null), undefined);
});
