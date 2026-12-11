/*
 * What the three starts share: the surface frame, the commit, and the two markup helpers.
 *
 * A start is a surface of its own, opened by a row on the welcome page and closed by the line at
 * its top. Each one names a capability the engine really has.
 */

export const make = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (tag === 'button') node.type = 'button';
  return node;
};

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

/** A date as the app says one out loud: "Sunday 25 October". */
export const say = date => `${DAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]}`;
export const monthName = index => MONTHS[index];

/** The frame every start wears: the way back, the one-word kicker, and the question itself. */
export function chrome(label, title, actions, aside) {
  const root = make('section', 'assistant-start');
  const back = make('button', 'start-back', '← Ways to start');
  back.addEventListener('click', () => actions.back());
  const head = make('div', 'start-head');
  const kicker = make('p', 'start-kicker', label);
  head.append(kicker);
  if (aside) head.append(aside);
  const heading = make('h2', 'start-title', title);
  heading.tabIndex = -1;                    // focus lands here when the surface opens
  root.append(back, head, heading);
  return { root, heading, kicker };
}

/** A group of `role="radio"` buttons is walked with the arrow keys, as the platform expects. */
export function walk(group, buttons, keys) {
  group.addEventListener('keydown', event => {
    const here = buttons.indexOf(document.activeElement);
    const step = keys(event.key, here, buttons.length);
    if (here < 0 || step === undefined) return;
    event.preventDefault();
    buttons[Math.max(0, Math.min(buttons.length - 1, step))].focus();
  });
}

export function run(label) {
  const button = make('button', 'start-run');
  const arrow = make('span', 'start-run-go', '→');
  arrow.setAttribute('aria-hidden', 'true');
  button.append(make('span', '', label), arrow);
  return button;
}

/** Commit, once: the button is dead while its turn is being started, and alive again after.
 * `receipt` is what the transcript shows in place of the request — the choice, not the prompt. */
export async function commit(button, text, actions, receipt) {
  if (button.disabled || !text) return;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try { await actions.send(text, receipt); }
  catch { /* send() reports its own failures in the transcript */ }
  finally { button.disabled = false; button.removeAttribute('aria-busy'); }
}
