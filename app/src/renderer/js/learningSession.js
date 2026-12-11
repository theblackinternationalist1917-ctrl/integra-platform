/*
 * A lesson AI teaches, run by Integra rather than by the model. The lesson's stable parts decide
 * every move; the model only words the teach, repair, answer and wrap turns, one short text each
 * (so a small downloaded model can teach), and Integra marks every check itself.
 *
 * For each idea, in order:
 *
 *   predict   with two or more checks for the idea, one is asked first, before teaching — where
 *             the learner's understanding ends. Right and sure: the idea is known; it is touched on
 *             briefly and the lesson moves on
 *   teach     the idea, worded for this learner from what they just showed
 *   check     another of the idea's checks (one not asked yet, if there is one)
 *   repair    wrong or unsure: the step they missed, said another way, then a re-check — twice at
 *             most; a re-check after a repair is assisted, and the idea stays shaky if it fails
 *
 * then `wrap` and the lesson is done. The learner may ask a question at any point: an `answer`
 * turn that changes nothing else. Without AI, every worded turn falls back to the lesson's own
 * idea text, example and explanations, so the lesson still runs.
 *
 *   session { v, idea, phase, awaiting, ideas: [{ state, used, repairs }], turns, done } — `awaiting`: the check asked and not yet answered
 *   turns   { role: 'tutor', move, text, by } | { role: 'check', question, assisted }
 *           | { role: 'learner', kind: 'answer', question, response, correct, sure, reasoning }
 *           | { role: 'learner', kind: 'ask', text }
 */

const REPAIRS = 2;

/** The checks for each idea: those that name it, then any unnamed ones dealt round in turn. */
export function checksByIdea(lesson) {
  const out = lesson.ideas.map((idea) => lesson.checks.filter((q) => q.idea === idea.id));
  lesson.checks.filter((q) => !q.idea || !lesson.ideas.some((i) => i.id === q.idea)).forEach((q, n) => out[n % out.length].push(q));
  return out;
}

export function startSession(lesson) {
  return { v: 1, idea: 0, phase: 'start', ideas: lesson.ideas.map(() => ({ state: 'pending', used: [], repairs: 0 })), turns: [], done: false };
}

/**
 * The next move from where the session stands: `{ move, idea, question? }`. `predict` and
 * `check` wait for the learner; `teach`, `repair` and `wrap` need a worded turn; `done` ends it.
 * A finished idea is stepped past here, so the session it is given may move on.
 */
export function nextMove(lesson, session) {
  if (session.done) return { move: 'done' };
  if (session.idea >= lesson.ideas.length) return { move: 'wrap' };
  const at = session.ideas[session.idea], pool = checksByIdea(lesson)[session.idea];
  const fresh = pool.find((q) => !at.used.includes(q.id)) || pool[0];
  switch (session.phase) {
    case 'start': return pool.length >= 2 ? { move: 'predict', idea: session.idea, question: fresh } : { move: 'teach', idea: session.idea };
    case 'teach': return { move: 'teach', idea: session.idea };
    case 'check': if (pool.length) return { move: 'check', idea: session.idea, question: fresh }; break;
    case 'repair': return { move: 'repair', idea: session.idea };
    default: break;
  }
  advance(session);
  return nextMove(lesson, session);
}

/** A worded turn was given (by AI or from the lesson): move on to what follows it. */
export function afterTurn(lesson, session, move) {
  const at = session.ideas[session.idea];
  if (move === 'wrap') { session.done = true; return session; }
  if (move === 'teach') session.phase = at.state === 'known' ? 'next' : 'check';
  if (move === 'repair') session.phase = 'check';
  if (session.phase === 'next') advance(session);
  return session;
}

/** A check was asked. */
export function asked(session, question, assisted) {
  session.ideas[session.idea].used.push(question.id);
  session.turns.push({ role: 'check', question: question.id, assisted });
  session.awaiting = question.id;
  session.phase = session.phase === 'start' ? 'predicted' : 'checked';
  return session;
}

/** The learner answered the check just asked; Integra has marked it. */
export function answered(lesson, session, { correct, sure }) {
  const at = session.ideas[session.idea];
  delete session.awaiting;
  if (session.phase === 'predicted') {
    if (correct && sure) at.state = 'known';
    session.phase = 'teach';
    return session;
  }
  if (correct && sure) { at.state = at.repairs ? 'repaired' : 'taught'; session.phase = 'next'; advance(session); return session; }
  if (at.repairs < REPAIRS) { at.repairs += 1; session.phase = 'repair'; return session; }
  at.state = 'shaky'; session.phase = 'next'; advance(session);
  return session;
}

function advance(session) {
  session.idea += 1;
  session.phase = 'start';
}

/** Whether the next check would be asked after a repair — assisted, so it cannot demonstrate. */
export const assistedNow = (session) => (session.ideas[session.idea]?.repairs || 0) > 0;

/** A worded turn from the lesson itself, for when no AI is available. */
export function fallback(lesson, session, move, lastAnswer) {
  const idea = lesson.ideas[Math.min(session.idea, lesson.ideas.length - 1)];
  if (move === 'teach') return [idea.text, idea.example && `**Example.** ${idea.example}`].filter(Boolean).join('\n\n');
  if (move === 'repair') return lastAnswer?.explanation || idea.example || idea.text;
  if (move === 'answer') return `Questions need AI, which is not available now. Here is the idea again:\n\n${idea.text}`;
  return `You worked through: ${lesson.ideas.map((i) => i.text.split(/(?<=[.!?])\s/)[0]).join(' ')}`;
}
