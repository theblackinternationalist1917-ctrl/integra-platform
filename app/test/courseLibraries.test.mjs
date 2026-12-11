import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { visualSpec } from '../src/renderer/js/courseVisualSpec.js';
import { capabilityCatalog, visualCatalog } from '../src/renderer/js/courseVisualCatalog.js';
import { musicAbc } from '../src/renderer/js/courseSpecialistSpec.js';
const require = createRequire(import.meta.url);
const { specialistCheck } = require('../src/main/goals/courseVisualValidation');
const { checkCourse } = await import('../src/renderer/js/courseFormat.js');
const base = { title: 'Subject example', alt: 'The meaningful information.', purpose: 'Inspect the relationship.', caption: '' };
const examples = [
  { ...base, kind: 'geometry', points: [{ id: 'a', label: 'A', x: 0, y: 0 }, { id: 'b', label: 'B', x: 4, y: 0 }], segments: [{ from: 'a', to: 'b' }], circles: [{ center: 'a', through: 'b' }] },
  { ...base, kind: 'function', expression: 'sin(x)', domain: [-3.14, 3.14] },
  { ...base, kind: 'molecule', smiles: 'CCO' },
  { ...base, kind: 'music', key: 'C', meter: '4/4', length: '1/4', notes: 'C D E F | G A B c |' },
];
test('specialist media survive portable-course validation with no source files or library code', async () => {
  for (const raw of examples) {
    const value = visualSpec(raw); await specialistCheck(value);
    const course = checkCourse({ title: 'Mixed subjects', units: [{ title: 'Relationships', items: [{ kind: 'lesson', title: 'Explore', steps: [{ type: 'visual', visual: value }] }] }] });
    assert.deepEqual(checkCourse(JSON.parse(JSON.stringify(course))), course);
  }
  assert.ok(musicAbc(examples[3]).includes('K:C\nC D E F'));
});
test('specialist adapters reject executable syntax, malformed structures and geometry references', async () => {
  assert.throws(() => visualSpec({ ...examples[1], expression: 'window.alert(1)' }), /formula|cannot/);
  assert.throws(() => visualSpec({ ...examples[1], domain: [2, -2] }), /increase/);
  assert.throws(() => visualSpec({ ...examples[0], segments: [{ from: 'a', to: 'missing' }] }), /different/);
  assert.throws(() => visualSpec({ ...examples[2], smiles: 'https://example.com' }), /SMILES/);
  assert.throws(() => visualSpec({ ...examples[3], notes: 'C D\n%%begintext\n<script>' }), /ABC/);
  await assert.rejects(specialistCheck({ ...examples[2], smiles: 'C1CC' }), /./);
  await assert.rejects(specialistCheck({ ...examples[1], expression: 'sqrt(-1)' }), /no finite/);
});
test('the shared capability pool spans subjects while a drawing job receives only its selected medium', () => {
  assert.match(capabilityCatalog(), /geometry \(JSXGraph\)[\s\S]*molecule \(SmilesDrawer\)[\s\S]*music \(abcjs\)/);
  const narrow = visualCatalog('molecule');
  assert.match(narrow, /smiles \(/); assert.ok(!narrow.includes('points (') && !narrow.includes('meter ('));
});
