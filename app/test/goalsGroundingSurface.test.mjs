/*
 * The source-grounding report, as it reaches a person: a new plan's wizard shows the goals the
 * sources do not ground. Driven here with a hand-built DOM (the same shape sharePanel.test.mjs
 * uses), because the claim is about what the page puts on screen.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goalsWizard } from '../src/renderer/js/goalsWizard.js';

class Node {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.events = new Map();
    this.className = ''; this.textContent = ''; this.value = ''; this.hidden = false; this.disabled = false;
    this.checked = false; this.type = ''; this.dataset = {}; this.style = { setProperty() {} };
    this.classList = {
      contains: (n) => this.className.split(' ').includes(n),
      add: (...n) => { this.className = [...new Set([...this.className.split(' '), ...n].filter(Boolean))].join(' '); },
      remove: (...n) => { this.className = this.className.split(' ').filter((c) => c && !n.includes(c)).join(' '); },
      toggle: (n, force) => {
        const on = force === undefined ? !this.classList.contains(n) : Boolean(force);
        return on ? (this.classList.add(n), true) : (this.classList.remove(n), false);
      },
    };
  }
  get firstChild() { return this.children[0] ?? null; }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.children.push(node); return node; }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, fn) { this.events.set(name, fn); }
  querySelector() { return null; }
  click() {}
  focus() {}
}

function withDom(t) {
  const before = { document: globalThis.document, window: globalThis.window };
  globalThis.document = {
    body: new Node('body'), activeElement: null,
    documentElement: { dataset: { motion: 'off' } },
    createElement: (tag) => new Node(tag),
    createElementNS: () => new Node('svg'),
    createTextNode: (text) => { const n = new Node('#text'); n.textContent = text; return n; },
    addEventListener() {},
  };
  globalThis.window = { innerWidth: 1200 };
  t.after(() => { globalThis.document = before.document; globalThis.window = before.window; });
}

function said(node, out = []) {
  if (node.textContent) out.push(node.textContent);
  for (const child of node.children) said(child, out);
  return out;
}

const REPORT = {
  status: 'unresolved',
  note: '1 of 2 goals read were not grounded in the sources — a question to answer, not a rejection.',
  unsupported: [{ title: 'Buy tape', reason: 'the sources do not support this: buy tape by Friday' }],
};

/** Drive the wizard's AI form to completion, with `report` as the source check's answer (or, with
 *  `throws`, a source check that fails). */
async function runWizard(t, report, throws = false) {
  withDom(t);
  const host = new Node('div');
  const called = { sourceCheck: 0, plan: 0 };
  const plan = { id: 'plan1', mode: 'ai', title: 'Move', children: [] };
  const api = {
    goals: {
      plan: async () => { called.plan += 1; return plan; },
      sourceCheck: async (id) => {
        called.sourceCheck += 1; assert.equal(id, 'plan1');
        if (throws) throw new Error('engine unavailable');
        return report;
      },
      onProgress: () => () => {},
    },
  };
  const wizard = goalsWizard(host, {
    api, getFiles: () => [], ai: () => ({ ok: true, model: 'm' }),
    onCreated() {}, onCancel() {}, pushEscape: () => () => {}, openSettings() {},
  });
  wizard.open('ai');
  // host → section.gw (root); root → card; card → [head, tabs, form].
  const form = host.children[0].children[0]?.children[2] ?? null;
  return { wizard, api, called, plan, form, host };
}

test('a saved plan whose sources do not ground a goal shows it, and the plan opens from there', async (t) => {
  const { called, form, host, plan } = await runWizard(t, REPORT);
  assert.ok(form?.events?.get('submit'), 'the AI form carries a submit handler');
  // The request textarea is the first input the handler reads; give it a value.
  const request = form.children.find((c) => c.children?.some((x) => x.tagName === 'textarea'))?.children?.[1];
  request.value = 'Learn it';
  await form.events.get('submit')({ preventDefault() {} });
  assert.equal(called.sourceCheck, 1, 'the wizard asks for the source check');
  const card = host.children[0].children[0];
  const lines = said(card);
  assert.ok(lines.some((s) => /1 of 2 goals/.test(s)), `the engine’s own words are shown: ${lines.join(' | ')}`);
  assert.ok(lines.some((s) => /Buy tape — the sources do not support this/.test(s)), 'the goal is named');
  assert.ok(lines.includes('Open plan'), 'and the plan can still be opened');
});

test('a quiet source check opens the plan directly, with no card at all', async (t) => {
  const { form, host } = await runWizard(t, { status: 'no_unsupported_found', unsupported: [] });
  const request = form.children.find((c) => c.children?.some((x) => x.tagName === 'textarea'))?.children?.[1];
  request.value = 'Learn it';
  await form.events.get('submit')({ preventDefault() {} });
  assert.equal(host.children[0].children.length, 0, 'root was emptied when the plan opened');
});

/* ---------------------------------------------------------------------------------------------
 * A plan written with "Save progress between stages" — the W2.3b motivating case was a *staged*
 * output, and the engine's checkpoint pipeline (`goals.staged`/`goals.resume`) has no `check_sources`
 * of its own. The claim under test is the app's: the report reaches a person for a draft too, because
 * `completed()` asks the engine's `source_check` about the plan the draft produced rather than reading
 * a report out of the draft reply. Both routes into a drafted plan are driven here — a fresh staged
 * submit, and resuming a saved draft — because they are two call sites of the same surface.
 * ------------------------------------------------------------------------------------------- */

/** The AI form, from the wizard's own tree: host → section.gw → card → [head, tabs, form]. */
function aiForm(host) {
  return host.children[0].children[0]?.children[2] ?? null;
}

/** The "what do you want to achieve?" textarea, inside its field wrapper. */
function requestBox(form) {
  return form.children.find((c) => c.children?.some((x) => x.tagName === 'textarea'))?.children?.[1];
}

/** The "Save progress between stages" switch (a wrapping label carrying `.input`). */
function stagedSwitch(form) {
  return form.children.find((c) => c.input && c.children?.some((x) => x.textContent === 'Save progress between stages'));
}

function aiWizard(t, api) {
  withDom(t);
  const host = new Node('div');
  const wizard = goalsWizard(host, {
    api, getFiles: () => [], ai: () => ({ ok: true, model: 'm' }),
    onCreated() {}, onCancel() {}, pushEscape: () => () => {}, openSettings() {},
  });
  wizard.open('ai');
  return { wizard, host, form: aiForm(host) };
}

test('a plan written with "Save progress between stages" is checked too', async (t) => {
  const called = { draft: 0, plan: 0, sourceCheck: 0 };
  const plan = { id: 'drafted1', mode: 'ai', title: 'Move', children: [] };
  const api = { goals: {
    plan: async () => { called.plan += 1; return plan; },
    draft: async () => { called.draft += 1; return { plan, coverage: { goals: 2, branches: 1 } }; },
    sourceCheck: async (id) => { called.sourceCheck += 1; assert.equal(id, 'drafted1'); return REPORT; },
    onProgress: () => () => {},
  } };
  const { host, form } = aiWizard(t, api);
  const staged = stagedSwitch(form);
  assert.ok(staged, 'the "Save progress between stages" switch is in the AI form');
  staged.input.checked = true;
  requestBox(form).value = 'Move house';
  await form.events.get('submit')({ preventDefault() {} });
  assert.equal(called.draft, 1, 'the staged route was used');
  assert.equal(called.plan, 0, 'the plain plan route was not');
  assert.equal(called.sourceCheck, 1, 'the plan the draft produced is checked');
  const lines = said(host.children[0].children[0]);
  assert.ok(lines.some((s) => /1 of 2 goals/.test(s)), `the goals are shown: ${lines.join(' | ')}`);
  assert.ok(lines.includes('Open plan'), 'and the plan can still be opened');
});

test('resuming a saved draft checks the plan it produces', async (t) => {
  const seen = { resumes: 0, checks: 0 };
  const plan = { id: 'drafted2', mode: 'ai', children: [] };
  const api = { goals: {
    onProgress: () => () => {},
    drafts: async () => [{ id: 'cp1', title: 'Move', status: 'running', completed: 1, total: 3 }],
    resumeDraft: async (id) => { seen.resumes += 1; assert.equal(id, 'cp1'); return { plan, coverage: null }; },
    sourceCheck: async (id) => { seen.checks += 1; assert.equal(id, 'drafted2'); return REPORT; },
  } };
  const { host, form } = aiWizard(t, api);
  await new Promise((resolve) => setImmediate(resolve));   // goalsDrafts.refresh() runs at construction
  const drafts = form.children.find((c) => c.tagName === 'section');
  const row = drafts?.children.find((c) => c.tagName === 'article');
  const resume = row?.children.find((c) => c.tagName === 'button' && c.textContent === 'Resume draft');
  assert.ok(resume, 'the saved draft offers Resume');
  await resume.onclick();
  assert.equal(seen.resumes, 1, 'the draft was resumed');
  assert.equal(seen.checks, 1, 'the resumed plan is checked');
  const lines = said(host.children[0].children[0]);
  assert.ok(lines.some((s) => /1 of 2 goals/.test(s)), `the goals are shown: ${lines.join(' | ')}`);
});

/* ---------------------------------------------------------------------------------------------
 * A check that could not be asked at all — the request rejected. Measured 2026-10-17 (gate
 * `review-20261017T040053Z.md`, blocking): `.catch(() => null)` made an engine failure, an
 * unsupported op and a timeout all read as a quiet check, so a plan nobody had read against its
 * material was presented as one whose sources raise nothing. The failure has to reach the person.
 * ------------------------------------------------------------------------------------------- */

test('a wizard whose source check fails says so, and still opens the saved plan', async (t) => {
  const { called, form, host } = await runWizard(t, null, true);
  requestBox(form).value = 'Learn it';
  await form.events.get('submit')({ preventDefault() {} });
  assert.equal(called.sourceCheck, 1, 'the check was asked');
  const lines = said(host.children[0].children[0]);
  assert.ok(lines.some((s) => /could not be read against its material/.test(s)),
    `the failure reaches the card: ${lines.join(' | ')}`);
  assert.ok(lines.some((s) => /not a pass/.test(s)), 'and is never dressed as a pass');
  assert.ok(lines.includes('Open plan'), 'the plan is saved and can still be opened');
});
