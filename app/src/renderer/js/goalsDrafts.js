/* Saved planning progress belongs to Goals; it is private on this device. */
import { el, plainError } from './goalsKit.js';
export function goalsDrafts({ api, isBusy, setBusy, done }) {
  const root = el('section', 'gw-drafts');
  if (!api.goals.drafts) return { root, refresh: async () => {} };
  async function refresh() {
    try {
      const rows = await api.goals.drafts();
      root.replaceChildren(); root.hidden = !rows.length;
      if (!rows.length) return;
      root.append(el('h3', null, 'Saved drafts'), el('p', 'g-hint', 'Private on this device. Resume uses the original request and source material.'));
      for (const row of rows) {
        const item = el('article', 'gw-draft'); item.dataset.id = row.id;
        item.append(el('strong', null, row.title.slice(0, 160)), el('p', 'g-hint', row.status === 'saved' ? 'Plan saved' : row.status === 'running' ? 'Writing…' : `${row.completed} of ${row.total || '?'} branches saved`));
        if (row.error) item.append(el('p', 'gw-error', row.error));
        const details = el('details'); details.append(el('summary', null, 'Details'));
        details.append(el('p', 'g-hint', row.coverage ? `${row.coverage.goals} goals in ${row.coverage.branches} branches.` : 'Resume continues after the last saved stage.'));
        if (row.coverage?.missing_milestone_weeks?.length) details.append(el('p', 'gw-error', 'Requested milestones missing in weeks: ' + row.coverage.missing_milestone_weeks.join(', ')));
        item.append(details);
        const resume = el('button', 'g-secondary', row.status === 'saved' ? 'Open plan' : 'Resume draft'); resume.type = 'button'; resume.disabled = row.status === 'running';
        resume.onclick = async () => {
          if (isBusy()) return;
          setBusy(true); resume.disabled = true;
          const off = api.goals.onProgress(text => { resume.textContent = text; });
          try { await done(await api.goals.resumeDraft(row.id)); }
          catch (e) { item.append(el('p', 'gw-error', plainError(e))); resume.disabled = false; resume.textContent = 'Resume draft'; }
          finally { off(); setBusy(false); }
        };
        const discard = el('button', 'g-link', row.status === 'saved' ? 'Dismiss' : 'Discard draft'); discard.type = 'button';
        discard.onclick = async () => { if (isBusy()) return; try { await api.goals.discardDraft(row.id); await refresh(); } catch (e) { item.append(el('p', 'gw-error', plainError(e))); } };
        item.append(resume, discard); root.append(item);
      }
    } catch (e) { root.hidden = false; root.replaceChildren(el('p', 'gw-error', plainError(e))); }
  }
  refresh(); return { root, refresh };
}
