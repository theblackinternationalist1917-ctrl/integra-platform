'use strict';
/*
 * The assistant's view of a Goals canvas, and its edits to one.
 *
 * `canvasSnapshot` describes a plan's canvas the way the renderer draws it (positions after
 * automatic layout, the actual paths of drawn connections) along with GUIDANCE on how to edit
 * it. `editCanvas` applies the assistant's edit: every field is checked strictly, so a stale id
 * or malformed edit becomes an error the model can act on, and only presentation changes —
 * never the goals or their order.
 */
const { validColor } = require('./colors');
const { cleanCanvas, cleanConnection, SIDES, STYLES, BACKGROUNDS } = require('./canvas');

/** Goals closer than this (in canvas pixels, both ways at once) overlap on screen. */
const MIN_GAP_X = 190;
const MIN_GAP_Y = 120;
/** The farthest from the origin any canvas coordinate may be. */
const MAX_COORDINATE = 100000;
/** Most entries one edit may list. */
const MAX_IDS = 500;
const MAX_LINKS = 50;

/** What the assistant is told about editing a canvas, sent with every snapshot. */
const GUIDANCE = [
  'Prefer arrange=true for a symmetrical layout: aligned depth columns, equally spaced siblings, parents centered over children, and separate branch bands.',
  'Canvas pixels increase right/down; nodes occupy about 168 by 110 pixels.',
  'For requested custom positions leave at least 280 horizontally or 160 vertically between centers.',
  'Preserve user placement, drawings and connection geometry unless asked to change them.',
  'Drawings are personal freehand annotations; their bounds show occupied space.',
  'Connections can set fromSide/toSide (top/right/bottom/left), style (straight/curved/elbow/auto), and waypoints [{x,y}] for exact bends.',
  'Curved lines smoothly interpolate their bends.',
  'Pen defaults to Structured connectors: curved routes between facing sides, straight when aligned, with no sampled freehand points.',
  'Smooth cleans up a drawn bow and Freehand retains samples.',
  'The background can be plain (white, default), dots or grid (graph paper); preserve it unless asked to change it.',
  'For ordinary new goal layouts prefer straight or curved connectors; use sampled freehand paths for requested artwork such as spirals.',
  'The pen connects consecutive goal contacts organically: style=freehand plus points [{x,y}] stores the drawn path; fromAnchor/toAnchor are unit direction vectors from each goal center to the circle attachment (radius 34 for branch headers, 29 for children).',
  'Freehand connections follow their goals when moved.',
  'Read-only rendered_points gives the actual current path; to reshape it, copy these to writable points and omit rendered_points from tool arguments.',
  'Use attached connections for a spiral through goals, not decorative ink.',
  'color and width control every connector style and drawing.',
  'Connectors default to muted (gray); explicit user colors are preserved.',
  'Colors accept muted, accent, gold, blue, green, purple or exact #RRGGBB.',
  'nodeColors maps goal ids to these colors; null resets a goal to its default appearance.',
  'Goal colors are presentation only; status icons and locks retain their meaning.',
  'Preserve custom colors unless asked to change them.',
  'Preserve organic drawn geometry: never straighten, snap or reroute sampled strokes.',
  'Labels render over lines for readability.',
  'For a proper spiral sample one continuous spiral and place nodes along that curve, with the last node at its center; avoid angular leads and decorative outlines.',
  'Straight bottom-to-top links run vertically between aligned nodes.',
  'routes restyles existing parent-to-child paths without changing progression; hidden=true hides only the path.',
  'Requested shapes such as spirals take precedence over default symmetry.',
  'Add only requested visual connections; the hierarchy already shows progression.',
  'The canvas tools are Move, Pen, Eraser, Goal, Milestone and Problem set.',
  `Plain Pen connections are visual; ${process.platform === 'win32' ? 'Ctrl' : 'Cmd'}+Pen deliberately orders existing siblings within their own parent branch.`,
  'Read ordered, sequence_index (zero based), parent_id and locked in the tree to interpret that progression.',
  'Top-level branches and cross-branch visual links do not gate one another.',
  'This canvas editing API changes presentation only; it cannot write a sequence or reparent goals.',
].join(' ');

const overlapping = (a, b) => Math.abs(a.x - b.x) < MIN_GAP_X && Math.abs(a.y - b.y) < MIN_GAP_Y;
const isPoint = (p) => Number.isFinite(p?.x) && Number.isFinite(p?.y) && Math.abs(p.x) <= MAX_COORDINATE && Math.abs(p.y) <= MAX_COORDINATE;
const isPointList = (points, min, max) => Array.isArray(points) && points.length >= min && points.length <= max && points.every(isPoint);
const isIdMap = (value) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length <= MAX_IDS;
/** A link between the same two goals, in either direction. */
const sameEnds = (a, b) => (a.from === b.from && a.to === b.to) || (a.to === b.from && a.from === b.to);

/** The plan with every goal expanded, so layout places goals hidden inside collapsed ones too. */
function expanded(plan) {
  const copy = structuredClone(plan);
  const visit = (nodes) => {
    for (const node of nodes) {
      node.collapsed = false;
      visit(node.children || []);
    }
  };
  visit(copy.children || []);
  return copy;
}

/** The box around a drawing's points (a loop, not Math.min(...points): a long stroke would overflow the stack). */
function boundsOf(points) {
  const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (const p of points) {
    box.left = Math.min(box.left, p.x);
    box.right = Math.max(box.right, p.x);
    box.top = Math.min(box.top, p.y);
    box.bottom = Math.max(box.bottom, p.y);
  }
  return box;
}

/** The assistant sees the same effective coordinates as the renderer, including auto placement. */
async function canvasSnapshot(plan) {
  const { layout } = await import('../../renderer/js/goalsLayout.js');
  const { endpoints } = await import('../../renderer/js/goalsCanvasRouting.js');
  const { attachedPoints } = await import('../../renderer/js/goalsCanvasOrganic.js');
  const shape = layout(expanded(plan));   // every goal, for positions of hidden ones too
  const visible = layout(plan);           // what is on screen now
  const positions = Object.fromEntries(shape.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
  for (const n of visible.nodes) positions[n.id] = { x: n.x, y: n.y };

  // A freehand connection is stored as drawn; where it meets its goals depends on where they are now.
  const withRenderedPath = (link) => {
    if (link.style !== 'freehand' || !link.points?.length) return link;
    const a = shape.nodes.find((n) => n.id === link.from);
    const b = shape.nodes.find((n) => n.id === link.to);
    const { start, end } = endpoints({ ...a, ...positions[a.id] }, { ...b, ...positions[b.id] }, link);
    return { ...link, rendered_points: attachedPoints(link.points, start, end) };
  };

  const canvas = cleanCanvas(plan.canvas, plan.children);
  return {
    background: plan.canvas?.background || 'plain',
    nodeColors: canvas.nodeColors || {},
    positions,
    visible: visible.nodes.map((n) => n.id),
    connections: canvas.links.map(withRenderedPath),
    routes: (canvas.routes || []).map(withRenderedPath),
    drawings: (canvas.drawings || []).map((d) => ({ ...d, bounds: boundsOf(d.points) })),
    bounds: shape.bounds,
    guidance: GUIDANCE,
  };
}

/** Readable spacing, even for long titles and nested generated plans. Invalid model placement
    falls back to the hierarchy layout; no goal relationships are changed. */
async function arrangeCanvas(plan, { usePositions = false } = {}) {
  const { layout } = await import('../../renderer/js/goalsLayout.js');
  const copy = expanded(plan);
  copy.canvas = { positions: {}, links: [] };
  const shape = layout(copy);
  const automatic = Object.fromEntries(shape.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
  const canvas = cleanCanvas(plan.canvas, plan.children);
  const proposed = usePositions ? { ...automatic, ...canvas.positions } : automatic;
  const points = Object.values(proposed);
  const overlaps = points.some((a, i) => points.slice(i + 1).some((b) => overlapping(a, b)));
  return { ...canvas, positions: overlaps ? automatic : proposed };
}

async function saveGenerated(store, input, guard = () => {}) {
  // Generation owns content and hierarchy. Shared layout code owns symmetry, so model
  // coordinate arithmetic cannot introduce overlapping or irregular branch placement.
  input.canvas = await arrangeCanvas(input);
  guard();
  return store.save(input);
}

/** Every parent → child path in the plan, as "parent\u0000child" keys. */
function treeEdgesOf(plan) {
  const edges = new Set();
  const visit = (nodes) => {
    for (const node of nodes) {
      for (const child of node.children || []) edges.add(node.id + '\u0000' + child.id);
      visit(node.children || []);
    }
  };
  visit(plan.children);
  return edges;
}

/** Throws unless `link` (one entry of connections, remove_connections or routes) is well formed. */
function checkConnection(link, list, canvas, known) {
  if (!known.has(link?.from) || !known.has(link?.to) || link.from === link.to) throw new Error('A connection needs two different goal ids from read_plan');
  for (const side of ['fromSide', 'toSide']) {
    if (link[side] !== undefined && !SIDES.includes(link[side])) throw new Error('Connection sides must be top, right, bottom or left');
  }
  if (link.style !== undefined && !STYLES.includes(link.style)) throw new Error('Connection style must be straight, curved, elbow, auto or freehand');
  if (link.hidden !== undefined && typeof link.hidden !== 'boolean') throw new Error('hidden must be a boolean');
  for (const end of ['fromAnchor', 'toAnchor']) {
    const v = link[end];
    if (v === undefined) continue;
    const unitDirection = Number.isFinite(v?.x) && Number.isFinite(v?.y) && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 && Math.hypot(v.x, v.y) >= 0.001;
    if (!unitDirection) throw new Error('Anchors need a nonzero direction vector {x,y} within -1..1');
  }
  if (link.points !== undefined && !isPointList(link.points, 2, 1000)) throw new Error('Connection points must contain 2 to 1000 finite canvas positions');
  if (link.style === 'freehand' && !link.points) {
    // A freehand link may leave out its points only if the one it updates already has some.
    const existing = list === 'routes' ? canvas.routes : canvas.links;
    if (!existing?.some((l) => l.from === link.from && l.to === link.to && l.points?.length >= 2)) throw new Error('A freehand connection needs points');
  }
  if (link.color !== undefined && !validColor(link.color)) throw new Error('Unknown connection color');
  if (link.width !== undefined && (!Number.isFinite(link.width) || link.width < 1 || link.width > 12)) throw new Error('Connection width must be between 1 and 12');
  if (link.waypoints !== undefined && !isPointList(link.waypoints, 0, 20)) throw new Error('waypoints must contain at most 20 finite canvas positions');
}

/** Adds `link` to `entries`, or patches the entry it updates. */
function upsertConnection(entries, link, list) {
  // A visual connection matches either way round; a route only parent → child.
  const i = entries.findIndex((l) => (l.from === link.from && l.to === link.to) || (list === 'connections' && sameEnds(l, link)));
  let current = i < 0 ? {} : entries[i];
  if (current.from === link.to) {
    // Stored the other way round: turn it to match the edit before patching it.
    current = { ...current, fromSide: current.toSide, toSide: current.fromSide, fromAnchor: current.toAnchor, toAnchor: current.fromAnchor,
      points: current.points?.slice().reverse(), waypoints: current.waypoints?.slice().reverse() };
  }
  const patch = { ...current, ...link };
  // A new side without a new anchor means "attach at that side": the old anchor no longer applies.
  for (const end of ['from', 'to']) {
    if (link[end + 'Side'] !== undefined && link[end + 'Anchor'] === undefined) delete patch[end + 'Anchor'];
  }
  // Only freehand connections keep drawn points and anchors.
  if (link.style && link.style !== 'freehand') {
    delete patch.points;
    delete patch.fromAnchor;
    delete patch.toAnchor;
  }
  const updated = cleanConnection(patch);
  if (i < 0) entries.push(updated);
  else entries[i] = updated;
}

function applyConnections(input, canvas, known, plan) {
  const treeEdges = treeEdgesOf(plan);
  for (const list of ['connections', 'remove_connections', 'routes']) {
    if (input[list] === undefined) continue;
    if (!Array.isArray(input[list]) || input[list].length > MAX_LINKS) throw new Error(list + ' must list at most 50 connections');
    for (const link of input[list]) {
      checkConnection(link, list, canvas, known);
      if (list === 'remove_connections') {
        canvas.links = canvas.links.filter((l) => !sameEnds(l, link));
        continue;
      }
      if (list === 'routes' && !treeEdges.has(link.from + '\u0000' + link.to)) throw new Error('routes must reference an existing parent-to-child path');
      upsertConnection(list === 'routes' ? (canvas.routes ||= []) : canvas.links, link, list);
    }
  }
}

function applyDrawings(input, canvas) {
  if (input.drawings !== undefined) {
    if (!Array.isArray(input.drawings) || input.drawings.length > MAX_LINKS) throw new Error('drawings must list at most 50 strokes');
    canvas.drawings ||= [];
    for (const stroke of input.drawings) {
      if (!stroke || typeof stroke.id !== 'string' || !/^[\w-]{1,80}$/.test(stroke.id)) throw new Error('A drawing needs an id of letters, numbers, underscores or dashes');
      if (!isPointList(stroke.points, 2, 1000)) throw new Error('Drawing points must contain 2 to 1000 finite canvas positions');
      if (stroke.color !== undefined && !validColor(stroke.color)) throw new Error('Drawing color must be a preset or #RRGGBB');
      if (stroke.width !== undefined && (!Number.isFinite(stroke.width) || stroke.width < 1 || stroke.width > 12)) throw new Error('Drawing width must be between 1 and 12');
      const i = canvas.drawings.findIndex((d) => d.id === stroke.id);
      if (i < 0) canvas.drawings.push({ ...stroke });
      else canvas.drawings[i] = { ...canvas.drawings[i], ...stroke };
    }
    if (canvas.drawings.length > 200) throw new Error('A canvas can hold at most 200 strokes');
  }
  if (input.remove_drawings !== undefined) {
    const existing = new Set((canvas.drawings || []).map((s) => s.id));
    const valid = Array.isArray(input.remove_drawings) && input.remove_drawings.length <= MAX_LINKS
      && input.remove_drawings.every((d) => typeof d?.id === 'string' && existing.has(d.id));
    if (!valid) throw new Error('remove_drawings must reference existing drawing ids');
    const removed = new Set(input.remove_drawings.map((d) => d.id));
    canvas.drawings = (canvas.drawings || []).filter((d) => !removed.has(d.id));
  }
}

/** Patch only canvas data. Strict checks turn stale IDs and malformed AI edits into useful errors. */
async function editCanvas(store, input, guard) {
  if (!input || typeof input.plan !== 'string') throw new Error('Give the plan id from read_plan');
  const plan = (await store.list()).find((p) => p.id === input.plan);
  if (!plan) throw new Error('That plan no longer exists; call list_plans');
  const snapshot = await canvasSnapshot(plan);
  const known = new Set(Object.keys(snapshot.positions));
  if (input.revision !== plan.updated) throw new Error('The plan changed; call read_plan before editing its canvas');
  const canvas = input.arrange === true ? await arrangeCanvas(plan) : cleanCanvas(plan.canvas, plan.children);

  if (input.background !== undefined) {
    if (!BACKGROUNDS.includes(input.background)) throw new Error('Background must be dots, grid or plain');
    if (input.background === 'plain') delete canvas.background;
    else canvas.background = input.background;
  }
  if (input.nodeColors !== undefined) {
    if (!isIdMap(input.nodeColors)) throw new Error('nodeColors must map at most 500 goal ids to colors');
    canvas.nodeColors ||= {};
    for (const [id, color] of Object.entries(input.nodeColors)) {
      if (!known.has(id)) throw new Error('Unknown goal id: ' + id);
      if (color !== null && !validColor(color)) throw new Error('Goal color must be a preset or #RRGGBB (null resets it)');
      if (color === null) delete canvas.nodeColors[id];
      else canvas.nodeColors[id] = color;
    }
  }
  if (input.positions !== undefined) {
    if (!isIdMap(input.positions)) throw new Error('positions must map at most 500 goal ids to {x, y}');
    for (const [id, p] of Object.entries(input.positions)) {
      if (!known.has(id)) throw new Error('Unknown goal id: ' + id);
      if (!p || !isPoint(p)) throw new Error('Positions need finite x and y within 100000 canvas pixels');
      canvas.positions[id] = { x: p.x, y: p.y };
    }
  }
  applyConnections(input, canvas, known, plan);
  applyDrawings(input, canvas);
  if (input.positions) {
    const effective = { ...snapshot.positions, ...canvas.positions };
    for (const id of Object.keys(input.positions)) {
      for (const [other, p] of Object.entries(effective)) {
        if (id !== other && overlapping(effective[id], p)) throw new Error('Positions overlap: ' + id + ' and ' + other + '; use arrange=true for a symmetrical layout');
      }
    }
  }

  // Guard and reread after async preparation, so a mouse edit cannot be silently overwritten.
  guard();
  await store.update(input.plan, (current) => {
    guard();
    if (current.updated !== input.revision) throw new Error('The plan changed; call read_plan before editing its canvas');
    current.canvas = cleanCanvas(canvas, current.children);
  });
  const saved = await store.raw(input.plan);
  return { ok: true, plan: input.plan, canvas_revision: saved.updated, canvas: await canvasSnapshot(saved) };
}

module.exports = { canvasSnapshot, arrangeCanvas, saveGenerated, editCanvas };
