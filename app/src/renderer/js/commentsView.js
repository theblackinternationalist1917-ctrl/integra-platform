/*
 * Comments on a note in a shared vault, as the window shows them: a button that follows a
 * selection, the card where a comment is written or a thread read and answered, and the note
 * header's list of every thread in the note. What is written goes to the vault by way of the main
 * process (collabCommentsIpc.js); the highlights are commentsMarks.js, placed here from each
 * thread's anchor (commentsAnchor.js).
 *
 * People appear as everywhere else in a shared vault: their picture, or their initial in their
 * colour (faces.js), under the name and colour their own computer signed.
 */
import { faceNode } from './faces.js';
import { colorOf } from './presenceState.js';
import { anchorFor, locate } from './commentsAnchor.js';
import { setMarks } from './commentsMarks.js';
import { EditorView } from '@codemirror/view';
import { plainError as plain } from './dom.js';

const SVG = 'http://www.w3.org/2000/svg';
const h = (tag, className = '', text = '') => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

function ago(at) {
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function bubble() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16'); svg.setAttribute('class', 'cmt-icon'); svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', 'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z');
  svg.append(path);
  return svg;
}

export function noteComments({ api, editor, setStatus, head }) {
  const collab = api.collab;
  if (!collab?.comments) return { opened() {}, closed() {}, selected() {}, clicked() {} };

  let view = null, file = '', data = { threads: [], faces: {}, blocked: '' }, located = new Map();
  let draft = null, openId = null, listing = false, off = null;

  const add = h('button', 'cmt-add'); add.type = 'button'; add.hidden = true;
  add.append(bubble(), h('span', '', 'Comment')); add.title = 'Comment on the selected text';
  const card = h('div', 'cmt-card'); card.hidden = true; card.setAttribute('role', 'dialog');
  const badge = h('button', 'note-comments'); badge.type = 'button'; badge.hidden = true;
  badge.setAttribute('aria-label', 'Comments on this note'); badge.title = 'Comments on this note';
  const count = h('span', 'note-comments-count'); badge.append(bubble(), count);
  document.body.append(add, card);
  head?.before(badge);

  const open = () => data.threads.filter((t) => t.open);
  const session = () => editor.session;

  // --- placing -----------------------------------------------------------------------------------

  function place() {
    if (!view || !session()) return;
    const text = view.state.doc.toString();
    located = new Map(data.threads.map((t) => [t.id, locate(session().ytext, text, t)]));
    const marks = open().filter((t) => located.get(t.id)).map((t) => ({ id: t.id, ...located.get(t.id), color: colorOf(t.messages[0].color) }));
    view.dispatch({ effects: setMarks.of(marks) });
  }

  async function load() {
    if (!view || !file) return;
    const asked = file;
    const next = await collab.comments(asked).catch(() => null);
    if (!next || asked !== file) return;
    data = next; place(); draw();
  }

  function drawBadge() {
    const n = open().length;
    badge.hidden = !view || !data.threads.length;
    count.textContent = n ? String(n) : '';
    badge.classList.toggle('has-open', n > 0);
  }

  // --- the card ----------------------------------------------------------------------------------

  function beside(range) {
    const at = range && view.coordsAtPos(range.from);
    const box = at || badge.getBoundingClientRect();
    const left = Math.max(12, Math.min(window.innerWidth - card.offsetWidth - 12, at ? at.left : box.right - card.offsetWidth));
    const top = Math.min(window.innerHeight - Math.min(card.offsetHeight, window.innerHeight - 24) - 12, (at ? at.bottom : box.bottom) + 8);
    card.style.left = `${left}px`; card.style.top = `${Math.max(12, top)}px`;
  }

  function person(m) {
    const row = h('div', 'cmt-who');
    row.append(faceNode({ face: data.faces[m.face], name: m.by, color: colorOf(m.color), className: 'cmt-avatar' }));
    const name = h('span', 'cmt-name', m.you ? 'You' : m.by); name.style.setProperty('--member', colorOf(m.color));
    row.append(name, h('span', 'cmt-time', ago(m.at)));
    return row;
  }

  async function run(job) {
    try { const next = await job(); if (next?.threads) { data = next; place(); } } catch (e) { setStatus(plain(e)); return; } // what was typed stays
    draw();
  }

  function field(placeholder, submit, label) {
    const box = h('div', 'cmt-compose');
    const input = h('textarea', 'cmt-input'); input.rows = 2; input.placeholder = placeholder; input.maxLength = 4000;
    const send = h('button', 'cmt-send', label); send.type = 'button'; send.disabled = true;
    input.addEventListener('input', () => { send.disabled = !input.value.trim(); input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 160)}px`; });
    const go = () => { if (input.value.trim()) submit(input.value); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go(); } });
    send.addEventListener('click', go);
    box.append(input, send);
    return { box, input };
  }

  function drawDraft() {
    const quote = h('blockquote', 'cmt-quote', draft.quote.length > 160 ? `${draft.quote.slice(0, 160)}…` : draft.quote);
    const { box, input } = field('Add a comment', (text) => run(async () => {
      const done = await collab.addComment(file, anchorFor(session().ytext, draft.from, draft.to), draft.quote, text);
      draft = null; openId = done.id; return done;
    }), 'Comment');
    const cancel = h('button', 'cmt-quiet', 'Cancel'); cancel.type = 'button';
    cancel.addEventListener('click', () => { draft = null; draw(); });
    box.append(cancel);
    card.replaceChildren(quote, box);
    return input;
  }

  function drawThread(t) {
    const quote = h('blockquote', 'cmt-quote', t.quote.length > 160 ? `${t.quote.slice(0, 160)}…` : t.quote);
    quote.style.setProperty('--member', colorOf(t.messages[0].color));
    if (!located.get(t.id)) quote.append(h('span', 'cmt-lost', ' · the text has changed'));
    const top = h('div', 'cmt-top');
    if (!t.open) top.append(h('span', 'cmt-state', 'Resolved'));
    const settle = h('button', 'cmt-quiet', t.open ? 'Resolve' : 'Reopen'); settle.type = 'button'; settle.disabled = Boolean(data.blocked);
    settle.addEventListener('click', () => run(() => collab.resolveComment(file, t.id, !t.open)));
    top.append(settle);
    const list = h('div', 'cmt-thread');
    t.messages.forEach((m, i) => {
      const item = h('div', 'cmt-msg');
      const who = person(m);
      if (m.canRemove && !data.blocked) {
        const del = h('button', 'cmt-del', '×'); del.type = 'button'; del.title = i ? 'Delete this reply' : 'Delete this thread'; del.setAttribute('aria-label', del.title);
        del.addEventListener('click', () => run(async () => { const next = await collab.removeComment(file, m.id); if (!i) openId = null; return next; }));
        who.append(del);
      }
      item.append(who, h('p', 'cmt-text', m.text));
      list.append(item);
    });
    card.replaceChildren(top, quote, list);
    if (data.blocked) { card.append(h('p', 'cmt-note', data.blocked)); return null; }
    const { box, input } = field('Reply', (text) => run(() => collab.replyComment(file, t.id, text)), 'Reply');
    card.append(box);
    return input;
  }

  function drawList() {
    const rows = [...data.threads].sort((a, b) => (b.open - a.open) || (located.get(a.id)?.from ?? Infinity) - (located.get(b.id)?.from ?? Infinity));
    card.replaceChildren(h('p', 'cmt-heading', rows.length ? 'Comments on this note' : 'No comments yet — select some text to start one'));
    for (const t of rows) {
      const row = h('button', `cmt-row${t.open ? '' : ' is-resolved'}`); row.type = 'button';
      const m = t.messages[0];
      row.append(person(m), h('p', 'cmt-text', m.text), h('p', 'cmt-quote-line', t.quote));
      if (t.messages.length > 1) row.append(h('span', 'cmt-replies', `${t.messages.length - 1} ${t.messages.length === 2 ? 'reply' : 'replies'}`));
      row.addEventListener('click', () => goto(t.id));
      card.append(row);
    }
  }

  function draw() {
    drawBadge();
    let input = null, range = null;
    if (draft) { input = drawDraft(); range = draft; }
    else if (openId && data.threads.some((t) => t.id === openId)) { const t = data.threads.find((x) => x.id === openId); input = drawThread(t); range = located.get(t.id); }
    else if (listing) { openId = null; drawList(); }
    else { card.hidden = true; return; }
    const was = card.hidden;
    card.hidden = false; beside(range);
    if (was) input?.focus({ preventScroll: true });
  }

  function goto(id) {
    openId = id; listing = false;
    const range = located.get(id);
    if (range && view) view.dispatch({ effects: EditorView.scrollIntoView(range.from, { y: 'center' }) });
    draw();
  }

  // --- the selection's button --------------------------------------------------------------------

  let frame = 0;
  function selected(v) {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const { from, to } = v.state.selection.main;
      const at = from === to || draft || data.blocked ? null : v.coordsAtPos(to);
      add.hidden = !at || v !== view;
      if (add.hidden) return;
      add.style.left = `${Math.max(8, Math.min(window.innerWidth - add.offsetWidth - 8, at.right + 6))}px`;
      add.style.top = `${at.top - 4}px`;
    });
  }

  add.addEventListener('mousedown', (e) => e.preventDefault());
  add.addEventListener('click', () => {
    const { from, to } = view.state.selection.main;
    if (from === to) return;
    draft = { from, to, quote: view.state.sliceDoc(from, to).replace(/\s+/g, ' ').trim().slice(0, 300) };
    openId = null; listing = false; add.hidden = true; draw();
  });
  badge.addEventListener('click', () => { listing = !(listing && !openId && !draft); openId = null; draft = null; draw(); });

  document.addEventListener('pointerdown', (e) => {
    if (card.hidden || card.contains(e.target) || add.contains(e.target) || badge.contains(e.target) || e.target.closest?.('.cm-note-comment')) return;
    draft = null; openId = null; listing = false; card.hidden = true;
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !card.hidden) { draft = null; openId = null; listing = false; card.hidden = true; view?.focus(); } });
  window.addEventListener('resize', () => { if (!card.hidden) draw(); });

  // --- the editor's side -------------------------------------------------------------------------

  return {
    opened(v) {
      view = v; file = session()?.docId || ''; data = { threads: [], faces: {}, blocked: '' }; located = new Map();
      draft = null; openId = null; listing = false; card.hidden = true;
      off?.(); off = collab.onComments(() => load());
      setTimeout(load, 0); // the view is still being built: marks go in once it is
    },
    closed(v) {
      if (v !== view) return;
      view = null; file = ''; data = { threads: [], faces: {}, blocked: '' };
      off?.(); off = null; add.hidden = true; card.hidden = true; badge.hidden = true; draft = null; openId = null; listing = false;
    },
    selected,
    clicked(id) { draft = null; listing = false; openId = id; draw(); },
  };
}
