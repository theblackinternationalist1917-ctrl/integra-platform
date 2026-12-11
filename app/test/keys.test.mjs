/*
 * Keymap registry tests. The functions here are pure, so they can be pinned without a
 * DOM; `isTypingTarget` is the one that touches `Element`, stubbed below.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  comboOf, formatCombo, normalize, isTypingTarget, DEFAULTS, ACTIONS,
} from '../src/renderer/js/keys.js';

test('comboOf collapses ctrl and meta into one token', () => {
  assert.equal(
    comboOf({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: 's' }),
    'ctrl+s',
  );
  assert.equal(
    comboOf({ ctrlKey: false, metaKey: true, altKey: false, shiftKey: false, key: 's' }),
    'ctrl+s',
  );
  assert.equal(
    comboOf({ ctrlKey: false, metaKey: true, altKey: false, shiftKey: true, key: 'a' }),
    'ctrl+shift+a',
  );
});

test('formatCombo renders mac symbols vs other platforms', () => {
  assert.equal(formatCombo('ctrl+shift+a', 'darwin'), '⌘⇧A');
  assert.equal(formatCombo('ctrl+shift+a', 'win32'), 'Ctrl+Shift+A');
  assert.equal(formatCombo('ctrl+shift+a', 'linux'), 'Ctrl+Shift+A');
});

test('normalize fills gaps from DEFAULTS', () => {
  assert.deepEqual(normalize({}), DEFAULTS);
  const custom = normalize({ newNote: 'alt+n' });
  assert.equal(custom.newNote, 'alt+n');
  assert.equal(custom.saveNow, DEFAULTS.saveNow);
});

test('every declared action carries a default binding', () => {
  for (const { id } of ACTIONS) {
    assert.ok(DEFAULTS[id], `action ${id} has no default binding`);
  }
});

test('isTypingTarget is true only inside an editable element', () => {
  class FakeElement {
    constructor(tag) {
      this.tagName = tag;
      this.isContentEditable = false;
    }
    getAttribute() {
      return null;
    }
    closest() {
      return null;
    }
  }
  globalThis.Element = FakeElement;
  assert.equal(isTypingTarget(null), false);
  assert.equal(isTypingTarget(new FakeElement('TEXTAREA')), true);
  assert.equal(isTypingTarget(new FakeElement('INPUT')), true);
  assert.equal(isTypingTarget(new FakeElement('DIV')), false);
});

test('Shift+I opens Networks and fills the binding for existing saved keymaps', () => {
  assert.equal(DEFAULTS.openNetworks, 'shift+i');
  assert.equal(comboOf({ key: 'I', shiftKey: true }), DEFAULTS.openNetworks);
  assert.equal(normalize({ toggleGoals: 'shift+g' }).openNetworks, 'shift+i');
});
