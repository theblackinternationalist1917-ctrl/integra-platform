import { test } from 'node:test';
import assert from 'node:assert/strict';

class Node {
  constructor() { this.style = { setProperty() {} }; this.classList = { toggle() {} }; }
  setAttribute() {} addEventListener() {} append() {} replaceChildren() {}
}

test('a file opened before join readiness gets a live binding when the same policy becomes ready', async t => {
  const before = { document: globalThis.document, window: globalThis.window, addEventListener: globalThis.addEventListener };
  t.after(() => Object.assign(globalThis, before));
  globalThis.addEventListener = () => {};
  const { collabSetup } = await import('../src/renderer/js/collabSetup.js');
  const nodes = new Map();
  globalThis.document = { body: new Node(), addEventListener() {}, createElement: () => new Node(),
    getElementById: id => { if (!nodes.has(id)) nodes.set(id, new Node()); return nodes.get(id); },
    querySelector: () => null, querySelectorAll: () => [] };
  globalThis.window = { addEventListener() {} };
  let opened = 0;
  const editor = { isOpen: true, path: 'Note.md', shared: false, session: null, setWritable() {} };
  const collab = { shared: true, session: null, refresh() {}, presence: () => [],
    permission: () => ({ writable: true }), state: null };
  const tree = { async onOpen(path) {
    assert.equal(path, 'Note.md'); opened++;
    editor.shared = true; editor.session = collab.session = {};
  } };
  collabSetup({ api: { collab: {} }, collab, editor, tree, setStatus() {} });
  const state = { open: true, root: '/vault', vault: { id: 'team', policyHash: 'same-policy', permissionsReady: false } };
  await collab.onChange(state);
  assert.equal(opened, 0, 'do not reopen into another file fallback while joining');
  state.vault.permissionsReady = true;
  await collab.onChange(state);
  assert.equal(opened, 1, 'attach the editor without requiring a policy hash change');
  await collab.onChange(state);
  assert.equal(opened, 1, 'an attached note keeps its cursor and undo state');
  collab.session = null; // reset detached the old replica while editor still references it
  state.vault.permissionsReady = false;
  await collab.onChange(state, { reset: true });
  assert.equal(opened, 1);
  state.vault.permissionsReady = true;
  await collab.onChange(state);
  assert.equal(opened, 2, 'replace a stale binding when verification resumes');
});
