'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ownerOnly, isPrivate, makePrivate, placePrivate } = require('../src/main/privateAcl');

const ME = 'S-1-5-21-1-2-3-1001', OTHER = 'S-1-5-21-1-2-3-1002';

test('an owner-only DACL is private; inherited, shared or foreign-owned ones are not', () => {
  assert.equal(ownerOnly(`O:${ME}G:${ME}D:P(A;;FA;;;${ME})(A;;FA;;;SY)`, ME), true);
  assert.equal(ownerOnly(`O:BAG:SYD:PAI(A;;FA;;;${ME})(A;;FA;;;SY)`, ME), true, 'an elevated session owns files as Administrators');
  assert.equal(ownerOnly(`O:${ME}G:${ME}D:(A;;FA;;;${ME})`, ME), false, 'not protected: the folder’s entries flow in');
  assert.equal(ownerOnly(`O:${ME}G:${ME}D:AI(A;ID;FA;;;${ME})(A;ID;FA;;;BU)`, ME), false, 'inherited Users access');
  assert.equal(ownerOnly(`O:${ME}D:P(A;;FA;;;${ME})(A;;FR;;;WD)`, ME), false, 'Everyone can read');
  assert.equal(ownerOnly(`O:${ME}D:P(A;;FA;;;${ME})(A;;FR;;;${OTHER})`, ME), false, 'another user can read');
  assert.equal(ownerOnly(`O:${OTHER}D:P(A;;FA;;;${ME})`, ME), false, 'owned by someone else');
  assert.equal(ownerOnly(`O:${ME}D:P(A;;FA;;;${ME})(D;;FA;;;WD)`, ME), true, 'deny entries only narrow access');
  assert.equal(ownerOnly(`O:${ME}D:P`, ME), false);
  const ADMIN = 'S-1-5-21-1-2-3-500';
  assert.equal(ownerOnly('O:LAG:S-1-5-21-1-2-3-513D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;LA)', ADMIN), true, 'the built-in Administrator is written LA');
  assert.equal(ownerOnly('O:LAD:PAI(A;;FA;;;LA)', ME), false, 'LA is someone else unless it is this account');
  assert.equal(ownerOnly('', ME), false);
});

test('POSIX privacy is still mode 0600', async () => {
  assert.equal(await isPrivate('x', { mode: 0o100600 }, 'darwin'), true);
  assert.equal(await isPrivate('x', { mode: 0o100644 }, 'linux'), false);
});

test('a file Integra placed is known private without reading its ACL back, until it changes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-acl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'store.json'), temp = file + '.tmp';
  fs.writeFileSync(temp, '{}', { mode: 0o600 });
  await placePrivate(temp, file, 'win32');
  // As Windows would see it; off Windows there is no PowerShell, so a real ACL read would throw.
  assert.equal(await isPrivate(file, fs.statSync(file), 'win32'), true);
  fs.chmodSync(file, 0o644); // a later change moves the change time: checked again, for real
  if (process.platform !== 'win32') await assert.rejects(isPrivate(file, fs.statSync(file), 'win32'));
});

test('on Windows a file is private only once Integra has set its ACL', { skip: process.platform !== 'win32' }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-acl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'secret.json');
  fs.writeFileSync(file, '{}');
  assert.equal(await isPrivate(file, fs.statSync(file)), false, 'a file inheriting its folder’s ACL');
  await makePrivate(file);
  const sddl = () => require('node:child_process').execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Acl -LiteralPath '${file}').Sddl`], { encoding: 'utf8' }).trim();
  assert.equal(await isPrivate(file, fs.statSync(file)), true, `after makePrivate: ${sddl()}`);
  const moved = path.join(dir, 'renamed.json');
  fs.renameSync(file, moved);
  assert.equal(await isPrivate(moved, fs.statSync(moved)), true, 'the ACL travels with a rename');
  // Placed by Integra, then loosened: the cached check does not hide the new entry.
  const placed = path.join(dir, 'placed.json'), temp = placed + '.tmp';
  fs.writeFileSync(temp, '{}'); await makePrivate(temp); await placePrivate(temp, placed);
  assert.equal(await isPrivate(placed, fs.statSync(placed)), true);
  require('node:child_process').execFileSync('icacls.exe', [placed, '/grant', '*S-1-1-0:R', '/Q']);
  assert.equal(await isPrivate(placed, fs.statSync(placed)), false, 'Everyone can read it now');
});
