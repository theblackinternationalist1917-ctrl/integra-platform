/*
 * Where an opened reference goes (refs.js). Main says which view and with what (refs:open); this
 * hands that to the openers the window already has. Opening only ever shows the item.
 */
import { setRefOpener, listenForRefs } from './refs.js';
import { wikilink } from './refsLinks.js';
import { pulse } from './refsPulse.js';
import { centreViews } from './centreViews.js';

export function refsOpen({ api, tree, goals, pages }) {
  listenForRefs(api);
  // ⌥⌘L / Ctrl+Alt+L: copy a link to the open note, wherever focus is (plan 07, R-c)
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyL' || !e.altKey || !(e.metaKey || e.ctrlKey) || e.shiftKey || !tree.activePath) return;
    e.preventDefault();
    navigator.clipboard.writeText(wikilink(tree.activePath)).catch(() => {});
  });
  setRefOpener(({ view, args }) => {
    if (view === 'file' && args.path.endsWith('/')) { const dir = args.path.slice(0, -1); tree.collapsed.delete(dir); return tree.reveal(dir); } // a folder is shown, not opened
    if (view === 'file') return /\.(md|markdown|txt)$/i.test(args.path) ? tree.onOpen(args.path) : tree.onOpenFile(args.path);
    if (view === 'goals') return Promise.resolve(goals.openPlan(args.plan, args.card)).then(() => pulse(args.card));
    if (view === 'curriculum') return goals.openCurriculum(args.course);
    if (view === 'quicknotes') return pages.show('notes');
    if (view === 'browser') return centreViews.open('browser').then(() => api.browser.go(args.url));
    if (view === 'atlas') return centreViews.get('atlas')?.reveal?.(args.path, args.anchor);
    return null;
  });
}
