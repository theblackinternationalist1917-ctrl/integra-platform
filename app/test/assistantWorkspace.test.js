import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openAssistantWorkspace, toggleAssistantWorkspace } from '../src/renderer/js/assistantWorkspace.js';

function fixture({ hubOpen = true, wide = false } = {}) {
  const calls = [];
  const hub = { isOpen: () => hubOpen };
  const deps = {
    centreViews: {
      get: (id) => (id === 'hub' ? hub : null),
      close: (id, options) => calls.push(['close', id, options]),
    },
    wideAssistant: {
      wide,
      open: () => calls.push('open'),
      toggle: () => calls.push('toggle'),
    },
    focus: () => calls.push('focus'),
  };
  return { deps, calls };
}

test('opening from the Hub steps it aside, opens the workspace once, and focuses the composer', () => {
  const { deps, calls } = fixture();
  openAssistantWorkspace(deps);
  assert.deepEqual(calls, [['close', 'hub', { animate: false }], 'open', 'focus']);
});

test('opening never retargets: only the Hub close, the open, and focus happen', () => {
  const { deps, calls } = fixture();
  openAssistantWorkspace(deps);
  assert.ok(!calls.some((c) => Array.isArray(c) && c[0] !== 'close'));
  assert.equal(calls.filter((c) => c === 'open').length, 1);
});

test('opening leaves the Hub alone when it is not on screen', () => {
  const { deps, calls } = fixture({ hubOpen: false });
  openAssistantWorkspace(deps);
  assert.deepEqual(calls, ['open', 'focus']);
});

test('the strip toggles: a wide workspace collapses without touching the Hub or the composer', () => {
  const { deps, calls } = fixture({ wide: true });
  toggleAssistantWorkspace(deps);
  assert.deepEqual(calls, ['toggle']);
});

test('the strip opens a closed workspace the same way the Hub does', () => {
  const { deps, calls } = fixture({ hubOpen: false });
  toggleAssistantWorkspace(deps);
  assert.deepEqual(calls, ['open', 'focus']);
});
