import { test } from 'node:test';
import assert from 'node:assert/strict';
import { returnHome } from '../src/renderer/js/returnHome.js';

function fixture(flush = async () => {}) {
  const calls = [];
  const deps = {
    editor: { flush, close: () => calls.push('editor.close') },
    split: { saveAll: async () => calls.push('saveAll'), reset: () => calls.push('split.reset') },
    bar: { setVisible: (value) => calls.push(['bar', value]) },
    backlinks: { clear: () => calls.push('backlinks.clear') },
    tree: { setActive: (path) => calls.push(['tree', path]) },
    explorer: { close: () => calls.push('explorer.close') },
    centreViews: { close: (id, options) => calls.push(['view', id, options]) },
    wideAssistant: { wide: false, toggle: () => calls.push('wide.toggle') },
    els: { crumb: { textContent: 'A.md' }, emptyState: { dataset: { mode: 'no-note' } } },
    setEmptyState: (mode) => calls.push(['empty', mode]),
    setStatus: (message) => calls.push(['status', message]),
  };
  return { deps, calls };
}

test('Home saves before closing views and never restores a Goals note', async () => {
  let release;
  const { deps, calls } = fixture(() => new Promise((resolve) => { release = resolve; }));
  const done = returnHome(deps);
  await Promise.resolve();
  assert.equal(calls.some((c) => c === 'editor.close'), false);
  release();
  await done;
  assert.deepEqual(calls.find((c) => Array.isArray(c) && c[1] === 'goals'), ['view', 'goals', { animate: false, restore: false }]);
  assert.ok(calls.indexOf('editor.close') > calls.indexOf('split.reset'));
  assert.deepEqual(calls.at(-1), ['empty', 'no-note']);
  assert.equal(deps.els.crumb.textContent, '');
});

test('Home keeps the current view when saving fails', async () => {
  const { deps, calls } = fixture(async () => { throw new Error('save failed'); });
  await returnHome(deps);
  assert.equal(calls.some((c) => c === 'editor.close'), false);
  assert.deepEqual(calls.at(-1), ['status', "Couldn't return Home: save failed"]);
});
