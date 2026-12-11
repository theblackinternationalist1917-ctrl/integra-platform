import { test } from 'node:test';
import assert from 'node:assert/strict';
import { straighten, inkPath, strokeConnections } from '../src/renderer/js/goalsCanvasOrganic.js';

/*
 * Autocorrect. A hand-drawn connection should read as the smoothest version of what was drawn: the
 * wobble a hand adds is not intent, and a connection that still looks shaky is a bug the owner sees.
 * The ends are the rim contact points the anchors are measured from, so they must survive exactly.
 */

const A = { x: 100, y: 200 }, B = { x: 500, y: 200 };
// A hand stroke: starts and ends exactly on the rims, wanders in between.
const wobble = (amp, n = 24) => Array.from({ length: n + 1 }, (_, i) => {
  const t = i / n;
  return { x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t + Math.sin(t * Math.PI * 6) * amp };
});
const deepest = (pts) => {
  const a = pts[0], b = pts.at(-1), dx = b.x - a.x, dy = b.y - a.y, chord = Math.hypot(dx, dy) || 1;
  return pts.reduce((worst, p) => Math.max(worst, Math.abs(dx * (p.y - a.y) - dy * (p.x - a.x)) / chord), 0);
};

test('a connection that only wanders is stored as the straight line between its ends', () => {
  const drawn = wobble(3);
  const out = straighten(drawn);
  assert.equal(out.length, 2);
  assert.deepEqual(out, [drawn[0], drawn.at(-1)]);
});

test('the ends are rim contact points and are never moved', () => {
  const drawn = wobble(3).map(p => ({ ...p, x: p.x + 7, y: p.y - 11 }));
  const out = straighten(drawn);
  assert.deepEqual(out[0], drawn[0]);
  assert.deepEqual(out.at(-1), drawn.at(-1));
});

test('a deliberate bow keeps its bow, as one clean curve through the deepest point', () => {
  const drawn = wobble(40);
  const out = straighten(drawn);
  assert.equal(out.length, 3);
  assert.ok(Math.abs(deepest(out) - 40) < 1, `bow kept: ${deepest(out)}`);
  const side = (p) => Math.sign(40 * (p.y - A.y));
  assert.equal(side(out[1]), side({ y: drawn[3].y }), 'the bow stays on the side it was drawn');
});

test('one twitch mid-stroke does not survive as a wobble', () => {
  const drawn = wobble(0);
  drawn[12] = { ...drawn[12], y: drawn[12].y + 9 };
  const out = straighten(drawn);
  assert.equal(out.length, 2, 'under the tolerance it is noise, not intent');
});

test('a stroke too short to have a direction is left exactly alone', () => {
  const drawn = [{ x: 0, y: 0 }, { x: 0.4, y: 0 }, { x: 0.2, y: 0.3 }];
  assert.equal(straighten(drawn), drawn);
  const two = [{ x: 0, y: 0 }, { x: 400, y: 0 }];
  assert.equal(straighten(two), two);
  assert.deepEqual(straighten([]), []);
});

test('correcting never makes a connection wander more than it already did', () => {
  for (const amp of [0, 2, 5, 11, 13, 25, 60]) {
    const drawn = wobble(amp);
    assert.ok(deepest(straighten(drawn)) <= deepest(drawn) + 1e-9, `amp ${amp}`);
  }
});

test('a corrected near-straight connection is painted as a line, a bowed one as a single curve', () => {
  assert.equal((inkPath(straighten(wobble(3))).match(/Q/g) || []).length, 0);
  assert.equal((inkPath(straighten(wobble(40))).match(/Q/g) || []).length, 1);
});

test('a stroke through two goals yields a corrected connection ending at the facing rims', () => {
  const nodes = [{ id: 'a', x: 100, y: 200, depth: 0 }, { id: 'b', x: 500, y: 200, depth: 0 }];
  const stroke = Array.from({ length: 53 }, (_, i) => {
    const t = i / 52;
    return { x: 40 + 520 * t, y: 200 + Math.sin(t * Math.PI * 6) * 3 };
  });
  const links = strokeConnections(stroke, nodes);
  assert.equal(links.length, 1);
  assert.equal(links[0].from, 'a');
  assert.equal(links[0].to, 'b');
  assert.equal(links[0].points.length, 2, 'the connection is the straight line between the rims');
  const rim = (p, node) => Math.abs(Math.hypot(p.x - node.x, p.y - node.y) - 34);
  assert.ok(rim(links[0].points[0], nodes[0]) < 1.5, 'it starts at the rim');
  assert.ok(rim(links[0].points.at(-1), nodes[1]) < 1.5, 'and ends at the rim');
  assert.deepEqual(links[0].fromAnchor, { x: 1, y: 0 });
  assert.deepEqual(links[0].toAnchor, { x: -1, y: 0 });
});


test('offset rim contacts attach at the nearest facing point, without moving either goal', () => {
  const nodes=[{id:'a',x:100,y:200,depth:0},{id:'b',x:500,y:200,depth:0}];
  const copy=structuredClone(nodes);
  const [link]=strokeConnections([{x:40,y:220},{x:560,y:220}],nodes);
  assert.deepEqual(link.points[0],{x:134,y:200});
  assert.deepEqual(link.points.at(-1),{x:466,y:200});
  assert.deepEqual(nodes,copy);
});

test('Freehand preserves multiple inflections while the default autocorrects the same connector', () => {
  const nodes = [{ id: 'a', x: 100, y: 200, depth: 0 }, { id: 'b', x: 500, y: 200, depth: 0 }];
  const stroke = Array.from({ length: 49 }, (_, i) => ({ x: 100 + 400 * i / 48, y: 200 + 30 * Math.sin(i / 48 * Math.PI * 4) }));
  const before = structuredClone(stroke);
  const [smooth] = strokeConnections(stroke, nodes);
  const [freehand] = strokeConnections(stroke, nodes, false);
  assert.equal(smooth.points.length, 3);
  assert.ok(freehand.points.length > 30);
  assert.ok(freehand.points.some(p => p.y < 190));
  assert.ok(freehand.points.some(p => p.y > 210));
  assert.deepEqual(freehand.points[0], smooth.points[0]);
  assert.deepEqual(freehand.points.at(-1), smooth.points.at(-1));
  assert.deepEqual(freehand.fromAnchor, smooth.fromAnchor);
  assert.deepEqual(freehand.toAnchor, smooth.toAnchor);
  assert.deepEqual(stroke, before);
});
