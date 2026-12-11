'use strict';
/*
 * A plan shared through a shared vault (collab/agenda.js) is two things joined: what everyone in
 * the vault sees, and what is this person's alone, kept on this Mac in goals/shared/<plan>.json:
 *
 *   problem sets   the questions, their answer keys, the attempts, and whether the set was passed —
 *                  each member writes and takes their own, and nobody's grade overwrites another's
 *   folding        which goals are collapsed
 *   attachments    files from outside the vault, or from another vault: they open only on this Mac
 *
 * `join` lays the personal parts over the vault's copy; `personal` takes them back out to save.
 */
const { cleanCanvas } = require('./canvas');
const { sharable } = require('../collab/agenda');

// store.js's walk, here too: store.js requires this file.
function* walk(nodes) { for (const node of nodes || []) { yield { node }; yield* walk(node.children); } }

/** The vault's copy of a plan with this person's parts laid over it, and `shared` saying where it lives. */
function join(plan, mine, vault) {
  const nodes = mine?.nodes || {};
  for (const { node } of walk(plan.children)) {
    const own = nodes[node.id];
    if (!own) continue;
    node.collapsed = own.collapsed === true;
    node.set = own.set || null;
    node.spare = own.spare || null;
    node.attempts = Array.isArray(own.attempts) ? own.attempts : [];
    node.materials = [...node.materials, ...(Array.isArray(own.materials) ? own.materials : [])].slice(0, 50);
    if (node.kind === 'problems') {
      node.status = ['open', 'done', 'failed'].includes(own.status) ? own.status : 'open';
      node.completedAt = node.status === 'done' ? own.completedAt || null : null;
    }
  }
  plan.canvas = cleanCanvas(mine?.canvas, plan.children);
  plan.updated = Math.max(plan.updated || 0, mine?.updated || 0);
  plan.shared = { vault: vault.id, name: vault.name, root: vault.root, by: plan.sharedBy || '', writable: !vault.blocked, reason: vault.blocked || '' };
  delete plan.sharedBy;
  return plan;
}

/** This person's parts of a shared plan, to keep on this Mac. */
function personal(plan) {
  const nodes = {};
  for (const { node } of walk(plan.children)) {
    const own = {
      collapsed: node.collapsed === true || undefined,
      set: node.set || undefined,
      spare: node.spare || undefined,
      attempts: node.attempts?.length ? node.attempts : undefined,
      materials: (node.materials || []).filter((m) => !sharable(m, plan.shared.root)),
      ...(node.kind === 'problems' ? { status: node.status, completedAt: node.completedAt } : {}),
    };
    if (!own.materials.length) delete own.materials;
    if (node.kind === 'problems' && own.status === 'open') { delete own.status; delete own.completedAt; }
    for (const key of Object.keys(own)) if (own[key] === undefined) delete own[key];
    if (Object.keys(own).length) nodes[node.id] = own;
  }
  return { updated: plan.updated, nodes, canvas: cleanCanvas(plan.canvas, plan.children) };
}

module.exports = { join, personal };
