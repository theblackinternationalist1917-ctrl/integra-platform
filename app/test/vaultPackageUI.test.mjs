import test from 'node:test';
import assert from 'node:assert/strict';
import { importPackage } from '../src/renderer/js/vaultPackage.js';

// Small dialog surface: drive actual UI events while keeping package I/O stubbed.
function setup(t, steps, { picked = { token: 'chosen', name: 'Travel', sealed: false }, fail = false } = {}) {
  const calls = [], statuses = [];
  class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.listeners = {}; }
    append(...nodes) { this.children.push(...nodes); }
    setAttribute() {}
    addEventListener(name, fn) { this.listeners[name] = fn; }
    focus() {}
    remove() {}
    close() { this.listeners.close?.(); }
    showModal() {
      queueMicrotask(() => {
        const nodes = [];
        const walk = node => { nodes.push(node); node.children.forEach(walk); }; walk(this);
        steps.shift()(nodes, this);
      });
    }
  }
  const previous = globalThis.document;
  globalThis.document = { createElement: tag => new Node(tag), body: new Node('body') };
  t.after(() => { globalThis.document = previous; });
  const api = { packages: {
    pick: async () => { calls.push(['pick']); return picked; },
    open: async input => { calls.push(['open', input]); return { root: '/new-vault', files: 3 }; },
    import: async input => {
      calls.push(['import', input]);
      if (fail) throw new Error('Could not import');
      return { files: 3, folder: 'Imported/Travel', renamed: 0 };
    },
  } };
  return { api, calls, statuses, status: text => statuses.push(text) };
}
const click = label => nodes => {
  const button = nodes.find(node => node.tag === 'button' && node.textContent === label);
  assert.ok(button, label); assert.ok(!button.disabled, `${label} is enabled`);
  button.listeners.click();
};

test('selecting a package then creating a vault returns its root for switching', async t => {
  const f = setup(t, [click('Create a new vault')]);
  assert.equal(await importPackage(f.api, f.status, { current: '/existing' }), '/new-vault');
  assert.deepEqual(f.calls, [['pick'], ['open', { token: 'chosen' }]]);
});

test('adding to the current vault imports without switching', async t => {
  const f = setup(t, [click('Add to current vault')]);
  assert.equal(await importPackage(f.api, f.status, { current: '/existing' }), null);
  assert.deepEqual(f.calls, [['pick'], ['import', { token: 'chosen' }]]);
  assert.deepEqual(f.statuses, ['3 files in Imported/Travel']);
});

test('Finder packages use the same choice and request the passphrase after it', async t => {
  const picked = { token: 'finder', name: 'Travel', sealed: true };
  const f = setup(t, [click('Add to current vault'), nodes => {
    nodes.find(node => node.tag === 'input').value = 'secret';
    nodes.find(node => node.tag === 'form').listeners.submit({ preventDefault() {} });
  }]);
  await importPackage(f.api, f.status, { picked, current: '/existing' });
  assert.deepEqual(f.calls, [['import', { token: 'finder', passphrase: 'secret' }]]);
});

test('without an open vault the existing-vault destination is disabled', async t => {
  const f = setup(t, [(nodes, dialog) => {
    assert.equal(nodes.find(node => node.textContent === 'Add to current vault').disabled, true);
    dialog.close(); // Escape closes a native dialog without choosing a destination.
  }]);
  assert.equal(await importPackage(f.api, f.status), null);
  assert.deepEqual(f.calls, [['pick']]);
});

test('cancelling the destination does not import anything', async t => {
  const f = setup(t, [click('Cancel')]);
  assert.equal(await importPackage(f.api, f.status, { current: '/existing' }), null);
  assert.deepEqual(f.calls, [['pick']]);
});

test('cancelling the file picker does not show the destination dialog', async t => {
  const f = setup(t, [], { picked: null });
  assert.equal(await importPackage(f.api, f.status), null);
  assert.deepEqual(f.calls, [['pick']]);
});

test('an import failure is reported without switching vaults', async t => {
  const f = setup(t, [click('Add to current vault')], { fail: true });
  assert.equal(await importPackage(f.api, f.status, { current: '/existing' }), null);
  assert.deepEqual(f.statuses, ['Could not import']);
});
