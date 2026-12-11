import { networkDocumentEditor } from './networkDocumentEditor.js';
import { el, button, field, dialog, editorWorkspace } from './networkElements.js';
export function networkForms({ api, current, networks = () => [], reload, select, alias, notify, editorHost }) {
  const lineage = (list, startId) => {
    const byId = new Map((list || []).map(n => [n.id, n]));
    const ancestors = new Set([startId]);
    let cur = byId.get(startId);
    while (cur?.parentGlobalId && !ancestors.has(cur.parentGlobalId)) { ancestors.add(cur.parentGlobalId); cur = byId.get(cur.parentGlobalId); }
    const descendants = new Set([startId]);
    let added = true;
    while (added) {
      added = false;
      for (const n of list || []) if (n.parentGlobalId && descendants.has(n.parentGlobalId) && !descendants.has(n.id)) { descendants.add(n.id); added = true; }
    }
    return { ancestors, descendants };
  };
  function create(opts = {}) {
    const parentGlobalId = typeof opts?.parentGlobalId === 'string' && opts.parentGlobalId ? opts.parentGlobalId : null;
    const d = dialog(parentGlobalId ? 'New subnet' : 'Create a network');
    const name = field('Name', { max: 60, placeholder: parentGlobalId ? 'e.g. Research working group' : 'e.g. Collective network' });
    const about = field('Overview', { multiline: true, max: 12000, placeholder: 'Build solo first; fuse with another network or invite members anytime.' });
    const who = field('Your name', { value: alias() || 'Member', max: 40 });
    d.body.append(name.wrapper, about.wrapper, who.wrapper);
    let carryCheck = null;
    if (parentGlobalId) {
      const carryRow = el('label', 'net-check');
      carryCheck = el('input'); carryCheck.type = 'checkbox'; carryCheck.checked = true;
      carryRow.append(carryCheck, document.createTextNode('Carry over parent core documents & templates'));
      d.body.append(carryRow);
    }
    d.submit.textContent = parentGlobalId ? 'Create subnet' : 'Create network'; name.input.focus();
    d.form.addEventListener('submit', e => { e.preventDefault(); d.run(async () => {
      const id = await api.create({
        name: name.input.value,
        about: about.input.value,
        alias: who.input.value,
        ...(parentGlobalId ? { parentGlobalId, carryOver: Boolean(carryCheck?.checked) } : {}),
      });
      await select(id);
    }); });
  }
  function fuseInto(parentId) {
    const list = networks() || [];
    const { ancestors } = lineage(list, parentId);
    const candidates = list.filter(n => !n.collection && !ancestors.has(n.id) && n.parentGlobalId !== parentId);
    const d = dialog('Fuse an existing network as a subnet');
    if (!candidates.length) {
      d.body.append(el('p', 'net-hint', 'No other standalone networks available to fuse. Create another network first or click New subnet.'));
      d.submit.hidden = true;
      return;
    }
    const choices = [];
    for (const net of candidates) {
      const row = el('label', 'net-check'), radio = el('input');
      radio.type = 'radio'; radio.name = 'fuse-target'; radio.value = net.id;
      if (!choices.length) radio.checked = true;
      row.append(radio, document.createTextNode(net.name));
      d.body.append(row); choices.push(radio);
    }
    d.submit.textContent = 'Fuse as subnet';
    d.form.addEventListener('submit', e => { e.preventDefault(); d.run(async () => {
      const chosen = choices.find(r => r.checked)?.value;
      if (!chosen) return;
      const st = await api.state(chosen);
      await api.configure(chosen, {
        name: st.profile.name, about: st.profile.about, contributors: st.profile.contributors,
        revision: st.profile.revision, parentGlobalId: parentId,
      });
      await reload(); notify(`Fused "${st.profile.name}" as a subnet`);
    }); });
  }
  function join() {
    const d = dialog('Join a network');
    const invite = field('Invite code', { multiline: true, max: 700, placeholder: 'Paste an invite code' });
    const who = field('Your name', { value: alias(), max: 40 });
    d.body.append(invite.wrapper, who.wrapper); d.submit.textContent = 'Join network'; invite.input.focus();
    d.form.addEventListener('submit', e => { e.preventDefault(); d.run(async () => {
      const id = await api.join({ invite: invite.input.value.trim(), alias: who.input.value }); await select(id);
    }); });
  }
  async function resource(kind = 'core', item = null, seed = null) {
    const state = current(), networkId = state.id;
    let document = null;
    if (item && ['work', 'document-template'].includes(kind) && item.files.some(f => /\.(md|markdown|txt)$/i.test(f.path))) {
      try { document = await api.readDocument(networkId, item.id, item.files.find(f => /\.(md|markdown|txt)$/i.test(f.path)).path); }
      catch (error) { notify(error.message); return; }
    }
    const label = { core: 'core document', 'vault-template': 'vault template', 'document-template': 'document template', vault: 'network workspace', plan: 'plan package', curriculum: 'curriculum package', atlas: 'atlas package', feeds: 'feed set', work: 'published note' }[kind];
    const destination = state.parentName ? `${state.parentName} / ${state.profile.name}` : state.profile.name;
    const d = editorWorkspace(editorHost, `${item ? 'Edit' : 'New'} ${label}`, destination, () => reload().catch(e => notify(e.message)));
    const title = field('Title', { value: item?.title || seed?.title || '' });
    d.node.classList.add('net-document-dialog');
    title.wrapper.classList.add('net-document-title'); title.input.setAttribute('aria-label', 'Title');
    d.body.append(title.wrapper);
    const body = networkDocumentEditor(d, { text: document?.text ?? item?.body ?? seed?.body ?? '', title: item?.title || seed?.title || 'Document', label: kind === 'core' || document ? 'Document' : 'Description' });
    let upload = seed?.token || null;
    if (kind !== 'core' && kind !== 'vault' && !document) {
      const attached = el('p', 'net-hint', seed?.name || item?.files[0]?.path.replace(/\.integraref$/i, '') || 'No template selected');
      d.body.append(button(kind === 'vault-template' ? 'Choose folder or package…' : 'Choose work or package…', async () => {
        try {
          if (kind === 'vault-template') attached.textContent = 'Reading…';
          const chosen = await api.upload(networkId, kind);
          if (chosen) {
            upload = chosen.token;
            attached.textContent = chosen.name + (chosen.skippedCount ? ` — ${chosen.skippedCount} ${chosen.skippedCount === 1 ? 'file' : 'files'} a vault cannot hold left out` : '');
            attached.title = (chosen.skipped || []).join('\n');
            if (!title.input.value) title.input.value = chosen.name.replace(/\.integravault$/i, '');
          } else if (kind === 'vault-template') attached.textContent = item?.files[0]?.path.replace(/\.integraref$/i, '') || 'No template selected';
        }
        catch (e) { d.error.textContent = e.message; }
      }), attached);
    }
    d.submit.textContent = item ? 'Save changes' : 'Publish'; title.input.focus();
    d.form.addEventListener('submit', e => { e.preventDefault(); d.run(async () => {
      if (document) await api.editDocument(networkId, { id: item.id, revision: item.revision, title: title.input.value, path: document.path, content: body.value });
      else await api.save(networkId, { ...(item ? { id: item.id } : {}), kind, title: title.input.value, body: body.value, revision: item?.revision ?? -1, ...(upload ? { upload } : {}) });
    }); });
  }
  function overview() {
    const state = current(), p = state.profile, id = state.id;
    const d = editorWorkspace(editorHost, 'Edit overview', p.name, () => reload().catch(e => notify(e.message))); d.node.classList.add('net-document-dialog');
    const body = networkDocumentEditor(d, { text: p.about, title: p.name, label: 'Overview' });
    d.form.addEventListener('submit', e => { e.preventDefault(); d.run(async () => {
      await api.configure(id, { name: p.name, about: body.value, contributors: p.contributors, revision: p.revision });
    }); });
  }
  function settings() {
    const state = current(), p = state.profile, id = state.id;
    const d = dialog(state.parentId ? 'Workspace settings' : 'Network settings');
    const name = field(state.parentId ? 'Workspace name' : 'Network name', { value: p.name, max: 60 });
    const about = field('Overview', { value: p.about, multiline: true, max: 12000 });
    const list = networks() || [];
    const { descendants } = lineage(list, id);
    const others = list.filter(n => !n.collection && !descendants.has(n.id));
    const parentRadios = [];
    d.body.append(name.wrapper, about.wrapper);
    if (others.length || p.parentGlobalId) {
      d.body.append(el('h3', null, 'Network placement'));
      for (const [val, labelText] of [['', 'Standalone network (top-level)'], ...others.map(o => [o.id, `Subnet of ${o.name}`])]) {
        const row = el('label', 'net-check'), radio = el('input');
        radio.type = 'radio'; radio.name = 'parent-net'; radio.value = val;
        radio.checked = (p.parentGlobalId || '') === val;
        row.append(radio, document.createTextNode(labelText));
        d.body.append(row); parentRadios.push(radio);
      }
    }
    d.body.append(el('h3', null, 'Selected contributors'));
    const checks = [];
    for (const m of state.members.filter(m => !m.admin)) {
      const label = el('label', 'net-check'), input = el('input'); input.type = 'checkbox'; input.checked = p.contributors.includes(m.device);
      label.append(input, document.createTextNode(`${m.name}${m.you ? ' (you)' : ''}`)); d.body.append(label); checks.push([m.device, input]);
    }
    if (!checks.length) d.body.append(el('p', 'net-hint', 'Invite members to add contributors.'));
    d.form.addEventListener('submit', e => { e.preventDefault(); d.run(async () => {
      const shown = new Set(checks.map(([device]) => device));
      const pickedParent = parentRadios.length ? (parentRadios.find(r => r.checked)?.value || null) : (p.parentGlobalId || null);
      await api.configure(id, { name: name.input.value, about: about.input.value,
        parentGlobalId: pickedParent,
        contributors: [...p.contributors.filter(device => !shown.has(device)), ...checks.filter(([, input]) => input.checked).map(([device]) => device)], revision: p.revision });
      await reload(); notify('Network settings saved');
    }); });
  }
  function remove(item) {
    const id = current().id;
    const d = dialog(`Remove “${item.title}”?`);
    d.submit.textContent = 'Remove';
    d.form.addEventListener('submit', e => { e.preventDefault(); d.run(async () => { await api.remove(id, item.id, item.revision); await reload(); }); });
  }
  return { create, fuseInto, join, resource, overview, settings, remove };
}
