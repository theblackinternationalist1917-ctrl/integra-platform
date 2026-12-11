/*
 * Review: a ledger you check off.
 *
 * Three lenses, each a line in a register with a small diamond at its right — checked, it fills.
 * A tally in the head counts them, the way a folio counts its entries; nothing is typed. The scope
 * is one of two words underneath, and only one of them exists when no note is open.
 *
 * The register's rule comes from the note page too: a hairline over a hairline, the double rule a
 * ledger draws under its head.
 */
import { chrome, run, commit, make } from './startChrome.js';

export const LENSES = [
  ['unfinished', 'What is unfinished', 'It stops mid-thought, or promises what it does not keep.'],
  ['thin', 'What is thin', 'Claims with nothing under them, and passages that repeat themselves.'],
  ['next', 'What is next', 'The two or three moves that would advance it, in order.'],
];

const ASK = {
  unfinished: 'what is unfinished — sections that stop mid-thought, open questions, promises the note makes and does not keep',
  thin: 'what is thin — claims with nothing under them, assertions that name no source, passages that repeat themselves',
  next: 'what comes next — the two or three moves that would advance it most, in the order you would make them',
};

export function registerPrompt({ path, scope, lenses = [] } = {}) {
  const asks = lenses.map(key => ASK[key]).filter(Boolean);
  if (!asks.length) return '';
  const where = scope === 'note' && path
    ? `"${path}", the note I have open`
    : 'my vault — the notes themselves, not the app';
  return `Review ${where}. Read it closely and report a short register, as ruled lines rather than prose:`
    + ` ${asks.join('; ')}. Then name the one next action you would take, and offer one scheduled task or`
    + ' reminder that would complement the work — offer it, do not set it.';
}

export function reviewStart(ctx, actions) {
  const tally = make('span', 'register-tally');
  tally.setAttribute('aria-live', 'polite');
  const { root, heading } = chrome('Review', 'What should it read?', actions, tally);

  const register = make('div', 'register');
  register.setAttribute('role', 'group');
  register.setAttribute('aria-label', 'What to look at');
  let lenses = LENSES.map(([key]) => key);
  const rows = LENSES.map(([key, name, detail]) => {
    const row = make('button', 'register-row');
    row.setAttribute('role', 'switch');
    row.setAttribute('aria-checked', 'true');
    row.classList.add('is-on');
    row.dataset.lens = key;
    const words = make('span', 'register-words');
    words.append(make('span', 'register-name', name), make('span', 'register-detail', detail));
    const mark = make('span', 'register-mark');
    mark.setAttribute('aria-hidden', 'true');
    mark.append(make('i', ''));
    row.append(words, mark);
    row.addEventListener('click', () => {
      const on = !row.classList.contains('is-on');
      row.classList.toggle('is-on', on);
      row.setAttribute('aria-checked', String(on));
      // Kept in LENSES' order however the rows were clicked, so the register reads the same way.
      lenses = LENSES.map(([entry]) => entry)
        .filter(entry => (entry === key ? on : lenses.includes(entry)));
      count();
    });
    register.append(row);
    return row;
  });

  let scope = ctx.path ? 'note' : 'vault';
  const scopes = make('div', 'register-scope');
  scopes.setAttribute('role', 'radiogroup');
  scopes.setAttribute('aria-label', 'Where to look');
  const mode = make('span', 'register-scope-where', 'Reading');
  scopes.append(mode);
  const options = [['note', 'This note'], ['vault', 'The vault']].map(([key, text]) => {
    const option = make('button', 'register-scope-option', text);
    option.setAttribute('role', 'radio');
    option.dataset.scope = key;
    // Nothing on screen to read: the vault is the only scope that means anything.
    if (key === 'note' && !ctx.path) option.hidden = true;
    else {
      option.setAttribute('aria-checked', String(key === scope));
      option.classList.toggle('is-on', key === scope);
    }
    option.addEventListener('click', () => {
      scope = key;
      for (const other of options) {
        const on = other.dataset.scope === key;
        other.setAttribute('aria-checked', String(on));
        other.classList.toggle('is-on', on);
      }
    });
    scopes.append(option);
    return option;
  });

  const hint = make('p', 'start-hint');
  hint.textContent = 'It ends with one next action, and one reminder it offers to set — never sets quietly.';
  const go = run('Review');

  function count() {
    const chosen = lenses.length;
    tally.textContent = chosen ? `${chosen} of ${LENSES.length}` : 'Nothing chosen';
    go.disabled = !chosen;
  }
  go.addEventListener('click', () => {
    // The three lenses stay on the surface; the receipt says what was reviewed and where.
    const where = scope === 'note' ? (ctx.title || ctx.path) : 'the vault';
    commit(go, registerPrompt({ path: ctx.path, scope, lenses }), actions, `Review · ${where}`);
  });
  count();

  root.append(register, scopes, hint, go);
  return { root, heading, go, rows, options };
}
