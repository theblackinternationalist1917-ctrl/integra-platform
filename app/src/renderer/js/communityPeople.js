/*
 * The People column (plan 03 §5.2): who is here now, who is away, and who is offline with how long ago
 * they were last seen. A person's card — from a click or a right-click — says who they are and offers Message and
 * Call (and, to those who manage the vault, Add to group and Remove). Stage 1
 * has no idle clock, so "away" is shown only when the vault reports it; in practice it is here-now or
 * offline, which is what the data supports today.
 */
import { el } from './explorerItems.js';
import { menu } from './contextMenu.js';
import { colorOf } from './presenceState.js';
import { faceNode } from './faces.js';

function ago(ms) {
  if (!ms) return 'never';
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return d < 7 ? `${d}d` : new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function roleOf(member) {
  const tags = [];
  if (member.creator) tags.push('creator');
  if (member.administrator) tags.push('administrator');
  if (member.manager) tags.push('manager');
  return tags.join(' · ');
}

/** One person's row, in its group. */
function personRow(member, { presence, onPerson }) {
  const row = el('button', `cm-person${member.online ? ' is-online' : ''}`);
  row.type = 'button';
  row.append(faceNode({ face: member.face, name: member.alias, color: colorOf(member.color), className: 'cm-person-face' }));
  const who = el('span', 'cm-person-who');
  who.append(el('span', 'cm-person-name', member.alias || 'Someone'));
  const inNote = presence?.find((p) => p.user?.name === member.alias)?.note;
  const tag = roleOf(member) || (inNote ? 'in a note' : '');
  if (tag) who.append(el('span', 'cm-person-tag', tag));
  const status = el('span', 'cm-person-status', member.online ? '' : `· ${ago(member.lastSeen)}`);
  row.append(who, status);
  row.addEventListener('click', () => { const r = row.getBoundingClientRect(); onPerson(member, r.left, r.bottom + 4); });
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); onPerson(member, e.clientX, e.clientY); });
  return row;
}

/** The people column, grouped Here now / Offline. `onPerson` opens their card. */
export function peopleColumn(host, { members = [], presence = [], onPerson }) {
  const here = members.filter((m) => m.online && !m.you);
  const offline = members.filter((m) => !m.online && !m.you);
  const group = (label, list) => {
    if (!list.length) return null;
    const g = el('div', 'cm-people-group');
    g.append(el('div', 'cm-people-label', label));
    g.append(...list.map((m) => personRow(m, { presence, onPerson })));
    return g;
  };
  const parts = [group('Here now', here), group('Offline', offline)].filter(Boolean);
  host.replaceChildren(...(parts.length ? parts : [el('div', 'cm-people-empty', 'Nobody else is in this vault')]));
}

/** A members-list row's person: `creator`, or the invite code they joined with (as collab.groups() names them). */
export const personOf = (member) => (member.creator ? 'creator' : member.invite || '');

/**
 * The person card at (x, y): who they are (role and groups), Message · Call, and for those who manage the
 * vault Add to group… and Remove from vault… (main asks before removing anyone, and refuses those who may not).
 */
export function openPersonMenu(x, y, member, { groups = [], canManage = false, onMessage, onCall, onAddToGroup, onRemove }) {
  const id = personOf(member);
  const theirs = groups.filter((g) => g.people.includes(id)).map((g) => g.name);
  const about = [roleOf(member), theirs.join(', ')].filter(Boolean).join(' · ');
  const notIn = groups.filter((g) => !g.people.includes(id));
  menu(x, y, [
    { label: member.alias || 'Someone', disabled: true, run() {} },
    ...(about ? [{ label: about, disabled: true, run() {} }] : []),
    '-',
    { label: 'Message', run: () => onMessage(id) },
    { label: 'Call', run: () => onCall(id) },
    ...(canManage ? ['-',
      ...(notIn.length ? [{ label: 'Add to group…', run: () => menu(x, y, notIn.map((g) => ({ label: g.name, run: () => onAddToGroup(g, id) }))) }] : []),
      { label: 'Remove from vault…', danger: true, run: () => onRemove(member) }] : []),
  ]);
}
