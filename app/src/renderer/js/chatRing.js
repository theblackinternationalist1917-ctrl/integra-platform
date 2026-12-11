/*
 * Someone ringing you (collabDmIpc.js): a banner over the window, "Ana is calling · Join · Decline", until you
 * answer, they stop, or the ring's 45 seconds pass. Join opens their conversation and the call; Decline tells them.
 */
import { el } from './explorerItems.js';
import { plainError as clean } from './dom.js';


export function ringBanner({ api, onJoin }) {
  if (!api.collab?.onRing) return;
  const shown = new Map(); // call -> { node, timer }
  const end = (call) => { const s = shown.get(call); if (!s) return; clearTimeout(s.timer); s.node.remove(); shown.delete(call); };

  api.collab.onRing((ring) => {
    if (!ring?.call || shown.has(ring.call) || ring.until <= Date.now()) return;
    const node = el('div', 'ct-ring');
    node.setAttribute('role', 'alertdialog');
    node.setAttribute('aria-label', `${ring.by} is calling`);
    const join = el('button', 'ct-ring-join', 'Join'), decline = el('button', 'ct-ring-decline', 'Decline');
    join.type = decline.type = 'button';
    const note = el('span', 'ct-ring-note');
    join.addEventListener('click', async () => {
      try { await api.calls.open({ channel: ring.channel, vault: ring.vault, palette: document.documentElement.dataset.palette }); onJoin(ring); end(ring.call); }
      catch (error) { note.textContent = clean(error.message); }
    });
    decline.addEventListener('click', async () => { end(ring.call); await api.collab.declineRing(ring.channel, ring.call).catch(() => {}); });
    node.append(el('span', 'ct-ring-who', `${ring.by} is calling`), note, join, decline);
    document.body.append(node);
    shown.set(ring.call, { node, timer: setTimeout(() => end(ring.call), ring.until - Date.now()) });
    join.focus();
  });
  api.collab.onRingEnded?.((v) => end(v?.call));
}
