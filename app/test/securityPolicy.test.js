'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { uiPreferences, assistantSettings, confirmExternalOpen } = require('../src/main/securityPolicy');
test('ordinary UI preferences work, while engine authority and malformed values are refused', () => {
  assert.deepEqual(uiPreferences({ zoom: 1.2, fonts: {}, palette: null, leftWidth: '280px', pdfExport: {} }), { zoom: 1.2, fonts: {}, palette: null, leftWidth: '280px', pdfExport: {} });
  for (const value of [{ assistant: {} }, { engineCommand: ['/program'] }, { recentVaults: ['/secret'] }, { zoom: '1.2' }, { editor: [] }, JSON.parse('{"__proto__": {"assistant":{}}}')]) assert.throws(() => uiPreferences(value));
});
test('the title layout is an ordinary UI preference, and only an object', () => {
  const titleFormat = { wrap: 'balance', align: 'center', size: 'large' };
  assert.deepEqual(uiPreferences({ titleFormat }), { titleFormat });
  assert.throws(() => uiPreferences({ titleFormat: 'balance' }));
});
test('the shell\'s remembered panel page is a plain lowercase id, or a reset', () => {
  assert.deepEqual(uiPreferences({ panelPage: 'notes' }), { panelPage: 'notes' });
  assert.deepEqual(uiPreferences({ panelPage: null }), { panelPage: null });
  for (const value of [{ panelPage: 'two words' }, { panelPage: 3 }, { panelPage: '../vault' }, { panelPage: 'x'.repeat(64) }]) assert.throws(() => uiPreferences(value));
});
test('assistant configuration uses a closed typed schema and strips stored host-only settings', () => {
  for (const settings of [{ extra: true }, { timeout: '60' }, { max_turns: 2.5 }, { apple_goals: 'true' }, { trace_path: '/outside' }, { key_env: 'PATH' }, { base_url: 'http://remote.example' }, { web_reader: 'always' }]) assert.throws(() => assistantSettings(settings));
  assert.deepEqual(assistantSettings({ web_reader: 'builtin' }), { web_reader: 'builtin' });
  assert.deepEqual(assistantSettings({ model: 'm', trace_path: '/old', capture_content: true, local_model_path: '/old' }, { stored: true }), { model: 'm' });
});
test('directories named like safe documents still need confirmation, and replacement invalidates approval', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-open-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'Application.md'); await fs.mkdir(folder);
  let count = 0;
  await assert.rejects(confirmExternalOpen({ showMessageBox: async () => { count++; return { response: 0 }; } }, null, folder), /cancelled/);
  assert.equal(count, 1);
  const script = path.join(dir, 'fixture.command'); await fs.writeFile(script, 'fixture');
  await assert.rejects(confirmExternalOpen({ showMessageBox: async () => { await fs.rename(script, script + '.old'); await fs.writeFile(script, 'other'); return { response: 1 }; } }, null, script), /changed/);
  const note = path.join(dir, 'Note.md'); await fs.writeFile(note, '# Note');
  assert.equal(await confirmExternalOpen({ showMessageBox: () => { throw new Error('Unexpected dialog'); } }, null, note), await fs.realpath(note));
});
