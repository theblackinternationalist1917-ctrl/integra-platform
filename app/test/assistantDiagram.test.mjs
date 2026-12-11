import test from 'node:test';
import assert from 'node:assert/strict';
import { diagramData, diagramPositions } from '../src/renderer/js/assistantDiagram.js';
const data = { nodes: [['a', 'Start'], ['b', 'Finish']], edges: [['a', 'b', 'then']] };
test('the same graph changes direction with the available width', () => {
  const graph = diagramData(data), wide = diagramPositions(graph, true), narrow = diagramPositions(graph, false);
  assert(wide.get('b').x > wide.get('a').x); assert.equal(wide.get('b').y, wide.get('a').y);
  assert(narrow.get('b').y > narrow.get('a').y); assert.equal(narrow.get('b').x, narrow.get('a').x);
});
test('invalid edges and duplicate nodes fail; cycles remain finite', () => {
  assert.throws(() => diagramData({ ...data, edges: [['a', 'missing', '']] }));
  assert.throws(() => diagramData({ ...data, nodes: [['a', 'One'], ['a', 'Two']] }));
  const positions = diagramPositions({ ...data, edges: [['a', 'b', ''], ['b', 'a', '']] }, true);
  assert.equal(positions.size, 2); assert([...positions.values()].every(p => Number.isFinite(p.x)));
});
