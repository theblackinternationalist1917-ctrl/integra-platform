/*
 * The two histories in the assistant panel (history.js keeps them):
 *
 *   Edits        what you changed — each editing session of a note, and every file created,
 *                renamed, moved, duplicated or trashed — with the change drawn as a diff and
 *                any version one click from restored
 *   AI activity  every assistant turn, asked or scheduled: the request, the answer, the notes
 *                it read, the tools it used, and the edits it proposed and made, each diffable
 *
 * Both group by day, newest first, and can narrow to the open note.
 *
 * AI activity has three tabs of its own: Chats, Research (sequential runs, each reopened as its card
 * in the conversation — assistantResearch.js) and Tasks (what the assistant saved to finish later,
 * resumed into the conversation — assistantResume.js).
 */

import { diffLines, hunks } from './diff.js';
import { icon, el } from './explorerItems.js';
import { said, researchTrack } from './assistantResearch.js';
import { resumeSaved } from './assistantResume.js';
import { plainError } from './dom.js';

const title = (p) => (p || '').split('/').pop().replace(/\.md$/i, '');
const time = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
function day(ms) {
  const d = new Date(ms);
  const today = new Date();
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(today) - start(d)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

/** A diff between two stored versions, drawn line by line with context. */
async function diffBlock(api, beforeId, afterId) {
  const [before, after] = await Promise.all([beforeId ? api.history.snapshot(beforeId) : '', afterId ? api.history.snapshot(afterId) : '']);
  const box = el('div', 'hx-diff');
  const lines = hunks(diffLines(before || '', after || ''), 2);
  if (!lines.length) box.append(el('div', 'hx-diff-line is-gap', 'No change in the text'));
  for (const line of lines.slice(0, 400)) {
    const row = el('div', `hx-diff-line is-${line.type}`);
    row.append(el('span', 'hx-diff-mark', line.type === 'add' ? '+' : line.type === 'del' ? '−' : ''), el('span', null, line.text || ' '));
    box.append(row);
  }
  return box;
}

/** Each kind of change: its icon (explorerItems.js) and how it reads. */
const EDIT_WORDS = {
  edit: ['note', (e) => `Edited ${title(e.path)}`],
  create: ['newNote', (e) => `Created ${title(e.path)}`],
  mkdir: ['newFolder', (e) => `New folder ${e.path}`],
  rename: ['note', (e) => `Renamed ${title(e.from)} → ${title(e.to)}`],
  move: ['forward', (e) => `Moved ${title(e.from)} to ${e.to.split('/').slice(0, -1).join('/') || 'the top'}`],
  duplicate: ['file', (e) => `Duplicated ${title(e.from)}`],
  trash: ['close', (e) => `Moved ${title(e.path)} to the Trash`],
  import: ['up', (e) => `Added ${e.path.split('/').pop()}`],
  restore: ['back', (e) => `Restored an earlier version of ${title(e.path)}`],
  resync: ['back', (e) => `A sync changed ${title(e.path)} — your earlier text is kept`],
};

export function historyView(kind, { api, assistant, getOpenPath, openNote, afterRestore, setStatus, closePage = () => {} }) {
  const root = el('div', 'hx');
  const bar = el('div', 'hx-bar');
  // All, or only what touched the open note: two words, not a form control.
  const only = el('div', 'hx-scope');
  only.setAttribute('role', 'group');
  only.setAttribute('aria-label', 'Activity scope');
  const all = el('button', 'is-on', 'All');
  const mine = el('button', null, 'This note');
  for (const b of [all, mine]) { b.type = 'button'; b.setAttribute('aria-pressed', String(b === all)); only.append(b); }
  const box = { checked: false };
  const scope = (on) => {
    box.checked = on;
    for (const [b, selected] of [[all, !on], [mine, on]]) {
      b.classList.toggle('is-on', selected); b.setAttribute('aria-pressed', String(selected));
    }
    refresh();
  };
  all.addEventListener('click', () => scope(false));
  mine.addEventListener('click', () => scope(true));
  const count = el('span', 'hx-count');
  // AI activity's own tabs: the same quiet words as All / This note, a step larger.
  let section = 'chats';
  const tabs = el('div', 'hx-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Activity type');
  for (const [id, label] of [['chats', 'Chats'], ['research', 'Research'], ['saved', 'Tasks']]) {
    const b = el('button', id === section ? 'is-on' : null);
    b.dataset.section = id;
    b.append(el('span', null, label), el('span', 'hx-tab-n'));
    b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(id === section));
    b.addEventListener('click', () => {
      section = id;
      for (const t of tabs.children) { const on = t === b; t.classList.toggle('is-on', on); t.setAttribute('aria-selected', String(on)); }
      refresh();
    });
    tabs.append(b);
  }
  const list = el('div', 'hx-list');
  // Keep every navigation label on the same baseline; a narrow panel scrolls this row rather
  // than wrapping a control such as “This note”.
  if (kind === 'ai') { root.classList.add('hx-ai-history'); tabs.append(only); root.append(tabs, list); }
  else { bar.append(only, count); root.append(bar, list); }
  const tally = (id, n) => { const t = tabs.querySelector(`[data-section="${id}"] .hx-tab-n`); if (t) t.textContent = n ? String(n) : ''; };
  // Each tab's number, read whichever tab is open: none of these lists is large.
  const tallyOthers = () => Promise.all([
    section !== 'research' && api.assistant.workflows().then((r) => tally('research', r.length), () => {}),
    section !== 'saved' && api.assistant.tasks().then((t) => tally('saved', t.length), () => {}),
    section !== 'chats' && api.history.list('ai', {}).then((e) => tally('chats', rows(e).chats), () => {}),
  ]);
  const open = new Set();
  // History, task and research reads are asynchronous.  A response for the tab
  // that was visible a moment ago must not replace the newly selected view.
  let refreshGeneration = 0;

  async function restore(path, id, label) {
    try {
      await api.history.restore(path, id);
      await afterRestore(path);
      setStatus(`Restored ${label} of ${title(path)}`);
    } catch (e) { setStatus(plainError(e)); }
  }
  const action = (label, run, cls = '') => {
    const b = el('button', `hx-action ${cls}`.trim(), label);
    b.type = 'button';
    b.addEventListener('click', (e) => { e.stopPropagation(); run(); });
    return b;
  };

  function editEntry(e) {
    const item = el('div', `hx-item hx-${e.kind}`);
    const head = el('div', 'hx-head');
    const [glyph, words] = EDIT_WORDS[e.kind] || EDIT_WORDS.edit;
    const text = el('div', 'hx-text');
    text.append(el('div', 'hx-title', e.kind === 'edit' ? title(e.path) : words(e)));
    const span = e.end - e.start > 60000 ? `${time(e.start)}–${time(e.end)}` : time(e.start);
    const meta = e.kind === 'edit'
      ? `${span} · ${e.saves} save${e.saves === 1 ? '' : 's'}`
      : span;
    const m = el('div', 'hx-meta', meta);
    if (e.kind === 'edit' || e.kind === 'resync') m.append(el('span', 'hx-plus', ` +${e.added}`), el('span', 'hx-minus', ` −${e.removed}`));
    text.append(m);
    head.append(icon(glyph, 'ex-icon hx-icon'), text);
    item.append(head);
    const expandable = e.kind === 'edit' || e.kind === 'resync' || (e.kind === 'trash' && e.before) || (e.kind === 'restore' && e.before);
    if (expandable) {
      item.classList.add('is-expandable');
      const body = el('div', 'hx-body');
      const fill = async () => {
        if (body.childElementCount) return;
        if (e.kind === 'edit' || e.kind === 'resync') {
          body.append(await diffBlock(api, e.before, e.after));
          const acts = el('div', 'hx-actions'), mine = e.kind === 'resync';
          acts.append(action('Open note', () => openNote(e.path)),
            action(mine ? 'Put back my text' : 'Restore the version before', () => restore(e.path, e.before, mine ? 'your text from before the sync' : 'the version before these edits')),
            action(mine ? 'Keep the synced text' : 'Restore this version', () => restore(e.path, e.after, mine ? 'the synced text' : 'this version')));
          body.append(acts);
        } else {
          body.append(await diffBlock(api, e.before, ''));
          const acts = el('div', 'hx-actions');
          acts.append(action(e.kind === 'trash' ? 'Bring it back' : 'Put back the text it replaced', () => restore(e.path, e.before, 'the earlier text')));
          body.append(acts);
        }
      };
      item.append(body);
      if (open.has(e.id)) { item.classList.add('is-open'); fill(); }
      head.addEventListener('click', () => {
        const on = item.classList.toggle('is-open');
        if (on) { open.add(e.id); fill(); } else open.delete(e.id);
      });
    }
    return item;
  }

  function aiEntry(e) {
    const item = el('div', `hx-item hx-ai hx-ai-${e.kind} is-expandable`);
    const head = el('div', 'hx-head');
    const text = el('div', 'hx-text');
    const label = e.kind === 'scheduled' ? `${e.task || 'Scheduled task'}` : e.kind === 'undo' ? 'Undo' : e.kind === 'edit' ? 'Change' : null;
    text.append(el('div', 'hx-title hx-prompt', e.prompt || ''));
    const parts = [time(e.start)];
    if (label) parts.unshift(label);
    if (e.status && e.status !== 'completed' && e.status !== 'done') parts.push(e.status === 'running' ? 'running' : e.status);
    if (e.sources?.length) parts.push(`read ${e.sources.length} note${e.sources.length === 1 ? '' : 's'}`);
    if (e.applied?.length) parts.push(`${e.applied.length} edit${e.applied.length === 1 ? '' : 's'} made`);
    else if (e.proposals?.length) parts.push(`${e.proposals.length} edit${e.proposals.length === 1 ? '' : 's'} proposed`);
    text.append(el('div', 'hx-meta', parts.join(' · ')));
    head.append(icon(e.kind === 'scheduled' ? 'sort' : e.kind === 'undo' ? 'back' : 'search', 'ex-icon hx-icon'), text);
    const body = el('div', 'hx-body');
    const fill = () => {
      if (body.childElementCount) return;
      if (e.answer) {
        // Read as the chat shows it: citation marks gone, links as their names.
        const text = e.answer.replace(/\s?\[e[0-9a-f]{16}\]/g, '')
          .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, (_, t) => t.split('#').filter(Boolean).join(' › '));
        const answer = el('div', 'hx-answer', text);
        body.append(answer);
        if (e.answer.length > 600) {
          answer.classList.add('is-clamped');
          body.append(action('Show all', () => answer.classList.remove('is-clamped'), 'hx-more'));
        }
      }
      // Facts as short lines — "Read  Note, Other" — with the notes as plain links.
      const fact = (name, items) => {
        if (!items.length) return;
        const row = el('div', 'hx-fact');
        row.append(el('span', 'hx-fact-name', name));
        const list = el('span', 'hx-fact-list');
        items.forEach((item, i) => { if (i) list.append(', '); list.append(item); });
        row.append(list);
        body.append(row);
      };
      const link = (label, path) => action(label, () => openNote(path), 'hx-link');
      fact('Read', [...new Set(e.sources || [])].map((p) => link(title(p), p)));
      fact('Tools', [...new Set(e.tools || [])].map((t) => el('span', 'hx-plain', t.replace(/^vault\./, ''))));
      fact('Proposed', (e.proposals || []).map((p) => link(`${title(p.path)} (${p.reason || 'edit'})`, p.path)));
      if (e.savedTo) fact('Saved to', [link(title(e.savedTo), e.savedTo)]);
      for (const a of e.applied || []) {
        body.append(el('div', 'hx-section', `${a.deleted ? 'Removed' : 'Changed'} ${title(a.path)}`));
        const holder = el('div');
        body.append(holder);
        diffBlock(api, a.before, a.after).then((d) => holder.replaceWith(d));
        const acts = el('div', 'hx-actions');
        acts.append(action('Open note', () => openNote(a.path)), action('Restore the text before', () => restore(a.path, a.before, 'the text before the assistant’s edit')));
        body.append(acts);
      }
      if (!body.childElementCount) body.append(el('div', 'hx-meta', 'Nothing more was recorded for this turn.'));
    };
    item.append(head, body);
    if (open.has(e.id)) { item.classList.add('is-open'); fill(); }
    head.addEventListener('click', () => {
      const on = item.classList.toggle('is-open');
      if (on) { open.add(e.id); fill(); } else open.delete(e.id);
    });
    return item;
  }

  /**
   * One conversation with the assistant: its first question, how many were asked, and when it was last
   * added to. Opened, its turns (oldest first, each as before) and Continue this chat, which brings it
   * back into the panel with the assistant remembering it.
   */
  function chatEntry(chat) {
    const turns = [...chat.turns].reverse(), first = turns[0], last = turns.at(-1);
    const item = el('div', 'hx-item hx-chat is-expandable');
    const head = el('div', 'hx-head');
    const text = el('div', 'hx-text');
    text.append(el('div', 'hx-title hx-prompt', first.prompt || 'Chat'));
    text.append(el('div', 'hx-meta', `${turns.length} question${turns.length === 1 ? '' : 's'} · ${time(last.start)}`));
    head.append(icon('chat', 'ex-icon hx-icon'), text);
    const body = el('div', 'hx-body hx-chat-turns');
    const fill = () => {
      if (body.childElementCount) return;
      const acts = el('div', 'hx-actions');
      acts.append(action('Continue this chat', async () => {
        try { await api.history.openChat(chat.key); closePage(); } catch (e) { setStatus?.(e.message); }
      }));
      body.append(acts, ...turns.map(aiEntry));
    };
    item.append(head, body);
    const id = `chat:${chat.key}`;
    if (open.has(id)) { item.classList.add('is-open'); fill(); }
    head.addEventListener('click', () => {
      const on = item.classList.toggle('is-open');
      if (on) { open.add(id); fill(); } else open.delete(id);
    });
    return item;
  }

  /** The AI log as rows, newest first: each chat once (where its newest turn falls), anything else alone. */
  function rows(entries) {
    if (kind !== 'ai') return entries.map((e) => ({ at: e.start, node: () => editEntry(e) }));
    const chats = new Map(), out = [];
    for (const e of entries) {
      if (!e.chatKey) { out.push({ at: e.start, node: () => aiEntry(e) }); continue; }
      if (!chats.has(e.chatKey)) {
        const chat = { key: e.chatKey, turns: [] };
        chats.set(e.chatKey, chat);
        out.push({ at: e.start, node: () => chatEntry(chat) });
      }
      chats.get(e.chatKey).turns.push(e);
    }
    out.chats = chats.size;
    return out;
  }

  const dayRows = (items, at, make) => {
    const nodes = []; let current = null;
    for (const item of [...items].sort((a, b) => at(b) - at(a))) {
      const d = day(at(item));
      if (d !== current) { nodes.push(el('div', 'hx-day', d)); current = d; }
      nodes.push(make(item));
    }
    return nodes;
  };
  const empty = (line, more) => { const box = el('div', 'hx-empty'); box.append(el('p', null, line), el('small', null, more)); return box; };

  function researchEntry(run) {
    const item = el('div', 'hx-item hx-research is-expandable');
    const head = el('div', 'hx-head');
    const text = el('div', 'hx-text');
    const marks = Array.from({ length: run.total }, (_, i) => i < run.completed ? 'completed'
      : i === run.completed && run.state === 'running' ? 'running' : 'queued');
    const meta = el('div', 'hx-meta hx-research-meta');
    meta.append(researchTrack(marks), el('span', null, `${said(run.state)} · ${run.completed} of ${run.total}${run.updated ? ` · ${time(run.updated)}` : ''}`));
    text.append(el('div', 'hx-title hx-prompt', run.objective), meta);
    head.append(text);
    head.title = 'Open in the conversation';
    head.addEventListener('click', async () => {
      try { closePage(); await assistant.openResearch(run.id); } catch (e) { setStatus?.(e.message); }
    });
    item.append(head);
    return item;
  }

  function savedEntry(task) {
    const item = el('div', 'hx-item hx-saved is-expandable');
    const head = el('div', 'hx-head');
    const text = el('div', 'hx-text');
    text.append(el('div', 'hx-title hx-prompt', task.objective),
      el('div', 'hx-meta', `${said(task.state)} · ${task.actions} recorded action${task.actions === 1 ? '' : 's'} · ${time(task.updated)}`));
    head.append(icon('chat', 'ex-icon hx-icon'), text);
    const body = el('div', 'hx-body');
    const acts = el('div', 'hx-actions');
    if (!['completed', 'cancelled', 'failed'].includes(task.state)) {
      acts.append(action('Resume', async () => { await resumeSaved(assistant, task.id); closePage(); }),
        action('Cancel', async () => { await api.assistant.cancelTask(task.id); await refresh(); }));
    } else {
      acts.append(action('Open in the conversation', async () => { await resumeSaved(assistant, task.id); closePage(); }));
    }
    body.append(acts);
    item.append(head, body);
    head.addEventListener('click', () => item.classList.toggle('is-open'));
    return item;
  }

  async function refresh() {
    const generation = ++refreshGeneration;
    const path = getOpenPath();
    only.hidden = !path || (kind === 'ai' && section !== 'chats');
    if (kind === 'ai' && section === 'research') {
      const runs = await api.assistant.workflows().catch(() => []);
      if (generation !== refreshGeneration || section !== 'research') return;
      tally('research', runs.length); tallyOthers();
      list.replaceChildren(...(runs.length ? dayRows(runs, (r) => r.updated || 0, researchEntry)
        : [empty('No research yet', 'Start one from the + beside the prompt.')]));
      return;
    }
    if (kind === 'ai' && section === 'saved') {
      const tasks = await api.assistant.tasks().catch(() => []);
      if (generation !== refreshGeneration || section !== 'saved') return;
      tally('saved', tasks.length); tallyOthers();
      list.replaceChildren(...(tasks.length ? dayRows(tasks, (t) => t.updated || 0, savedEntry)
        : [empty('No tasks', 'Work the assistant pauses on is kept here.')]));
      return;
    }
    const entries = await api.history.list(kind, box.checked && path ? { path } : {});
    if (generation !== refreshGeneration || (kind === 'ai' && section !== 'chats')) return;
    const list_ = rows(entries);
    if (kind === 'ai') { tally('chats', list_.chats); tallyOthers(); }
    else count.textContent = `${entries.length} change${entries.length === 1 ? '' : 's'}`;
    const nodes = [];
    let current = null;
    for (const row of list_) {
      const d = day(row.at);
      if (d !== current) { nodes.push(el('div', 'hx-day', d)); current = d; }
      nodes.push(row.node());
    }
    if (!entries.length) {
      const empty = el('div', 'hx-empty');
      empty.append(el('p', null, kind === 'ai' ? 'Nothing yet' : 'No changes yet'),
        el('small', null, kind === 'ai'
          ? 'Your conversations with the assistant.'
          : 'Edits you make to notes appear here as you work, with every version one click from restored.'));
      nodes.push(empty);
    }
    list.replaceChildren(...nodes);
  }
  const off = api.history.onChanged((k) => { if (k === kind && section === 'chats') refresh(); });
  const offRuns = kind === 'ai' ? api.assistant.onEvent?.((e) => { if (e.type === 'workflow_progress' && section === 'research') refresh(); }) : null;

  return { el: root, refresh, destroy: () => { off?.(); offRuns?.(); } };
}
