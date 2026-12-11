/*
 * The empty conversation, and its three starts.
 *
 * Each row opens an interaction of its own (assistantStarts.js) rather than sending a sentence:
 * a length ladder for a digest, a horizon axis for a plan, a register for a review. The surface
 * takes the welcome's place, keeps the page's ornament at its head, and carries its own way back.
 *
 * A row's text is never a prompt any more. That is the point of the split: the app asks for what
 * it needs to know first — how much, how far, which lenses — and the message is composed from the
 * answers, so the person does not type what the app could have asked.
 *
 * The ornament is the note page's own — hairline, dot, hollow diamond, dot, hairline — and the
 * welcome is centred on it, the way a note's title page is. The three starts are one ruled band
 * cut into equal thirds rather than a list running to the far edge: they are three peers, and a
 * band says so; each carries a small diamond that fills when it is the one you are on.
 */
import { startSurface } from './assistantStarts.js';

const STARTS = [
  ['Summarize', 'summarize'],
  ['Plan', 'plan'],
  ['Review', 'review'],
];

export function assistantWelcome(chat, actions) {
  const welcome = document.createElement('section'); welcome.className = 'assistant-welcome';
  const mark = document.createElement('span'); mark.className = 'assistant-welcome-mark';
  mark.setAttribute('aria-hidden', 'true');
  mark.append(document.createElement('b'), document.createElement('i'), document.createElement('b'));
  const title = document.createElement('h2'); title.textContent = 'What are we working on?';
  const hint = document.createElement('p');
  hint.textContent = 'Explore your notes, make connections, or turn an idea into a plan.';
  const starts = document.createElement('div'); starts.className = 'assistant-suggestions';
  starts.setAttribute('role', 'group'); starts.setAttribute('aria-label', 'Ways to start');

  // Shown from the ornament, kept while the pointer is on the welcome (assistantUI.css).
  mark.addEventListener('pointerenter', () => welcome.classList.add('is-revealed'));
  welcome.addEventListener('pointerleave', () => welcome.classList.remove('is-revealed'));

  let open = null;

  const rows = (focus) => {
    const was = focus === undefined ? null : focus;
    welcome.replaceChildren(mark, title, hint, starts);
    open = null;
    if (was) was.focus();
  };

  async function show(name, from) {
    if (open === name) return;
    // Read at the moment the row is chosen, so the surface names the note that is open now.
    const ctx = (await actions.context().catch(() => ({}))) || {};
    if (open) return;                                    // two rows clicked in the same beat
    const view = startSurface(name, ctx, { ...actions, back: () => rows(from) }, actions.context);
    welcome.replaceChildren(view.root);
    open = name;
    view.heading.focus();
  }

  for (const [label, name] of STARTS) {
    const button = document.createElement('button'); button.type = 'button';
    const word = document.createElement('strong'); word.textContent = label;
    const arrow = document.createElement('span'); arrow.className = 'assistant-suggestion-go';
    arrow.setAttribute('aria-hidden', 'true');
    button.append(arrow, word);
    button.addEventListener('click', () => { show(name, button).catch(() => {}); });
    starts.append(button);
  }

  // The panel clearing its transcript is the conversation ending: the next one starts at the rows,
  // not at whichever surface the last one was left on. assistant.js dispatches this when it clears.
  chat.addEventListener('assistant-cleared', () => rows());
  rows();
  chat.before(welcome);
}
