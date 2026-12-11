'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { externalWriteGuard } = require('../src/main/externalWriteGuard');

test('native-dialog destinations require current permissions even outside the open vault', () => {
  const file = '/another/shared/Report.pdf';
  assert.throws(() => externalWriteGuard(undefined, file), /not available/);
  assert.throws(() => externalWriteGuard(() => ({ allowed: false, reason: 'The shared vault is locked' }), file), /locked/);
  let policyHash = 'first';
  const guard = externalWriteGuard((destination, options) => {
    assert.equal(destination, file); assert.equal(options.create, true);
    return { allowed: true, policyHash };
  }, file, { create: true });
  guard(); policyHash = 'second'; assert.throws(guard, /permissions changed/);
});
