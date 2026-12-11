import { renderProposal } from './assistantProposals.js';
import { assistantChanges } from './assistantChanges.js';
/* The assistant panel. The engine does the work; this file shows its events and sends the user's own actions. */
import { assistantWelcome } from './assistantWelcome.js';
import { responseParts, renderUI } from './assistantUI.js';
import { assistantVoice } from './assistantVoice.js';
import { composerLayout } from './assistantComposer.js';
import { assistantTasks } from './assistantTasks.js';
import { assistantResearch } from './assistantResearch.js';
import { assistantSkills } from './assistantSkills.js';
import { assistantRules } from './assistantRules.js';
import { resumeLine } from './assistantResume.js';
import { openSettings } from './settings.js';
import { plainError } from './assistantSettings.js';
import { Reveal, calm } from './reveal.js';
import { renderMarkdown, citeToken, closeDangling } from './chatMarkdown.js';

function button(label, action) {
  const el = document.createElement('button'); el.type = 'button'; el.textContent = label;
  el.addEventListener('click', async () => {
    el.disabled = true;
    try { await action(); } catch (e) { el.title = e.message; } finally { el.disabled = false; }
  });
  return el;
}

// Evidence ids as the engine cites them; in a draft, also the half-written one at the end.
const CITE = /\s?\[(e[0-9a-f]{16})\]/g;
const PARTIAL_CITE = /\s?\[(e[0-9a-f]{0,15})?$/;

export function draftText(text) { return text.replace(CITE, '').replace(PARTIAL_CITE, ''); }

// How a verifier's doubt is introduced above a change. A change waiting for an answer is asking; one
// full access already wrote is not, and must not read as if it were.
export { warningHeading } from './assistantProposalsParts.js';

// Answer text with each evidence id replaced by the number of its source; ids with no source
// (which a verified answer never has) are dropped rather than shown raw.
export function citedParts(text, sources) {
  const number = new Map();
  for (const source of sources) if (!number.has(source.id)) number.set(source.id, number.size + 1);
  const parts = []; let last = 0;
  for (const match of text.matchAll(CITE)) {
    parts.push(text.slice(last, match.index));
    if (number.has(match[1])) parts.push({ n: number.get(match[1]), id: match[1] });
    last = match.index + match[0].length;
  }
  parts.push(text.slice(last));
  return { parts: parts.filter(p => p !== ''), number };
}

/** The engine's end status, as the progress line shows it. */
const ENDED = { interrupted: 'Paused', completed: 'Finished', incomplete: 'Stopped', cancelled: 'Cancelled' };

// One assistant chooses the tools its task needs. This picker controls writes and command access.
const ASSISTANT_MODES = [
  ['sandbox', 'Review changes', true, 'sandbox'],
  ['full-access', 'Full access', true, 'full-access'],
];
const modeValue = (general, permissions) =>
  (ASSISTANT_MODES.find(m => m[2] === general && m[3] === permissions) || ASSISTANT_MODES[0])[0];

export class Assistant {
  constructor({ chatEl, promptEl, pillEl, assistant, getContext, openSource, onApplied, openPlan }) {
    Object.assign(this, { chat: chatEl, prompt: promptEl, pill: pillEl, api: assistant,
      getContext, openSource, onApplied, openPlan });
    this.busy = false; this.general = true; this.permissions = 'sandbox';
    // Cards still waiting on a decision belong to one engine session; a reset retires them.
    this.pending = new Set();
    this.approvalCards = new Map();
    this.cards = new Map();      // proposal id -> retire its card when a newer edit replaces it
    this.held = new Set();       // cards that can be decided once the turn has finished
    this.controls = document.createElement('div'); this.controls.className = 'assistant-controls';
    const mode = document.createElement('select'); mode.setAttribute('aria-label', 'Assistant permissions');
    for (const [value, label] of ASSISTANT_MODES) {
      const option = document.createElement('option'); option.value = value; option.textContent = label; mode.append(option);
    }
    mode.addEventListener('change', async () => {
      const [, , general, permissions] = ASSISTANT_MODES.find(m => m[0] === mode.value) || ASSISTANT_MODES[0];
      try {
        await this.api.mode(general, permissions);
        this.general = general; this.permissions = permissions;
      } catch (e) {
        // The picker goes back to what is actually in force before anything is said about it, and
        // a dialog the person answered with Cancel is not a failure worth a line in the transcript.
        mode.value = modeValue(this.general, this.permissions);
        const why = plainError(e);
        if (!/^Full access cancelled/.test(why)) this.bubble('system', why);
      }
      this.controls.dataset.mode = mode.value;
    });
    this.mode = mode;
    // New conversation (the header's pencil): main resets the session; its reset event clears this panel.
    document.getElementById('assistant-new')?.addEventListener('click', () => {
      this.api.newConversation().catch(e => this.bubble('system', e.message));
      this.prompt.focus();
    });
    // Above the prompt and folded away until hovered (assistant.css); the inner row is what folds.
    const row = document.createElement('div'); row.append(mode); this.controls.append(row);
    this.controls.dataset.mode = mode.value;
    composerLayout(this);
    assistantVoice(this);
    this.changeSets = assistantChanges(this);
    this.taskUI = assistantTasks(this);
    assistantResearch(this);
    assistantSkills(this);
    assistantRules(this);
    resumeLine(this);
    document.querySelector('#settings').addEventListener('click', () => openSettings(this.api));
    this.unsubscribe = this.api.onEvent(event => this.event(event));
    // The engine starts while the first question is being typed, not after it is sent.
    this.prompt.addEventListener('focus', () => { this.api.warm?.(); this.syncAction(); });
    // One button at the end of the prompt, as in Claude Code: it sends, and stops a running turn.
    this.action = document.querySelector('#send');
    this.action.addEventListener('mousedown', event => event.preventDefault());   // keep the prompt focused
    this.action.addEventListener('click', () => { if (this.busy && !this.prompt.value.trim()) (this.api.pause?.() || this.api.cancel()).catch(e => this.bubble('system', e.message)); else this.send(this.prompt.value); });
    this.prompt.addEventListener('input', () => this.syncAction());
    // The three starts open their own surface (assistantWelcome.js); the surface sends its turn.
    assistantWelcome(this.chat, { send: (text, receipt) => this.send(text, { receipt }), context: () => this.getContext() });
  }
  /** Send while idle (only once there is something to send), Stop during a turn. */
  syncAction() {
    this.action.dataset.state = this.busy ? 'stop' : 'send';
    this.action.setAttribute('aria-label', this.busy ? this.prompt.value.trim() ? 'Send direction' : 'Pause task' : 'Send');
    this.action.disabled = !this.busy && !this.prompt.value.trim();
  }
  async send(text, { receipt, taskKind, taskNotes } = {}) {
    const message = text.trim(); if (!message) return;
    if (this.busy) {
      try {
        await this.api.steer(message);
        const sent = this.bubble('you', message); this.prompt.value = ''; this.syncAction(); return sent;
      } catch (error) { this.bubble('system', plainError(error)); return; }
    }
    this.lastSent = message;
    this.busy = true; this.mode.disabled = true;
    // The engine forgets undecided proposals when a new request starts; so do their cards.
    for (const settle of [...this.cards.values()]) settle('Expired — a newer request replaced this proposal. Nothing was applied.');
    this.changeSets.beginTurn();
    // A start surface composes the request; the person never types it, so the transcript records
    // what they chose — a label — instead of pasting the instruction back at them as their words.
    const said = receipt ? this.bubble('system', receipt) : this.bubble('you', message);
    if (receipt) said.dataset.receipt = '';
    this.prompt.value = ''; this.syncAction(); this.thinking = null;
    this.progress = this.bubble('system', 'Thinking…');
    this.progress.setAttribute('role', 'status');
    this.loading(true);
    const resets = this.resets;
    try { await this.api.turn(message, { ...await this.getContext(message),
      ...(taskKind ? { task_kind: taskKind, task_notes: taskNotes || [] } : {}),
      assistant_view: this.chat.closest('.body-row')?.classList.contains('is-assistant-wide') ? 'expanded' : 'panel' }); }
    catch (e) {
      if (this.resets !== resets) return; // a reset (new conversation, new settings) already ended it
      // The turn never started — the engine could not be reached. The reason, without Electron's ipc
      // wrapper, takes the progress line's place rather than leaving it saying it is still finding
      // notes; and where the engine's own failure already put it on screen (an `unavailable`), it is
      // not said a second time.
      const why = plainError(e), reason = why + ' Open Settings to configure the assistant.';
      if (!this.progress?.isConnected) this.bubble('system', reason);
      else if (this.chat.textContent.includes(why)) this.progress.remove();
      else { this.loading(false); this.progress.textContent = reason; }
      this.progress = null; this.finish();
    }
    return said;
  }
  /** The title-bar status: a dot while all is well, words only when something is off. */
  setPill(text, state) { this.pill.textContent = text; this.pill.title = text; this.pill.dataset.state = state; }
  finish() { this.loading(false); this.busy = false; this.mode.disabled = false; this.syncAction(); }
  event(event) {
    this.changeSets.event(event);
    if (event.type === 'task_opened') this.taskUI.open(event.task);
    if (event.type === 'reset') {
      // Only a reset that clears this panel ends the turn `send` is following; a reconnect keeps the
      // panel, so that turn's failure is still reported below rather than disappearing with it.
      if (!event.reconnect) this.resets = (this.resets || 0) + 1;
      this.dropDraft(); this.failure = null; this.thinking = null;
      for (const expire of this.pending) expire();
      this.pending.clear();
      this.approvalCards.clear();
      if (!event.reconnect) {
        this.finish(); this.chat.replaceChildren();
        // The empty panel that follows is a new conversation: the welcome goes back to its rows
        // rather than reopening the start surface the last one was left on.
        this.chat.dispatchEvent(new CustomEvent('assistant-cleared'));
      }
      this.general = true; this.permissions = 'sandbox'; this.mode.value = modeValue(true, 'sandbox');
      this.setPill('Assistant idle', 'idle');
    }
    // A scheduled task (scheduler.js) is a turn the app started: said so first, then it runs
    // like any other — its answer streams here, its proposals wait for review, Stop stops it.
    // A chat carried on from AI activity: what was said, drawn as it was (citation numbers aside).
    if (event.type === 'conversation') {
      for (const m of event.messages || []) {
        if (m.prompt) this.bubble('you', m.prompt);
        if (m.answer) this.render(this.bubble('assistant', ''), { text: m.answer, sources: [] });
      }
    }
    if (event.type === 'scheduled') {
      for (const settle of [...this.cards.values()]) settle('Expired — a scheduled task replaced this review.');
      this.changeSets.beginTurn();
      this.busy = true; this.mode.disabled = true; this.syncAction(); this.thinking = null;
      this.bubble('system', `Scheduled task · ${event.task}\n${event.message}`);
      this.progress = this.bubble('system', 'Thinking…');
      this.progress.setAttribute('role', 'status');
      this.loading(true);
    }
    if (event.type === 'progress' && this.progress) {
      this.loading(true);
    }
    if (['answer_delta', 'answer', 'done'].includes(event.type)) this.loading(false);
    if (event.type === 'status') {
      if (event.synthetic) this.setPill('Synthetic demo', 'demo'); else this.setPill('Assistant ready', 'ready');
    }
    if (event.type === 'answer_delta' || event.type === 'answer' || event.type === 'done'
      || (event.type === 'tool' && event.status === 'started')) this.thought();
    if (event.type === 'thinking_delta') this.think(event.text);
    if (event.type === 'answer_delta') this.write(event.text);
    if (event.type === 'answer_reset') { this.dropDraft(); this.loading(true); }
    if (event.type === 'tool' && this.busy) this.loading(true);
    if (event.type === 'answer') this.answer(event);
    if (event.type === 'proposal') this.proposal(event);
    if (event.type === 'plan_created') {
      const row = this.bubble('system', `Plan saved: ${event.title}`);
      row.append(button('Open plan', () => this.openPlan?.(event.plan_id)));
    }
    if (event.type === 'proposal_withdrawn') this.cards.get(event.proposal_id)?.('Replaced by the proposal below.');
    if (event.type === 'approval') {
      const el = this.bubble('system', event.reason + '\n' + (event.command || event.url || '') + (event.cwd ? '\nDirectory: ' + event.cwd : ''));
      const settle = text => { this.pending.delete(expire); this.approvalCards.delete(event.call_id); el.replaceChildren(document.createTextNode(text)); };
      const expire = () => settle('Expired — the assistant restarted, so nothing was run.');
      const handle = async approved => {
        try { const allowed = await this.api.approve(event.call_id, approved); settle(allowed ? 'Approved this action.' : 'Denied or expired.'); }
        catch (error) { settle(error.message); }
      };
      if (!event.native) el.append(button('Approve once', () => handle(true)), button('Deny', () => handle(false)));
      this.approvalCards.set(event.call_id, settle);
      this.pending.add(expire);
    }
    if (event.type === 'approval_resolved') this.approvalCards.get(event.call_id)?.(event.approved ? 'Approved this action.' : 'Denied or expired.');
    // A turn that fails ends with an answer that says why; show that once, not twice.
    if (event.type === 'error' && this.busy) this.failure = event.message;
    else if (event.type === 'error' || event.type === 'unavailable') this.bubble('system', event.message);
    if (event.type === 'unavailable') { this.finish(); this.setPill('Assistant unavailable', 'down'); }
    if (event.type === 'applied') this.onApplied?.(event)?.catch(e => this.bubble('system', e.message));
    if (event.type === 'done') {
      this.dropDraft();
      for (const release of [...this.held]) release(event.status);
      if (this.failure) { this.bubble('system', this.failure); this.failure = null; }
      if (this.progress) this.progress.textContent = ENDED[event.status] || event.status;
      this.finish();
    }
    this.taskUI.event(event);
  }
  // The model's text as it is written. It looks like the answer it will become; with plain-text
  // replies it is revealed smoothly (reveal.js), with bubbles it appears as it arrives.
  write(text) {
    if (!this.draft) {
      this.draft = this.bubble('assistant', ''); this.draft.dataset.draft = ''; this.draftSoFar = '';
      this.draft.setAttribute('aria-busy', 'true');     // announced once, when it is final
      const still = document.documentElement.dataset.replies === 'bubbles' || calm();
      this.reveal = new Reveal(this.draft, { still, onGrow: () => this.follow(),
        paint: (el, text, fade) => this.paint(el, text, { fade, streaming: true }) });
    }
    this.draftSoFar += text; this.reveal.set(draftText(this.draftSoFar));
  }
  /** Keep the newest text in view, unless the person has scrolled up to read. */
  follow() {
    const scroller = this.chat.parentElement;
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80) scroller.scrollTop = scroller.scrollHeight;
  }
  dropDraft() { this.reveal?.stop(); this.draft?.remove(); this.draft = this.reveal = null; this.draftSoFar = ''; }
  /** The model's reasoning, when it sends any: one quiet line per turn, opened to read it. */
  think(text) {
    if (!this.thinking) {
      const box = document.createElement('details'); box.className = 'thinking';
      const summary = document.createElement('summary'), body = document.createElement('div');
      body.className = 'thinking-body'; box.append(summary, body);
      if (this.draft) this.chat.insertBefore(box, this.draft); else this.chat.append(box);
      this.thinking = { summary, body, since: 0, spent: 0 };
    }
    const t = this.thinking;
    if (!t.since) { t.since = performance.now(); t.summary.textContent = 'Thinking…'; if (t.body.textContent) t.body.append('\n\n'); }
    t.body.append(text);
  }
  /** The reasoning has stopped (the answer or a tool began): say for how long it went on. */
  /** A quiet shimmer while the assistant works; terminal status replaces it when finished. */
  loading(on) {
    const line = this.progress; if (!line || line.querySelector('.assistant-task-work') || on === Object.hasOwn(line.dataset, 'loading')) return;
    if (on) {
      line.dataset.loading = line.textContent; line.setAttribute('aria-label', 'Thinking');
      const bar = document.createElement('span'); bar.className = 'msg-loading'; line.replaceChildren(bar);
    } else { line.textContent = line.dataset.loading; delete line.dataset.loading; line.removeAttribute('aria-label'); }
  }
  thought() {
    const t = this.thinking; if (!t?.since) return;
    t.spent += performance.now() - t.since; t.since = 0;
    t.summary.textContent = `Thought for ${Math.max(1, Math.round(t.spent / 1000))}s`;
  }
  answer(event) {
    // A draft becomes the answer in place, once the reveal has caught up, so nothing jumps.
    const el = this.draft || this.bubble('assistant', ''), reveal = this.reveal;
    this.draft = this.reveal = null;
    if (reveal) reveal.settled().then(() => this.render(el, event)); else this.render(el, event);
  }
  render(el, event) {
    el.replaceChildren(); el.classList.remove('md'); delete el.dataset.draft; el.removeAttribute('aria-busy');
    if (event.supported === false) {
      // Not an answer: the turn stopped. Shown as the app speaking, never as the model.
      el.dataset.from = 'system'; el.textContent = event.text; this.failure = null; return;
    }
    const sources = event.sources || [];
    const { parts } = citedParts(event.text, sources);
    const open = source => /^https?:/.test(source.path) ? null : this.openSource(source);
    // The answer as Markdown (chatMarkdown.js), each citation riding through as a token to its mark.
    const cited = parts.filter(p => typeof p !== 'string');
    const cite = i => {
      const part = cited[i], source = sources.find(s => s.id === part.id);
      const mark = document.createElement('sup'); mark.className = 'cite'; mark.textContent = part.n;
      mark.title = `${source.path}:${source.start_line}–${source.end_line}`;
      if (!/^https?:/.test(source.path)) { mark.tabIndex = 0; mark.setAttribute('role', 'link'); mark.addEventListener('click', () => open(source)); }
      return mark;
    };
    let n = 0;
    this.paint(el, parts.map(p => typeof p === 'string' ? p : citeToken(n++)).join(''), { cite });
    if (event.synthetic) { const label = document.createElement('small'); label.textContent = 'Synthetic demonstration'; el.prepend(label); }
    if (sources.length) {
      const list = document.createElement('div'); list.className = 'sources';
      sources.forEach((source, i) => {
        const label = `${i + 1}  ${source.path}:${source.start_line}–${source.end_line}`;
        if (!/^https?:/.test(source.path)) list.append(button(label, () => this.openSource(source)));
        else { const a = document.createElement('a'); a.textContent = label; a.href = source.path; a.target = '_blank'; a.rel = 'noreferrer'; list.append(a); }
      });
      el.append(list);
    }
  }
  paint(el, text, options = {}) {
    const parts = responseParts(text);
    if (!parts.some(part => part.ui !== undefined)) return renderMarkdown(el, closeDangling(text), options);
    const cached = new Map([...el.querySelectorAll(':scope > .assistant-ui[data-ui-key]')].map(n => [n.dataset.uiKey, n]));
    el.replaceChildren(); el.classList.add('md');
    for (const part of parts) {
      if (part.ui !== undefined) {
        const key = `${part.complete ? '1' : '0'}:${part.ui}`;
        el.append(cached.get(key) || renderUI(part.ui, { complete: part.complete,
          followUp: prompt => { if (!this.busy) { this.prompt.value = prompt; this.syncAction(); this.prompt.focus(); } } }));
      } else {
        const prose = document.createElement('div');
        renderMarkdown(prose, closeDangling(part.text), options); el.append(prose);
      }
    }
  }
  proposal(event) { renderProposal.call(this, event); }
  bubble(from, text) {
    const el = document.createElement('div'); el.className = 'msg'; el.dataset.from = from; el.textContent = text;
    this.chat.append(el); this.chat.parentElement.scrollTop = this.chat.parentElement.scrollHeight; return el;
  }
}
