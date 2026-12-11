/*
 * The drawings Integra knows, and what each one may stand for.
 *
 * A figure is only worth its place when its mechanism IS the idea: a balance levels when weight ×
 * distance agree, so it can show a ratio or an equation — it cannot show "two sides of a debate",
 * which has no weights. Every figure names one of its kind's `uses`; the writer is told the uses
 * and the `never` list (the misuses models reach for), and a second reading judges each figure
 * against the lesson around it (courseWriter.js) before a course is kept. When no kind fits a
 * lesson, the lesson has no figure: reading and checks teach it better than a borrowed picture.
 *
 * This list is the one source: the writer's prompt is built from it (catalogText), and figureSpec
 * refuses a `use` that is not on it.
 */

export const FIGURE_KINDS = {
  balance: {
    what: 'a beam balance: two pans hung from notches on a beam; the beam levels when weight × notch is equal on both sides',
    uses: ['ratio', 'proportion', 'equation', 'inverse proportion', 'lever and torque', 'equivalence of measured quantities'],
    never: 'opinions, arguments, pros and cons, political forces, anything without two measured quantities of the same kind',
    fields: '"left", "right" (weights, 0–12), optional "leftArm", "rightArm" (notches 1–6, default 4), "unit" (e.g. kg), "leftLabel", "rightLabel" (≤18 chars, plain names; explain any variable in the lesson)',
  },
  tank: {
    what: 'a tank filled by a tap and emptied by a drain; its level is a stock, the streams are flows',
    uses: ['stock and flow', 'accumulation over time', 'net rate of change', 'inventory', 'population change', 'savings and debt'],
    never: 'feelings, knowledge, influence, anything not measured as an amount that flows in and out',
    fields: '"level" (the amount in it), "capacity" (a number), optional "inflow", "outflow" (rates), "label"',
  },
  plot: {
    what: 'a graph board: up to three curves y = f(x), and a carriage marking one x',
    uses: ['function of one variable', 'relationship between two measured quantities', 'growth or decay', 'rate and slope', 'supply and demand curves', 'distribution'],
    never: 'qualities without numbers, rankings without a scale, made-up curves to suggest a trend the material does not quantify',
    fields: '"x" and "y" ({"min","max","label"}), "curves": 1–3 of {"formula" in x, "label" (≤18 chars), "tone": "accent"|"gold"|"ink"}, optional "marker" (an x)',
  },
  timeline: {
    what: 'a ruler with events standing on it as flagged pins, and a carriage marking one moment',
    uses: ['chronology', 'sequence of dated events', 'durations and intervals', 'eras and periods', 'doubling or half-life times'],
    never: 'steps without dates or order in time, arguments, causes drawn as if they were dates',
    fields: '"from" (the left end), "to" (the right end), "unit", "events": 1–12 of {"at" (a number in the range), "label" (≤18 chars)}, optional "cursor" (a moment). Time runs left to right: for dates counted back ("million years ago"), put the oldest first, e.g. "from": 450, "to": 0',
  },
  cycle: {
    what: 'a circular track with stations; a carriage travels round it and each station can hold an amount, shown as a column',
    uses: ['cycle of stages', 'circuit of matter or money', 'feedback loop', 'life cycle', 'repeating process'],
    never: 'a one-way sequence that does not return to its start, a list of unrelated items, a hierarchy',
    fields: '"stations": 3–8 of {"label" (≤18 chars), optional "amount" (a formula, ≥ 0)}, optional "marker" (station index, fractions between), "unit"',
  },
  tree: {
    what: 'a branching diagram against an axis: each branch starts where it splits from its parent and may end; a cursor line marks one point on the axis',
    uses: ['phylogeny and common descent', 'classification and taxonomy', 'lineage', 'derivation of forms from earlier forms'],
    never: 'organisation charts of opinions, a list of topics, causes and effects, anything without real parent–child descent',
    fields: '"from", "to", "unit", "nodes": 2–24 of {"key" (short), "label" (≤18 chars), "parent" (a key, or null for the one root), "at" (where it splits), optional "end" (where it ends)}, optional "cursor"',
  },
  strata: {
    what: 'a cutaway column of layers stacked bottom to top beside a scale, with a marker at one height',
    uses: ['rock and sediment strata', 'soil horizons', 'layers of the atmosphere or ocean', 'superposition and relative dating', 'composition of a whole by its parts'],
    never: 'social classes or hierarchies of people, importance or rank, steps of an argument',
    fields: '"layers": 2–10 of {"label" (≤18 chars), "thickness" (a formula, > 0), optional "tone": "light"|"mid"|"dark"} from the bottom up, optional "marker" (a height), "unit"',
  },
};

export const KINDS = Object.keys(FIGURE_KINDS);

/** The catalogue as the writer reads it. */
export function catalogText() {
  return Object.entries(FIGURE_KINDS).map(([kind, k]) =>
    `- "${kind}": ${k.what}.\n  Fields: ${k.fields}.\n  "use" must be one of: ${k.uses.map((u) => `"${u}"`).join(', ')}.\n  Never for: ${k.never}.`).join('\n');
}
