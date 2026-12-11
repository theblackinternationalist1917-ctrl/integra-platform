import { el, gicon, iconButton, motion, carriesPaths, carriesFiles, droppedPaths } from './goalsKit.js';
import { responsibilityDetails } from './planResponsibilities.js';
import { contentNode } from './planBoardModel.js';
export function boardDetails(host, { api, coordinate, change, complete, close, openMaterial, notify, openAssessment, curricula, attachMaterials }) {
  const root = el('section', 'pb-details'); root.hidden = true; host.append(root);
  let dirty = false, id = null, saveCard = null;
  const button = (label, run, cls = 'g-secondary') => { const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', () => Promise.resolve(run()).catch(e => notify(e.message))); return b; };
  function show(doc, nodeId) {
    if (dirty && id === nodeId) return;
    id = nodeId; dirty = false; const n = doc.nodes.find(n => n.id === id); if (!n) return hide();
    // A goal's page rises into place over the board when it opens (not when it redraws).
    if (root.hidden) motion(root, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 360, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
    root.hidden = false; root.replaceChildren(); root.setAttribute('aria-label', 'Card details');
    const writable = doc.editable.includes(id) && !n.legacyAssessment && !doc.conflict && !doc.archivedGroup;
    // The goal's own page: back to the board on the left, what it is beside it.
    const head = el('div', 'pb-details-head'), shut = iconButton('back', 'Back to the board', 'g-btn pb-close');
    shut.addEventListener('click', () => { if (dirty) { notify('Save or cancel your changes first.'); return; } hide(); close(); });
    head.append(shut, el('span', 'pb-kind', n.kind === 'frame' ? 'Group' : n.kind === 'milestone' ? 'Milestone' : n.legacyAssessment ? 'Existing assessment' : 'Goal')); root.append(head);
    const title = el('input'), detail = el('textarea'), due = el('input'), time = el('input'), parent = el('select');
    title.className = 'pb-title-field'; title.value = n.title; detail.value = n.detail; detail.rows = 5; due.type = 'date'; due.value = (n.due || '').split('T')[0];
    title.maxLength = doc.source.plan ? 200 : 500; detail.maxLength = doc.source.plan ? 4000 : 20000;
    time.type = 'time'; time.value = (n.due || '').split('T')[1] || '';
    const option = (label, value) => { const o = el('option', '', label); o.value = value; parent.append(o); };
    option('Board', '');
    const descendants = new Set([id]); let size;
    do { size = descendants.size; doc.nodes.forEach(n => { if (descendants.has(n.parent)) descendants.add(n.id); }); } while (size !== descendants.size);
    for (const p of doc.nodes) if (!descendants.has(p.id)) option(p.title, p.id); parent.value = n.parent || '';
    title.setAttribute('aria-label', 'Title'); root.append(title);
    // Done or not, said and changed here as on the card.
    if (n.kind !== 'frame') {
      const own = doc.own.find(r => r.item === id && r.state === 'required'), done = own ? own.completion.state === 'complete' : n.status === 'done';
      const state = button(done ? 'Done' : 'Mark complete', () => complete(id), done ? 'pb-state is-done' : 'pb-state');
      state.prepend(gicon('check')); state.disabled = doc.conflict || doc.archivedGroup || (doc.source.plan ? !!n.legacyAssessment : !own); root.append(state);
    }
    responsibilityDetails(root, doc, n, { api, coordinate, notify, dirty: () => dirty });
    const when = el('div', 'pb-when');
    for (const [label, input] of [['Details', detail], ['Due', due], ['Time', time], ['Inside', parent]]) {
      const field = el('label', 'pb-field'); field.append(el('span', 'g-label', label), input);
      (input === due || input === time ? when : root).append(field); if (input === detail) root.append(when);
    }
    when.hidden = n.kind === 'frame';
    for (const input of [title, detail, due, time, parent]) {
      input.disabled = !writable || n.kind === 'frame' && [due, time].includes(input) || !doc.admin && input === parent; input.addEventListener('input', () => { dirty = true; });
    }
    if (n.legacyAssessment) root.append(el('p', 'g-hint', 'Its questions and attempts are preserved for curriculum migration. Grading is separate from planner completion.'), button('Open saved practice', () => openAssessment(id)));
    root.append(el('h3', 'g-label pb-section', 'Materials'));
    for (const m of n.materials) {
      const row = el('div', 'pb-material-row'); row.append(button(m.title || m.reference, () => openMaterial(n.id, m), 'pb-mat'));
      if (writable) { const drop = iconButton('close', `Remove ${m.title || m.reference}`, 'g-btn pb-mat-remove'); row.append(drop); drop.addEventListener('click', () => {
        if (dirty) return notify('Save or cancel your draft first.');
        change([{ action: 'put', node: { ...contentNode(n), materials: n.materials.filter(v => v.id !== m.id) } }]).catch(e => notify(e.message));
      }); } root.append(row);
    }
    const reference = el('input'); reference.placeholder = 'Path or link'; reference.setAttribute('aria-label', 'Material reference');
    const resources = el('div', 'pb-resource-picker');
    resources.append(button('Attach resources…', () => attachMaterials(id)), el('span', 'g-hint', 'Choose resources or drop them here.'));
    const attach = el('div', 'pb-attach'); if (writable) root.append(resources, attach); attach.append(reference, button('Add link', async () => {
      if (dirty) return notify('Save or cancel your card draft before attaching materials.');
      if (!reference.value.trim()) return;
      const node = contentNode(n); node.materials.push({ id: crypto.randomUUID(), title: reference.value.split('/').at(-1).slice(0, 200), reference: reference.value.trim() });
      await change([{ action: 'put', node }]);
    }));
    if (writable) {
      root.addEventListener('dragover', acceptDrop);
      root.ondrop = async e => {
        if (!carriesPaths(e) && !carriesFiles(e)) return;
        e.preventDefault(); e.stopPropagation();
        if (dirty) return notify('Save or cancel your card draft first.');
        if (carriesFiles(e)) return attachMaterials(n.id, [...e.dataTransfer.files]);
        const node = contentNode(n);
        for (const reference of droppedPaths(e)) if (!node.materials.some(m => m.reference === reference)) {
          node.materials.push({ id: crypto.randomUUID(), title: reference.split('/').at(-1), reference });
        }
        await change([{ action: 'put', node }]);
      };
    } else { root.removeEventListener('dragover', acceptDrop); root.ondrop = null; }
    if (writable && !doc.shared) root.append(button('Link a curriculum…', async () => {
      if (dirty) return notify('Save or cancel your draft first.');
      const courses = await curricula(), dialog = el('dialog', 'pb-dialog'), select = el('select', 'gd-select'); select.setAttribute('aria-label', 'Curriculum');
      for (const c of courses) { const o = el('option', '', c.title); o.value = c.id; select.append(o); }
      const link = button('Link', async () => {
        const c = courses.find(c => c.id === select.value); if (!c) return;
        const node = contentNode(n); node.materials.push({ id: crypto.randomUUID(), title: c.title, reference: `curriculum:${c.id}` });
        if (await change([{ action: 'put', node }])) dialog.close();
      }); link.disabled = !courses.length;
      dialog.append(el('h3', '', 'Link a curriculum'), select, link, button('Cancel', () => dialog.close()));
      dialog.addEventListener('close', () => dialog.remove()); root.append(dialog); dialog.showModal();
    }, 'g-link'));
    // Save puts the goal away and returns to the cards; ⌘S (flush) saves and stays.
    saveCard = async ({ back = true } = {}) => {
      const node = { ...contentNode(n), title: title.value, detail: detail.value, due: due.value ? due.value + (time.value ? `T${time.value}` : '') : null, parent: parent.value || null };
      const changes = [{ action: 'put', node }];
      if (node.parent !== n.parent) changes.push({ action: 'arrange', board: { ...doc.board, positions: { ...doc.board.positions, [id]: { x: 32, y: 32 } } } });
      const fresh = await change(changes); if (!fresh) return;
      dirty = false; if (back) { hide(); close(); } else show(fresh, id);
    };
    if (writable) { const foot = el('div', 'pb-details-foot'); foot.append(button('Save card', saveCard, 'g-primary'), button('Cancel', () => { dirty = false; show(doc, id); }, 'g-link')); root.append(foot); }
  }
  function acceptDrop(e) { if (carriesPaths(e) || carriesFiles(e)) { e.preventDefault(); e.stopPropagation(); } }
  function hide() { root.hidden = true; id = null; dirty = false; }
  return { show, hide, async flush() { if (dirty) await saveCard?.({ back: false }); }, get id() { return id; }, get dirty() { return dirty; }, get open() { return !root.hidden; } };
}
