/*
 * The three starts the empty conversation offers, by name.
 *
 * Each is a surface of its own — a length ladder, a calendar, a register — built by its own
 * module, so one start can be read without the other two. This file is only the way in.
 */
import { digestStart } from './startDigest.js';
import { planStart } from './startPlan.js';
import { reviewStart } from './startRegister.js';

const CARDS = { summarize: digestStart, plan: planStart, review: reviewStart };

/**
 * `ctx`: what is on screen now, read once when the surface opens. `actions`: `send` and `back`.
 * `context`: read again at the commit, for the start that needs the note as it is at that moment.
 */
export function startSurface(name, ctx, actions, context) {
  const build = CARDS[name];
  if (!build) throw new Error(`Unknown start: ${name}`);
  const view = build(ctx || {}, actions, context);
  view.root.dataset.start = name;
  return view;
}
