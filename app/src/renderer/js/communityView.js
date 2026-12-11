/*
 * The Community view (plan 03 §5.2): conversations left, the open conversation in the middle, people right.
 * Both side columns fold behind their arrows (remembered per computer, and folded at first on a narrow
 * window), so the conversation can own the space. The conversation list is communityConversations.js, the
 * messages chatRender.js, voice notes chatVoice.js, people communityPeople.js, Connect communityConnect.js.
 * A call to a private conversation rings its other people (collabDmIpc.js).
 */
import { messageList } from './chatRender.js';
import { groupEditor, markRead } from './chatGroups.js';
import { chatVoice } from './chatVoice.js';
import { conversationsColumn } from './communityConversations.js';
import { peopleColumn, openPersonMenu } from './communityPeople.js';
import { connectMenu } from './communityConnect.js';
import { openVaultAI } from './vaultAiView.js';
import { chooseFace } from './faces.js';
import { el, plainError as clean } from './dom.js';

const SVG = 'http://www.w3.org/2000/svg';
const FOLD_KEY = 'integra.community.folded';
const ICONS = {
  phone: ['M7 3H4a1 1 0 0 0-1 1c0 9.4 7.6 17 17 17a1 1 0 0 0 1-1v-3l-5-2-2 2a14 14 0 0 1-7-7l2-2-2-5Z'],
  lock: ['M7 11h10v8H7z', 'M9 11V8.5a3 3 0 0 1 6 0V11'],
  left: ['M14.5 6l-6 6 6 6'],
  right: ['M9.5 6l6 6-6 6'],
};
function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name]) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); svg.append(p); }
  return svg;
}
function iconButton(name, cls, label) {
  const b = el('button', cls); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label); b.append(icon(name));
  return b;
}
const readFolds = () => { try { return JSON.parse(localStorage.getItem(FOLD_KEY)); } catch { return null; } };
const keepFolds = (v) => { try { localStorage.setItem(FOLD_KEY, JSON.stringify(v)); } catch { /* a convenience */ } };

export function communityView({ api, collab, section, setStatus }) {
  // --- the three columns, straight in the section's grid -----------------------------------------
  const left = el('div', 'cm-col cm-left'), middle = el('div', 'cm-col cm-middle'), right = el('div', 'cm-col cm-right');
  const leftHead = el('div', 'cm-col-head');
  const foldLeft = iconButton('left', 'cm-fold', 'Hide conversations');
  leftHead.append(el('span', 'cm-col-title', 'Conversations'), foldLeft);
  const conversations = el('div', 'cm-col-body');
  left.append(leftHead, conversations);

  const rightHead = el('div', 'cm-col-head');
  const foldRight = iconButton('right', 'cm-fold', 'Hide people');
  const connect = el('button', 'cm-connect', '+'); connect.type = 'button'; connect.title = 'Connect'; connect.setAttribute('aria-label', 'Connect');
  rightHead.append(foldRight, el('span', 'cm-col-title', 'People'), connect);
  const people = el('div', 'cm-people');
  right.append(rightHead, people);

  const head = el('div', 'cm-room-head');
  const openLeft = iconButton('right', 'cm-fold cm-unfold', 'Show conversations');
  const openRight = iconButton('left', 'cm-fold cm-unfold', 'Show people');
  const title = el('div', 'cm-room-title');
  const ai = el('button', 'cm-call', '✧'); ai.type = 'button'; ai.title = 'Vault AI'; ai.setAttribute('aria-label', 'Vault AI'); ai.hidden = !api.vaultAI;
  const call = iconButton('phone', 'cm-call', 'Start or join a call');
  const headLeft = el('div', 'cm-room-side'), headRight = el('div', 'cm-room-side is-end');
  headLeft.append(openLeft); headRight.append(ai, call, openRight);
  head.append(headLeft, title, headRight);
  const list = el('div', 'cm-list'); list.setAttribute('aria-live', 'polite');
  const form = el('form', 'cm-form');
  const box = el('div', 'cm-box');
  const input = el('textarea', 'cm-input'); input.rows = 1; input.maxLength = 4000; input.setAttribute('aria-label', 'Message');
  const send = el('button', 'cm-send', '↑'); send.type = 'submit'; send.setAttribute('aria-label', 'Send');
  const note = el('p', 'cm-note'); note.setAttribute('role', 'status');
  box.append(input, send); form.append(box, note);
  middle.append(head, list, form);
  section.append(left, middle, right);

  let chat = null, channel = '', groupsState = null, editor = null, sending = false, folds = readFolds();
  const players = new Map();
  const voice = chatVoice({ api, container: form, box, getChat: () => chat, onError: (e) => { note.textContent = clean(e); },
    onSent: (state) => { chat = state; draw(); } });

  let compact = null;
  function applyFolds() {
    section.classList.toggle('is-left-folded', Boolean(folds?.left));
    section.classList.toggle('is-right-folded', Boolean(folds?.right));
    openLeft.setAttribute('aria-expanded', String(!folds?.left));
    openRight.setAttribute('aria-expanded', String(!folds?.right));
  }
  function resize() {
    if (!section.clientWidth) return;
    const next = section.clientWidth < 700;
    if (next !== compact) {
      compact = next;
      folds = compact ? { left: true, right: true } : (readFolds() || { left: false, right: false });
      section.classList.toggle('is-compact', compact);
      applyFolds();
    }
  }
  const sizing = new ResizeObserver(resize); sizing.observe(section);
  const fold = (side, on) => {
    folds = { ...(folds || {}), [side]: on };
    if (compact && !on) folds[side === 'left' ? 'right' : 'left'] = true;
    if (!compact) keepFolds(folds);
    applyFolds();
  };
  foldLeft.addEventListener('click', () => fold('left', true)); openLeft.addEventListener('click', () => fold('left', false));
  foldRight.addEventListener('click', () => fold('right', true)); openRight.addEventListener('click', () => fold('right', false));

  let refreshTicket = 0;
  async function refresh() {
    const ticket = ++refreshTicket;
    const nextChat = (await api.collab.chat(channel).catch(() => chat)) || null;
    const nextGroups = await api.collab.groups().catch(() => groupsState);
    if (ticket !== refreshTicket) return;
    chat = nextChat; groupsState = nextGroups;
    if (chat && (chat.channel || '') !== channel) channel = chat.channel || ''; // that conversation is gone, or you left it
    draw();
    if (chat && !editor) markRead(chat);
  }
  async function go(next) { closeEditor(); channel = next; await refresh(); }
  function closeEditor() { editor?.remove(); editor = null; list.hidden = form.hidden = false; }
  async function openEditor(groupId) {
    try {
      const node = await groupEditor({ api, groupId, done: (next) => { closeEditor(); if (next === undefined) draw(); else go(next || ''); } });
      closeEditor(); editor = node; list.hidden = form.hidden = true; middle.append(node);
    } catch (error) { setStatus(clean(error)); }
  }

  /** A call to the open conversation, or to `to`; a private conversation's other people are rung. */
  async function callTo(to = chat?.channel || '') {
    try {
      await api.calls.open({ channel: to, vault: chat?.vault, palette: document.documentElement.dataset.palette });
      if (to.startsWith('dm:')) await api.collab.ring(to);
    } catch (error) { setStatus(clean(error)); }
  }
  const startDm = async (person) => { const dm = await api.collab.startDm([person]); await go(dm); return dm; };

  function onPerson(member, x, y) {
    openPersonMenu(x, y, member, {
      groups: groupsState?.groups || [], canManage: Boolean(chat?.canManage),
      onMessage: (id) => startDm(id).catch((e) => setStatus(clean(e))),
      onCall: (id) => startDm(id).then(callTo).catch((e) => setStatus(clean(e))),
      onAddToGroup: async (g, id) => {
        try { await api.collab.saveGroup({ id: g.id, name: g.name, people: [...g.people, id], expectedRevision: g.home?.revision ?? -1 }); setStatus(`${member.alias} is in ${g.name}`); refresh(); }
        catch (e) { setStatus(clean(e)); }
      },
      onRemove: async () => { try { await api.collab.remove(member.device); await collab.refresh?.(); refresh(); } catch (e) { if (!/cancel/i.test(clean(e))) setStatus(clean(e)); } },
    });
  }

  function paintTitle() {
    const room = chat?.channels?.find((c) => c.id === (chat.channel || ''));
    title.replaceChildren();
    if (room?.id) title.append(icon('lock'));
    title.append(el('span', 'cm-room-name', room?.name || 'Everyone'));
    const count = chat?.readers?.length || (room?.id ? room.people : collab.state?.vault?.members?.length);
    if (count) title.append(el('span', 'cm-room-count', `· ${count}`));
  }

  function fit() {
    input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
    send.disabled = sending || !input.value.trim() || Boolean(chat?.blocked);
  }

  function draw() {
    applyFolds();
    resize();
    conversationsColumn(conversations, chat, { api, people: groupsState?.people || [], vaultName: collab.state?.vault?.name,
      onOpen: go, onNewGroup: openEditor, onChanged: () => go(''), note: setStatus });
    peopleColumn(people, { members: collab.state?.vault?.members || [], presence: collab.presence(), onPerson });
    if (editor) return;
    const messages = chat?.messages || [];
    if (!messages.length) {
      const empty = el('div', 'cm-list-empty');
      empty.append(el('p', null, chat?.paused ? 'Chat unavailable while the vault is paused' : chat ? 'No messages yet' : 'This vault is not shared'));
      list.replaceChildren(empty);
    } else {
      const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
      messageList(list, messages, { faces: chat.faces, players, onFaceClick: async () => {
        try { const face = await chooseFace(); if (face) { await api.collab.setFace(face); await collab.refresh?.(); refresh(); } } catch (e) { setStatus(clean(e)); }
      } });
      if (atBottom) list.scrollTop = list.scrollHeight;
    }
    paintTitle();
    const blocked = chat ? chat.blocked || '' : 'Open Networks to participate in a network’s chatrooms.';
    input.disabled = Boolean(blocked || chat?.paused);
    input.placeholder = input.disabled ? '' : `Message ${title.querySelector('.cm-room-name')?.textContent || 'Everyone'}…`;
    ai.disabled = !chat || Boolean(chat.paused || chat.blocked);
    call.disabled = !chat || Boolean(chat.paused || chat.blocked);
    note.textContent = blocked;
    fit();
    voice.sync(chat).catch((e) => { note.textContent = clean(e); });
  }

  ai.addEventListener('click', () => {
    if (!api.vaultAI || !chat) return;
    openVaultAI(api.vaultAI, chat.vault).catch((e) => { note.textContent = clean(e); });
  });
  call.addEventListener('click', () => callTo());
  connect.addEventListener('click', () => connectMenu(connect, { api, groups: groupsState?.groups || [], setStatus }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!input.value.trim() || !chat || sending) return;
    sending = true; fit();
    try { chat = await api.collab.say(input.value, channel); input.value = ''; list.scrollTop = list.scrollHeight; }
    catch (error) { note.textContent = clean(error); }
    finally { sending = false; draw(); list.scrollTop = list.scrollHeight; }
  });
  input.addEventListener('input', fit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });

  const offChat = api.collab.onChat(() => refresh());
  const offChanged = api.collab.onChanged(() => refresh());

  return {
    async show() { resize(); await collab.refresh?.(); await refresh(); input.focus(); },
    hide() { voice.stop?.(); closeEditor(); },
    reset() { refreshTicket++; chat = null; channel = ''; groupsState = null; closeEditor(); for (const p of players.values()) p.destroy(); players.clear(); conversations.replaceChildren(); list.replaceChildren(); },
    open: (next) => go(next),
    destroy() { sizing.disconnect(); offChat(); offChanged(); voice.destroy(); for (const p of players.values()) p.destroy(); },
  };
}
