/*
 * Summarize: how much of the note, chosen as a length rather than typed as an instruction.
 *
 * The ladder draws the answer before it exists — one rule, three rules, six — so the choice is
 * made by looking at what you will get, not by reading a label. The diamond at the row's end is
 * the same ornament as the welcome's, used here as a radio mark.
 *
 * The note is read again at the click, so what is summarized is the file open at that moment;
 * when nothing is open the turn asks which note was meant instead of guessing.
 */
import { chrome, walk, run, commit, make } from './startChrome.js';

export const DEPTHS = [
  ['line', 'A line', '~15 words', 1],
  ['paragraph', 'A paragraph', '~120 words', 3],
  ['argument', 'The whole argument', '~400 words', 6],
];

const ASK = {
  line: 'one sentence, about fifteen words — the single thing it says',
  paragraph: 'one paragraph, about a hundred words — the claim and the support under it',
  argument: 'its whole argument, about four hundred words, in the order the note makes it, keeping its own terms',
};

export function digestPrompt({ path, depth, quotes } = {}) {
  const ask = ASK[depth] || ASK.paragraph;
  const voice = quotes
    ? 'Quote its own words where the phrasing is what matters'
    : 'Paraphrase throughout; quote nothing';
  if (!path) {
    return `Ask me which note to summarize — list the notes you can read, and do not guess.`
      + ` Then summarize the one I name in ${ask}. ${voice}, and cite the line each claim comes from.`;
  }
  return `Summarize "${path}", the note I have open, in ${ask}.`
    + ` ${voice}, and cite the line each claim comes from.`;
}

/** The chosen length's rules redraw, so the choice is felt as well as marked. */
function pulse(glyph) {
  for (const rule of glyph.children) {
    rule.style.animation = 'none';
    void rule.offsetWidth;
    rule.style.animation = '';
  }
}

export function digestStart(ctx, actions, context) {
  const { root, heading } = chrome('Summarize', 'How much of it?', actions);
  const named = make('p', 'start-hint');
  named.textContent = ctx.path
    ? `“${ctx.title || ctx.path}” — the note on screen, cited to its lines.`
    : 'No note is open. Choose a length, and it will ask which note you meant.';
  root.append(named);

  const ladder = make('div', 'digest-ladder');
  ladder.setAttribute('role', 'radiogroup');
  ladder.setAttribute('aria-label', 'How much of the note');
  let depth = 'paragraph';
  const choices = DEPTHS.map(([key, name, size, rules]) => {
    const option = make('button', 'digest-option');
    option.setAttribute('role', 'radio');
    option.dataset.depth = key;
    const glyph = make('span', 'digest-glyph');
    glyph.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < rules; i++) glyph.append(make('i', ''));
    const words = make('span', 'digest-words');
    words.append(make('span', 'digest-name', name), make('span', 'digest-size', size));
    const mark = make('span', 'digest-mark');
    mark.setAttribute('aria-hidden', 'true');
    mark.append(make('i', ''));
    option.append(glyph, words, mark);
    option.addEventListener('click', () => {
      depth = key;
      for (const other of choices) {
        const on = other.dataset.depth === key;
        other.setAttribute('aria-checked', String(on));
        other.classList.toggle('is-on', on);
      }
      pulse(glyph);
    });
    ladder.append(option);
    return option;
  });
  choices[1].setAttribute('aria-checked', 'true');
  choices[1].classList.add('is-on');
  walk(ladder, choices, (key, here) => ({
    ArrowDown: here + 1, ArrowUp: here - 1, Home: 0, End: choices.length - 1,
  }[key]));
  root.append(ladder);

  let quotes = true;
  const quote = make('button', 'digest-quote');
  quote.setAttribute('role', 'switch');
  quote.setAttribute('aria-checked', 'true');
  quote.classList.add('is-on');
  const label = make('span', 'digest-quote-label', 'Quoted lines');
  const quoteMark = make('span', 'digest-quote-mark');
  quoteMark.setAttribute('aria-hidden', 'true');
  quoteMark.append(make('i', ''));
  quote.append(label, quoteMark);
  quote.addEventListener('click', () => {
    quotes = !quotes;
    quote.setAttribute('aria-checked', String(quotes));
    quote.classList.toggle('is-on', quotes);
    label.textContent = quotes ? 'Quoted lines' : 'Paraphrased';
  });
  root.append(quote);

  const go = run('Summarize');
  go.addEventListener('click', async () => {
    const fresh = context ? (await context().catch(() => ({}))) || {} : {};
    const path = fresh.path || ctx.path;
    // The transcript gets the choice, not the instruction: "Summarize · Reading list".
    commit(go, digestPrompt({ path, depth, quotes }), actions,
      `Summarize · ${fresh.title || ctx.title || path || 'the note you name'}`);
  });
  root.append(go);
  return { root, heading, go };
}
