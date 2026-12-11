/*
 * Chats as rows, and the group editor (collabGroupsIpc.js in main), for the Community view's conversations
 * column (communityConversations.js): Everyone and your groups to open, each with its last message and a
 * dot when someone wrote there since you looked; the vault's other groups greyed, as ones you are not in;
 * your private conversations. The creator and administrators edit or delete a group from its row's
 * right-click menu.
 */

import { el } from './explorerItems.js';
import { menu } from './contextMenu.js';
import { colorOf } from './presenceState.js';
import { faceNode } from './faces.js';
import { plainError as clean } from './dom.js';

const SVG = 'http://www.w3.org/2000/svg';
function icon(d, className) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);
  for (const part of [].concat(d)) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', part);
    svg.append(path);
  }
  return svg;
}
const LOCK = ['M4.5 7.5h7v5h-7z', 'M6 7.5V5.8a2 2 0 0 1 4 0v1.7'];
const CHECK = 'M4.5 8.3l2.2 2.2 4.8-4.8';

// --- what has been read: the newest message seen, per vault and channel, on this computer ------------

const readKey = (vault, channel) => (channel ? `integra.chat.read.${vault}.${channel}` : `integra.chat.read.${vault}`);
export function lastRead(vault, channel = '') {
  try { return JSON.parse(localStorage.getItem(readKey(vault, channel))) || null; } catch { return null; }
}
export function markRead(chat) {
  const newest = chat?.messages.at(-1);
  if (!newest) return;
  try { localStorage.setItem(readKey(chat.vault, chat.channel || ''), JSON.stringify({ id: newest.id, at: newest.at })); } catch { /* a convenience */ }
}
/** The chats someone else wrote to since you last looked there (all of them, or all but `except`). */
export function unreadChats(chat, except = null) {
  const out = new Set();
  for (const c of chat?.channels || []) {
    if (c.id === except || !c.newest) continue;
    if (c.newest > (lastRead(chat.vault, c.id)?.at || 0)) out.add(c.id);
  }
  return out;
}

// --- the list of chats -----------------------------------------------------------------------------

const when = (ms) => {
  const d = new Date(ms), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (now - d < 6 * 86400000) return d.toLocaleDateString(undefined, { weekday: 'short' });
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

/**
 * Every chat as a row: Everyone and your groups, the one shown marked, then the vault's other groups
 * greyed. `onOpen(channel)`; `onEdit(group id)`; `onChanged()` after a group is deleted; `note(text)`.
 */
export function chatList(chat, { api, onOpen, onEdit, onChanged, note }) {
  const list = el('div', 'ct-rooms');
  list.setAttribute('role', 'list');
  const dots = unreadChats(chat), shown = chat?.channel || '';
  for (const c of chat?.channels || []) {
    const row = el('button', `ct-room${dots.has(c.id) ? ' is-unread' : ''}${c.id === shown ? ' is-current' : ''}`);
    row.type = 'button';
    row.setAttribute('role', 'listitem');
    const top = el('span', 'ct-room-top');
    const name = el('span', 'ct-room-name');
    if (c.id) name.append(icon(LOCK, 'ct-lock'));
    name.append(el('span', null, c.name));
    top.append(name);
    if (c.last) top.append(el('span', 'ct-room-time', when(c.last.at)));
    if (dots.has(c.id)) top.append(el('span', 'ct-room-dot'));
    row.append(top, el('span', 'ct-room-preview', c.last ? `${c.last.by}: ${c.last.text}` : 'No messages yet'));
    if (dots.has(c.id)) row.setAttribute('aria-label', `${c.name}, new messages`);
    row.addEventListener('click', () => onOpen(c.id));
    if (c.id && !c.dm && chat.canManage) {
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        menu(e.clientX, e.clientY, [
          { label: 'Edit group…', run: () => onEdit(c.id) },
          '-',
          { label: 'Delete group…', danger: true, run: () => removeGroup(api, c.id, { onChanged, note }) },
        ]);
      });
    }
    list.append(row);
  }
  for (const g of chat?.others || []) {
    const row = el('div', 'ct-room is-closed');
    row.setAttribute('role', 'listitem');
    row.setAttribute('aria-disabled', 'true');
    const name = el('span', 'ct-room-name');
    name.append(icon(LOCK, 'ct-lock'), el('span', null, g.name));
    const top = el('span', 'ct-room-top');
    top.append(name);
    row.append(top, el('span', 'ct-room-preview', 'Not a member'));
    list.append(row);
  }
  return list;
}

async function removeGroup(api, id, { onChanged, note }) {
  try { await api.collab.deleteGroup(id); onChanged(''); return true; }
  catch (error) { if (!/cancelled/.test(clean(error.message))) note(clean(error.message)); return false; }
}

// --- the editor --------------------------------------------------------------------------------------

/**
 * The group editor: a name, and the vault's people to tick (one row per invite link, as the Share
 * panel lists them). Administrators are always in: they read every group. `groupId` null makes a
 * new group. `done(channel)` closes it, showing that chat (undefined: back to the list).
 */
export async function groupEditor({ api, groupId, parentId = null, done }) {
  const state = await api.collab.groups();
  const group = groupId ? state?.groups.find((g) => g.id === groupId) : null;
  const parent = state?.groups.find(g => g.id === (group?.home?.parent || parentId));
  const was = new Set(group?.people || []);
  const chosen = new Set(group?.people || []);
  const root = el('form', 'ct-editor');
  root.setAttribute('aria-label', group ? 'Edit group' : 'New group'); // the row over it says so too

  const name = el('input', 'ct-editor-name');
  name.type = 'text';
  name.maxLength = 40;
  name.placeholder = 'Group name';
  name.value = group?.name || '';
  name.spellcheck = false;
  name.setAttribute('aria-label', 'Group name');
  root.append(name);
  if (parent) root.append(el('p', 'ct-editor-hint', `Subgroup of ${parent.name}`));

  const head = el('div', 'ct-editor-head');
  const count = el('span', 'ct-editor-count');
  head.append(el('span', null, 'People'), count);
  const list = el('div', 'ct-editor-people');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', 'People');
  const rows = [];
  for (const person of (state?.people || []).filter(p => !parent || parent.people.includes(p.id))) {
    const always = person.administrator;
    const row = el('label', `ct-person${always ? ' is-always' : ''}`);
    const box = el('input', 'ct-person-box');
    box.type = 'checkbox';
    box.checked = always || chosen.has(person.id);
    box.disabled = always;
    const mark = el('span', 'ct-person-check');
    mark.append(icon(CHECK));
    const dot = person.face ? faceNode({ face: person.face, name: person.name, color: colorOf(person.color), className: 'ct-person-face' }) : el('span', 'ct-person-dot');
    dot.style.setProperty('--member', colorOf(person.color));
    const who = el('span', 'ct-person-who');
    who.append(el('span', 'ct-person-name', person.name));
    const tag = [person.you ? 'you' : '', always ? 'administrator' : ''].filter(Boolean).join(' · ');
    if (tag) who.append(el('span', 'ct-person-tag', tag));
    box.addEventListener('change', () => { if (box.checked) chosen.add(person.id); else chosen.delete(person.id); sync(); });
    row.append(box, dot, who, mark);
    list.append(row);
    rows.push({ person, box });
  }
  const hint = el('p', 'ct-editor-hint');
  root.append(head, list, hint);

  const foot = el('div', 'ct-editor-foot');
  const error = el('p', 'ct-editor-error');
  error.setAttribute('role', 'alert');
  if (group) {
    const remove = el('button', 'ct-button is-danger', 'Delete group…');
    remove.type = 'button';
    remove.addEventListener('click', () => removeGroup(api, group.id, { onChanged: () => done(''), note: (t) => { error.textContent = t; } }));
    foot.append(remove);
  }
  foot.append(el('span', 'ct-editor-gap'));
  const cancel = el('button', 'ct-button', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', () => done(undefined));
  const save = el('button', 'ct-button is-primary', group ? 'Save' : 'Create group');
  save.type = 'submit';
  foot.append(cancel, save);
  root.append(foot, error);

  function sync() {
    const n = rows.filter(({ box }) => box.checked).length;
    count.textContent = `${n} of ${rows.length}`;
    const out = [...was].filter((id) => !chosen.has(id) && rows.some(({ person, box }) => person.id === id && !box.checked));
    hint.textContent = out.length
      ? 'Anyone taken out keeps what they already read, and sees nothing new.'
      : 'Only the people ticked can read this chat.';
    hint.classList.toggle('is-warning', out.length > 0);
    save.disabled = !name.value.trim();
  }
  name.addEventListener('input', sync);
  sync();

  root.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(undefined); } });
  root.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!name.value.trim()) { name.focus(); return; }
    save.disabled = true;
    try {
      const home = group?.home || { version: 1, parent: parentId, archived: false, overview: '', revision: -1 };
      const result = await api.collab.saveGroup({ id: groupId || '', name: name.value, people: [...chosen], ...(state.enabled ? { home, expectedRevision: home.revision } : {}) });
      done(result.id);
    } catch (err) { error.textContent = clean(err.message); save.disabled = false; }
  });
  requestAnimationFrame(() => { name.focus(); if (group) name.select(); });
  return root;
}
