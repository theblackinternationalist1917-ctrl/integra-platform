import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visualSpec } from '../src/renderer/js/courseVisualSpec.js';
import { checkCourse } from '../src/renderer/js/courseFormat.js';
import { createRequire } from 'node:module';
import { mermaidSource } from '../src/renderer/js/courseLibraryVisual.js';
const require = createRequire(import.meta.url);
const { visualEvidence } = require('../src/main/goals/courseVisualEvidence');
const base = { title: 'A useful visual', alt: 'Accessible description.', purpose: 'Compare the information.', caption: '' };
const visual = kind => ({ ...base, kind });
const diagram = { ...visual('diagram'), nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b', label: 'causes' }] };
const comparison = { ...visual('comparison'), columns: ['Before', 'After'], rows: [{ label: 'State', cells: ['Solid', 'Liquid'] }] };
const chart = { ...visual('chart'), chart: 'bar', xLabel: 'Group', yLabel: 'Count', dataNote: 'Illustrative values.', caption: 'Illustrative example.', series: [{ label: 'Count', values: [{ x: 1, y: 2, label: 'A' }, { x: 2, y: 4, label: 'B' }] }] };
const map = { ...visual('map'), dataNote: 'Coordinates supplied in notes.', places: [{ label: 'A', lat: 40, lon: -80 }, { label: 'B', lat: 41, lon: -81 }] };
const image = { ...visual('image'), attribution: 'Fixture', data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==' };
function course(v) { return { title: 'Visual course', units: [{ title: 'Unit', items: [{ title: 'Lesson', kind: 'lesson', steps: [{ type: 'visual', visual: v }] }] }] }; }
test('five visual media validate and survive course export/import as self-contained data', () => {
  for (const v of [diagram, comparison, chart, map, image, { ...visual('formula'), tex: 'a^2+b^2=c^2' }]) {
    const checked = checkCourse(course(v));
    assert.equal(checked.version, 2);
    assert.deepEqual(checkCourse(JSON.parse(JSON.stringify(checked))), checked);
  }
  const old = course(diagram); old.units[0].items[0].steps = [{ type: 'read', body: 'Plain reading' }];
  assert.equal(checkCourse(old).version, 1, 'traditional courses retain their original version');
});
test('bad graph references, table widths, coordinates and remote/executable image payloads are refused', () => {
  assert.throws(() => visualSpec({ ...diagram, edges: [{ from: 'a', to: 'missing' }] }), /node ids/);
  assert.throws(() => visualSpec({ ...comparison, rows: [{ label: 'Bad', cells: ['one'] }] }), /2 items/);
  assert.throws(() => visualSpec({ ...map, places: [{ label: 'A', lat: 100, lon: 0 }, map.places[1]] }), /lat/);
  for (const data of ['https://example.com/picture.png', '/private/picture.png', 'data:image/svg+xml;base64,AAAA', 'data:image/png;base64,AAAA']) {
    assert.throws(() => visualSpec({ ...image, data }), /embedded|image type/);
  }
});
test('measurements and maps require supplied evidence, while illustrative charts say so', () => {
  visualEvidence(chart, []);
  assert.throws(() => visualEvidence({ ...chart, caption: '', dataNote: 'Measured results.' }, []), /not in the supplied/);
  visualEvidence({ ...chart, caption: '', dataNote: 'Notes.' }, [{ text: 'Group A: 2. Group B: 4.' }]);
  assert.throws(() => visualEvidence(map, []), /coordinates/);
  visualEvidence(map, [{ text: 'A is at 40, -80; B is at 41, -81.' }]);
});

test('bundled library adapters build diagram DSL from bounded data, not model code', () => {
  for (const [layout, header] of [['flowchart', 'flowchart TD'], ['sequence', 'sequenceDiagram'], ['state', 'stateDiagram-v2']]) {
    const spec = visualSpec({ ...diagram, layout });
    assert.equal(spec.library, 'mermaid');
    assert.ok(mermaidSource(spec).startsWith(header));
  }
  assert.equal(visualSpec({ ...visual('formula'), tex: 'x=2' }).library, 'katex');
  assert.throws(() => visualSpec({ ...diagram, layout: 'arbitrary-script' }), /layout/);
});
