/*
 * The Community view's left column (plan 03 §5.2): this vault's chats — Everyone, your groups, the groups you
 * are not in greyed — then your private messages, and `+ New message` at the bottom (and `+ New group` for
 * the creator and administrators). The rows are chatGroups.js's, so a dot marks unread and a group's
 * right-click edits or deletes it, as in the chat list everywhere else.
 */
import { el } from './explorerItems.js';
import { menu } from './contextMenu.js';
import { chatList } from './chatGroups.js';
import { plainError as clean } from './dom.js';


/** Fills `host` from `chat` (the chat state) and `people` (the vault's people, collab.groups()). */
export function conversationsColumn(host, chat, { api, people = [], vaultName = '', onOpen, onNewGroup, onChanged, note }) {
  if (!chat) { host.replaceChildren(el('div', 'cm-col-empty', 'Not a shared vault')); return; }
  const rooms = chat.channels.filter((c) => !c.dm), dms = chat.channels.filter((c) => c.dm);
  const rows = (channels, others = []) => chatList({ ...chat, channels, others }, { api, onOpen, onEdit: onNewGroup, onChanged, note });
  const parts = [el('div', 'cm-section', vaultName || 'This vault'), rows(rooms, chat.others || [])];
  parts.push(el('div', 'cm-section', 'Messages'));
  if (dms.length) parts.push(rows(dms));
  else parts.push(el('div', 'cm-section-empty', 'No private messages yet'));

  const foot = el('div', 'cm-foot');
  const add = el('button', 'cm-new', '+ New message');
  add.type = 'button';
  add.addEventListener('click', async () => {
    // Asked fresh: a member who just joined may have signed their name since the column was drawn.
    const fresh = (await api.collab.groups().catch(() => null))?.people || people;
    const r = add.getBoundingClientRect(), others = fresh.filter((p) => !p.you);
    const start = async (p) => { try { onOpen(await api.collab.startDm([p.id])); } catch (error) { note(clean(error)); } };
    menu(r.left, r.top - 4, others.length ? others.map((p) => ({ label: p.name, run: () => start(p) })) : [{ label: 'Nobody else is in this vault yet', disabled: true, run() {} }]);
  });
  foot.append(add);
  if (chat.canManage) {
    const group = el('button', 'cm-new', '+ New group');
    group.type = 'button';
    group.addEventListener('click', () => onNewGroup(null));
    foot.append(group);
  }
  host.replaceChildren(el('div', 'cm-conversations', null), foot);
  host.firstChild.append(...parts);
}
