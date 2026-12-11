import { el, plainError } from './goalsKit.js';
import { groupEditor } from './chatGroups.js';
import { planOverview } from './planOverview.js';

// Groups organize vault-visible work. Membership controls participation and private discussion,
// not whether another vault member can read the plan or its materials.
export function groupHomes(host, { api, openBoard, openCurriculum, openPath, getFiles, notify }) {
  const root = el('section', 'group-homes'); host.append(root);
  let state, selected = null, tab = 'Overview', generation = 0, overview, editorOpen = false;
  const button = (text, run, cls = 'g-secondary') => {
    const b = el('button', cls, text); b.type = 'button';
    b.addEventListener('click', () => {
      if (overview?.dirty) return notify('Save or discard your Overview draft first.');
      Promise.resolve(run()).catch(e => notify(plainError(e)));
    }); return b;
  };
  async function load() {
    if (overview?.dirty || editorOpen) return;
    const ticket = ++generation;
    try { const next = await api.boards.groups(); if (ticket !== generation || overview?.dirty || editorOpen) return; state = next; await draw(); }
    catch (e) { root.replaceChildren(el('p', 'g-hint', plainError(e))); }
  }
  async function save(group, home) {
    const result = await api.collab.saveGroup({ id: group.id, name: group.name, people: group.people, home, expectedRevision: group.home.revision });
    state = { ...state, ...result }; await draw();
  }
  async function edit(groupId = null, parentId = null) {
    generation++; overview?.destroy(); overview = null; editorOpen = true; root.replaceChildren();
    const editor = await groupEditor({ api, groupId, parentId, done: async id => { editorOpen = false; if (id) selected = id; await load(); } });
    root.append(editor);
  }
  async function draw() {
    overview?.destroy(); overview = null; root.replaceChildren();
    if (!state) { root.append(el('h2', '', 'Groups'), el('p', 'g-hint', 'Open a shared vault to organize work with others.')); return; }
    const group = state.groups.find(g => g.id === selected);
    if (!group) {
      const head = el('div', 'group-heading'); head.append(el('h2', '', 'Groups'));
      if (state.canManage && !state.blocked) head.append(button('New group', () => edit()));
      if (!state.enabled && state.creator && !state.blocked) head.append(button('Enable shared workflows', enable));
      root.append(head, el('p', 'g-hint', 'Shared direction, individual contributions. Plans and materials remain visible throughout the vault.'));
      for (const g of state.groups.filter(g => !g.home.parent)) {
        row(g); for (const child of state.groups.filter(c => c.home.parent === g.id)) row(child);
      }
      if (!state.groups.length) root.append(el('p', 'g-hint', 'Create a group to bring its boards, learning and discussion together.'));
      return;
    }
    const head = el('div', 'group-heading');
    head.append(button('‹ Groups', () => { selected = null; return draw(); }, 'g-link'), el('h2', '', group.name));
    if (group.home.archived) head.append(el('span', 'pb-chip', 'Archived'));
    if (state.canManage && !state.blocked) {
      head.append(button('Edit group', () => edit(group.id)));
      if (state.enabled && !group.home.parent && !group.home.archived) head.append(button('Add subgroup', () => edit(null, group.id)));
      if (state.enabled) {
        const action = button(group.home.archived ? 'Restore' : 'Archive', () => confirmArchive(group));
        action.disabled = group.home.archived && !!state.groups.find(g => g.id === group.home.parent)?.home.archived;
        if (action.disabled) action.title = 'Restore the parent group first'; head.append(action);
      }
      else if (state.creator) head.append(button('Enable shared workflows', enable));
    }
    const nav = el('nav', 'group-tabs'); nav.setAttribute('aria-label', 'Group sections');
    for (const label of ['Overview', 'Boards', 'Curricula', 'Materials', 'Discussion', 'People']) {
      const b = button(label, () => { if (overview?.dirty) return notify('Save or discard the Overview first.'); tab = label; return draw(); }, 'gv-tab');
      b.classList.toggle('is-on', label === tab); b.setAttribute('aria-current', label === tab ? 'page' : 'false'); nav.append(b);
    }
    const content = el('div', 'group-content'); root.append(head, nav, content);
    if (!state.enabled) content.append(el('p', 'g-hint', 'The vault creator can enable group Overviews, subgroups and responsibility controls. Existing plans and courses stay usable.'));
    if (tab === 'Overview') {
      const adapter = { ...api, boards: { overview: async () => ({ kind: 'inline', available: true, content: group.home.overview, note: null }) } };
      overview = planOverview(content, { api: adapter, inlineOnly: true, openPath, getFiles, notify,
        change: async changes => { await save(group, { ...group.home, overview: changes[0].value.content }); return { key: group.id, source: {}, title: group.name, admin: state.canManage, conflict: false }; }, adopted() {} });
      await overview.render({ key: group.id, source: {}, title: group.name, admin: state.enabled && state.canManage && !state.blocked && !group.home.archived, conflict: false });
    } else if (tab === 'People') {
      for (const person of state.people.filter(p => group.people.includes(p.id))) {
        const line = el('div', 'group-person'); line.append(el('span', '', person.name), el('span', 'g-hint', [person.you ? 'You' : '', person.administrator ? 'Administrator' : ''].filter(Boolean).join(' · '))); content.append(line);
      }
      content.append(el('p', 'g-hint', 'Task ownership is shown only to the responsible person and administrators. Administrators can read every group discussion.'));
    } else if (tab === 'Discussion') {
      const allowed = state.canManage || group.people.includes(state.person);
      content.append(el('h3', '', 'Group discussion'), el('p', 'g-hint', allowed ? 'Continue in the existing group chat, including its call controls.' : 'This discussion is available to group members and administrators.'),
        ...(allowed ? [button('Open discussion', () => window.dispatchEvent(new CustomEvent('integra:group-discussion', { detail: group.id })))] : []));
    } else if (tab === 'Curricula') {
      const courses = state.curricula.filter(c => c.group === group.id);
      for (const c of courses) content.append(button(c.title, () => openCurriculum(c.id), 'group-plan'));
      if (!courses.length) content.append(el('p', 'g-hint', 'No courses shared with this group. Administrators share one from Curriculum.'));
    } else {
      const ticket = generation, id = group.id;
      const summaries = (await api.boards.list()).filter(p => p.group === id);
      if (ticket !== generation || selected !== id || !content.isConnected) return;
      if (tab === 'Boards') {
        if (state.canManage && !group.home.archived && !state.blocked) content.append(button('New shared board', () => createBoard(group)));
        for (const p of summaries) content.append(button(p.title, () => openBoard(p.key), 'group-plan'));
        if (!summaries.length) content.append(el('p', 'g-hint', 'No boards yet. A board brings the group’s plan, tasks and materials together.'));
      } else {
        const sources = [...summaries.map(p => p.source), ...state.curricula.filter(c => c.group === id).map(c => ({ workflow: c.id }))];
        const docs = await Promise.all(sources.map(source => api.boards.inspect(source)));
        if (!content.isConnected) return;
        const materials = new Map(docs.flatMap(d => d.nodes.flatMap(n => n.materials)).map(m => [m.reference, m]));
        for (const m of materials.values()) content.append(button(m.title || m.reference, () => /^https?:\/\//.test(m.reference) ? window.open(m.reference, '_blank', 'noopener,noreferrer') : m.reference.startsWith('curriculum:') ? openCurriculum(m.reference.slice(11)) : openPath(m.reference), 'group-plan'));
        if (!materials.size) content.append(el('p', 'g-hint', 'Materials attached to this group’s boards appear here. All vault members can read them.'));
      }
    }
  }
  function row(group) {
    const b = button(group.name, () => { selected = group.id; tab = 'Overview'; return draw(); }, `group-row${group.home.parent ? ' is-subgroup' : ''}`);
    b.append(el('span', 'g-hint', `${group.people.length} people${group.home.archived ? ' · Archived' : ''}`)); root.append(b);
  }
  function enable() {
    const dialog = el('dialog', 'pb-dialog');
    dialog.append(el('h3', '', 'Enable shared workflows?'), el('p', 'g-hint', 'Enable group homes and new shared boards. Everyone must use a compatible Integra version. Existing plans and courses are retained; this does not migrate them.'),
      button('Enable', async () => { await api.boards.activate(); dialog.close(); await load(); }), button('Cancel', () => dialog.close()));
    host.append(dialog); dialog.addEventListener('close', () => dialog.remove()); dialog.showModal();
  }
  function confirmArchive(group) {
    const dialog = el('dialog', 'pb-dialog');
    dialog.append(el('h3', '', `${group.home.archived ? 'Restore' : 'Archive'} ${group.name}?`), el('p', 'g-hint', group.home.archived ? 'Restore the group’s work controls. Subgroups can be restored individually.' : 'Retain boards, materials and discussion history. Work controls pause for this group and its subgroups.'),
      button('Continue', async () => { await save(group, { ...group.home, archived: !group.home.archived }); dialog.close(); }), button('Cancel', () => dialog.close()));
    // Keep confirmations outside the content that a save redraws.
    host.append(dialog); dialog.addEventListener('close', () => dialog.remove()); dialog.showModal();
  }
  async function createBoard(group) {
    const dialog = el('dialog', 'pb-dialog'), name = el('input'); name.placeholder = 'Board title'; name.value = 'New shared plan'; name.setAttribute('aria-label', 'Board title');
    const choices = await api.boards.notes(), select = el('select'); select.setAttribute('aria-label', 'Overview document');
    const inline = el('option', '', 'Keep Overview in the plan'); inline.value = ''; select.append(inline);
    for (const note of choices.notes) { const o = el('option', '', note.path); o.value = note.id; select.append(o); }
    dialog.append(el('h3', '', 'Create a shared board'), name, select);
    if (!state.enabled) dialog.append(el('p', 'g-hint', 'The vault creator must enable shared boards. Existing plans and courses remain unchanged; incompatible clients must update.'));
    const create = button(!state.enabled ? 'Enable and create' : 'Create board', async () => {
      create.disabled = true;
      try {
        if (!state.enabled) await api.boards.activate();
        const doc = await api.boards.create({ title: name.value, native: true, shared: true, group: group.id });
        if (select.value) await api.boards.source({ operationId: crypto.randomUUID(), source: doc.source, expectedRevision: doc.revision, action: 'link', note: select.value });
        dialog.close(); await openBoard(doc.key);
      } finally { create.disabled = false; }
    }, 'g-primary');
    create.disabled = !state.enabled && !state.creator;
    dialog.append(create, button('Cancel', () => dialog.close())); host.append(dialog); dialog.addEventListener('close', () => dialog.remove()); dialog.showModal(); name.select();
  }
  return { load, get dirty() { return !!overview?.dirty || editorOpen; }, async save() { await overview?.flush(); }, destroy() { generation++; overview?.destroy(); } };
}
