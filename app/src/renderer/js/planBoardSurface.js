import { collectiveSummary } from './workflows/progress.js';
import { collectiveCue } from './planResponsibilities.js';
import { el, svgEl, gicon, iconButton, carriesPaths, carriesFiles, droppedPaths, motion, SPRING } from './goalsKit.js';
import { menu } from './contextMenu.js';
import { layoutBoard, selectedRoots } from './workflows/board.js';
import { contentNode } from './planBoardModel.js';
import { addToQuickNote } from './refsMake.js';
import { planCardLink } from './refsLinks.js';

// The board is a fixed view: every card of a page laid out in rows across the width, in the
// page's own order, and the page scrolls down. There is no zoom and no panning. The order is
// kept in the board's positions (sorted by y, then x), so it travels with the plan, its history
// and its shared copies exactly as free positions did.
export function boardSurface(host, { newCard, change, select, open, add, complete, notify, openMaterial, attachMaterials, remove }) {
  const viewport = el('div', 'pb-viewport'); viewport.tabIndex = 0; viewport.setAttribute('aria-label', 'Goal bulletin board');
  const canvas = el('div', 'pb-canvas'); viewport.append(canvas); host.append(viewport);
  let doc, renaming = false, selected = new Set(), focus = null, shape, drag = null, suppressClick = false;
  let preferences = {};
  const store = () => { try { localStorage.setItem(`integra:board:${doc.key}`, JSON.stringify({ focus })); } catch { /* session only */ } };
  const button = (label, run, cls = 'pb-action') => { const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', e => { e.stopPropagation(); Promise.resolve(run(e)).catch(e => notify(e.message)); }); return b; };
  function draw(next = doc) {
    // A refresh arriving mid-rename would replace the field under the cursor; hold it until done.
    if (renaming) { doc = next; return; }
    const previous = doc, wasFocus = focus; doc = next;
    // Where each card stood, what was done and how full each stack was — for the motion below.
    const before = new Map([...canvas.querySelectorAll('.pb-card')].map(c => [c.dataset.id, { rect: c.getBoundingClientRect(), done: c.classList.contains('is-done'), fill: c.querySelector('.pb-stack-bar > span')?.style.width }]));
    if (previous?.key !== doc.key) {
      selected.clear();
      try { preferences = JSON.parse(localStorage.getItem(`integra:board:${doc.key}`) || '{}'); } catch { preferences = {}; }
      focus = preferences.focus || null;
    }
    if (focus && !doc.nodes.some(n => n.id === focus)) focus = null;
    // A frame is one card on the board, a stack; opening it shows its cards as a page of their own.
    shape = layoutBoard(doc.nodes, doc.board, null, focus);
    selected = new Set([...selected].filter(id => shape.boxes.has(id)));
    canvas.replaceChildren();
    canvas.append(branch(focus));
    if (focus && !doc.nodes.some(n => n.parent === focus)) {
      const empty = el('div', 'pb-empty'), first = button('Add a goal', () => add(focus, 'goal'), 'g-primary'); first.prepend(gicon('plus'));
      empty.append(el('h2', '', doc.nodes.find(n => n.id === focus).title), el('p', '', 'Nothing here yet.'), first); canvas.append(empty);
    } else if (!doc.nodes.length) {
      const empty = el('div', 'pb-empty'), first = button('Pin the first goal', () => add(null, 'goal'), 'g-primary'); first.prepend(gicon('plus'));
      empty.append(el('h2', '', 'An empty board'), el('p', '', 'Pin goals up, gather them in frames, and move them around as the plan takes shape.'), first);
      canvas.append(empty);
    }
    paintSelection();
    animate(before, previous?.key === doc.key && wasFocus === focus);
  }
  // Cards move rather than jump. On the same page: each glides from where it stood to where it now
  // is, a new one settles in like ink, a ticked one pops gold and a stack's bar fills. A page
  // opening (or a board) brings its cards in one after another.
  function animate(before, samePage) {
    const cards = [...canvas.querySelectorAll('.pb-card')];
    if (!samePage) {
      cards.forEach((c, i) => motion(c, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 380, delay: Math.min(i, 12) * 28, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'backwards' }));
      return;
    }
    for (const c of cards) {
      const was = before.get(c.dataset.id), now = c.getBoundingClientRect();
      if (!was) { motion(c, [{ opacity: 0, transform: 'scale(0.96)', filter: 'blur(3px)' }, { opacity: 1, transform: 'none', filter: 'none' }], { duration: 420, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }); continue; }
      const dx = was.rect.left - now.left, dy = was.rect.top - now.top;
      if (Math.abs(dx) + Math.abs(dy) > 1) motion(c, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' });
      if (!was.done && c.classList.contains('is-done')) motion(c.querySelector('.pb-complete'), [{ transform: 'scale(0.6)' }, { transform: 'scale(1.18)' }, { transform: 'none' }], { duration: 420, easing: SPRING });
      const fill = c.querySelector('.pb-stack-bar > span');
      if (fill && was.fill && was.fill !== fill.style.width) motion(fill, [{ width: was.fill }, { width: fill.style.width }], { duration: 600 });
    }
  }
  function branch(parent) {
    const layer = el('div', 'pb-layer');
    for (const n of page(parent)) {
      const box = shape.boxes.get(n.id); if (!box) continue;
      const card = el('article', `pb-card kind-${n.kind}${box.frame ? ' pb-frame' : ''}${n.status === 'done' ? ' is-done' : ''}`);
      card.dataset.id = n.id; card.tabIndex = 0; card.setAttribute('aria-label', `${n.kind === 'frame' ? 'Frame' : 'Goal'}: ${n.title}`);
      const header = el('div', 'pb-card-head'); header.title = 'Drag to reorder · drop onto another card to group them';
      const own = doc.own.find(r => r.item === n.id && r.state === 'required'), mineDone = own?.completion.state === 'complete';
      if (!box.frame) {
        const allowed = !(doc.conflict || doc.archivedGroup) && !doc.archivedGroup && (doc.source.plan ? !n.legacyAssessment : !!own);
        const tick = button('', () => complete(n.id), 'pb-complete'); tick.append(gicon('check')); tick.disabled = !allowed;
        tick.setAttribute('aria-label', n.status === 'done' ? 'Completed — mark open' : mineDone ? 'Your part is done' : 'Mark complete');
        tick.title = tick.getAttribute('aria-label'); header.append(tick);
      }
      const name = button(n.title || 'Untitled', () => box.frame ? setFocus(n.id) : open(n.id), 'pb-card-title'); name.title = 'Open'; header.append(name);
      name.addEventListener('dblclick', e => { e.stopPropagation(); rename(n.id); });
      const edit = iconButton('more', `Details for ${n.title}`, 'pb-open'); edit.addEventListener('click', e => { e.stopPropagation(); open(n.id); }); header.append(edit);
      // Dressed as a note's page is: a double rule framing it, the title centred over the ornament.
      card.append(el('span', 'pb-rules'), header, ornament());
      if (!box.frame && n.detail) card.append(el('p', 'pb-card-detail', n.detail));
      if (box.frame) {
        // The stack's face: what it gathers, how far along, and the first few names.
        const kids = doc.nodes.filter(c => c.parent === n.id), summary = collectiveSummary(doc.nodes, n.id), includesSelf = n.kind !== 'frame' && n.contribution !== 'individual',
          done = summary.done + (includesSelf && n.status === 'done' ? 1 : 0), total = summary.total + (includesSelf ? 1 : 0);
        card.classList.add(total && done === total ? 'is-complete' : 'is-open');
        if (n.detail) card.append(el('p', 'pb-card-detail', n.detail));
        else if (kids.length) { const list = el('ul', 'pb-stack-list'); for (const c of kids.slice(0, 2)) list.append(el('li', finished(c) ? 'is-done' : '', c.title)); card.append(list); }
        const foot = el('div', 'pb-card-foot pb-stack-foot'), bar = el('span', 'pb-stack-bar'), fill = el('span');
        fill.style.width = `${total ? Math.round(done / total * 100) : 0}%`; bar.append(fill);
        foot.append(el('span', '', total ? `${done} of ${total} tasks done` : 'No tasks'), bar); card.append(foot);
        card.setAttribute('aria-label', `${n.title}: ${kids.length} cards. Press Enter to open.`);
      }
      if (!box.frame) {
        // The card's foot: when, for whom, and what to read — only what applies.
        const foot = el('div', 'pb-card-foot');
        if (n.due) { const when = el('time', 'pb-due', due(n.due)); if (n.status !== 'done' && new Date(n.due) < new Date()) when.classList.add('is-late'); foot.append(when); }
        if (n.contribution === 'individual') foot.append(el('span', 'pb-chip', 'Individual'));
        const cue = collectiveCue(doc, n); if (cue) foot.append(el('span', 'pb-collective', cue));
        if (own && n.policy !== 'any') foot.append(el('span', 'pb-chip', mineDone ? 'Your part done' : 'For you'));
        for (const m of n.materials.slice(0, 2)) { const b = button(m.title || m.reference, () => openMaterial(n.id, m), 'pb-material'); b.prepend(gicon('clip')); foot.append(b); }
        if (n.materials.length > 2) foot.append(button(`+${n.materials.length - 2}`, () => open(n.id), 'pb-material'));
        if (foot.childNodes.length) card.append(foot);
      }
      card.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); if (!selected.has(n.id)) choose(n.id); cardMenu(e.clientX, e.clientY, n, box); });
      card.addEventListener('click', e => {
        e.stopPropagation(); const additive = e.shiftKey || e.metaKey || e.ctrlKey;
        // A click opens: a stack to its page of cards, a goal to its own page. Shift or ⌘ selects.
        if (!additive) { choose(n.id); return box.frame ? setFocus(n.id) : open(n.id); }
        choose(n.id, true);
      });
      header.addEventListener('pointerdown', e => startDrag(e, n.id, card));
      card.addEventListener('dragover', e => { if ((carriesPaths(e) || carriesFiles(e)) && doc.editable.includes(n.id)) { e.preventDefault(); e.stopPropagation(); } });
      card.addEventListener('drop', e => {
        if ((!carriesPaths(e) && !carriesFiles(e)) || !doc.editable.includes(n.id) || n.legacyAssessment) return;
        e.preventDefault(); e.stopPropagation();
        if (carriesFiles(e)) { attachMaterials(n.id, [...e.dataTransfer.files]); return; }
        const node = contentNode(n);
        for (const reference of droppedPaths(e)) if (!node.materials.some(m => m.reference === reference)) node.materials.push({ id: crypto.randomUUID(), title: reference.split('/').at(-1), reference });
        change([{ action: 'put', node }]);
      });
      card.addEventListener('keydown', e => {
        if (e.target !== card) return;
        if (e.key === 'Enter') { e.preventDefault(); box.frame ? setFocus(n.id) : open(n.id); }
        if (e.key === 'F2') { e.preventDefault(); rename(n.id); }
        if (e.key === ' ') { e.preventDefault(); choose(n.id, e.shiftKey); }
      });
      layer.append(card);
    }
    return layer;
  }
  // The page's ornament, small: a rule, a dot, a diamond, a dot, a rule.
  function ornament() {
    const o = svgEl('svg', { class: 'pb-ornament', viewBox: '0 0 120 10', 'aria-hidden': 'true' });
    o.append(svgEl('line', { x1: 0, y1: 5, x2: 40, y2: 5 }), svgEl('circle', { cx: 48, cy: 5, r: 1.3 }),
      svgEl('rect', { x: 56.5, y: 1.5, width: 7, height: 7, transform: 'rotate(45 60 5)' }),
      svgEl('circle', { cx: 72, cy: 5, r: 1.3 }), svgEl('line', { x1: 80, y1: 5, x2: 120, y2: 5 }));
    return o;
  }
  // A page's cards in reading order: by stored y, then x (positions are the order's carrier).
  function page(parent) {
    const at = id => doc.board.positions[id] || shape.boxes.get(id) || { x: 0, y: 0 };
    return doc.nodes.filter(n => n.parent === parent).sort((a, b) => at(a.id).y - at(b.id).y || at(a.id).x - at(b.id).x);
  }
  // Positions that put a page's cards in the given order, one step apart.
  function ordered(board, ids) { ids.forEach((id, i) => { board.positions[id] = { x: 0, y: (i + 1) * 10 }; }); return board; }
  // Put a card at a place among a page's cards — another page's too, which moves it there.
  function placeCard(id, parent, index) {
    const n = doc.nodes.find(n => n.id === id); if (!n) return;
    for (let p = parent; p; p = doc.nodes.find(x => x.id === p)?.parent) if (p === id) return notify('A goal cannot go inside itself.');
    const ids = page(parent).map(c => c.id).filter(c => c !== id); ids.splice(Math.max(0, Math.min(index, ids.length)), 0, id);
    const changes = n.parent === parent ? [] : [{ action: 'put', node: { ...contentNode(n), parent } }];
    if (changes.length && !doc.admin) return notify('Only the board’s owner can move goals between groups.');
    return change([...changes, { action: 'arrange', board: ordered(structuredClone(doc.board), ids) }]);
  }
  // A place after everything on a page.
  function endOf(parent) {
    const ys = doc.nodes.filter(n => n.parent === parent).map(n => (doc.board.positions[n.id] || shape.boxes.get(n.id))?.y || 0);
    return { x: 0, y: Math.min(100000, Math.max(0, ...ys) + 10) };
  }
  function choose(id, additive = false) {
    if (!additive) selected = new Set([id]); else selected.has(id) ? selected.delete(id) : selected.add(id);
    paintSelection(); select([...selected]);
  }
  function paintSelection() {
    for (const c of canvas.querySelectorAll('.pb-card')) { c.classList.toggle('is-selected', selected.has(c.dataset.id)); c.setAttribute('aria-current', selected.has(c.dataset.id) ? 'true' : 'false'); }
  }
  function startDrag(e, id, card) {
    if (e.button !== 0 || e.target.closest('.pb-open,.pb-complete,input') || (doc.conflict || doc.archivedGroup)) return;
    e.stopPropagation(); if (!selected.has(id)) choose(id, e.shiftKey);
    drag = { x: e.clientX, y: e.clientY, roots: selectedRoots(doc.nodes, selected), card, moved: false };
    card.setPointerCapture(e.pointerId);
  }
  // Dragging carries the card with the pointer. Over the middle of another card it would group
  // into it (a gold ring); over either side it would go before or after it (a sand rule).
  function target(e, roots) {
    const t = document.elementsFromPoint(e.clientX, e.clientY).map(n => n.closest?.('.pb-card')).find(c => c && !roots.includes(c.dataset.id));
    const n = t && doc.nodes.find(n => n.id === t.dataset.id); if (!n) return null;
    const r = t.getBoundingClientRect(), side = (e.clientX - r.left) / r.width;
    const into = side > 0.25 && side < 0.75 && !n.legacyAssessment && doc.admin && doc.editable.includes(n.id);
    return { card: t, id: n.id, where: into ? 'into' : side < 0.5 ? 'before' : 'after' };
  }
  const marker = el('div', 'pb-insert');
  const unmark = () => { for (const c of canvas.querySelectorAll('.is-drop')) c.classList.remove('is-drop'); marker.remove(); };
  viewport.addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    e.preventDefault(); viewport.classList.add('is-dragging');
    for (const id of drag.roots) { const c = canvas.querySelector(`[data-id="${id}"]`); if (c) c.style.transform = `translate(${dx}px, ${dy}px)`; }
    for (const c of canvas.querySelectorAll('.is-drop')) c.classList.remove('is-drop');
    const t = target(e, drag.roots);
    if (!t || t.where === 'into') marker.remove();
    if (t?.where === 'into') t.card.classList.add('is-drop');
    else if (t) {
      const r = t.card.getBoundingClientRect(), c = canvas.getBoundingClientRect();
      Object.assign(marker.style, { left: `${(t.where === 'before' ? r.left - 15 : r.right + 12) - c.left}px`, top: `${r.top - c.top + 6}px`, height: `${r.height - 12}px` });
      canvas.append(marker);
    }
  });
  viewport.addEventListener('pointerup', e => {
    if (!drag) return; const d = drag; drag = null; viewport.classList.remove('is-dragging');
    if (d.card.hasPointerCapture(e.pointerId)) d.card.releasePointerCapture(e.pointerId);
    if (!d.moved) return;
    // The click that ends this drag is swallowed; any later press starts afresh (no timer, which
    // a background window may hold back long enough to eat the next real click).
    suppressClick = true;
    const t = target(e, d.roots); unmark();
    if (!t) return draw();
    const board = structuredClone(doc.board);
    if (t.where === 'into') {
      // Onto a card: filed inside it, at the end — onto a goal, that goal becomes a stack.
      const inside = doc.nodes.filter(n => n.parent === t.id).length, changes = [];
      d.roots.forEach((id, i) => {
        if (!doc.editable.includes(id)) return;
        changes.push({ action: 'put', node: { ...contentNode(doc.nodes.find(n => n.id === id)), parent: t.id } });
        board.positions[id] = { x: 0, y: (inside + i + 1) * 10 };
      });
      return change([...changes, { action: 'arrange', board }]);
    }
    const ids = page(focus).map(n => n.id).filter(id => !d.roots.includes(id));
    ids.splice(ids.indexOf(t.id) + (t.where === 'after' ? 1 : 0), 0, ...d.roots.filter(id => page(focus).some(n => n.id === id)));
    change([{ action: 'arrange', board: ordered(board, ids) }]);
  });
  viewport.addEventListener('pointercancel', () => { drag = null; viewport.classList.remove('is-dragging'); if (doc) draw(); });
  viewport.addEventListener('pointerdown', () => { suppressClick = false; }, true);
  viewport.addEventListener('click', e => { if (suppressClick) { suppressClick = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  viewport.addEventListener('click', e => { if (e.target === viewport || e.target === canvas || e.target.classList.contains('pb-layer')) { selected.clear(); paintSelection(); select([]); } });
  const ground = e => e.target === viewport || e.target === canvas || e.target.classList.contains('pb-layer');
  viewport.addEventListener('contextmenu', e => {
    if (!ground(e) || !doc || !doc.admin || (doc.conflict || doc.archivedGroup)) return; e.preventDefault();
    menu(e.clientX, e.clientY, [{ label: 'Add a goal', run: () => add(focus, 'goal', false, endOf(focus)) }]);
  });
  viewport.addEventListener('dblclick', e => {
    if (!ground(e) || !doc?.admin || (doc.conflict || doc.archivedGroup)) return;
    add(focus, 'goal', false, endOf(focus));
  });
  // Alt with ← or → moves the selection one place earlier or later.
  viewport.addEventListener('keydown', e => {
    if (e.target.closest('input,textarea,button')) return;
    if (!e.altKey || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const ids = page(focus).map(n => n.id), moving = selectedRoots(doc.nodes, selected).filter(id => ids.includes(id)); if (!moving.length) return;
    const step = ['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 1, at = Math.max(0, Math.min(ids.length - moving.length, ids.indexOf(moving[0]) + step));
    const rest = ids.filter(id => !moving.includes(id)); rest.splice(at, 0, ...moving);
    if (rest.join() !== ids.join()) change([{ action: 'arrange', board: ordered(structuredClone(doc.board), rest) }]);
  });
  // A card is finished when it is ticked, or — for a stack — when everything in it is.
  function finished(n) {
    if (n.kind !== 'frame') return n.status === 'done';
    const { total, done } = collectiveSummary(doc.nodes, n.id); return total > 0 && total === done;
  }
  function due(value) {
    const [day, time] = value.split('T'), d = new Date(`${day}T00:00`);
    const label = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
    return time ? `${label} · ${time}` : label;
  }
  // Right-click: everything that acts on this card or on the selection, so the bar stays short.
  function cardMenu(x, y, n, box) {
    const writable = doc.editable.includes(n.id) && !n.legacyAssessment && !(doc.conflict || doc.archivedGroup), many = selected.size > 1;
    const own = doc.own.find(r => r.item === n.id && r.state === 'required'), done = own ? own.completion.state === 'complete' : n.status === 'done';
    menu(x, y, [
      { label: box.frame ? 'Details' : 'Open details', ...(box.frame ? {} : { key: '⏎' }), run: () => open(n.id) },
      { label: 'Rename', key: 'F2', run: () => rename(n.id), disabled: !writable },
      ...(!box.frame ? [{ label: done ? 'Mark open' : 'Mark complete', run: () => complete(n.id), disabled: (doc.conflict || doc.archivedGroup) || (doc.source.plan ? !!n.legacyAssessment : !own) }] : []),
      '-',
      ...(box.frame ? [
        { label: 'Open', key: '⏎', run: () => setFocus(n.id) },
        { label: 'Add a goal inside', run: () => add(n.id, 'goal'), disabled: !doc.admin }, '-'] : []),
      ...(!many && doc.source.plan ? (() => { const link = planCardLink(doc.key, doc.title, n.id, n.title); return [
        { label: 'Copy link', run: () => navigator.clipboard.writeText(link).then(() => notify('Copied the link')) },
        { label: 'Add to quick note…', run: () => addToQuickNote({ api: window.integra, setStatus: notify }, [link], x, y) }, '-']; })() : []),
      ...(many ? [
        { label: 'Group', run: group, disabled: !doc.admin || (doc.conflict || doc.archivedGroup) }, '-'] : []),
      ...(!many ? (() => { const ids = page(n.parent).map(c => c.id), i = ids.indexOf(n.id); return [
        { label: 'Move up', run: () => placeCard(n.id, n.parent, i - 1), disabled: i <= 0 || (doc.conflict || doc.archivedGroup) },
        { label: 'Move down', run: () => placeCard(n.id, n.parent, i + 1), disabled: i >= ids.length - 1 || (doc.conflict || doc.archivedGroup) }, '-']; })() : []),
      ...(!many && writable ? kinds(n) : []),
      ...(!many && writable ? moves(n) : []),
      { label: many ? `Delete ${selected.size} cards…` : 'Delete…', danger: true, run: remove, disabled: !doc.admin || (doc.conflict || doc.archivedGroup) },
    ]);
  }
  function kinds(n) {
    const has = doc.nodes.some(c => c.parent === n.id), to = kind => () => change([{ action: 'put', node: { ...contentNode(n), kind } }]);
    // A milestone is a goal marked as a checkpoint; a group is made by dropping or grouping.
    return has || n.kind === 'frame' ? [] : [{ label: 'Milestone', checked: n.kind === 'milestone', run: to(n.kind === 'milestone' ? 'goal' : 'milestone') }, '-'];
  }
  // The selected cards go into a new goal that takes the first one's place; then name it.
  // A goal holding goals is all a group is — it shows as a stack and opens to its own page.
  async function group() {
    const ids = selectedRoots(doc.nodes, selected), parents = new Set(ids.map(id => doc.nodes.find(n => n.id === id).parent));
    if (ids.length < 2 || parents.size > 1) return notify('Select cards on the same page to group them.');
    // The group takes the place of the first card; the cards keep their order inside it.
    const frame = { ...newCard(focus, 'frame'), parent: [...parents][0] }, order = page(frame.parent).map(n => n.id);
    const board = structuredClone(doc.board), first = order.find(id => ids.includes(id));
    ordered(board, order.map(id => id === first ? frame.id : id).filter(id => !ids.includes(id)));
    ids.sort((a, b) => order.indexOf(a) - order.indexOf(b)).forEach((id, i) => { board.positions[id] = { x: 0, y: (i + 1) * 10 }; });
    const fresh = await change([{ action: 'put', node: frame },
      ...ids.map(id => ({ action: 'put', node: { ...contentNode(doc.nodes.find(n => n.id === id)), parent: frame.id } })), { action: 'arrange', board }]);
    if (fresh) { selected = new Set([frame.id]); paintSelection(); rename(frame.id); }
  }
  function moves(n) {
    if (!doc.admin) return [];
    const move = parent => () => { const board = structuredClone(doc.board); board.positions[n.id] = endOf(parent);
      return change([{ action: 'put', node: { ...contentNode(n), parent } }, { action: 'arrange', board }]); };
    const up = doc.nodes.find(p => p.id === n.parent), into = doc.nodes.filter(s => s.id !== n.id && s.parent === n.parent && (s.kind === 'frame' || doc.nodes.some(c => c.parent === s.id))).slice(0, 6);
    const out = [...(up ? [{ label: `Move out to “${doc.nodes.find(p => p.id === up.parent)?.title || 'Board'}”`, run: move(up.parent) }] : []),
      ...into.map(s => ({ label: `Move into “${s.title}”`, run: move(s.id) }))];
    return out.length ? [...out, '-'] : [];
  }
  // Each page opens at its top.
  function setFocus(id) { focus = id; draw(); viewport.scrollTop = 0; store(); select([...selected]); }
  function rename(id) {
    const n = doc.nodes.find(n => n.id === id); if (!doc.editable.includes(id) || n.legacyAssessment || (doc.conflict || doc.archivedGroup)) return;
    const title = canvas.querySelector(`[data-id="${id}"] .pb-card-title`); if (!title) return;
    const revision = doc.revision, input = el('input', 'pb-rename'); input.value = n.title; input.setAttribute('aria-label', 'Card title'); title.replaceWith(input);
    input.maxLength = doc.source.plan ? 200 : 500;
    let finished = false; renaming = true;
    const finish = cancel => {
      if (finished) return; finished = true; renaming = false;
      if (!cancel && input.value.trim() && input.value !== n.title && doc.revision === revision) change([{ action: 'put', node: { ...contentNode(n), title: input.value.trim() } }]);
      else draw();
    };
    input.addEventListener('blur', () => finish(false)); input.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(e.key === 'Escape'); }
    }); input.focus(); input.select();
  }
  return { render: draw, get selected() { return [...selected]; }, get focused() { return focus; },
    select(id) {
      const n = doc.nodes.find(n => n.id === id); if (!n) return;
      if (focus !== n.parent) { focus = n.parent; store(); } draw(); choose(id);
      const card = canvas.querySelector(`[data-id="${id}"]`); card?.scrollIntoView({ block: 'nearest' }); card?.focus({ preventScroll: true });
    },
    focusFrame: setFocus,
    rename, endOf, placeCard, order: parent => page(parent).map(n => n.id),
    menuAt(id, x, y) { const n = doc.nodes.find(n => n.id === id), box = shape.boxes.get(id); if (n && box) cardMenu(x, y, n, box); },
    cancel() { if (drag) { drag = null; draw(); return true; } if (focus) { setFocus(doc.nodes.find(n => n.id === focus)?.parent || null); return true; } return false; },
    focus() { viewport.focus(); },
  };
}
