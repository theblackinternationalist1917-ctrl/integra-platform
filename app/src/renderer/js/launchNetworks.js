import { plainError as plain } from './dom.js';
// Join, select and leave networks before opening a vault.
const $ = id => document.getElementById(id);
const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node; };
export function networkSteps(api, { go, busy: appBusy }) {
  const list = $('launcher-networks-list'), status = $('launcher-networks-status'), form = $('launcher-network-join');
  let busy = false, sequence = 0, available = false, pending = '';
  const say = message => { status.textContent = message || ''; };
  function lock(on) {
    busy = on; form.querySelectorAll('input,textarea,button').forEach(node => { node.disabled = on; });
    list.querySelectorAll('button').forEach(node => { node.disabled = on; });
    $('launcher-networks-back').disabled = on;
  }
  async function reload() {
    const ticket = ++sequence;
    const state = await api.networkMemberships();
    if (ticket !== sequence) return;
    if (!$('launcher-network-alias').value) $('launcher-network-alias').value = state.alias;
    const entries = state.networks.map(network => {
      const row = el('li', 'launcher-network-row');
      const open = el('button', 'launcher-network-open'); open.type = 'button'; open.setAttribute('aria-label', `Open ${network.name}`);
      const text = el('span', 'launcher-network-text'); text.append(el('strong', null, network.name), el('small', null, network.collection ? `${network.workspaces.length} legacy ${network.workspaces.length === 1 ? 'workspace' : 'workspaces'}` : network.paused ? 'Connection paused' : 'Open network'));
      open.append(el('span', 'launcher-network-avatar', network.name.slice(0, 1).toUpperCase()), text);
      open.addEventListener('click', () => run(async () => { await api.networkOpen(network.id); say(`Opened ${network.name}`); }));
      const leave = el('button', 'launcher-network-leave', 'Leave'); leave.type = 'button'; leave.setAttribute('aria-label', `Leave ${network.name}`);
      leave.addEventListener('click', () => run(async () => { const result = await api.networkLeave(network.id); if (result.left) { await reload(); say(`Left ${network.name}`); } }));
      row.append(open); if (!network.collection) row.append(leave); return row;
    });
    list.replaceChildren(...entries);
    $('launcher-networks-empty').hidden = entries.length > 0;
    $('launcher-networks-count').textContent = entries.length ? `${entries.length} ${entries.length === 1 ? 'network' : 'networks'}` : '';
  }
  async function run(work) { if (busy || appBusy()) return; lock(true); say(''); try { await work(); } catch (e) { say(plain(e)); } finally { lock(false); } }
  $('launcher-networks-back').addEventListener('click', () => { if (!busy) { go('home'); $('networks').focus(); } });
  $('launcher-networks-create').addEventListener('click', () => run(() => api.networks()));
  form.addEventListener('submit', event => {
    event.preventDefault();
    run(async () => {
      const invite = $('launcher-network-invite').value.trim(), alias = $('launcher-network-alias').value.trim();
      if (!invite) throw new Error('Paste a network invite code.');
      if (!alias) throw new Error('Choose a name others will see.');
      await api.networkJoin({ invite, alias }); $('launcher-network-invite').value = ''; await reload(); say('Joined the network. It is open in the Networks window.');
    });
  });
  window.addEventListener('focus', () => { if (document.body.dataset.view === 'networks' && !busy) reload().catch(e => say(plain(e))); });
  async function show(invite = '') { if (!available || busy || appBusy()) return; go('networks'); say(''); if (invite) $('launcher-network-invite').value = invite; try { await reload(); } catch (e) { say(plain(e)); } }
  const takeInvite = async () => { pending = await api.pendingInvite() || pending; if (available && pending) { const invite = pending; pending = ''; await show(invite); } };
  api.onInvite(() => takeInvite().catch(e => say(plain(e))));
  takeInvite().catch(e => say(plain(e)));
  return { show, async ready() { available = true; await takeInvite(); } };
}
