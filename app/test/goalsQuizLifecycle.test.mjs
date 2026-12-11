import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('an old quiz close cannot clear a newly opened quiz', async t => {
  const closings = [];
  const el = (tag, className, textContent) => ({
    tag, className, textContent, children: [], style: {}, hidden: false,
    append(...items) { this.children.push(...items); },
    appendChild(item) { this.children.push(item); },
    replaceChildren(...items) { this.children = items; },
    setAttribute() {}, addEventListener() {},
  });
  const before = globalThis.__quizLifecycle;
  const oldDocument = globalThis.document;
  globalThis.document = { createTextNode: textContent => ({ textContent }) };
  globalThis.__quizLifecycle = { el, iconButton: () => el('button'),
    motion(node, frames, options) {
      return options.duration === 160 ? new Promise(resolve => closings.push(resolve)) : Promise.resolve();
    } };
  t.after(() => { globalThis.__quizLifecycle = before; globalThis.document = oldDocument; });
  let source = await readFile(new URL('../src/renderer/js/goalsQuiz.js', import.meta.url), 'utf8');
  source = source.replace(/\r\n/g, '\n').replace(/^import .*;\n/gm, '');
  source = 'const { el, iconButton, motion } = globalThis.__quizLifecycle;\n' + source + '\n//# sourceURL=goalsQuiz-lifecycle.js';
  const { goalsQuiz } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const host = el('div');
  const quiz = goalsQuiz(host, { pushEscape: () => () => {} });
  const node = title => ({ title, set: { problems: [{ id: 'q', type: 'choice', prompt: '', choices: ['Yes'] }] } });
  quiz.take({ id: 'plan' }, node('First'));
  quiz.close();
  quiz.take({ id: 'plan' }, node('Second'));
  const current = host.children[0].children;
  closings[0]();
  await Promise.resolve();
  assert.equal(quiz.open, true);
  assert.equal(host.children[0].children, current);
  quiz.close(); closings[1]();
  await Promise.resolve();
  assert.equal(quiz.open, false);
});
