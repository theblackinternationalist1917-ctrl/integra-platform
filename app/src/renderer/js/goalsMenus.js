/*
 * Right-click, everywhere in Goals: on a goal, on open map, on a plan card, on an Upcoming row.
 * Each menu holds what that thing can do without opening anything — mark it, attach to it, add
 * under it, move it, fold it — and anything destructive asks once more, in a second menu
 * at the same spot, naming exactly what goes.
 *
 * The menus are the explorer's (explorerActions.js `menu`), so they look and behave the same.
 */

import { menu } from './contextMenu.js';
import { find, derive, setStatus, moveGoal } from './goalsModel.js';


/** The second, naming menu that destructive actions go through. Exported so the canvas keys ask
    exactly the way the menus do, instead of growing a wording of their own. */
export function confirm(x, y, label, run) {
  menu(x, y, [{ label, danger: true, run }, { label: 'Cancel', run: () => {} }]);
}

/** A goal, on the map or in the outline. `act`: {plan, commit(pulse), open(id, options), select(id),
    refresh(), addChild(id), addNext(id), rename(id), lift(id), color(id, x, y), attachFiles(id),
    deleteGoals(ids, at)}. Grouped the way the goal is worked on: make more, name it, mark it,
    dress it, then where it sits in the tree, and deleting last. */
export function nodeMenu(x, y, id, act) {
  const { plan } = act;
  const hit = find(plan, id);
  if (!hit) return;
  const { node, parent } = hit;
  const d = derive(plan).get(id);
  const graded = node.kind === 'problems';
  const siblings = parent ? parent.children : plan.children;
  const i = siblings.indexOf(node);
  const mark = (status) => () => { setStatus(node, status); act.commit([id]); act.refresh(); };
  const kids = node.children || [];
  menu(x, y, [
    { label: 'Add sub-goal', key: 'Tab', run: () => act.addChild(id) },
    { label: 'Add next step', run: () => act.addNext(id) },
    '-',
    { label: 'Rename', key: 'F2', run: () => act.rename(id) },
    { label: 'Edit details…', key: '⏎', run: () => act.open(id) },
    '-',
    node.status === 'done'
      ? { label: 'Mark open', key: 'Space', run: mark('open'), disabled: graded }
      : { label: 'Mark done', key: 'Space', run: mark('done'), disabled: graded || d.locked },
    { label: 'Mark incomplete', run: mark('failed'), disabled: graded || node.status === 'failed' },
    '-',
    ...(act.color ? [{ label: 'Goal color…', run: () => act.color(id, x, y) }] : []),
    ...(!graded ? [{ label: node.kind === 'milestone' ? 'Make it a plain goal' : 'Make it a milestone',
      run: () => { node.kind = node.kind === 'milestone' ? 'task' : 'milestone'; act.commit([id]); act.refresh(); } }] : []),
    { label: 'Attach files…', run: () => act.attachFiles(id) },
    '-',
    ...(parent ? [{ label: `Move out of “${parent.title}”`, run: () => act.lift(id) }] : []),
    { label: 'Move up', run: () => { moveGoal(plan, id, -1); act.commit(); }, disabled: i <= 0 },
    { label: 'Move down', run: () => { moveGoal(plan, id, 1); act.commit(); }, disabled: i >= siblings.length - 1 },
    ...(kids.length ? [{ label: node.collapsed ? 'Unfold' : 'Fold', run: () => { node.collapsed = !node.collapsed; act.commit(); } }] : []),
    ...(kids.length > 1 ? [{ label: 'Unlock in order', checked: node.ordered, run: () => { node.ordered = !node.ordered; act.commit(); act.refresh(); } }] : []),
    ...(!parent && plan.mode === 'ai' && act.branch ? [
      '-',
      { label: 'Write this branch with AI…', run: () => act.branch(id, 'expand') },
      { label: 'Repair this branch with AI…', run: () => act.branch(id, 'repair') },
    ] : []),
    '-',
    { label: 'Delete…', danger: true, run: () => act.deleteGoals([id], { x, y }) },
  ]);
}

/** Open ground on the map: what can go here, then the view. */
export function groundMenu(x, y, act) {
  const all = (fold) => { const walk = (ns) => ns.forEach((n) => { n.collapsed = fold && !!n.children?.length; if (!fold) walk(n.children || []); }); walk(act.plan.children); act.commit(); };
  menu(x, y, [
    { label: 'Add goal here', run: () => act.create('task') },
    { label: 'Add milestone here', run: () => act.create('milestone') },
    ...(act.plan.mode === 'ai' ? [{ label: 'Add problem set here', run: () => act.create('problems') }] : []),
    '-',
    ...(act.restore ? [{ label: 'Restore last deleted', run: act.restore }] : []),
    { label: 'Show hidden lines', run: () => act.showConnections() },
    { label: 'Fit the plan in view', run: () => act.fit() },
    { label: 'Restore tree layout', run: () => act.reset() },
    '-',
    { label: 'Fold every branch', run: () => all(true) },
    { label: 'Unfold everything', run: () => all(false) },
  ]);
}

/** A plan's card. `act`: {plan, open(), rename(), save(), share(), publish(), remove(), vault, shareWithVault()} */
export function cardMenu(x, y, act) {
  const { plan } = act;
  menu(x, y, [
    { label: 'Open', run: act.open },
    { label: 'Rename', run: act.rename },
    { label: 'Points and streaks', checked: plan.points, run: () => { plan.points = !plan.points; act.save(); } },
    '-',
    ...(act.vault && !plan.shared ? [{ label: `Share with ${act.vault.name}…`, run: () => confirm(x, y, `Share “${plan.title}” with everyone in ${act.vault.name}`, act.shareWithVault) }] : []),
    { label: 'Export to share…', run: act.share },
    { label: 'Publish to the community…', run: act.publish },
    '-',
    { label: 'Delete plan…', danger: true, run: () => confirm(x, y, plan.shared ? `Delete “${plan.title}” for everyone in ${plan.shared.name}` : `Delete “${plan.title}”`, act.remove) },
  ]);
}

/** A row in Upcoming. `act`: {node, locked, save(), openOnMap()} */
export function rowMenu(x, y, act) {
  const { node } = act;
  const due = (value) => () => { node.due = value; act.save(); };
  menu(x, y, [
    { label: 'Mark done', run: () => { setStatus(node, 'done'); act.save([node.id]); }, disabled: node.kind === 'problems' || act.locked },
    { label: 'Show on the map', run: act.openOnMap },
    '-',
    { label: 'No due date', run: due(null) },
  ]);
}
