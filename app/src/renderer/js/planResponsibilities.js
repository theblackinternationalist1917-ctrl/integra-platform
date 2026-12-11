import { el } from './goalsKit.js';
export function collectiveCue(doc, node) {
  if (!doc.source.workflow || node.kind === 'frame') return '';
  if (node.contribution === 'individual') return 'Individual · outside group progress';
  const work = Object.entries(doc.progress?.work || {}).filter(([id]) => id.endsWith(`:${node.id}`)).map(([, w]) => w);
  if (!work.length) return 'Responsibilities not published';
  if (work.every(w => w.complete)) return 'Group complete';
  const own = doc.own.filter(r => r.item === node.id);
  if (own.some(r => r.completion.state === 'conflict')) return 'Your declarations need reconciliation';
  if (own.length && own.every(r => r.state === 'excused')) return 'Excused · group pending';
  return own.some(r => r.completion.state === 'complete') ? 'Your part done · group pending' : node.policy === 'any' ? 'Shared outcome · anyone may complete' : 'Group pending';
}
const button = (text, run) => {
  const b = el('button', 'g-secondary', text); b.type = 'button'; b.addEventListener('click', async () => {
    if (b.disabled) return; b.disabled = true;
    try { await run(); } catch (e) { const error = el('p', 'g-hint', e.message); error.setAttribute('role', 'alert'); b.parentElement?.append(error); }
    finally { b.disabled = false; }
  }); return b;
};
export function responsibilityDetails(host, doc, node, { api, coordinate, notify, dirty }) {
  if (!doc.source.workflow || node.kind === 'frame') return;
  const root = el('section', 'pb-responsibilities'); host.append(root);
  root.append(el('h3', 'g-label pb-section', 'Participation'), el('p', 'g-hint', collectiveCue(doc, node)));
  const readOnly = doc.archivedGroup;
  const own = doc.own.filter(r => r.item === node.id);
  const run = async input => {
    if (dirty()) return notify('Save or cancel your card draft first.');
    try { await coordinate(input); } catch (e) { notify(e.message); }
  };
  for (const r of own) {
    root.append(el('p', 'g-hint', r.state === 'excused' ? 'Your responsibility is excused; no completion is fabricated.' : r.provisioning === 'ready' ? 'Your completion credential is ready for offline work.' : r.provisioning === 'pending' ? 'Your completion credential needs authorization.' : 'Use a paired owner device or recover your credential.'));
  }
  if (!readOnly && own.some(r => r.state === 'required' && r.provisioning === 'pending')) root.append(button('Prepare my completion', () => run({ action: 'prepare' })));
  if (!readOnly && doc.member && node.contribution === 'group' && !doc.nominations.some(n => n.item === node.id)) root.append(button('Offer to help', () => run({ action: 'nominate', item: node.id })));
  if (!readOnly && (doc.member || doc.admin)) root.append(button('Private request…', () => requestDialog()));
  const requests = doc.requests.filter(r => r.item === node.id);
  for (const r of requests) {
    const box = el('div', 'pb-private-request'); box.append(el('strong', '', `${r.reason}${r.resolved ? ' · resolved' : ''}`), el('p', '', r.message));
    if (doc.admin && !readOnly && !r.resolved) box.append(button('Mark addressed', () => run({ action: 'support', item: node.id, message: '', reason: r.reason, resolve: r.id })));
    root.append(box);
  }
  if (doc.admin && !readOnly) {
    const inPhase = doc.requirements.some(r => r.scope !== 'task' && r.work.some(w => w.item === node.id));
    if (inPhase) root.append(el('p', 'g-hint', 'Responsibilities belong to a shared phase. Use Shared phases to revise the full commitment.'));
    else root.append(button(node.contribution === 'individual' ? 'Promote to group work…' : 'Manage responsibilities…', () => assignmentDialog()));
  }
  function dialog(title) {
    const d = el('dialog', 'pb-dialog'); d.append(el('h3', '', title)); document.body.append(d);
    d.addEventListener('close', () => d.remove()); return d;
  }
  function requestDialog() {
    if (dirty()) return notify('Save or cancel your draft first.');
    const d = dialog('Private request'), reason = el('select'), message = el('textarea');
    reason.setAttribute('aria-label', 'Request type'); message.setAttribute('aria-label', 'Request details'); message.maxLength = 4000;
    for (const [id, label] of [['help', 'Help'], ['clarification', 'Clarification'], ['reassignment', 'Reassignment'], ['correction', 'Completion correction']]) {
      const o = el('option', '', label); o.value = id; reason.append(o);
    }
    d.append(el('p', 'g-hint', 'Visible to you and current administrators. Sending a request changes no completion state.'), reason, message,
      button('Send request', async () => { const result = await coordinate({ action: 'support', item: node.id, reason: reason.value, message: message.value }); if (result) d.close(); }), button('Cancel', () => d.close())); d.showModal();
  }
  async function assignmentDialog() {
    if (dirty()) return notify('Save or cancel your draft first.');
    const state = await api.boards.groups(), members = (state?.people || [{ id: 'creator', name: 'You' }]).filter(p => !doc.group || state.groups.find(g => g.id === doc.group)?.people.includes(p.id));
    const d = dialog('Responsibilities'), policy = el('select'); policy.setAttribute('aria-label', 'Completion policy');
    for (const [id, label] of [['any', 'Anyone completes the shared outcome'], ['assigned', 'Every assigned person completes'], ['participants', 'Every group participant completes']]) {
      const o = el('option', '', label); o.value = id; policy.append(o);
    }
    policy.value = node.contribution === 'individual' ? 'assigned' : node.policy;
    d.append(policy, el('p', 'g-hint', 'Publishing freezes the required people. Changes create a new revision; previous declarations stay in history. Individual work becomes collective only through promotion.'));
    const selected = new Set(doc.responsibilities.filter(r => r.item === node.id).map(r => r.person)), excused = new Set(doc.responsibilities.filter(r => r.item === node.id && r.state === 'excused').map(r => r.person));
    const boxes = [];
    for (const person of members) {
      const row = el('div', 'pb-person-options'), chosen = el('input'), excuse = el('input'); chosen.type = excuse.type = 'checkbox'; chosen.checked = selected.has(person.id); excuse.checked = excused.has(person.id);
      const who = el('label'), skip = el('label'); who.append(chosen, document.createTextNode(person.name)); skip.append(excuse, document.createTextNode('Excused')); row.append(who, skip); d.append(row); boxes.push({ person, chosen, excuse });
    }
    const sync = () => { for (const b of boxes) { b.chosen.disabled = policy.value !== 'assigned'; b.excuse.disabled = policy.value === 'any'; } }; policy.addEventListener('change', sync); sync();
    const nominees = doc.nominations.filter(n => n.item === node.id).map(n => members.find(p => p.id === n.person)?.name).filter(Boolean);
    if (nominees.length) d.append(el('p', 'g-hint', `Offered to help: ${nominees.join(', ')}`));
    const old = doc.requirements.find(r => r.work.some(w => w.item === node.id));
    d.append(button('Publish revision', async () => {
      const people = boxes.filter(b => b.chosen.checked).map(b => b.person.id), excused = boxes.filter(b => b.excuse.checked && (policy.value === 'participants' || b.chosen.checked)).map(b => b.person.id);
      const result = await coordinate({ action: 'configureResponsibility', expectedRequirementRevision: old?.revision || 0, requirement: { item: node.id, policy: policy.value, people, excused: policy.value === 'any' ? [] : excused } });
      if (result) d.close();
    }), button('Cancel', () => d.close())); d.showModal();
  }
}

export async function phaseDialog(doc, { api, coordinate, notify }) {
  const state = await api.boards.groups(), members = (state?.people || []).filter(p => !doc.group || state.groups.find(g => g.id === doc.group)?.people.includes(p.id));
  const d = el('dialog', 'pb-dialog'), select = el('select'); select.setAttribute('aria-label', 'Shared phase');
  const fresh = el('option', '', 'New shared phase'); fresh.value = ''; select.append(fresh);
  for (const [i, r] of doc.requirements.filter(r => r.scope !== 'task').entries()) { const o = el('option', '', `Shared phase ${i + 1}`); o.value = r.id; select.append(o); }
  const work = el('div'), hint = el('p', 'g-hint', 'Only these explicit requirements gate a shared phase. Nesting and dependencies never create gates. People may complete later work early. Removing work from a phase keeps its task responsibilities. A new revision requires new completion declarations; earlier declarations remain in history.');
  const fields = [];
  function draw() {
    work.replaceChildren(); fields.length = 0;
    const current = doc.requirements.find(r => r.id === select.value);
    for (const node of doc.nodes.filter(n => n.kind !== 'frame' && n.contribution === 'group')) {
      const other = doc.requirements.some(r => r.scope !== 'task' && r.id !== select.value && r.work.some(w => w.item === node.id));
      const label = el('label', 'pb-phase-work'), box = el('input'); box.type = 'checkbox'; box.checked = !!current?.work.some(w => w.item === node.id); box.disabled = other;
      label.append(box, document.createTextNode(node.title)); work.append(label);
      const assignments = [];
      if (node.policy !== 'any') {
        const people = el('details', 'pb-phase-people'); people.append(el('summary', '', 'Responsibilities and exemptions'));
        const current = doc.responsibilities.filter(r => r.item === node.id);
        for (const person of members) {
          const row = el('div', 'pb-person-options'), chosen = el('input'), excuse = el('input'); chosen.type = excuse.type = 'checkbox';
          chosen.checked = node.policy === 'participants' || current.some(r => r.person === person.id); chosen.disabled = node.policy === 'participants' || other;
          excuse.checked = current.some(r => r.person === person.id && r.state === 'excused'); excuse.disabled = other;
          const who = el('label'), skip = el('label'); who.append(chosen, document.createTextNode(person.name)); skip.append(excuse, document.createTextNode('Excused')); row.append(who, skip); people.append(row);
          assignments.push({ person, chosen, excuse });
        }
        work.append(people);
      }
      fields.push({ node, box, assignments });
    }
  }
  select.addEventListener('change', draw); draw();
  d.append(el('h3', '', 'Shared phases'), select, hint, work, button('Publish phase', async () => {
    const old = doc.requirements.find(r => r.id === select.value);
    const selected = fields.filter(f => f.box.checked).map(f => ({ item: f.node.id,
      people: f.assignments.filter(p => p.chosen.checked).map(p => p.person.id),
      excused: f.assignments.filter(p => p.chosen.checked && p.excuse.checked).map(p => p.person.id) }));
    if (!selected.length) return notify('Select at least one task.');
    const result = await coordinate({ action: 'publishRequirements', expectedRequirementRevision: old?.revision || 0, requirement: { id: old?.id || `phase_${crypto.randomUUID()}`, scope: 'phase', work: selected } });
    if (result) d.close();
  }), button('Cancel', () => d.close())); d.addEventListener('close', () => d.remove()); document.body.append(d); d.showModal();
}

export function reopenReason() {
  return new Promise(resolve => {
    const d = el('dialog', 'pb-dialog'), message = el('textarea'); message.maxLength = 4000; message.setAttribute('aria-label', 'Reason for reopening');
    let result = null;
    d.append(el('h3', '', 'Reopen the shared outcome'), el('p', 'g-hint', 'Explain the correction. The reason is kept privately for you and administrators; the shared outcome reopens for everyone.'), message,
      button('Reopen', () => { if (!message.value.trim()) { message.focus(); return; } result = message.value.trim(); d.close(); }), button('Cancel', () => d.close()));
    d.addEventListener('close', () => { d.remove(); resolve(result); }); document.body.append(d); d.showModal(); message.focus();
  });
}
