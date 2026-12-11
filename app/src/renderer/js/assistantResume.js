/*
 * Unfinished tasks, only when there is one to pick up.
 *
 * Work the assistant could not finish is saved with the vault and survives a restart. It used to
 * have a tab of its own, empty nearly always. Now an unfinished piece shows as one quiet line above
 * the prompt — what it was, Resume, Discard — and nothing shows otherwise. Finished and cancelled
 * work is listed in AI activity, under Tasks.
 */

const ENDED = ['completed', 'cancelled', 'failed'];

function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  if (tag === 'button') el.type = 'button';
  return el;
}

/** Bring a saved task back into the conversation, ready to continue. */
export async function resumeSaved(assistant, id) {
  const result = await assistant.api.resumeTask(id);
  if (result?.workflow_id) { await assistant.openResearch(result.workflow_id); return result; }
  if (!ENDED.includes(result?.task?.state)) {
    assistant.prompt.value = 'Continue the saved task.'; assistant.syncAction(); assistant.prompt.focus();
  }
  return result;
}

export function resumeLine(assistant) {
  const api = assistant.api;
  const composer = assistant.prompt.closest('.composer');
  const line = node('div', 'resume-line'); line.hidden = true; line.setAttribute('role', 'status');
  // Above the attachment chips, which assistantAttach.js prepends after this runs: the chips belong
  // against the prompt they qualify.
  queueMicrotask(() => composer.prepend(line));
  let reading = 0;

  async function refresh() {
    const mine = ++reading;
    let tasks = [];
    try { tasks = await api.tasks(); } catch { /* no vault, or the engine is away: nothing to offer */ }
    if (mine !== reading) return;
    const task = tasks.find(t => !ENDED.includes(t.state));
    if (!task) { line.hidden = true; line.replaceChildren(); return; }
    const what = node('span', 'resume-what', task.objective);
    what.title = task.objective;
    const resume = node('button', 'resume-act', 'Resume');
    resume.onclick = async () => {
      resume.disabled = true;
      try { await resumeSaved(assistant, task.id); line.hidden = true; } catch (e) { assistant.bubble('system', e.message); }
      finally { resume.disabled = false; }
    };
    // Discarding cancels the task for good, so it asks once more, in its own words.
    const discard = node('button', 'resume-act is-quiet', 'Discard');
    discard.onclick = async () => {
      if (!discard.dataset.armed) { discard.dataset.armed = ''; discard.textContent = 'Discard it?'; return; }
      discard.disabled = true;
      try { await api.cancelTask(task.id); await refresh(); } catch (e) { assistant.bubble('system', e.message); discard.disabled = false; }
    };
    discard.onblur = () => { delete discard.dataset.armed; discard.textContent = 'Discard'; };
    line.replaceChildren(node('span', 'resume-kicker', 'Unfinished'), what, resume, discard);
    line.hidden = false;
  }

  api.onEvent(event => { if (['reset', 'done', 'task_opened'].includes(event.type)) refresh(); });
  window.addEventListener('focus', refresh);
  refresh();
  return { refresh };
}
