/* A plan's source-grounding report as the page puts it in front of a person: the goals the sources
   do not ground, as a question; nothing at all when the check is quiet; and the engine's own words
   when the check could not run, so an unrun check never reads like one that passed. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groundingNotice, groundingLine, uncheckedReport } from '../src/renderer/js/goalsGrounding.js';

class Node {
  constructor(tag) { this.tagName = tag; this.children = []; this.className = ''; this.textContent = ''; }
  append(...nodes) { this.children.push(...nodes); }
}

function withDom(t) {
  const before = globalThis.document;
  globalThis.document = { createElement: (tag) => new Node(tag) };
  t.after(() => { globalThis.document = before; });
}

function said(node, out = []) {
  if (node.textContent) out.push(node.textContent);
  for (const child of node.children) said(child, out);
  return out;
}

test('a quiet check shows nothing, so a pass is not dressed as a finding', (t) => {
  withDom(t);
  assert.deepEqual(groundingNotice({ status: 'no_unsupported_found', unsupported: [] }), []);
  assert.deepEqual(groundingNotice(null), []);
  assert.equal(groundingLine({ status: 'no_unsupported_found' }), '');
  assert.equal(groundingLine(null), '');
});

test('an unresolved report names the goals the sources do not ground', (t) => {
  withDom(t);
  const report = {
    status: 'unresolved',
    note: '2 of 3 goals read were not grounded in the sources — a question to answer, not a rejection.',
    unsupported: [
      { title: 'Boxes', reason: 'the sources do not support this: buy tape' },
      { title: 'Hire a van', reason: 'the sources do not contain this: 12 March' },
    ],
  };
  const lines = said({ children: groundingNotice(report) });
  assert.ok(lines.some((s) => /2 of 3 goals/.test(s)));
  assert.ok(lines.some((s) => /Boxes — the sources do not support this: buy tape/.test(s)));
  assert.ok(lines.some((s) => /Hire a van — the sources do not contain this/.test(s)));
  assert.equal(groundingLine(report), '2 goals the sources do not ground');
});

test('a check that could not run is shown, never silently passing', (t) => {
  withDom(t);
  const report = { status: 'unchecked', note: 'No local entailment model is available, so the goals were not read against the sources. This is not a pass.' };
  assert.ok(said({ children: groundingNotice(report) }).some((s) => /not a pass/.test(s)));
  assert.equal(groundingLine(report), report.note);
});

test('one already-read goal reads as a goal, not as goals', (t) => {
  withDom(t);
  const report = { status: 'unresolved', note: '', unsupported: [{ title: 'Boxes', reason: 'r' }] };
  assert.equal(groundingLine(report), '1 goal the sources do not ground');
});

test('a check that could not be asked at all is shown, with the failure named', (t) => {
  withDom(t);
  const report = uncheckedReport(new Error('engine unavailable'));
  assert.equal(report.status, 'unchecked');
  assert.match(report.note, /engine unavailable/);
  assert.match(report.note, /not a pass/);
  assert.ok(said({ children: groundingNotice(report) }).some((s) => /engine unavailable/.test(s)),
    'the failure reaches the notice instead of staying silent');
  assert.equal(groundingLine(report), report.note);
});

test('a long list is counted rather than listed whole', (t) => {
  withDom(t);
  const unsupported = Array.from({ length: 9 }, (_, i) => ({ title: `G${i}`, reason: 'r' }));
  const lines = said({ children: groundingNotice({ status: 'unresolved', unsupported, note: '9 of 9 not grounded' }) });
  assert.ok(lines.includes('and 3 more'));
});

test('a quiet check that read sources in part, or untied, says so in the engine\'s own words', (t) => {
  withDom(t);
  const report = {
    status: 'no_unsupported_found', unsupported: [],
    note: 'All 1 goals read were found consistent with the sources; this is not a claim that the plan '
      + 'is correct. 1 of 2 sources were read in part, to fit the model\'s window (Long …).',
    provenance: [
      { name: 'Long', path: 'Notes.md', revision: 'mtime:1739783000000', empty: false, read: 400, truncated: true },
      { name: 'Short', path: 'Tiny.md', revision: 'mtime:1739783000001', empty: false, read: 10, truncated: false },
    ],
  };
  assert.ok(said({ children: groundingNotice(report) }).some((s) => /read in part/.test(s)),
    'the scope fact reaches the person reading a favourable report');
  const untied = {
    status: 'no_unsupported_found', unsupported: [],
    note: 'All 1 goals read were found consistent with the sources; this is not a claim that the plan '
      + 'is correct. 1 of 1 sources carried no revision, so their part of this reading is not tied '
      + 'to a version (Paste).',
    provenance: [{ name: 'Paste', path: '', revision: '', empty: false, read: 500, truncated: false }],
  };
  assert.ok(said({ children: groundingNotice(untied) }).some((s) => /no revision/.test(s)),
    'an untied source is shown even when the check found nothing against it');
});

test('a quiet check with every source tied and read whole still shows nothing', (t) => {
  withDom(t);
  const clean = {
    status: 'no_unsupported_found', unsupported: [],
    note: 'All 2 goals read were found consistent with the sources; this is not a claim that the plan is correct.',
    provenance: [
      { name: 'Notes', path: 'Notes.md', revision: 'mtime:1739783000000', empty: false, read: 900, truncated: false },
      { name: 'Notes', path: 'Here.md', revision: 'mtime:1739783000001', empty: false, read: 60, truncated: false },
    ],
  };
  assert.deepEqual(groundingNotice(clean), []);
});
