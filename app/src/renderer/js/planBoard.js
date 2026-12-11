import { el, gicon, iconButton, motion } from './goalsKit.js';
import { boardSurface } from './planBoardSurface.js';
import { boardDetails } from './planBoardDetails.js';
import { planOverview } from './planOverview.js';
import { snapshot, difference, newCard, operationId } from './planBoardModel.js';
import { collectiveSummary } from './workflows/progress.js';
import { phaseDialog, reopenReason } from './planResponsibilities.js';
import { selectedRoots } from './workflows/board.js';

export function planBoard(host, { api, notify, onChange, openPath, getFiles, openAssessment, openCurriculum }) {
  const root = el('div', 'pb'), top = el('div', 'pb-toolbar'), crumbs = el('nav', 'pb-crumbs'), overviewHost = el('div', 'pb-overview-host');
  const work = el('div', 'pb-work'), surfaceHost = el('div', 'pb-surface-host'), outline = el('aside', 'pb-outline');
  // The outline is open unless this device was told to close it.
  try { outline.hidden = localStorage.getItem('integra:board:outline') === 'hidden'; } catch { /* shown */ }
  const status = el('p', 'pb-status'); status.setAttribute('role', 'status');
  const progress = el('div', 'pb-phases'); progress.setAttribute('aria-label', 'Collective progress');
  work.append(outline, surfaceHost); root.append(top, progress, overviewHost, work, status); host.append(root);
  let doc, busy = false, generation = 0, undo = [], redo = [], historyRevision = null;
  root.setAttribute('aria-busy', 'false');
  const setBusy = value => { busy = value; root.setAttribute('aria-busy', String(value)); root.classList.toggle('is-saving', value); };
  const button = (label, run, cls = 'g-secondary') => {
    const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', () => Promise.resolve(run()).catch(e => notify(e.message))); return b;
  };
  const overview = planOverview(overviewHost, { api, change, adopted: adopted, openPath, notify, getFiles });
  const openMaterial = async (id, m) => {
    if (/^https?:\/\//.test(m.reference)) { window.open(m.reference, '_blank', 'noopener,noreferrer'); return; }
    if (m.reference.startsWith('curriculum:')) return openCurriculum?.(m.reference.slice(11));
    if (doc.source.plan) {
      const result = await api.boards.material({ source: doc.source, item: id, material: m.id });
      if (result.inApp) return openPath(result.inApp);
    } else return openPath(m.reference);
  };
  // A goal opens as a full page over the board (planBoardDetails.js); the outline stays beside it.
  const details = boardDetails(surfaceHost, { api, coordinate, change, notify, complete: id => complete(id), close() { drawCrumbs(); drawOutline(); }, curricula: () => api.courses.list(), openAssessment: id => openAssessment?.(doc.source, id), openMaterial, attachMaterials });
  const surface = boardSurface(surfaceHost, { change, notify, openMaterial, attachMaterials, newCard, select() { drawCrumbs(); drawOutline(); }, open: id => openCard(id), add, complete, remove });
  // One quiet bar: what to add on the left, where you are in the middle, history and view on the right.
  // Everything that acts on a selection lives on the cards' right-click menu (planBoardSurface.js).
  const tool = (name, label, run) => { const b = iconButton(name, label, 'pb-tool'); b.addEventListener('click', () => Promise.resolve(run()).catch(e => notify(e.message))); return b; };
  const capsule = (...items) => { const c = el('div', 'pb-capsule'); c.append(...items); return c; };
  const goal = button('Goal', () => add(surface.focused, 'goal'), 'pb-add is-main'); goal.prepend(gicon('plus'));
  const individual = button('For myself', () => add(surface.focused, 'goal', true), 'pb-add');
  const historyBack = tool('undo', 'Undo', () => history(true)), historyNext = tool('redo', 'Redo', () => history(false));
  const outlineToggle = tool('list', 'Plan', () => {
    // The plan slides open from the left edge and folds back into it.
    const opening = outline.hidden, width = () => `${outline.getBoundingClientRect().width}px`;
    if (opening) {
      outline.hidden = false; drawOutline(); const to = width();
      motion(outline, [{ width: '0px', opacity: 0 }, { width: to, opacity: 1 }], { duration: 300, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
    } else {
      const from = width();
      motion(outline, [{ width: from, opacity: 1 }, { width: '0px', opacity: 0 }], { duration: 220, easing: 'ease-in', fill: 'forwards' })
        .then(() => { outline.hidden = true; for (const a of outline.getAnimations()) a.cancel(); });
      outline.dataset.closing = 'true'; setTimeout(() => { delete outline.dataset.closing; }, 240);
    }
    drawToggles();
    try { localStorage.setItem('integra:board:outline', opening ? 'shown' : 'hidden'); } catch { /* session only */ }
  });
  // The board and its Overview are two pages of one plan; this switch moves between them.
  let page = 'board';
  const boardPage = button('Board', () => show('board'), 'pb-view'), overviewPage = button('Overview', () => show('overview'), 'pb-view');
  function show(next) {
    if (next === page) return;
    if (details.dirty || overview.dirty) return notify('Save or cancel your draft first.');
    page = next; drawPage();
    motion(next === 'board' ? work : overviewHost, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
  }
  function drawPage() {
    const onBoard = page === 'board';
    work.hidden = !onBoard; overviewHost.hidden = onBoard; root.classList.toggle('on-overview', !onBoard);
    for (const [b, on] of [[boardPage, onBoard], [overviewPage, !onBoard]]) { b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', String(on)); }
    for (const b of boardTools) b.hidden = !onBoard;
    drawCrumbs();
  }
  const adding = capsule(goal, individual), boardTools = [adding, crumbs, outlineToggle];
  const phases = tool('people', 'Manage shared phases', () => { if (details.dirty) return notify('Save or cancel your draft first.'); return phaseDialog(doc, { api, coordinate, notify }); });
  top.append(capsule(boardPage, overviewPage), adding, crumbs, el('div', 'g-spacer'), capsule(historyBack, historyNext), phases, outlineToggle);
  drawPage();
  function drawToggles() {
    const shown = !outline.hidden && !outline.dataset.closing;
    outlineToggle.classList.toggle('is-on', shown); outlineToggle.setAttribute('aria-pressed', String(shown));
  }
  const reload = button('Reload board', () => load(doc.source, { force: true })); reload.hidden = true; status.after(reload);
  async function load(source, { force = false } = {}) {
    if (busy) return;
    if (!force && doc && (details.dirty || overview.dirty)) {
      status.textContent = 'Your draft is kept here. Save or cancel it before reloading.'; reload.hidden = false; return;
    }
    const ticket = ++generation, fresh = await api.boards.inspect(source); if (ticket !== generation) return;
    if (fresh.key !== doc?.key || fresh.revision !== historyRevision) { undo = []; redo = []; }
    if (fresh.key !== doc?.key) { page = 'board'; drawPage(); }
    if (fresh.key !== doc?.key || force) closeCard();
    adopted(fresh); await overview.render(fresh); return fresh;
  }
  function adopted(fresh) {
    if (!busy && doc && (doc.key !== fresh.key || doc.revision !== fresh.revision)) { undo = []; redo = []; }
    doc = fresh; historyRevision = fresh.revision; status.textContent = fresh.conflict ? 'Concurrent plan revisions need administrator reconciliation before editing.'
      : fresh.archivedGroup ? 'This group is archived. Its plans, materials and history remain available.' : fresh.pending?.length ? 'Your request is saved and awaiting administrator authorization.' : '';
    reload.hidden = true; draw(); onChange?.(fresh);
  }
  function draw() {
    progress.replaceChildren(); progress.hidden = !doc.shared || !doc.source.workflow;
    if (!progress.hidden) {
      const total = collectiveSummary(doc.nodes);
      progress.append(el('span', 'g-hint', `${total.done} of ${total.total} tasks complete`));
      for (const [i, [id, phase]] of Object.entries(doc.progress.phases).entries()) {
        const own = doc.own.filter(r => r.requirement === id && r.state === 'required'), done = own.filter(r => r.completion.state === 'complete').length;
        const cue = el('span', `pb-phase${phase.ready ? ' is-ready' : ''}`, `Shared phase ${i + 1} · ${phase.ready ? 'Ready' : 'Waiting'}${own.length ? ` · You: ${done}/${own.length}` : ''}`);
        cue.title = 'Only explicit phase requirements control shared readiness. You can complete future work at any time.'; progress.append(cue);
      }
    }
    phases.hidden = !doc.source.workflow || !doc.shared || !doc.admin || doc.archivedGroup;
    surface.render(doc); drawCrumbs(); drawOutline();
    drawToggles();
    goal.disabled = !doc.admin || doc.conflict || doc.archivedGroup;
    individual.hidden = !!doc.source.plan; individual.disabled = doc.conflict || doc.archivedGroup || doc.member === false;
    historyBack.disabled = busy || !undo.length; historyNext.disabled = busy || !redo.length;
    if (details.open) details.show(doc, details.id);
  }
  async function attachMaterials(id, files = null) {
    if (busy) return notify('Wait for the current change to finish.');
    if (details.dirty) return notify('Save or cancel your card draft first.');
    const input = { operationId: operationId(), source: doc.source, expectedRevision: doc.revision, item: id };
    setBusy(true);
    try {
      const fresh = files ? await api.boards.dropMaterials(input, files) : await api.boards.pickMaterials(input);
      if (fresh) { undo = []; redo = []; adopted(fresh); }
    } catch (e) { notify(e.message); } finally { setBusy(false); }
  }
  async function coordinate(input) {
    if (busy) return notify('Wait for the current change to finish.');
    setBusy(true);
    try {
      const fresh = await api.boards.coordinate({ operationId: operationId(), source: doc.source, expectedRevision: doc.revision, ...input });
      undo = []; redo = []; adopted(fresh); return fresh;
    } catch (e) { notify(e.message); return null; } finally { setBusy(false); }
  }
  async function change(changes, remember = true) {
    if (!doc) return;
    if (busy) { notify('Saving the previous change…'); return; }
    const before = snapshot(doc); setBusy(true);
    try {
      const fresh = await api.boards.apply({ operationId: operationId(), source: doc.source, expectedRevision: doc.revision, changes });
      if (remember && !fresh.pending?.length) {
        undo.push({ before, after: snapshot(fresh) }); if (undo.length > 50) undo.shift(); redo = [];
      }
      adopted(fresh); return fresh;
    } catch (e) { status.textContent = e.message; reload.hidden = false; notify(e.message); surface.render(doc); return null; }
    finally { setBusy(false); if (doc) draw(); }
  }
  async function history(back) {
    if (details.dirty || overview.dirty) return notify('Save or cancel your draft first.');
    const from = back ? undo : redo, to = back ? redo : undo, entry = from.at(-1); if (!entry) return;
    if (JSON.stringify(snapshot(doc)) !== JSON.stringify(back ? entry.after : entry.before)) {
      undo = []; redo = []; draw(); return notify('The board changed; earlier undo steps no longer match its current content.');
    }
    const fresh = await change(difference(snapshot(doc), back ? entry.before : entry.after), false);
    if (fresh) { from.pop(); to.push(entry); draw(); }
  }
  async function add(parent, kind, individual = false, at = null) {
    // A new card goes at the end of its page unless a place is given.
    at ??= surface.endOf(parent);
    const node = newCard(parent, kind, individual), changes = [{ action: 'put', node }];
    if (at) changes.push({ action: 'arrange', board: { ...doc.board, positions: { ...doc.board.positions, [node.id]: at } } });
    const fresh = await change(changes);
    // A new card is named in place; its full page is a click away.
    if (fresh) { surface.select(node.id); surface.rename(node.id); }
  }
  function openCard(id) { details.show(doc, id); drawCrumbs(); drawOutline(); }
  function closeCard() { details.hide(); drawCrumbs(); drawOutline(); }
  async function complete(id) {
    if (busy) return notify('Saving the previous change…');
    const n = doc.nodes.find(n => n.id === id), own = doc.own.find(r => r.item === id && r.state === 'required');
    const value = own ? own.completion.state !== 'complete' : n.status !== 'done';
    let reason;
    if (!value && doc.shared && doc.source.workflow && n.policy === 'any') { reason = await reopenReason(); if (!reason) return; }
    setBusy(true);
    try {
      const fresh = await api.boards.complete({ operationId: operationId(), source: doc.source, expectedRevision: doc.revision, item: id, value, ...(reason ? { reason } : {}) });
      undo = []; redo = []; adopted(fresh);
      if (fresh.completionPending) notify('Your credential is awaiting authorization. Mark complete again once provisioned.');
    } catch (e) { notify(e.message); } finally { setBusy(false); draw(); }
  }


  function remove() {
    const ids = new Set(surface.selected), roots = selectedRoots(doc.nodes, ids);
    if (!roots.length) return;
    const descendants = new Set(roots); let count;
    do { count = descendants.size; doc.nodes.forEach(n => { if (descendants.has(n.parent)) descendants.add(n.id); }); } while (count !== descendants.size);
    const dialog = el('dialog', 'pb-dialog');
    dialog.append(el('h3', '', `Delete ${descendants.size} card${descendants.size === 1 ? '' : 's'}?`),
      el('p', 'g-hint', 'Existing assessments and work in active phase requirements must be retained or revised first.'),
      button('Delete', async () => {
        const from = snapshot(doc), to = { ...from, nodes: from.nodes.filter(n => !descendants.has(n.id)), board: {
          positions: Object.fromEntries(Object.entries(from.board.positions).filter(([id]) => !descendants.has(id))),
          links: from.board.links.filter(l => !descendants.has(l.from) && !descendants.has(l.to)) } };
        const fresh = await change(difference(from, to)); if (fresh) { closeCard(); dialog.close(); }
      }), button('Cancel', () => dialog.close()));
    dialog.addEventListener('close', () => dialog.remove()); root.append(dialog); dialog.showModal();
  }
  function drawCrumbs() {
    const trail = []; let n = doc?.nodes.find(n => n.id === surface.focused);
    while (n) { trail.unshift(n); n = doc.nodes.find(p => p.id === n.parent); }
    const card = details.open && doc?.nodes.find(n => n.id === details.id);
    crumbs.hidden = page !== 'board' || !trail.length && !card; crumbs.replaceChildren();
    if (crumbs.hidden) return;
    const goTo = id => () => { if (details.dirty) return notify('Save or cancel your draft first.'); closeCard(); surface.focusFrame(id); drawCrumbs(); drawOutline(); };
    crumbs.append(button('Board', goTo(null), 'pb-crumb'));
    for (const n of trail) crumbs.append(el('span', 'pb-crumb-sep', '›'), button(n.title, goTo(n.id), 'pb-crumb'));
    if (card) crumbs.append(el('span', 'pb-crumb-sep', '›'), button(card.title || 'Untitled', () => {}, 'pb-crumb'));
  }
  // Done, as the board shows it: ticked, or for a stack, everything in it ticked.
  function finished(n) { const kids = doc.nodes.filter(c => c.parent === n.id); return kids.length ? kids.every(finished) : n.status === 'done'; }
  function drawOutline() {
    if (outline.hidden || !doc) return;
    outline.replaceChildren(el('h3', 'pb-label', 'Plan'));
    const visit = (parent, depth) => {
      for (const id of surface.order(parent)) {
        const n = doc.nodes.find(n => n.id === id), stack = n.kind === 'frame' || doc.nodes.some(c => c.parent === n.id);
        // A row does what its card does: a stack opens its page, a goal opens its own; right-click
        // gives the card's menu; dragging it sets where it comes in the plan.
        const current = details.open ? details.id === n.id : surface.focused === n.id;
        const row = button(n.title || 'Untitled', () => {
          if (outlineDrag?.moved) return;
          if (details.dirty) return notify('Save or cancel your draft first.');
          if (stack) { closeCard(); surface.focusFrame(n.id); drawCrumbs(); drawOutline(); } else { surface.select(n.id); openCard(n.id); }
        }, `pb-row kind-${n.kind}${stack ? ' is-stack' : ''}${finished(n) ? ' is-done' : ''}${current ? ' is-current' : ''}`);
        row.dataset.row = n.id;
        row.addEventListener('contextmenu', e => { e.preventDefault(); if (details.dirty) return notify('Save or cancel your draft first.'); closeCard(); surface.select(n.id); surface.menuAt(n.id, e.clientX, e.clientY); });
        row.addEventListener('pointerdown', e => { if (e.button === 0 && !doc.conflict) outlineDrag = { id: n.id, row, x: e.clientX, y: e.clientY, pointer: e.pointerId, moved: false }; });
        row.prepend(el('span', 'pb-row-mark')); row.style.setProperty('--depth', depth); outline.append(row); visit(n.id, depth + 1);
      }
    }; visit(null, 0);
    // The list simply takes its new order; the row just moved fades in where it landed, under a
    // sand wash that clears. (A change redraws twice in a row; the mark lasts past both, so the
    // second is the one that shows.)
    const landed = movedRow && outline.querySelector(`.pb-row[data-row="${movedRow}"]`);
    if (landed) {
      clearTimeout(drawOutline.clear); drawOutline.clear = setTimeout(() => { movedRow = null; }, 60);
      motion(landed, [{ opacity: 0, backgroundColor: 'rgb(216 199 159 / 0.18)' }, { opacity: 1, backgroundColor: 'rgb(216 199 159 / 0.18)', offset: 0.35 }, { opacity: 1, backgroundColor: 'rgb(216 199 159 / 0)' }], { duration: 700, easing: 'ease-out' });
    }
  }
  let movedRow = null;
  // Dragging an outline row: over a row's top or bottom edge it goes before or after that row
  // (in that row's group); over its middle it goes inside that goal, at the end.
  let outlineDrag = null;
  const dropAt = e => {
    const row = document.elementsFromPoint(e.clientX, e.clientY).map(t => t.closest?.('.pb-row')).find(r => r && r.dataset.row !== outlineDrag.id);
    if (!row) return null;
    const r = row.getBoundingClientRect(), f = (e.clientY - r.top) / r.height;
    return { row, id: row.dataset.row, where: f < 0.3 ? 'before' : f > 0.7 ? 'after' : 'into' };
  };
  const unmarkRows = () => { for (const r of outline.querySelectorAll('.is-before, .is-after, .is-into')) r.classList.remove('is-before', 'is-after', 'is-into'); };
  outline.addEventListener('pointermove', e => {
    if (!outlineDrag) return;
    if (!outlineDrag.moved && Math.abs(e.clientY - outlineDrag.y) + Math.abs(e.clientX - outlineDrag.x) < 5) return;
    if (!outlineDrag.moved) { outlineDrag.moved = true; outlineDrag.row.setPointerCapture(outlineDrag.pointer); outline.classList.add('is-dragging'); outlineDrag.row.classList.add('is-carried'); }
    unmarkRows(); const t = dropAt(e); t?.row.classList.add(`is-${t.where}`);
  });
  outline.addEventListener('pointerup', e => {
    const d = outlineDrag; if (!d) return;
    const t = d.moved ? dropAt(e) : null; unmarkRows(); outline.classList.remove('is-dragging'); d.row.classList.remove('is-carried');
    setTimeout(() => { outlineDrag = null; }); // the click that ends a drag opens nothing
    if (!t) return;
    movedRow = d.id;
    if (t.where === 'into') return surface.placeCard(d.id, t.id, surface.order(t.id).length);
    const parent = doc.nodes.find(n => n.id === t.id).parent, ids = surface.order(parent).filter(id => id !== d.id);
    surface.placeCard(d.id, parent, ids.indexOf(t.id) + (t.where === 'after' ? 1 : 0));
  });
  outline.addEventListener('pointercancel', () => { unmarkRows(); outline.classList.remove('is-dragging'); outlineDrag?.row.classList.remove('is-carried'); outlineDrag = null; });
  root.addEventListener('keydown', e => {
    if (e.target.closest('input,textarea,.cm-editor,select')) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.stopPropagation(); history(!e.shiftKey); }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(); }
  });
  return { load, change, get doc() { return doc; }, get selected() { return surface.selected[0]; },
    get hasDraft() { return details.dirty || overview.dirty; },
    clear() { generation++; doc = null; undo = []; redo = []; details.hide(); overview.destroy(); },
    open(id) { if (doc.nodes.some(n => n.id === id)) { surface.select(id); openCard(id); } },
    async save() { await details.flush(); await overview.flush(); },
    back() { if (details.open) { if (details.dirty) notify('Save or cancel your draft first.'); else closeCard(); return true; } const moved = surface.cancel(); drawCrumbs(); drawOutline(); return moved; },
    setTitle(value) { return change([{ action: 'title', value }]); }, complete,
  };
}
