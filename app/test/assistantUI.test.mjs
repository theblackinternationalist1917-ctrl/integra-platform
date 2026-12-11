import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUI, parsePartialUI, responseParts } from '../src/renderer/js/assistantUI.js';
import { normalizeSeries } from '../src/renderer/js/assistantCharts.js';

test('upstream OpenUI resolves component references into the native catalog', () => {
  const result = parseUI('root = Stack([card])\ncard = Card("Enzymes", "Compare", [Table(["Enzyme", "pH"], [["Pepsin", 2]]), FollowUp("Explain", "Explain pepsin")])');
  assert.equal(result.props.children[0].typeName, 'Card');
  assert.deepEqual(result.props.children[0].props.children[0].props.rows, [['Pepsin', 2]]);
});
test('ordinary code stays code; openui blocks retain prose and completion state', () => {
  assert.deepEqual(responseParts('```js\nconst x = 1;\n```'), [{text:'```js\nconst x = 1;\n```'}]);
  const parts = responseParts('Before\n```openui\nroot = Text("Hi")\n```\nAfter');
  assert.equal(parts[0].text, 'Before\n'); assert.equal(parts[1].complete, true); assert.equal(parts[2].text, '\nAfter');
  assert.equal(responseParts('```openui\nroot = Stack([')[0].complete, false);
});
test('unknown components, unresolved references, expressions and oversized views fail closed', () => {
  for (const code of ['root = Script("x")', 'root = Stack([missing])', 'root = Stack([Text($secret)])', 'x'.repeat(60001)])
    assert.throws(() => parseUI(code));
});

test('OpenUI composes diagrams and columns in the inline response', () => {
  const tree = parseUI('root = Stack([Columns([Card("Flow", "", [FlowDiagram("Process", [["a", "Input"], ["b", "Output"]], [["a", "b", "becomes"]])]), Text("Explanation")])])');
  assert.equal(tree.props.children[0].typeName, 'Columns');
  assert.equal(tree.props.children[0].props.children[0].props.children[0].typeName, 'FlowDiagram');
});

test('expanded local OpenUI catalog parses charts, Series, Tabs, Timeline, Sparkline, and Callout', () => {
  const src = [
    'root = Stack([hdr, kpi, chart, donut, tabs, tl, note])',
    'hdr = Header("Q4 Overview", "Verified")',
    'kpi = Sparkline("Margin", "15.6%", "+4.4 pts", [11.2, 12.4, 14.8, 15.6])',
    'chart = LineChart("Trend", ["Q1", "Q2", "Q3", "Q4"], [Series("Margin", [11.2, 12.4, 14.8, 15.6]), Series("Cost", [88.8, 87.6, 85.2, 84.4])])',
    'donut = DonutChart("Mix", ["Direct", "Agency"], [62, 38])',
    'tabs = Tabs([TabItem("Summary", [Progress("Audit", 4, 5, "4 of 5 depots")]), TabItem("Detail", [Accordion([AccordionItem("Method", [Text("Verified")])])])])',
    'tl = Timeline("Events", [TimelineItem("2026-Q1", "Shift", "Agency rollout")])',
    'note = Callout("warn", "Scope", "Solo vault data only")',
  ].join('\n');
  const tree = parseUI(src);
  assert.equal(tree.props.children.length, 7);
  const line = tree.props.children[2];
  assert.equal(line.typeName, 'LineChart');
  const normalized = normalizeSeries(line.props.series, 4, { allowNegative: true });
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].name, 'Margin');
  assert.deepEqual(normalized[1].values, [88.8, 87.6, 85.2, 84.4]);
});

test('parsePartialUI streams valid prefix components while rejecting disallowed components', () => {
  const partial = 'root = Stack([hdr, chart])\nhdr = Header("Streaming", "Live")\nchart = LineChart("Trend", ["Q1", "Q2"';
  const parsed = parsePartialUI(partial);
  assert.ok(parsed);
  assert.equal(parsed.typeName, 'Stack');
  assert.equal(parsed.props.children[0].typeName, 'Header');
  assert.equal(parsePartialUI('root = Stack([Script("bad")])'), null);
});
