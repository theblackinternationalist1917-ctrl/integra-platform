import { openSettings } from './settings.js';
/*
 * Standing instructions, where they are said to have been kept.
 *
 * The engine keeps an instruction when the person's own message begins with one of a few
 * phrases — "From now on", "Always", "For the rest of this conversation", "Remember to/that" —
 * and keeps it for this conversation only. So the place to say it was kept is under that message:
 * a small chip, "Instruction kept · Edit". The chip opens Settings → AI, which is the one home for
 * instructions: the saved ones (this vault, every vault) and the directions for this conversation.
 * Nothing about them is edited in the panel — one store, one place to change it.
 */

// The engine's own test (integra_runtime/continuity.py RULE), so a chip appears only where one was kept.
const RULE = /^(?:for the rest of (?:this|our|the) (?:conversation|chat|session)\b|from now on\b|always\b|remember (?:to|that)\b)/i;

function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  if (tag === 'button') el.type = 'button';
  return el;
}

export function assistantRules(assistant) {
  const api = assistant.api;
  let rules = [];

  async function read() {
    try { rules = (await api.conversationState())?.rules || []; } catch { rules = []; }
    return rules;
  }

  api.onEvent(async event => {
    if (event.type === 'reset' && !event.reconnect) { rules = []; return; }
    if (event.type !== 'done') return;
    const said = assistant.lastSent || '';
    if (!RULE.test(said.trim())) return;
    const before = new Set(rules.map(r => r.id));
    await read();
    const kept = rules.find(r => !before.has(r.id) && r.text.trim() === said.trim());
    if (!kept) return;
    const bubble = [...assistant.chat.querySelectorAll('.msg[data-from="you"]')].pop();
    if (!bubble) return;
    const chip = node('button', 'rule-chip');
    chip.dataset.ruleId = kept.id;
    chip.title = 'Instructions are in Settings → AI';
    chip.append(node('span', 'rule-chip-mark'), node('span', '', 'Instruction kept'), node('span', 'rule-chip-edit', 'Edit'));
    chip.onclick = () => openSettings(api, 'ai');
    bubble.after(chip);
  });
}
