import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withMoves } from '../src/renderer/js/followMoves.js';

test('rename and move report each finished move, and nothing else changes', async () => {
  const seen = [];
  const raw = {
    platform: 'darwin',
    vault: {
      read: async () => 'r',
      rename: async () => undefined,
      move: async (paths, dir) => paths.map((p) => ({ from: p, to: `${dir}/${p}` })),
    },
  };
  const api = withMoves(raw, (from, to) => seen.push([from, to]));
  assert.equal(api.platform, 'darwin');
  assert.equal(await api.vault.read(), 'r');
  await api.vault.rename('A.md', 'B.md');
  assert.deepEqual(await api.vault.move(['x.md', 'y.md'], 'dir'), [{ from: 'x.md', to: 'dir/x.md' }, { from: 'y.md', to: 'dir/y.md' }]);
  assert.deepEqual(seen, [['A.md', 'B.md'], ['x.md', 'dir/x.md'], ['y.md', 'dir/y.md']]);
});

test('a failed rename reports nothing', async () => {
  const seen = [];
  const api = withMoves({ vault: { rename: async () => { throw new Error('taken'); } } }, (...m) => seen.push(m));
  await assert.rejects(api.vault.rename('A.md', 'B.md'), /taken/);
  assert.deepEqual(seen, []);
});
