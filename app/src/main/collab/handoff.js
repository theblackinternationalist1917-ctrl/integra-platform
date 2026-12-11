'use strict';
/*
 * A last exchange with the people who hold a vault together — its creator and administrators —
 * before this Mac goes away (leaving the vault, or quitting). Edits already travel as they are made
 * to whoever is online; this makes each of them compare notes and plans with us once more, so
 * anything they have not taken yet is pulled now, and waits until they have stopped asking.
 *
 * It cannot promise delivery — there is no receipt in the protocol, and an administrator who is
 * offline gets nothing — so it says who was reached, and the caller says so to the person.
 */
const QUIET_MS = 1200;
const TIMEOUT_MS = 6000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The connected members who keep the vault: its creator and administrators — or everyone, when this
 * Mac is itself one of them (the people it leaves behind must have its work) or in a vault with no roles yet.
 */
function keepers(shared) {
  const p = shared.permissions, all = !p.roles || p.isAdmin();
  return [...shared.peers].filter((peer) => peer.authed && peer.policy?.ready && (all || p.isAdmin(peer.device)));
}

async function handoff(shared, { timeoutMs = TIMEOUT_MS, quietMs = QUIET_MS } = {}) {
  const peers = keepers(shared), began = Date.now();
  for (const peer of peers) { peer.policy.started = null; peer.policy.digest(); }
  while (peers.length && Date.now() - began < timeoutMs) {
    await wait(100);
    const last = Math.max(began, ...peers.map((peer) => peer.servedAt || 0));
    if (!peers.some(peer => peer.syncServing) && Date.now() - last >= quietMs) break;
  }
  return { reached: peers.length };
}

module.exports = { handoff, keepers };
