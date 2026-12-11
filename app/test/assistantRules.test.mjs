import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// The settings dialog is outside this behavior; exercise the real event handler with a small DOM.
const source = (await readFile(new URL('../src/renderer/js/assistantRules.js', import.meta.url), 'utf8'))
  .replace("import { openSettings } from './settings.js';", 'const openSettings = () => {};');
const { assistantRules } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

test('ordinary completions do not inspect conversation instructions', async () => {
  let handler, inspections = 0;
  assistantRules({ lastSent: 'Summarize my notes', api: {
    onEvent(fn) { handler = fn; },
    async conversationState() { inspections++; return { rules: [] }; },
  } });
  await handler({ type: 'done' });
  assert.equal(inspections, 0);
});

test('an unrelated rule changed in Settings is not attributed to the current message', async () => {
  let handler;
  assistantRules({ lastSent: 'Always cite sources.', api: {
    onEvent(fn) { handler = fn; },
    async conversationState() { return { rules: [{ id: 'other', text: 'Use French.' }] }; },
  }, chat: { querySelectorAll() { assert.fail('An unrelated rule must not create a chip'); } } });
  await handler({ type: 'done' });
});

test('eligible instructions get a chip once and reset clears the cached identities', async t => {
  const old = globalThis.document;
  globalThis.document = { createElement(tag) {
    return { tag, dataset: {}, children: [], append(...children) { this.children.push(...children); } };
  } };
  t.after(() => { globalThis.document = old; });
  let handler, inspections = 0;
  const chips = [];
  assistantRules({ lastSent: '  For the rest of this chat use short answers.',
    chat: { querySelectorAll() { return [{ after(chip) { chips.push(chip); } }]; } },
    api: {
      onEvent(fn) { handler = fn; },
      async conversationState() { inspections++; return { rules: [
        { id: 'rule', text: 'For the rest of this chat use short answers.' },
      ] }; },
    },
  });
  await handler({ type: 'done' });
  await handler({ type: 'done' });
  assert.equal(inspections, 2);
  assert.equal(chips.length, 1);
  assert.equal(chips[0].dataset.ruleId, 'rule');
  await handler({ type: 'reset' });
  await handler({ type: 'done' });
  assert.equal(chips.length, 2);
});
