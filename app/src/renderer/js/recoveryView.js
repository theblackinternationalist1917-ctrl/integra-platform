import { plainError as clean } from './dom.js';
// Full-window recovery with its own vault switcher; the editor stays intact beneath it.
const node = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls || '', ...(text === undefined ? {} : { textContent: text }) });
export function recoveryView({ api, editor, setStatus }) {
  const center = document.querySelector('.center');
  if (!center || !api.collab?.recoveryState) return { sync() {} };
  const root = node('section', 'recovery-surface'); root.hidden = true; root.tabIndex = -1;
  root.setAttribute('role', 'region'); root.setAttribute('aria-label', 'Vault recovery');
  const mark = node('span', 'logo recovery-mark'); mark.setAttribute('aria-hidden', 'true');
  const title = node('h1', '', 'This vault needs to reconnect');
  const message = node('p', '', "Your copy couldn't rejoin the shared session. Connect to the creator to restore it.");
  const live = node('p', 'recovery-status'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
  const actions = node('div', 'recovery-actions'), details = node('div', 'recovery-details');
  const picker = node('div', 'recovery-vault-switcher');
  const select = node('select'); select.setAttribute('aria-label', 'Switch vault');
  picker.append(node('span', 'recovery-picker-label', 'Vault'), select);
  root.append(picker, mark, title, message, actions, live, details); document.body.append(root);
  let vault = null, generation = 0, blocked = false, busy = false, detailsOpen = false, retrying = false;
  const previews = new Map();
  const button = (label, run) => { const b = node('button', '', label); b.type = 'button'; b.addEventListener('click', run); return b; };
  const same = (id, seq) => vault?.id === id && generation === seq;
  async function inspect(capture = false) {
    const id = vault?.id, seq = generation;
    if (!id || busy) return;
    detailsOpen = true; busy = true; live.textContent = 'Checking your copies…';
    try {
      let state = capture ? await api.collab.recoveryCapture(id) : await api.collab.recoveryState(id);
      if (state.canChoose && state.verified && (!state.incident || state.incident.state !== 'open')) state = await api.collab.recoveryCapture(id);
      if (!same(id, seq)) return;
      details.replaceChildren();
      live.textContent = state.canChoose ? 'Choose the copy your group wants to keep.' : 'Your work is saved.';
      if (!state.canChoose) { details.append(node('p', '', 'The creator needs to choose a copy. You can switch vaults while we finish.')); return; }
      if (!state.incident || state.incident.state !== 'open') {
        details.append(button('Get available copies', () => inspect(true))); return;
      }
      details.append(button('Export local recovery files', async () => { try { const out = await api.collab.recoveryExport(id); if (out?.saved && same(id, seq)) live.textContent = 'Private recovery copies exported.'; } catch (e) { live.textContent = clean(e); } }), node('h2', '', 'Available copies'), node('p', '', 'Other versions stay saved. Preview a copy, then continue with the one your group agrees on.'));
      const items = state.copies?.length ? state.copies.map(c => ({ ...c, isCopy: true })) : state.policies.map((c,i) => ({ ...c, name: `Saved copy ${i+1}` }));
      for (const copy of items) {
        const row = node('article', 'recovery-copy');
        row.append(node('h3', '', copy.name), node('p', '', `${copy.notes} notes${copy.changed ? ` · ${copy.changed} local differences` : ''}${copy.available === false ? ' · receiving copy…' : ''}`));
        const choose = button('Continue with this copy', async () => {
          if (!same(id, seq) || busy) return;
          if (!window.confirm(`Continue with ${copy.name.toLowerCase()}? Other versions will stay saved.`)) return;
          busy = true; choose.disabled = true; live.textContent = 'Restoring your vault…';
          try { await api.collab.recoveryChoose(id, { incident: state.incident.id, ...(copy.isCopy ? { copy: copy.id } : { policy: copy.id }) }); if (same(id, seq)) { live.textContent = 'Connected. Opening your note…'; await api.collab.state(); } }
          catch (e) { if (same(id, seq)) live.textContent = clean(e); }
          finally { busy = false; choose.disabled = false; }
        });
        row.append(button('Preview', async () => {
          try {
            const preview = await api.collab.recoveryInspect(id, copy.id);
            if (!same(id, seq)) return;
            previews.set(copy.id, preview);
            const body = node('div', 'recovery-preview');
            body.append(node('p', '', `${preview.noteCount} notes · ${preview.chat} chat entries · ${preview.comments} comment threads · ${preview.boards} plan entries`));
            for (const note of preview.notes) body.append(node('h4', '', note.path), node('pre', '', note.text));
            row.querySelector('.recovery-preview')?.remove(); row.append(body);
          } catch (e) { if (same(id, seq)) live.textContent = clean(e); }
        }), choose); details.append(row);
        const cached = previews.get(copy.id); if (cached) { const body = node('div', 'recovery-preview'); for (const n of cached.notes) body.append(node('h4', '', n.path), node('pre', '', n.text)); row.append(body); }
      }
      if (state.copies?.some(c => c.available === false)) details.append(node('p', '', 'Receiving the other copies. Keep those devices connected.'));
    } catch (e) { if (same(id, seq)) live.textContent = clean(e); }
    finally { busy = false; }
  }
  async function loadVaults(state) {
    const seq = generation;
    try {
      const roots = await api.vault.recent();
      if (seq !== generation) return;
      select.replaceChildren();
      const initial = node('option', '', state?.root?.split(/[\\/]/).pop() || 'Switch vault'); initial.value = ''; select.append(initial);
      for (const item of roots) {
        const value = typeof item === 'string' ? item : item.root;
        if (!value || value === state?.root) continue;
        const option = node('option', '', value.split(/[\\/]/).pop()); option.value = value; select.append(option);
      }
      const other = node('option', '', 'Choose another folder…'); other.value = '__pick__'; select.append(other);
    } catch (e) { live.textContent = clean(e); }
  }
  select.addEventListener('change', async () => {
    const destination = select.value;
    if (!destination) return;
    select.disabled = true;
    try {
      const wait = []; window.dispatchEvent(new CustomEvent('integra:vault-leaving', { detail: { wait } })); await Promise.all(wait);
      const opened = destination === '__pick__' ? await api.vault.pick() : await api.vault.open(destination);
      if (opened) window.dispatchEvent(new CustomEvent('integra:vault-opened', { detail: opened }));
    } catch (e) { live.textContent = clean(e); }
    finally { select.disabled = false; select.value = ''; }
  });
  actions.append(button('Reconnect', async () => { try { await api.collab.resync(); await inspect(); } catch (e) { live.textContent = clean(e); } }),
    button('Switch vault', () => select.focus()),
    button('Recovery details', () => inspect()));
  setInterval(() => {
    if (!blocked || document.hidden) return;
    if (detailsOpen && vault?.recovery?.canRepair) inspect(false);
    if (!vault?.recovery?.connectedTransport && vault?.recovery?.kind !== 'removed' && !retrying) { retrying = true; api.collab.resync().catch(() => {}).finally(() => { retrying = false; }); }
  }, 10000);
  return { sync(state) {
    const next = state?.vault, locked = next?.recovery?.blocked === true;
    if (vault?.id !== next?.id) { generation++; details.replaceChildren(); busy = false; }
    vault = next;
    // Enforce DOM restrictions immediately, before any visual transition.
    document.body.classList.toggle('has-recovery-gate', locked);
    for (const child of center.children) if (child !== root) child.inert = locked;
    for (const el of document.querySelectorAll('.tree, #panel-right > .panel-scroll')) el.inert = locked;
    root.hidden = !locked;
    document.getElementById('app').inert = locked;
    if (locked && !blocked) window.dispatchEvent(new Event('integra:content-blocked'));
    if (locked) {
      document.getElementById('app').inert = true;
      title.textContent = next.recovery.kind === 'removed' ? 'Membership ended' : next.recovery.canRepair ? 'Choose a copy to continue' : 'Reconnecting to this vault';
      message.textContent = next.recovery.kind === 'removed' ? 'Ask the creator for access. Your local files are preserved.' : next.recovery.canRepair ? 'Your group’s versions are saved. Pick the one to keep working from.' : next.recovery.kind === 'conflict' ? 'The creator needs to choose a copy. Your work is saved.' : 'We’ll reopen your note as soon as you’re connected.';
      editor.setWritable(false, next.recovery.reason);
      if (!blocked) { root.focus({ preventScroll: true }); setStatus(next.recovery.reason); loadVaults(state); }
      if (!blocked && next.recovery.canRepair) queueMicrotask(() => inspect());
      actions.firstChild.disabled = next.recovery.kind === 'removed';
      if (next.recovery.canRepair) actions.lastChild.textContent = 'Choose copy';
    }
    if (blocked && !locked) { generation++; details.replaceChildren(); detailsOpen = false; previews.clear(); }
    blocked = locked;
  } };
}
