'use strict';
// Group review metadata belongs to the same durable task record as each proposal decision.
function recordProposal(record, id, proposal) {
  const groups = record.change_sets ||= {};
  const info = proposal.change_set;
  for (const group of Object.values(groups)) {
    const old = group.members[proposal.path];
    if (old?.status === 'pending' && old.proposal_id !== id) old.status = 'superseded';
  }
  if (!info?.id) return;
  const group = groups[info.id] ||= { id: info.id, objective: info.objective, size: info.size, members: {} };
  group.members[proposal.path] = { path: proposal.path, proposal_id: id, status: 'pending' };
}
function recordDecision(record, id, status) {
  for (const group of Object.values(record.change_sets || {})) {
    for (const member of Object.values(group.members)) if (member.proposal_id === id) member.status = status;
  }
}
module.exports = { recordProposal, recordDecision };
