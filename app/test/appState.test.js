'use strict';
/*
 * What the app keeps between sessions is not lost to two saves at once, to a file it cannot read,
 * or to quitting a moment after a change.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createAppState } = require('../src/main/appState');
const { readJson } = require('../src/main/jsonFile');
const { History } = require('../src/main/history');

async function dir(t) {
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-state-'));
  t.after(() => fs.rm(out, { recursive: true, force: true }));
  return out;
}

test('two parts of the app saving at once both keep their change', async (t) => {
  const file = path.join(await dir(t), 'state.json');
  const store = createAppState(file);
  const seed = await store.load();
  seed.prefs = { theme: 'paper', assistant: { model: 'a' } };
  seed.pinboard = { '/v1': { own: ['A.md'] } };
  await store.save(seed);
  // Settings reads, waits on a dialog; meanwhile a pin is made and the theme changes.
  const settings = await store.load(), pins = await store.load(), prefs = await store.load();
  pins.pinboard = { ...pins.pinboard, '/v2': { own: ['B.md'] } };
  await store.save(pins);
  prefs.prefs = { ...prefs.prefs, theme: 'dark' };
  await store.save(prefs);
  settings.prefs = { ...settings.prefs, assistant: { model: 'b' } };
  await store.save(settings);
  const after = await store.load();
  assert.deepEqual(after.pinboard, { '/v1': { own: ['A.md'] }, '/v2': { own: ['B.md'] } });
  assert.deepEqual(after.prefs, { theme: 'dark', assistant: { model: 'b' } });
});

test('a removal is kept, and a key changed twice through one object writes the latest', async (t) => {
  const file = path.join(await dir(t), 'state.json');
  const store = createAppState(file);
  const s = await store.load();
  s.recentVaults = ['/a', '/b']; s.lastVault = '/a';
  await store.save(s);
  const forget = await store.load();
  delete forget.lastVault; forget.recentVaults = ['/b'];
  await store.save(forget);
  forget.recentVaults = [];
  await store.save(forget);
  assert.deepEqual(await store.load(), { recentVaults: [], prefs: {} });
});

test('a state file that cannot be read is kept aside, never saved over', async (t) => {
  const folder = await dir(t), file = path.join(folder, 'state.json');
  await fs.writeFile(file, '{"recentVaults": ["/my/vault"], "prefs": {');
  const store = createAppState(file);
  const s = await store.load();
  assert.deepEqual(s, { recentVaults: [], prefs: {} });
  s.prefs.theme = 'dark';
  await store.save(s);
  const aside = (await fs.readdir(folder)).find((n) => n.startsWith('state.json.unreadable-'));
  assert.ok(aside);
  assert.match(await fs.readFile(path.join(folder, aside), 'utf8'), /\/my\/vault/);
  assert.deepEqual(await readJson(path.join(folder, 'missing.json'), () => 'fresh'), 'fresh');
});

test('history written a moment after a change is written at quit instead, with a turn still running', async (t) => {
  const base = await dir(t);
  const history = new History(base, () => '/vault', () => {}, () => 1);
  const owner = { root: '/vault', generation: 1 };
  await history.edit('Note.md', 'old', 'new', owner);
  await history.event({ type: 'turn_started', message: 'what changed?', engine_generation: 1, vault_root: '/vault', vault_generation: 1 });
  history.flushSync(); // before the 800 ms timer
  const logs = path.join(base, 'history', (await fs.readdir(path.join(base, 'history')))[0]);
  const edits = JSON.parse(await fs.readFile(path.join(logs, 'edits.json'), 'utf8'));
  const ai = JSON.parse(await fs.readFile(path.join(logs, 'ai.json'), 'utf8'));
  assert.equal(edits[0].path, 'Note.md');
  assert.equal(ai[0].prompt, 'what changed?');
  assert.equal(ai[0].status, 'interrupted');
});

test('an unreadable history log is kept aside, not replaced by an empty one', async (t) => {
  const base = await dir(t);
  const probe = new History(base, () => '/vault', () => {}, () => 1);
  const logs = (await probe.context()).dir;
  await fs.mkdir(logs, { recursive: true });
  await fs.writeFile(path.join(logs, 'edits.json'), '[{"kind":"edit"');
  const history = new History(base, () => '/vault', () => {}, () => 1);
  await history.edit('Note.md', 'a', 'b', { root: '/vault', generation: 1 });
  history.flushSync();
  const names = await fs.readdir(logs);
  assert.ok(names.some((n) => n.startsWith('edits.json.unreadable-')));
});
