/*
 * Skills in the prompt, as in Claude Code: type / and the saved skills are listed with when each is
 * for; ↑ ↓ move, Return or Tab picks, Escape closes. A picked skill becomes "/name " at the start of
 * the message. In a chat the engine reads that skill itself (read_skill); a research run, whose steps
 * have no tools, is given the skill's instructions with its objective (`withSkill`).
 */

import { el } from './goalsKit.js';
import { rank } from './fuzzy.js';

const SLASH = /^\/([a-z0-9-]*)$/;
const INVOKED = /^\/([a-z0-9][a-z0-9-]{0,63})(?=\s|$)/;

export function assistantSkills(assistant) {
  const prompt = assistant.prompt;
  const box = el('div', 'ap skill-picker'); box.hidden = true;
  const list = el('div', 'ap-list'); list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', 'Skills');
  box.append(list);
  prompt.closest('.prompt-box')?.prepend(box);
  let skills = [], shown = [], at = 0;

  const load = () => assistant.api.skills?.list().then(r => { skills = r.skills || []; }, () => {});
  load();

  function draw() {
    const m = SLASH.exec(prompt.value);
    if (!m || document.activeElement !== prompt) { box.hidden = true; return; }
    shown = m[1] ? rank(m[1], skills, s => s.name).map(r => r.item) : skills;
    at = Math.min(at, Math.max(0, shown.length - 1));
    box.hidden = false;
    if (!shown.length) { list.replaceChildren(el('div', 'ap-empty', skills.length ? 'No skill by that name' : 'No skills yet — add one in Settings → Skills')); return; }
    list.replaceChildren(...shown.map((skill, i) => {
      const row = el('div', `ap-row${i === at ? ' is-on' : ''}`);
      row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(i === at));
      row.append(el('span', 'ap-name', `/${skill.name}`), el('span', 'ap-where', skill.description));
      row.addEventListener('mousedown', e => { e.preventDefault(); pick(skill); });
      return row;
    }));
  }
  function pick(skill) {
    prompt.value = `/${skill.name} `; box.hidden = true;
    prompt.dispatchEvent(new Event('input', { bubbles: true })); prompt.focus();
  }
  // Read afresh each time the list opens: a skill added in Settings shows up without a restart.
  prompt.addEventListener('input', () => { if (box.hidden && SLASH.test(prompt.value)) load().then(draw); draw(); });
  prompt.addEventListener('blur', () => { box.hidden = true; });
  prompt.addEventListener('keydown', e => {
    if (box.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % Math.max(1, shown.length); draw(); }
    else if ((e.key === 'Enter' || e.key === 'Tab') && shown[at]) { e.preventDefault(); e.stopImmediatePropagation(); pick(shown[at]); }
    else if (e.key === 'Escape') { e.preventDefault(); box.hidden = true; }
  }, true);

  /** The text a research run is given: the invoked skill's instructions, then the request. */
  assistant.withSkill = async text => {
    const m = INVOKED.exec(text.trim());
    if (!m) return text;
    await load();
    const skill = skills.find(s => s.name === m[1]);
    if (!skill) return text;
    const rest = text.trim().slice(m[0].length).trim();
    return `${rest || skill.description}\n\nFollow the "${skill.name}" skill:\n${skill.body}`;
  };
  assistant.reloadSkills = load;
}
