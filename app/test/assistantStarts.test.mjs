import test from 'node:test';
import assert from 'node:assert/strict';
import { digestPrompt } from '../src/renderer/js/startDigest.js';
import { planPrompt, monthMatrix } from '../src/renderer/js/startPlan.js';
import { registerPrompt } from '../src/renderer/js/startRegister.js';
import { startSurface } from '../src/renderer/js/assistantStarts.js';
import { say } from '../src/renderer/js/startChrome.js';
import { assistantWelcome } from '../src/renderer/js/assistantWelcome.js';

/*
 * Two claims are gated here, and the second is the one the owner asked for: a row on the empty
 * panel opens an interaction of its own and sends nothing, and each interaction sends the request
 * its own choices describe — the path, the length, the date, the lenses — once.
 */

/* A DOM small enough to read, complete enough for the modules to run in. */
class Node {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.events = new Map();
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.dataset = {};
    this.style = { setProperty(name, value) { this[name] = value; } };
    this.classList = {
      contains: (name) => this.className.split(' ').includes(name),
      add: (...names) => { this.className = [...new Set([...this.className.split(' '), ...names].filter(Boolean))].join(' '); },
      remove: (...names) => { this.className = this.className.split(' ').filter(n => n && !names.includes(n)).join(' '); },
      toggle: (name, force) => {
        const on = force === undefined ? !this.classList.contains(name) : Boolean(force);
        return on ? (this.classList.add(name), true) : (this.classList.remove(name), false);
      },
    };
  }
  append(...nodes) { this.children.push(...nodes); }
  before(node) { this.beforeNode = node; }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this[name] = value; }
  removeAttribute(name) { delete this[name]; }
  addEventListener(name, fn) { this.events.set(name, fn); }
  focus() { globalThis.document.activeElement = this; }
  querySelector() { return null; }
}

function dom(t) {
  const before = globalThis.document;
  globalThis.document = { activeElement: null, createElement: (tag) => new Node(tag) };
  t.after(() => { globalThis.document = before; });
}

const find = (node, className, out = []) => {
  if ((node.className || '').split(' ').includes(className)) out.push(node);
  for (const child of node.children) find(child, className, out);
  return out;
};
const settle = () => new Promise(resolve => setImmediate(resolve));

/* --- what each start asks for --------------------------------------------- */

test('a digest names the file, the length and the citations it must carry', () => {
  const line = digestPrompt({ path: 'Notes/Reading.md', depth: 'line', quotes: false });
  assert.match(line, /"Notes\/Reading\.md"/);
  assert.match(line, /one sentence/);
  assert.match(line, /Paraphrase throughout/);
  assert.match(line, /cite the line each claim comes from/);
  assert.match(digestPrompt({ path: 'A.md', depth: 'argument', quotes: true }), /four hundred words/);
});

test('a digest with nothing open asks which note instead of guessing one', () => {
  const text = digestPrompt({ depth: 'paragraph', quotes: true });
  assert.match(text, /Ask me which note/);
  assert.doesNotMatch(text, /the note I have open/);
});

test('a deadline is a day on the calendar, and the plan never drafts before the answers', () => {
  const text = planPrompt({ topic: 'The archive chapter', deadline: new Date(2026, 9, 31) });
  assert.match(text, /Plan "The archive chapter"\. Due by Saturday 31 October\./);
  assert.match(text, /do not create the plan until I answer/);
  assert.match(planPrompt({ topic: 'Rest' }), /No deadline\./);
});

test('a month lays out Monday first, with the blanks either side', () => {
  const weeks = monthMatrix(2026, 9);                 // October 2026 starts on a Thursday
  assert.equal(weeks.length, 5);
  for (const week of weeks) assert.equal(week.length, 7);
  assert.deepEqual(weeks[0].slice(0, 3), [null, null, null]);
  assert.equal(weeks[0][3].getDate(), 1);
  assert.equal(weeks[4][5].getDate(), 31);
});

test('a plan carries its topic, milestones and final goal, and asks only what was left open', () => {
  const filled = planPrompt({
    topic: 'The archive chapter', goal: 'A printed second edition',
    milestones: 'Finish chapter 3\n\nIndex the scans\n', deadline: new Date(2026, 9, 31),
  });
  assert.match(filled, /Milestones I have in mind:\n- Finish chapter 3\n- Index the scans/);
  assert.match(filled, /Final goal: A printed second edition\./);
  assert.match(filled, /two questions .* what would make it worth doing and what is most likely to get in the way/);
  assert.match(filled, /do not create the plan until I answer/);

  const bare = planPrompt({ topic: 'Rest' });
  assert.match(bare, /I have not set a final goal\./);
  assert.match(bare, /I have not set any milestones\./);
  assert.match(bare, /what the final goal is and the milestones you would set/);
});

test('a register carries only the lenses that were kept, and offers rather than sets', () => {
  const text = registerPrompt({ path: 'A.md', scope: 'note', lenses: ['thin', 'next'] });
  assert.match(text, /"A\.md", the note I have open/);
  assert.match(text, /what is thin/);
  assert.match(text, /what comes next/);
  assert.doesNotMatch(text, /what is unfinished/);
  assert.match(text, /offer it, do not set it/);
  assert.equal(registerPrompt({ lenses: [] }), '');
  assert.match(registerPrompt({ scope: 'vault', lenses: ['next'] }), /my vault/);
});

/* --- the surface each row opens ------------------------------------------- */

test('Summarize opens a ladder, and the chosen length is what gets asked for', async (t) => {
  dom(t);
  const sent = [];
  const view = startSurface('summarize', { path: 'Notes/Reading.md', title: 'Reading' },
    { send: async (text, receipt) => sent.push({ text, receipt }), back: () => {} }, async () => ({ path: 'Notes/Reading.md' }));

  const options = find(view.root, 'digest-option');
  assert.equal(options.length, 3);
  assert.equal(options[1]['aria-checked'], 'true');        // a paragraph is the resting length
  options[2].events.get('click')();
  assert.equal(options[1]['aria-checked'], 'false');
  assert.equal(options[2]['aria-checked'], 'true');

  find(view.root, 'start-run')[0].events.get('click')();
  await settle();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /four hundred words/);
  assert.match(sent[0].text, /"Notes\/Reading\.md"/);
  // What the transcript shows is the choice; the instruction itself is not put in the person's mouth.
  assert.equal(sent[0].receipt, 'Summarize · Reading');
  assert.doesNotMatch(sent[0].receipt, /summarize the note|four hundred words|citing|cite/i);
});

test('a start sends one turn however many times its button is pressed', async (t) => {
  dom(t);
  const sent = [];
  const view = startSurface('review', { path: 'A.md' },
    { send: async (text, receipt) => sent.push({ text, receipt }), back: () => {} }, async () => ({}));
  const run = find(view.root, 'start-run')[0];
  run.events.get('click')();
  run.events.get('click')();
  await settle();
  assert.equal(sent.length, 1);
});

test('Plan fills its fields, picks a day on the calendar, and carries that day', async (t) => {
  dom(t);
  const sent = [];
  const view = startSurface('plan', {}, { send: async (text, receipt) => sent.push({ text, receipt }), back: () => {} }, async () => ({}));
  const run = find(view.root, 'start-run')[0];
  assert.equal(run.disabled, true);

  const { topic, steps, goal } = view.fields;
  topic.value = 'The archive chapter';
  topic.events.get('input')();
  assert.equal(run.disabled, false);
  goal.value = 'A printed second edition';
  steps.value = 'Finish chapter 3\nIndex the scans';

  // The month opens on the month you are in; any day in it can be picked.
  const days = find(view.root, 'cal-day');
  assert.ok(days.length >= 28);
  const fifteenth = days.find(day => day.dataset.day.endsWith('-15'));
  fifteenth.events.get('click')();
  assert.equal(fifteenth['aria-selected'], 'true');
  assert.equal(fifteenth.classList.contains('is-on'), true);
  const [year, month, day] = fifteenth.dataset.day.split('-').map(Number);
  const chosen = new Date(year, month - 1, day);
  assert.equal(find(view.root, 'plan-note')[0].textContent, `Due by ${say(chosen)}.`);

  // The arrows walk months, and the header says which one is on screen.
  const label = find(view.root, 'cal-month')[0];
  const before = label.textContent;
  find(view.root, 'cal-nav')[1].events.get('click')();
  assert.notEqual(label.textContent, before);

  find(view.root, 'plan-form')[0].events.get('submit')({ preventDefault() {} });
  await settle();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Plan "The archive chapter"/);
  assert.ok(sent[0].text.includes(`Due by ${say(chosen)}.`));
  assert.match(sent[0].text, /- Finish chapter 3\n- Index the scans/);
  assert.equal(sent[0].receipt, 'Plan · The archive chapter');
});

test('No deadline switches the calendar off and sends a plan without one', async (t) => {
  dom(t);
  const sent = [];
  const view = startSurface('plan', {}, { send: async (text, receipt) => sent.push({ text, receipt }), back: () => {} }, async () => ({}));
  view.fields.topic.value = 'Rest';
  view.fields.topic.events.get('input')();
  const none = find(view.root, 'plan-none')[0];
  none.events.get('click')();
  assert.equal(none['aria-pressed'], 'true');
  assert.equal(find(view.root, 'plan-cal')[0].classList.contains('is-off'), true);
  assert.equal(find(view.root, 'plan-note')[0].textContent, 'No deadline — the plan stays open.');

  find(view.root, 'plan-form')[0].events.get('submit')({ preventDefault() {} });
  await settle();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /No deadline\./);
});

test('Review counts its lenses and will not run with none kept', async (t) => {
  dom(t);
  const sent = [];
  const view = startSurface('review', { path: 'A.md' },
    { send: async (text, receipt) => sent.push({ text, receipt }), back: () => {} }, async () => ({}));
  const rows = find(view.root, 'register-row');
  const run = find(view.root, 'start-run')[0];
  assert.equal(find(view.root, 'register-tally')[0].textContent, '3 of 3');

  for (const row of rows) row.events.get('click')();
  assert.equal(find(view.root, 'register-tally')[0].textContent, 'Nothing chosen');
  assert.equal(run.disabled, true);

  rows[2].events.get('click')();
  find(view.root, 'start-run')[0].events.get('click')();
  await settle();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /what comes next/);
  assert.doesNotMatch(sent[0].text, /what is thin/);
  assert.equal(sent[0].receipt, 'Review · A.md');
});

test('an empty panel opens an interaction instead of sending, and goes back to its rows', async (t) => {
  dom(t);
  const chat = new Node('div');
  const sent = [];
  assistantWelcome(chat, { send: async (text, receipt) => sent.push({ text, receipt }), context: async () => ({ path: 'A.md' }) });
  const welcome = chat.beforeNode;
  assert.equal(welcome.className, 'assistant-welcome');

  assert.equal(find(welcome, 'assistant-suggestion-go').length, 3);      // Summarize, Plan, Review
  const row = welcome.children[3].children[0];             // the first start's button
  row.events.get('click')();
  await settle();
  assert.equal(sent.length, 0);                            // opening is not sending
  assert.equal(welcome.children[0].dataset.start, 'summarize');

  find(welcome, 'start-back')[0].events.get('click')();
  assert.equal(welcome.children.length, 4);                 // the ornament, title, hint, rows
  assert.equal(welcome.children[2].className, '');          // the hint is back
});
