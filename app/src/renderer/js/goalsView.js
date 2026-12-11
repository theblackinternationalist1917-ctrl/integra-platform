// Goals is a planner board. Courses live in Curriculum (curriculumView.js, ⇧C).
import { bookmarkButton, bookmarkKey } from './bookmarks.js';
import { el, gicon, iconButton, plainError } from './goalsKit.js';
import { homeView, agendaView } from './goalsLists.js';
import { communityView } from './goalsCommunity.js';
import { goalsWizard } from './goalsWizard.js';
import { groupHomes } from './groupHomes.js';
import { planBoard } from './planBoard.js';
import { asGoalPlan } from './planBoardModel.js';
import { goalsQuiz } from './goalsQuiz.js';
import { menu } from './contextMenu.js';
import { find } from './goalsModel.js';

export function goalsView(section, { api, getFiles, pushEscape, openSettings, openPath, openCurriculum, onTitle, onChange, onState }) {
  const head = el('header', 'gv-head'), back = iconButton('back', 'All plans', 'g-btn gv-back'), heading = el('div', 'gv-heading');
  const title = el('input', 'gv-title'); title.setAttribute('aria-label', 'Plan name');
  const sub = el('span', 'gv-sub'); heading.append(title, sub);
  const tabs = el('div', 'gv-tabs'), body = el('div', 'gv-body'), homeHost = el('div', 'gv-page gv-home');
  const upcomingHost = el('div', 'gv-page gv-agenda'), communityHost = el('div', 'gv-page gv-community'), boardHost = el('div', 'gv-page gv-board');
  const toast = el('div', 'gv-toast'); toast.setAttribute('role', 'status');
  // The plan's file actions live behind one ⋯, in the app's ordinary menu.
  const exportButton = el('button'), shareButton = el('button'), archive = el('button');
  const settings = iconButton('more', 'Plan', 'g-btn gv-tools');
  settings.addEventListener('click', () => {
    const r = settings.getBoundingClientRect();
    menu(r.right - 220, r.bottom + 6, [
      { label: 'Export…', run: () => exportButton.click() },
      ...(shareButton.hidden ? [] : [{ label: 'Share with vault…', run: () => shareButton.click() }]),
      ...(archive.hidden ? [] : ['-', { label: 'Archive board…', danger: true, run: () => archive.click() }]),
    ]);
  });
  let bookmarkTarget = null;
  const bookmark = bookmarkButton(() => bookmarkTarget);
  head.append(back, heading, tabs, bookmark, settings); body.append(homeHost, upcomingHost, communityHost, boardHost, toast); section.append(head, body);
  const groupsHost = el('div', 'gv-page gv-groups'); body.append(groupsHost);
  let page = 'home', boardOrigin = 'home', plans = [], summaries = [], ai = { ok: false }, loading = 0, busy = false, wizard;
  const button = (label, run, icon, id) => { const b = el('button', 'gv-tab'); b.type = 'button'; b.title = label; b.dataset.page = id; b.append(gicon(icon), el('span', null, label)); b.addEventListener('click', () => Promise.resolve(run()).catch(e => flash(plainError(e)))); tabs.append(b); return b; };
  const homeTab = button('Plans', () => go('home'), 'list', 'home'), boardTab = button('Board', () => go('board'), 'map', 'board');
  const agendaTab = button('Upcoming', () => go('agenda'), 'calendar', 'agenda'), communityTab = button('Community', () => go('community'), 'people', 'community');
  const groupsTab = button('Groups', () => go('groups'), 'people', 'groups');
  const flash = text => { toast.textContent = text; toast.classList.add('is-on'); clearTimeout(toast.timer); toast.timer = setTimeout(() => toast.classList.remove('is-on'), 4000); };
  const quiz = goalsQuiz(body, { pushEscape, submit: (...args) => api.goals.submit(...args), dispute: (...args) => api.goals.dispute(...args), onGraded: () => load(), onClose: () => {} });
  const board = planBoard(boardHost, { api, getFiles, openPath, notify: flash, openCurriculum, openAssessment: async (source, id) => {
    const plan = (await api.goals.list()).find(p => p.id === source.plan), n = plan && find(plan, id)?.node;
    if (n?.set) quiz.take(plan, n); else if (n?.attempts?.length) quiz.review(plan, n, n.attempts.at(-1));
    else flash('No saved questions or attempts are available. New practice belongs in a curriculum.');
  }, onChange(doc) {
    const plan = asGoalPlan(doc), index = plans.findIndex(p => p.id === doc.key);
    if (index >= 0) plans[index] = plan; else plans.push(plan);
    drawHead(); onChange?.(plans); onState?.();
  } });
  const home = homeView(homeHost, {
    onOpen: key => openPlan(key), onNew: mode => mode === 'manual' ? create() : wizard.open('ai'),
    onImport: async () => { const result = await api.boards.import(); if (result) { await load(); await openPlan(result.key); } },
    onBrowse: () => go('community'),
    onMenu: (plan, x, y) => menu(x, y, [
      { label: 'Open', run: () => openPlan(plan.id) },
      { label: 'Export…', run: () => exportPlan(plan.id) },
    ]),
  });
  const upcoming = agendaView(upcomingHost, { onOpen: openPlan, onToggle: markDone, onMenu: item => openPlan(item.plan.id, item.node.id) });
  const community = communityView(communityHost, { api, onAdded: async () => load() });
  wizard = goalsWizard(body, { api, getFiles, pushEscape, openSettings, plannerOnly: true, modes: ['manual', 'ai'], ai: () => ai,
    onCreated: async plan => { await load(); await openPlan(plan.id); } });
  const groups = groupHomes(groupsHost, { api, openBoard: key => openPlan(key, undefined, 'groups'), openCurriculum, openPath, getFiles, notify: flash });
  async function load() {
    if (busy) return;
    const ticket = ++loading;
    try {
      const [items, status] = await Promise.all([api.boards.list(), api.goals.available().catch(() => ({ ok: false }))]);
      if (ticket !== loading) return; summaries = items; ai = status;
      plans = await Promise.all(items.map(async p => asGoalPlan(await api.boards.inspect(p.source))));
      onChange?.(plans);
      if (page === 'board' && board.doc) await board.load(board.doc.source);
      else if (!board.doc) {
        let last; try { last = localStorage.getItem('integra:goals:plan'); } catch { /* no preference */ }
        if (items.some(i => i.key === last)) { await openPlan(last); return; }
      }
      draw();
    } catch (e) { flash(plainError(e)); }
  }
  async function create() {
    busy = true;
    try {
      const doc = await api.boards.create({ title: 'Untitled board' });
      summaries.push({ key: doc.key, source: doc.source, title: doc.title });
      await board.load(doc.source); page = 'board'; boardOrigin = 'home'; draw(); title.focus(); title.select();
    } catch (e) { flash(plainError(e)); } finally { busy = false; }
  }
  async function openPlan(key, nodeId, origin = 'home') {
    let summary = summaries.find(p => p.key === key);
    if (!summary) { await load(); summary = summaries.find(p => p.key === key); }
    if (!summary) return;
    await board.load(summary.source); page = 'board'; boardOrigin = origin;
    try { localStorage.setItem('integra:goals:plan', key); } catch { /* session only */ }
    draw(); if (nodeId) board.open(nodeId);
  }
  function go(next) { if (page === 'groups' && groups.dirty) return flash('Save or discard your group draft first.'); if (next === 'board' && !board.doc) return; page = next; draw(); }
  function draw() {
    homeHost.hidden = page !== 'home'; upcomingHost.hidden = page !== 'agenda'; communityHost.hidden = page !== 'community'; boardHost.hidden = page !== 'board';
    groupsHost.hidden = page !== 'groups';
    boardTab.hidden = !board.doc;
    for (const [id, tab] of [['home', homeTab], ['board', boardTab], ['agenda', agendaTab], ['community', communityTab], ['groups', groupsTab]]) tab.classList.toggle('is-on', page === id);
    if (page === 'groups') groups.load();
    if (page === 'home') home.render(plans, ai);
    if (page === 'agenda') upcoming.render(plans);
    if (page === 'community') community.render(); else community.forget(); drawHead();
  }
  function drawHead() {
    bookmarkTarget = page === 'board' && board.doc ? { path: bookmarkKey('board', board.doc.key), title: board.doc.title } : null;
    bookmark.hidden = !bookmarkTarget; bookmark.refreshBookmark();
    const inPlan = page === 'board' && board.doc;
    // An open board takes Integra's press colours — black, white, sand, crimson — over the page's.
    section.classList.toggle('is-board', !!inPlan);
    section.classList.add('is-press');
    back.title = boardOrigin === 'groups' ? 'Back to group' : 'All plans'; back.setAttribute('aria-label', back.title);
    back.hidden = !inPlan; title.readOnly = !inPlan || !board.doc.admin;
    title.maxLength = inPlan && board.doc.source.workflow ? 500 : 200;
    if (document.activeElement !== title) title.value = inPlan ? board.doc.title : page === 'agenda' ? 'Upcoming' : page === 'community' ? 'Community' : page === 'groups' ? 'Groups' : 'Goals';
    sub.textContent = inPlan ? `${board.doc.shared ? 'Shared board' : 'Personal board'} · ${board.doc.nodes.filter(n => n.kind !== 'frame').length} goals` : 'Plans, commitments and supporting materials';
    exportButton.hidden = !inPlan; shareButton.hidden = !inPlan || !board.doc.source.plan || board.doc.shared;
    settings.hidden = !inPlan; archive.hidden = !inPlan || !board.doc.admin;
    onTitle?.(inPlan ? board.doc.title : ''); onState?.();
  }
  async function markDone(planId, nodeId) { await openPlan(planId, nodeId); if (board.doc) await board.complete(nodeId); }
  back.addEventListener('click', () => go(boardOrigin === 'groups' ? 'groups' : 'home'));
  title.addEventListener('change', () => { if (!title.readOnly) board.setTitle(title.value); });
  title.addEventListener('keydown', e => { if (e.key === 'Enter') title.blur(); });
  async function exportPlan(key) {
    try {
      const source = summaries.find(item => item.key === key)?.source;
      if (!source) return flash('This plan is no longer available.');
      if (board.doc?.key === key) {
        await board.save();
        if (board.hasDraft) return flash('Save or cancel your draft before exporting.');
      }
      const done = source.plan ? await api.goals.exportPlan(source.plan) : await api.boards.export(source);
      if (done) flash(done.name ? `Exported ${done.name}` : 'Plan exported');
    } catch (e) { flash(plainError(e)); }
  }
  exportButton.addEventListener('click', () => { if (board.doc) exportPlan(board.doc.key); });
  shareButton.addEventListener('click', async () => {
    try {
      const vault = await api.goals.sharedVault(); if (!vault) return flash('Open the shared vault you want to use first.');
      const choices = await api.boards.notes(), dialog = el('dialog', 'pb-dialog'), source = el('select', 'gd-select');
      source.setAttribute('aria-label', 'Overview document'); const keep = el('option', '', 'Keep the current Overview'); keep.value = ''; source.append(keep);
      for (const note of choices.notes) { const o = el('option', '', note.path); o.value = note.id; source.append(o); }
      const go = el('button', 'g-primary', 'Share board'), cancel = el('button', 'g-secondary', 'Cancel');
      dialog.append(el('h3', '', `Share with ${vault.name}`), el('p', 'g-hint', 'Members will see the board and its Overview. You can use a corresponding note or keep the Overview in the plan.'), source, go, cancel);
      cancel.addEventListener('click', () => dialog.close()); dialog.addEventListener('close', () => dialog.remove()); body.append(dialog); dialog.showModal();
      go.addEventListener('click', async () => {
        go.disabled = true;
        try {
          if (source.value) await api.boards.source({ operationId: crypto.randomUUID(), source: board.doc.source, expectedRevision: board.doc.revision, action: 'link', note: source.value });
          await api.goals.shareWithVault(board.doc.source.plan); dialog.close(); await board.load(board.doc.source);
        } catch (e) { flash(plainError(e)); go.disabled = false; }
      });
    }
    catch (e) { flash(plainError(e)); }
  });
  archive.addEventListener('click', () => {
    if (board.hasDraft) return flash('Save or cancel your draft before archiving.');
    const dialog = el('dialog', 'pb-dialog'), go = el('button', 'g-primary', 'Archive'), cancel = el('button', 'g-secondary', 'Cancel');
    dialog.append(el('h3', '', `Archive “${board.doc.title}”?`), el('p', 'g-hint', 'It will leave the active board list. Its saved records are retained.'), go, cancel); body.append(dialog); dialog.showModal();
    cancel.addEventListener('click', () => dialog.close()); dialog.addEventListener('close', () => dialog.remove());
    go.addEventListener('click', async () => {
      try {
        await api.boards.archive({ operationId: crypto.randomUUID(), source: board.doc.source, expectedRevision: board.doc.revision }); dialog.close();
        try { localStorage.removeItem('integra:goals:plan'); } catch { /* no preference */ }
        board.clear(); page = boardOrigin === 'groups' ? 'groups' : 'home'; await load();
      } catch (e) { flash(plainError(e)); }
    });
  });
  api.vault.onChanged?.(() => { if (page === 'board' && board.doc) board.load(board.doc.source); });
  let noteTimer;
  api.boards.onChanged?.(() => { clearTimeout(noteTimer); noteTimer = setTimeout(() => { if (page === 'board' && board.doc) board.load(board.doc.source); else if (page === 'groups') groups.load(); }, 150); });
  return { load, save: () => page === 'groups' ? groups.save() : board.save(), back() { if (page === 'board' && board.back()) return true; if (page !== 'home') { go(page === 'board' && boardOrigin === 'groups' ? 'groups' : 'home'); return true; } return false; },
    async focus(target) { await load(); if (target?.planId) await openPlan(target.planId, target.nodeId); else go('agenda'); },
    get selectedGoal() { return board.selected; }, get plans() { return plans; },
    get plan() { return page === 'board' && board.doc ? asGoalPlan(board.doc) : null; }, openGoal: openPlan, markDone };
}
