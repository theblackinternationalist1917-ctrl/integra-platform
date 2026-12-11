/* Newly added items get one brief entrance; redraws continue its original timeline. */
import { calm } from './reveal.js';

const files = nodes => {
  const keys = new Set();
  const walk = list => list.forEach(n => { keys.add(`${n.kind === 'dir' ? 'dir' : 'file'}:${n.path}`); if (n.children) walk(n.children); });
  walk(nodes); return keys;
};
const pins = board => {
  const keys = new Set();
  const walk = list => list.forEach(n => { keys.add(n.group ? `group:${n.group}` : `bookmark:${n.path}`); if (n.items) walk(n.items); });
  walk(board.own || []); return keys;
};
const rowKey = row => row.dataset.group ? `group:${row.dataset.group}`
  : `${row.dataset.pinned ? 'bookmark' : row.dataset.kind === 'dir' ? 'dir' : 'file'}:${row.dataset.path}`;
const durations = { list: 220, compact: 180, cards: 300, panels: 280, circuit: 440 };

export function treeMotion(root) {
  let knownFiles = null, knownPins = null;
  const pending = new Map();
  function observe(next, previous) {
    const now = performance.now();
    for (const [key, entry] of pending) if ((!next.has(key) && previous?.has(key)) || now - entry.born > 540) pending.delete(key);
    const added = previous && [...next].filter(key => !previous.has(key));
    // Imports and sync batches should not turn the whole sidebar into an animation.
    if (added && added.length <= 6 && !calm()) added.forEach((key, i) => pending.set(key, { born: now, delay: i * 18 }));
  }
  function reset() {
    knownFiles = knownPins = null; pending.clear();
    for (const animation of root.getAnimations({ subtree: true })) if (animation.id.startsWith('tree-create:')) animation.cancel();
  }
  return {
    reset,
    files(nodes) { const next = files(nodes); observe(next, knownFiles); knownFiles = next; },
    pins(board) { const next = pins(board); observe(next, knownPins); knownPins = next; },
    paint(rows) {
      if (calm()) { pending.clear(); return; }
      const style = document.documentElement.dataset.treeStyle || 'list';
      for (const row of rows) {
        if (!row.classList.contains('row')) continue;
        const entry = pending.get(rowKey(row)); if (!entry) continue;
        const age = performance.now() - entry.born, duration = durations[style] || durations.list;
        if (age >= duration + entry.delay) continue;
        const play = (node, frames, time = duration, delay = 0) => {
          if (!node || age >= time + entry.delay + delay) return;
          const animation = node.animate(frames, { duration: time, delay: entry.delay + delay,
            easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)', fill: 'backwards' });
          animation.id = `tree-create:${rowKey(row)}:${style}`;
          animation.currentTime = age;
        };
        if (style === 'circuit') {
          for (const path of row.querySelectorAll('.circuit-wiring path')) {
            const length = path.getTotalLength();
            play(path, [{ strokeDasharray: String(length), strokeDashoffset: length },
              { strokeDasharray: String(length), strokeDashoffset: 0 }], 340);
          }
          for (const node of row.querySelectorAll('.ct-junction,.ct-arrow')) play(node, [{ opacity: 0 }, { opacity: 1 }], 180, 60);
          play(row.querySelector('.name'), [{ clipPath: 'inset(0 100% 0 0)', opacity: 0.3 },
            { clipPath: 'inset(0 0 0 0)', opacity: 1 }], 280, 130);
        } else if (style === 'cards') {
          play(row, [{ opacity: 0, transform: 'translateY(5px) scale(0.985)' }, { opacity: 1, transform: 'none' }]);
        } else if (style === 'panels') {
          play(row, [{ opacity: 0.2, clipPath: 'inset(0 100% 0 0)' }, { opacity: 1, clipPath: 'inset(0)' }]);
        } else {
          play(row, [{ opacity: 0.2, transform: `translateX(${style === 'compact' ? -3 : -5}px)` }, { opacity: 1, transform: 'none' }]);
        }
      }
    },
  };
}
