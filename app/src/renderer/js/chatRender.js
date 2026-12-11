/*
 * Message rendering shared by the Community view (and, later, anything else that shows a conversation):
 * day separators, one name per burst of messages from the same person, avatars, Markdown and voice notes.
 * Built as DOM, never HTML (chatMarkdown.js); a message is untrusted text from another computer.
 */
import { el } from './explorerItems.js';
import { renderMarkdown } from './chatMarkdown.js';
import { voicePlayer } from './voiceRecorder.js';
import { colorOf } from './presenceState.js';
import { faceNode } from './faces.js';

const GROUP_MS = 5 * 60000;

const time = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const dayOf = (ms) => new Date(ms).toDateString();
function dayLabel(ms, now = Date.now()) {
  const days = Math.round((new Date(dayOf(now)) - new Date(dayOf(ms))) / 86400000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return new Date(ms).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long',
    ...(new Date(ms).getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) });
}

/**
 * Draw `messages` (the chat state's `messages` array) into `host`. `faces` is the chat state's
 * `{ deviceHex: base64 }`; `onFaceClick(m)` opens the picture picker for your own messages.
 */
export function messageList(host, messages, { faces, onFaceClick, players = new Map() } = {}) {
  const parts = [];
  let prev = null, group = null;
  for (const m of messages || []) {
    if (!prev || dayOf(prev.at) !== dayOf(m.at)) { parts.push(el('div', 'cm-day', dayLabel(m.at))); prev = null; }
    if (!prev || prev.by !== m.by || prev.color !== m.color || prev.you !== m.you || m.at - prev.at > GROUP_MS) {
      group = el('div', `cm-group${m.you ? ' is-you' : ''}`);
      group.style.setProperty('--member', colorOf(m.color));
      const head = el('div', 'cm-head');
      head.append(el('span', 'cm-name', m.you ? 'You' : m.by), el('span', 'cm-time', time(m.at)));
      const avatar = el(m.you ? 'button' : 'span', 'cm-avatar');
      avatar.append(faceNode({ face: faces?.[m.face], name: m.by, color: colorOf(m.color) }));
      if (m.you) {
        avatar.type = 'button';
        avatar.title = 'Change your picture';
        avatar.setAttribute('aria-label', 'Change your picture');
        avatar.addEventListener('click', () => onFaceClick?.());
      } else avatar.setAttribute('aria-hidden', 'true');
      group.append(avatar, head);
      parts.push(group);
    }
    const node = el('div', 'cm-text');
    if (m.voice) {
      let player = players.get(m.id);
      if (!player) { player = voicePlayer(m.voice); players.set(m.id, player); }
      node.append(player.el);
    } else renderMarkdown(node, m.text);
    node.title = new Date(m.at).toLocaleString();
    group.append(node);
    prev = m;
  }
  host.replaceChildren(...parts);
  for (const [id, p] of players) if (!(messages || []).some((m) => m.id === id)) { p.destroy(); players.delete(id); }
}

export { dayLabel, time, dayOf };
