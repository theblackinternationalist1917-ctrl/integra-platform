'use strict';
// Child lifecycle and request receipts live in the existing canonical task transaction.
const KINDS = ['child.begin', 'child.state', 'child.request', 'child.receipt', 'child.abandon', 'child.root_state'];
const STATES = ['running', 'completed', 'failed', 'interrupted', 'cancelled', 'budget_exhausted', 'incomplete'];
const CAPS = new Set(['vault.read', 'search_web', 'fetch_url', 'private_draft']);
const usage = () => ({ requests: 0, input_tokens: 0, output_tokens: 0, usd_known: 0, cost_complete: true, tokens_complete: true });
function text(v, max = 200) {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Error('Invalid child assignment field');
  return v;
}
function budget(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Invalid child budget');
  for (const [k, n] of Object.entries(v)) if (!['max_requests', 'max_tokens', 'max_usd'].includes(k) || typeof n !== 'number' || !Number.isFinite(n) || n <= 0) throw new Error('Invalid child budget');
  return { ...v };
}
function limit(subject, limits) {
  const spent = subject.usage;
  if ('max_usd' in limits && spent.cost_complete === false) return 'unknown_cost';
  if ('max_tokens' in limits && spent.tokens_complete === false) return 'unknown_tokens';
  const amounts = { max_requests: spent.requests, max_tokens: spent.input_tokens + spent.output_tokens, max_usd: spent.usd_known };
  return Object.entries(limits).some(([k, n]) => amounts[k] >= n) ? 'budget_exhausted' : null;
}
function apply(record, entry, at) {
  const kind = entry.type;
  if (!KINDS.includes(kind)) throw new Error('Unknown child entry');
  if (kind === 'child.root_state') {
    if (!STATES.includes(entry.state)) throw new Error('Invalid child root state');
    if ('budget' in entry) record.budget = budget(entry.budget);
    if (entry.state === 'cancelled') { record.desired = 'cancel'; cancel(record, at); }
    const required = entry.required_children || Object.keys(record.children || {});
    if (!Array.isArray(required) || required.some(k => !record.children?.[k])) throw new Error('Invalid required children');
    if (entry.state === 'completed' && required.some(k => record.children[k].state !== 'completed')) return { refused: 'unfinished_children' };
    record.state = record.desired === 'cancel' ? 'cancelled' : entry.state;
    for (const assignment of record.assignments) if (assignment.id === entry.assignment) {
      assignment.status = record.state; assignment.ended = record.state === 'running' ? null : at;
    }
    return { ok: true };
  }
  const id = text(entry.child_id), children = record.children ||= {};
  let child = children[id];
  if (kind === 'child.begin') {
    if (record.desired === 'cancel' || record.state === 'cancelled') return { refused: 'cancelled' };
    const scope = entry.capabilities || [];
    if (!Array.isArray(scope) || scope.some(k => !CAPS.has(k))) throw new Error('Child capability exceeds read-only scope');
    if (entry.spec !== undefined && (!entry.spec || typeof entry.spec !== 'object' || Array.isArray(entry.spec) || Buffer.byteLength(JSON.stringify(entry.spec)) > 128000)) throw new Error('Invalid helper input');
    const binding = text(entry.binding, 256), limits = budget(entry.budget || {});
    if (child) {
      if (child.binding !== binding || JSON.stringify(child.capabilities) !== JSON.stringify(scope)) throw new Error('Child assignment identity changed');
      if (child.state === 'completed') return { ok: true, child: structuredClone(child) };
      if (Object.values(child.requests).some(r => r.state === 'reserved')) return { refused: 'in_flight' };
      Object.assign(child, { state: 'running', budget: limits, updated: at });
    } else {
      if (Object.keys(children).length >= 200) throw new Error('Too many child assignments');
      child = children[id] = { id, binding, kind: text(entry.kind, 50), objective: text(entry.objective, 4000), capabilities: scope,
        state: 'running', budget: limits, requests: {}, usage: usage(), created: at, updated: at };
      if (entry.spec !== undefined) child.spec = structuredClone(entry.spec);
    }
    return { ok: true, child: structuredClone(child) };
  }
  if (!child) throw new Error('Unknown child assignment');
  if (kind === 'child.state') {
    const state = entry.state;
    if (!STATES.includes(state)) throw new Error('Invalid child state');
    if (record.desired === 'cancel' || child.state === 'cancelled') return { refused: 'cancelled' };
    if (child.state === 'completed') return { ok: true, child: structuredClone(child) };
    if (state === 'completed') {
      const result = entry.result;
      if (!result || typeof result !== 'object' || Array.isArray(result) || Buffer.byteLength(JSON.stringify(result)) > 64000) throw new Error('Invalid child result');
      if (Object.values(child.requests).some(r => r.state === 'reserved')) return { refused: 'in_flight' };
      child.result = structuredClone(result);
    }
    Object.assign(child, { state, updated: at });
    return { ok: true, child: structuredClone(child) };
  }
  const token = text(entry.request_id), requests = child.requests, found = requests[token];
  if (kind === 'child.request') {
    if (record.desired === 'cancel' || child.state !== 'running') return { refused: 'cancelled' };
    if (found) return { refused: 'already_reserved' };
    for (const [subject, limits] of [[record, record.budget || {}], [child, child.budget]]) {
      if ('max_usd' in limits && entry.priced_model !== true) return { refused: 'unknown_cost' };
      const why = limit(subject, limits); if (why) return { refused: why };
      if (('max_usd' in limits || 'max_tokens' in limits) && Object.values(children).some(c => Object.values(c.requests).some(r => r.state === 'reserved'))) return { refused: 'pending_usage' };
    }
    if (Object.keys(requests).length >= 2048) throw new Error('Too many child requests');
    requests[token] = { state: 'reserved', at };
    for (const subject of [record, child]) subject.usage.requests++;
    return { ok: true };
  }
  if (!found) throw new Error('Unknown child request');
  if (found.state === 'received') return { ok: true, duplicate: true };
  if (kind === 'child.abandon') {
    if (found.state !== 'reserved') return { ok: true };
    const known = entry.not_dispatched === true;
    Object.assign(found, { state: known ? 'not_started' : 'unknown', ended: at });
    for (const subject of [record, child]) {
      if (known) subject.usage.requests--;
      else Object.assign(subject.usage, { cost_complete: false, tokens_complete: false });
    }
    return { ok: true };
  }
  if (kind !== 'child.receipt') throw new Error('Unknown child entry');
  if (found.state === 'not_started') throw new Error('A non-dispatched request cannot have a receipt');
  const row = entry.usage;
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid child request receipt');
  const measured = Object.fromEntries(['input_tokens', 'output_tokens', 'usd'].map(k => [k,
    typeof row[k] === 'number' && Number.isFinite(row[k]) && row[k] >= 0 ? row[k] : null]));
  Object.assign(found, { state: 'received', ended: at, usage: measured });
  for (const subject of [record, child]) {
    const spent = subject.usage;
    for (const k of ['input_tokens', 'output_tokens']) spent[k] += Math.trunc(measured[k] || 0);
    spent.usd_known = Math.round((spent.usd_known + (measured.usd || 0)) * 1e6) / 1e6;
    spent.cost_complete = spent.cost_complete !== false && measured.usd !== null;
    spent.tokens_complete = spent.tokens_complete !== false && measured.input_tokens !== null && measured.output_tokens !== null;
  }
  return { ok: true };
}
function cancel(record, at) {
  for (const child of Object.values(record.children || {})) if (!['completed', 'failed', 'cancelled'].includes(child.state)) Object.assign(child, { state: 'cancelled', updated: at });
}
function project(record) {
  if (!record) return record;
  const pending = Object.values(record.children || {}).reduce((n, c) => n + Object.values(c.requests).filter(r => r.state === 'reserved').length, 0);
  if (pending) Object.assign(record.usage, { in_flight: pending, cost_complete: false, tokens_complete: false });
  return record;
}
module.exports = { KINDS, apply, cancel, project };
