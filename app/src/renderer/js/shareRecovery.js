/* Recovery by quorum (collab/quorum.js): the creator names at least three members and how many must agree; if the
 * creator's device is ever lost, a member asks to take the vault over and those members approve it by hand. */
import { section } from './sharePermissions.js';
import { plainError as plain } from './dom.js';

const el = (tag, className, text) => { const n = document.createElement(tag); if (className) n.className = className; if (text !== undefined) n.textContent = text; return n; };
const line = (label, detail, control) => {
  const node = el('div', 'share-row'), text = el('span', 'share-row-text');
  text.append(el('span', 'share-row-label', label));
  if (detail) text.append(el('span', 'share-tag', detail));
  node.append(text);
  if (control) node.append(control);
  return node;
};

export function drawRecovery(root, { api, vault, setStatus, collab }) {
  const r = vault.recovery;
  if (!r || (!vault.isCreator && !r.active && !r.requests?.length)) return;
  const box = section(root, 'Recovery');
  const run = async (control, work, message) => {
    control.disabled = true;
    try { await work(); setStatus(message); } catch (error) { if (!/cancelled/.test(plain(error))) setStatus(plain(error)); } finally { control.disabled = false; await collab.refresh(); }
  };
  const button = (label, work, message) => { const b = el('button', 'share-lock', label); b.type = 'button'; b.addEventListener('click', () => run(b, work, message)); return b; };
  const ready = r.active && r.valid;

  if (vault.isCreator) {
    const choices = (vault.members || []).filter(m => !m.creator && !m.you);
    const open = el('button', 'share-lock', r.active ? 'Change…' : 'Set up…');
    open.type = 'button';
    open.addEventListener('click', () => {
      const form = el('div', 'share-files'), boxes = new Map();
      for (const m of choices) {
        const label = el('label', 'share-file'), check = el('input'); check.type = 'checkbox'; check.checked = Boolean(r.members?.includes(m.device));
        boxes.set(m.device, check); label.append(check, el('span', 'share-name', `${m.alias} · ${m.device.slice(0, 8)}`)); form.append(label);
      }
      const pick = el('select'); pick.setAttribute('aria-label', 'How many must agree');
      const save = button('Save recovery', async () => {
        const devices = [...boxes].filter(([, c]) => c.checked).map(([d]) => d);
        await api.collab.setRecovery(devices, Number(pick.value));
      }, 'Recovery is set up: every chosen member confirmed');
      const sync = () => { const n = [...boxes.values()].filter(c => c.checked).length; pick.replaceChildren(); for (let k = 2; k <= Math.max(2, n); k++) { const o = el('option', null, `${k} of ${n} must agree`); o.value = String(k); pick.append(o); } pick.value = String(Math.min(Math.max(2, Math.ceil((n + 1) / 2)), Math.max(2, n))); save.disabled = n < 3; };
      for (const c of boxes.values()) c.addEventListener('change', sync);
      sync(); form.append(pick, save); node.after(form); open.disabled = true;
    });
    const node = line('If your device is lost', !r.active ? 'Not set up' : r.valid ? `Any ${r.threshold} of ${r.members.length} chosen members can restore the vault` : 'Made before the vault changed hands — set it up again', open);
    box.append(node);
  } else if (r.active) {
    box.append(line('Recovery', r.mine ? `You are one of ${r.members.length} recovery members` : `${r.threshold} of ${r.members.length} members can restore the vault`, ready ? button('Take over this vault…', () => api.collab.recoveryStart(), 'This device now holds the vault’s administration') : null));
  }
  for (const request of r.requests || []) {
    const who = (vault.members || []).find(m => m.device === request.from)?.alias || request.alias || 'A member';
    const actions = el('span', 'share-actions');
    actions.append(button('Approve', () => api.collab.recoveryApprove(request.id), `Approved ${who}`), button('Deny', () => api.collab.recoveryDeny(request.id), `Denied ${who}`));
    box.append(line(`${who} asks to take over this vault`, 'Approve only if you know the creator’s device is gone', actions));
  }
}
