/*
 * Sequential research, in the conversation.
 *
 * Research is a mode of the composer, the way deep research is in other assistants: choose it
 * from the +, type what the research should resolve, optionally attach notes alongside internet sources, send. The
 * run then lives in the chat as a card: one line saying what it is doing, Stop, and when it is done
 * the report with its sources numbered. Typing while it works steers it. Which model it runs on and
 * how long it may go are Settings → Model roles, not controls on the card. Earlier runs are listed
 * in AI activity, and opening one brings its card back into the chat.
 *
 * The rail's marks are the welcome's diamond: hollow while waiting, filled sand when done, the
 * accent while it runs, and outlined in the warning colour when it needs the person.
 */

import { renderMarkdown } from './chatMarkdown.js';

const STATES = {
  queued: 'Waiting', running: 'Running', completed: 'Done', failed: 'Failed', needs_input: 'Needs you',
  paused: 'Paused', interrupted: 'Interrupted', budget_exhausted: 'Limit reached', cancelled: 'Cancelled',
  incomplete: 'Incomplete', waiting_for_review: 'Waiting for review',
};
export const said = state => STATES[state] || String(state).replaceAll('_', ' ');
const ended = state => ['completed', 'cancelled'].includes(state);
/** What a running step is doing, in a person's words. */
const DOING = { extract: 'Reading sources', assess: 'Checking claims', draft: 'Writing the report' };

const STEPS = [
  ['extract', 'Source findings', 'Extract the source findings relevant to the objective.'],
  ['assess', 'Checks and uncertainties', 'Check the findings for contradictions, omissions and uncertainty against internet sources and any attached notes.'],
  ['draft', 'Research draft', 'Write a useful draft answering the objective, preserving unresolved questions.'],
];
/** The workflow the engine runs for an objective over these notes: findings, then checks, then a draft. */
export function researchDefinition(objective, inputs, budget = {}) {
  const orders = STEPS.map(([id, artifact, question], i) => ({ id, question, rationale: question, inputs,
    depends_on: i ? [STEPS[i - 1][0]] : [], criteria: { artifact } }));
  return { objective, orders, budget };
}

function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  if (tag === 'button') el.type = 'button';
  return el;
}

/** A diamond per assignment on a hairline: a run's shape at a glance (also used by AI activity). */
export function researchTrack(states) {
  const el = node('span', 'research-track'); el.setAttribute('aria-hidden', 'true');
  for (const state of states) el.append(node('i', `is-${state}`));
  return el;
}

export function assistantResearch(assistant) {
  const api = assistant.api;
  const cards = new Map();                 // workflow id -> { root, refresh }

  function card(id) {
    const root = node('div', 'msg research-card'); root.dataset.from = 'research'; root.dataset.workflowId = id;
    let version = 0, showSteps = false;
    const act = (text, run, className = 'research-act') => {
      const b = node('button', className, text);
      b.onclick = async () => {
        b.disabled = true;
        try { await run(); } catch (e) { assistant.bubble('system', e.message); }
        finally { b.disabled = false; }
      };
      return b;
    };

    async function refresh() {
      const mine = ++version;
      const { workflow } = await api.workflow(id);
      if (mine !== version || !root.isConnected && cards.get(id)?.root !== root) return;
      if (!workflow) { root.replaceChildren(node('p', 'research-error', 'This research run is no longer in this vault.')); return; }
      entry.workflow = workflow;
      const live = !ended(workflow.state) && workflow.desired !== 'cancel';
      const orders = workflow.orders;
      const current = orders.find(o => o.state !== 'completed');
      const report = [...orders].reverse().find(o => o.result?.artifact);

      // One line: what it is doing now, or how it ended, and the one control that fits.
      const head = node('header', 'research-head');
      const title = node('span', 'research-title');
      const doing = workflow.state === 'running' && current ? `${DOING[current.id] || current.criteria?.artifact || 'Working'}…` : said(workflow.state);
      title.append(node('span', 'research-kicker', 'Research'), researchTrack(orders.map(o => o.state)),
        node('span', `research-state is-${workflow.state}`, doing));
      head.append(title);
      if (live) {
        const controls = node('span', 'research-controls');
        if (workflow.state === 'budget_exhausted') {
          const step = workflow.budget?.max_requests;
          if (step) controls.append(act(`Allow ${step} more requests`, async () => {
            await api.controlWorkflow(id, 'budget', 'More requests allowed by the person', { ...workflow.budget, max_requests: (workflow.usage?.requests || step) + step });
            await api.runWorkflow(id); await refresh();
          }));
        } else if (workflow.state !== 'running' && workflow.state !== 'queued') {
          controls.append(act('Continue', async () => { await api.runWorkflow(id); await refresh(); }));
        }
        controls.append(act('Stop', async () => { await api.controlWorkflow(id, 'cancel', 'Stopped by the person'); await refresh(); }, 'research-act is-quiet'));
        head.append(controls);
      }
      const objective = node('p', 'research-objective', workflow.objective);
      objective.title = 'Show all';
      objective.onclick = () => objective.classList.toggle('is-whole');
      const parts = [head, objective];
      if (workflow.error) parts.push(node('p', 'research-error', workflow.error));
      if (live && workflow.state === 'running') parts.push(node('p', 'research-note', 'Type below to steer it while it works.'));

      if (report && (!live || report === orders.at(-1))) parts.push(...reportView(report, orders));
      const steps = node('details', 'research-steps');
      steps.open = showSteps; steps.ontoggle = () => { showSteps = steps.open; };
      steps.append(node('summary', '', 'How it got here'));
      for (const order of orders) steps.append(step(order));
      if (orders.some(o => o.result)) parts.push(steps);

      const usage = workflow.usage || {};
      const tokens = (usage.input_tokens || 0) + (usage.output_tokens || 0);
      parts.push(node('footer', 'research-foot research-usage', `${usage.requests || 0} requests · ${tokens.toLocaleString()} tokens`));
      root.replaceChildren(...parts);
    }

    /** The answer: the last draft, its sources numbered across the run, and what is still open. */
    function reportView(order, orders) {
      const content = order.result.artifact.content;
      const draft = node('div', 'research-draft');
      renderMarkdown(draft, content);
      draft.dataset.markdown = content; draft.tabIndex = 0;
      draft.setAttribute('aria-label', 'Research report');
      const sources = [], seen = new Set();
      for (const o of orders) for (const e of o.result?.evidence || []) {
        const key = `${e.path}\n${e.quote}`; if (!seen.has(key)) { seen.add(key); sources.push(e); }
      }
      const tools = node('div', 'research-draft-tools');
      const status = node('div', 'research-note'); status.setAttribute('role', 'status');
      tools.append(act('Save as note', async () => {
        const name = (entry.workflow.objective.split('\n')[0].replace(/[\\/:*?"<>|#^[\]]/g, '').trim().slice(0, 60) || 'Research');
        const body = `# ${name}\n\n${content}\n` + (sources.length ? `\n## Sources\n\n${sources.map((e, i) => `${i + 1}. ${/^https?:/.test(e.path) ? e.path : `[[${e.path.replace(/\.md$/, '')}]]`} — “${e.quote}”`).join('\n')}\n` : '');
        for (let n = 1; n < 50; n++) {
          const path = `Research/${name}${n > 1 ? ` ${n}` : ''}.md`;
          try { await window.integra.vault.create(path, body); status.textContent = `Saved to ${path}`; await assistant.openSource?.({ path }); return; }
          catch (e) { if (!/exist/i.test(e.message)) throw e; }
        }
        throw new Error('Could not find a free name under Research/');
      }, 'research-act'), act('Copy', () => navigator.clipboard.writeText(content), 'research-act is-quiet'));
      if (api.checkWorkflow) tools.append(act('Check sources', async () => {
        status.textContent = 'Reading the report against its sources…';
        try {
          const value = (await api.checkWorkflow(id, order.id)).report;
          status.replaceChildren(node('p', '', value.note || 'No source check report returned. This is not a pass.'));
          for (const row of value.unsupported || []) status.append(node('p', '', `${row.title}: ${row.reason}`));
        } catch (e) { status.textContent = `Source check unavailable: ${e.message}. The report was not checked.`; }
      }, 'research-act is-quiet'));
      const out = [draft, tools, status];
      if (sources.length) {
        const list = node('ol', 'research-sources');
        for (const e of sources) {
          const item = node('li', 'research-source');
          const web = /^https?:\/\//.test(e.path);
          const link = node(web ? 'a' : 'button', 'research-source-path', e.path);
          if (web) { link.href = e.path; link.target = '_blank'; link.rel = 'noopener noreferrer'; }
          else link.onclick = () => assistant.openSource?.({ path: e.path });
          item.append(link, node('blockquote', '', e.quote));
          list.append(item);
        }
        out.push(node('span', 'research-kicker', `Sources (${sources.length})`), list);
      }
      const open = order.result.uncertainties || [];
      if (open.length) {
        const ul = node('ul', 'research-open');
        for (const q of open) ul.append(node('li', '', q));
        out.push(node('span', 'research-kicker', 'Still open'), ul);
      }
      return out;
    }

    function step(order) {
      const box = node('div', `research-step is-${order.state}`);
      box.dataset.orderId = order.id;
      box.append(node('strong', 'research-step-title', `${order.criteria?.artifact || order.id} · ${said(order.state)}`));
      if (order.result?.artifact) {
        const draft = node('div', 'research-draft');
        renderMarkdown(draft, order.result.artifact.content);
        draft.dataset.markdown = order.result.artifact.content;
        box.append(draft);
      }
      return box;
    }

    const entry = { root, refresh, workflow: null };
    return entry;
  }

  /** A message typed while a run works steers it: it is added to the next unfinished step, and the run carries on. */
  async function steer(text) {
    const live = [...cards.values()].find(e => e.root.isConnected && e.workflow && !ended(e.workflow.state) && e.workflow.desired !== 'cancel');
    const order = live?.workflow.orders.find(o => o.state !== 'completed');
    if (!order) return false;
    assistant.bubble('you', text);
    assistant.prompt.value = ''; assistant.syncAction();
    const id = live.root.dataset.workflowId;
    try {
      await api.controlWorkflow(id, 'revise', 'Steered from the chat', { order_id: order.id, question: `${order.question}\n\nThe person adds: ${text}` });
      await api.runWorkflow(id).catch(() => {});
      await live.refresh();
    } catch (e) { assistant.bubble('system', e.message); }
    return true;
  }

  /** The run's card in the chat: the one already there, or a new one at the end. */
  async function openResearch(id) {
    let entry = cards.get(id);
    if (!entry || !entry.root.isConnected) {
      entry = card(id); cards.set(id, entry);
      assistant.chat.append(entry.root);
    }
    await entry.refresh();
    entry.root.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return entry.root;
  }

  /** Research mode's send: the message is the objective, the notes are what it reads. */
  async function startResearch(objective, notes = []) {
    const text = objective.trim();
    if (!text) return false;
    return assistant.send(text, { taskKind: 'research', taskNotes: notes });
  }

  api.onEvent(event => {
    if (event.type === 'reset' && !event.reconnect) cards.clear();
    if (event.type !== 'workflow_progress') return;
    const entry = event.workflow_id ? cards.get(event.workflow_id) : null;
    const targets = entry ? [entry] : event.workflow_id ? [] : [...cards.values()];
    for (const t of targets) if (t.root.isConnected) t.refresh().catch(e => assistant.bubble('system', e.message));
    if (event.error && !entry) assistant.bubble('system', event.error);
  });

  Object.assign(assistant, { openResearch, startResearch, steerResearch: steer });
}
