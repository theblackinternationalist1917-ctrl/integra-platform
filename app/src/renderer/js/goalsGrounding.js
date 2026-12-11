/*
 * A plan's source-grounding report, as the person reading it. The engine's `goals.source_check`
 * (`integra_runtime/grounding.py`) reads each goal's `detail` against the material the plan was
 * written from and reports the goals the sources do not ground. Its strongest favourable status is
 * `no_unsupported_found` — "the goals read did not contradict the sources" — and it is never spelled
 * `verified`, so this module shows the finding as a question, keeps the engine's words when the
 * reading was bounded or untied (sources read in part, left out, empty, or carrying no revision),
 * and says nothing when the check is quiet and whole. `unchecked` (the local entailment model was
 * not available) is shown too: a check that could not run must not read as one that passed.
 */

import { el, plainError } from './goalsKit.js';

/** How many goals the notice lists before it counts the rest. */
const SHOWN = 6;

/**
 * The report to show when the check could not be asked at all — the request failed. Silence is the
 * wrong answer here: `null` already means "the check was not asked" (a plan with no material, which
 * has nothing to read against), so a failed request that is swallowed into `null` reads as a quiet
 * check. Measured 2026-10-17 (gate review-20261017T040053Z.md, blocking): `.catch(() => null)` made
 * an engine failure, an unsupported op and a timeout all read as "the sources ground every goal".
 */
export function uncheckedReport(error) {
  const why = error ? `: ${plainError(error)}` : '';
  return {
    status: 'unchecked',
    note: `The plan could not be read against its material${why}, so the goals were not checked. This is not a pass.`,
  };
}

/** The report's finding in one line for a flash, or '' when there is nothing to say. */
export function groundingLine(report) {
  if (!report || report.status === 'no_unsupported_found') return '';
  if (report.status === 'unresolved') {
    const n = report.unsupported?.length || 0;
    return `${n} goal${n === 1 ? '' : 's'} the sources do not ground`;
  }
  if (report.status === 'unchecked') return report.note || 'The goals were not read against the sources';
  return '';
}

/**
 * The provenance facts the engine fronted in its note (the `_scope` sentences in
 * `grounding.py`): a source read in part, given no room, carrying no text, or with no revision.
 * A favourable status with these facts is not a full pass — the reading was bounded — so the
 * engine's words are shown rather than swallowed as "quiet".
 */
function scopeFacts(report) {
  return (report.provenance || []).filter((p) => p && (
    p.truncated || p.empty || !p.read || !p.revision));
}

/** The report as notice nodes — the engine's own words and the goals — or none when it is quiet. */
export function groundingNotice(report) {
  if (!report) return [];
  if (report.status === 'no_unsupported_found') {
    return scopeFacts(report).length ? [el('p', 'g-hint', report.note)] : [];
  }
  if (report.status === 'unchecked') {
    return [el('p', 'g-hint', report.note || 'The goals were not read against the sources — this is not a pass.')];
  }
  if (report.status !== 'unresolved') return [];
  const unsupported = report.unsupported || [];
  const out = [el('p', 'g-hint', report.note || `${unsupported.length} goals the sources do not ground.`)];
  const list = el('ul', 'gw-grounds');
  for (const goal of unsupported.slice(0, SHOWN)) {
    list.append(el('li', null, `${goal.title || 'Untitled'} — ${goal.reason || ''}`));
  }
  if (unsupported.length > SHOWN) list.append(el('li', null, `and ${unsupported.length - SHOWN} more`));
  out.push(list);
  return out;
}
