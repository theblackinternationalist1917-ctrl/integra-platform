/* One objective, individually reviewed notes, and explicit recovery for partial changes. */
const el = (tag, text) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; return node; };
const LABELS = { pending: 'Waiting for review', accepted: 'Accepted', rejected: 'Discarded', refused: 'Conflict', expired: 'Review closed', superseded: 'Replaced' };

export function assistantChanges(assistant) {
  const groups = new Map();
  function group(info) {
    if (groups.has(info.id)) return groups.get(info.id);
    const root = assistant.bubble('changes', ''); root.classList.add('change-set'); root.dataset.changeSet = info.id;
    const title = el('strong', info.objective), status = el('p'); status.setAttribute('role', 'status');
    const rows = el('ul'), cards = el('div'); cards.className = 'change-set-cards';
    const recover = el('button', 'Prepare recovery request'); recover.type = 'button';
    const value = { ...info, root, title, status, rows, cards, recover, members: new Map() };
    recover.onclick = () => {
      const pending = [...value.members.values()].filter(m => !['accepted', 'rejected', 'superseded'].includes(m.status)).map(m => m.path);
      assistant.prompt.value = `Continue this change: ${value.objective}\nRe-read the current notes and prepare fresh proposals only for: ${pending.join(', ')}. Keep accepted changes; do not repeat them.`;
      assistant.syncAction(); assistant.prompt.focus();
    };
    root.append(title, status, rows, recover, cards); groups.set(info.id, value); update(value); return value;
  }
  function update(value) {
    const members = [...value.members.values()];
    const accepted = members.filter(m => m.status === 'accepted').length;
    const waiting = members.filter(m => m.status === 'pending').length;
    const conflicts = members.filter(m => ['refused', 'expired'].includes(m.status)).length;
    const unlisted = Math.max(0, value.size - members.length);
    value.status.textContent = `${accepted} of ${value.size} accepted · ${waiting} waiting${conflicts ? ` · ${conflicts} ${conflicts === 1 ? 'needs' : 'need'} a fresh review` : ''}${unlisted ? ` · ${unlisted} not staged here` : ''}`;
    if (accepted > 0 && accepted < value.size) value.status.textContent += ' · Partly accepted';
    value.rows.replaceChildren(...members.map(m => el('li', `${m.path} — ${LABELS[m.status] || m.status}`)));
    value.recover.hidden = !conflicts;
  }
  return {
    beginTurn() { groups.clear(); },
    attach(proposal, id, card, applied) {
      if (!proposal.change_set) return;
      const value = group(proposal.change_set);
      value.members.set(proposal.path, { path: proposal.path, proposal_id: id, status: applied ? 'accepted' : 'pending' });
      value.cards.append(card); update(value);
    },
    decide(proposal, id, status) {
      const value = groups.get(proposal.change_set?.id), member = value?.members.get(proposal.path);
      if (!member || member.proposal_id !== id) return;
      member.status = status; update(value);
    },
    event(event) {
      if (event.type === 'reset' && !event.reconnect) groups.clear();
      if (event.type === 'change_set') {
        const value = group(event.change_set);
        for (const item of event.staged || []) {
          const status = item.error ? 'refused' : ['applied', 'already_applied'].includes(item.status) ? 'accepted' : 'pending';
          value.members.set(item.path, { ...item, status });
        }
        update(value);
      }
      if (event.type === 'task_opened') for (const saved of Object.values(event.task?.change_sets || {})) {
        const value = group(saved);
        for (const member of Object.values(saved.members)) value.members.set(member.path, { ...member });
        update(value);
      }
    },
  };
}
