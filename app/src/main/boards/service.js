'use strict';
const crypto = require('node:crypto');
const { domainPromise } = require('../workflows/runtime');
const { context } = require('../workflows/commands');
const { publicPlan, newId, walk } = require('../goals/store');
const { capture, assertCurrent } = require('../vaultBoundary');
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const emptyBoard = () => ({ positions: {}, links: [] });
function legacyNodes(plan) {
  return [...walk(plan.children)].map(({ node: n, parent }) => ({ id: n.id, title: n.title, detail: n.detail || '',
    kind: n.kind === 'problems' ? 'assessment' : n.kind === 'task' ? 'goal' : n.kind, parent: parent?.id || null,
    due: n.due || null, status: n.status, materials: (n.materials || []).map(m => ({ id: digest(m.path).slice(0, 16), title: m.name, reference: m.external || m.vault && m.vault !== (plan.shared?.root || m.vault) ? `attachment_${digest(m.path).slice(0, 16)}` : m.path })),
    dependencies: [], contribution: 'group', policy: 'any', legacyAssessment: n.kind === 'problems' }));
}
function initialBoard(plan, nodes) {
  if (plan.board) return plan.board;
  if (plan.shared) return emptyBoard(); // Do not publish a member's old personal canvas on read.
  // Existing hand placement stays useful; normalize each sibling set into its frame.
  const positions = {};
  for (const parent of new Set(nodes.map(n => n.parent))) {
    const kids = nodes.filter(n => n.parent === parent), placed = kids.filter(n => plan.canvas?.positions?.[n.id]);
    const minX = Math.min(...placed.map(n => plan.canvas.positions[n.id].x)), minY = Math.min(...placed.map(n => plan.canvas.positions[n.id].y));
    for (const n of placed) { const p = plan.canvas.positions[n.id]; positions[n.id] = { x: p.x - minX + 24, y: p.y - minY + 24 }; }
  }
  return { positions, links: (plan.canvas?.links || []).map(({ from, to }) => ({ from, to })) };
}
class BoardService {
  constructor({ workflows, goals, vault, changed = () => {} }) { Object.assign(this, { workflows, goals, vault, changed }); this.queue = Promise.resolve(); }
  async list() {
    const list = (await this.goals.list()).map(p => ({ key: p.id, source: { plan: p.id }, title: p.title, shared: !!p.shared }));
    if (this.vault.isOpen) {
      try {
        const runtime = await this.workflows.current();
        const upgraded = new Set((runtime.checkpoint?.sources || []).filter(s => s.kind === 'plan').map(s => s.id));
        for (let i = list.length - 1; i >= 0; i--) if (upgraded.has(list[i].source.plan)) list.splice(i, 1);
        for (const p of await runtime.list()) if (p.type === 'goal') list.push({ key: `workflow_${p.id}`, source: { workflow: p.id }, title: p.title, group: runtime.head(p.id).record.plan.group, shared: !runtime.shared.local });
      } catch (e) { if (!/paused|membership or policy is unavailable/.test(e.message)) throw e; }
    }
    return list;
  }
  async inspect(source) {
    const domain = await domainPromise;
    domain.exact(source, [], ['workflow', 'plan']);
    domain.assert(!!source.workflow !== !!source.plan, 'Choose one board source'); domain.id(source.workflow || source.plan);
    if (source.workflow) {
      const runtime = await this.workflows.current(), view = await runtime.inspect(source.workflow);
      if (!view) throw new Error('Choose an existing plan');
      const actor = context(runtime), p = view.plan;
      const nodes = p.items.map(n => {
        const work = Object.entries(view.progress.work).filter(([k]) => k.endsWith(`:${n.id}`)).map(([, w]) => w);
        return { ...n, kind: n.kind || 'goal', due: n.due || null,
          status: (n.contribution === 'individual' ? view.progress.individual[n.id]?.state === 'complete' : work.length && work.every(w => w.complete)) ? 'done' : 'open' };
      });
      return { key: `workflow_${p.id}`, type: p.type, source, title: p.title, revision: p.revision, nodes, board: this.positions(nodes, p.board || emptyBoard(), domain), overview: p.overview,
        shared: !runtime.shared.local, group: p.group, parentGroup: p.parentGroup, conflict: view.conflict, admin: actor.admin,
        archivedGroup: !!(p.group && require('../collab/groups').readGroups(runtime.shared.docs.index).find(g => g.id === p.group)?.home?.archived),
        member: !p.group || require('../collab/groups').readGroups(runtime.shared.docs.index).find(g => g.id === p.group)?.people.includes(actor.person),
        progress: view.progress, requirements: p.requirements, responsibilities: view.private.responsibilities, nominations: view.private.nominations,
        requests: require('../workflows/support').entries(runtime, p.id),
        editable: actor.admin ? nodes.map(n => n.id) : Object.keys(view.private.extensions),
        own: view.private.responsibilities.filter(r => r.person === actor.person), pending: view.private.coordination };
    }
    const plan = publicPlan(await this.goals.raw(source.plan)), nodes = legacyNodes(plan);
    return { key: plan.id, source: { plan: plan.id }, title: plan.title, revision: digest(plan), nodes,
      board: this.positions(nodes, initialBoard(plan, nodes), domain), overview: plan.overview || { kind: 'inline', content: plan.summary || '', note: null },
      shared: !!plan.shared, conflict: false, admin: !plan.shared || plan.shared.writable !== false,
      editable: plan.shared?.writable === false ? [] : nodes.map(n => n.id), own: [], pending: [] };
  }
  positions(nodes, board, domain) {
    const copy = structuredClone(board), shape = domain.layoutBoard(nodes, board);
    for (const [id, p] of shape.boxes) if (!copy.positions[id]) copy.positions[id] = { x: p.x, y: p.y };
    return copy;
  }
  apply(input, { directUser = false, sourceChange = false, guard = () => {} } = {}) {
    const run = async () => {
      if (JSON.stringify(input).length > 2 * 1024 * 1024) throw new Error('Board command too large');
      const domain = await domainPromise;
      domain.exact(input, ['operationId', 'source', 'expectedRevision', 'changes']); domain.id(input.operationId);
      domain.unique(input.changes, (_, i) => i, 200);
      const owner = this.vault.isOpen ? capture(this.vault) : null;
      const check = () => { if (owner) assertCurrent(this.vault, owner); guard(); };
      const before = await this.inspect(input.source); check();
      if (before.revision !== input.expectedRevision || before.conflict) throw Object.assign(new Error('The board changed. Reload before editing.'), { code: 'WORKFLOW_CONFLICT' });
      const edits = this.expand(before, input.changes, domain);
      for (const c of edits) if (c.action === 'overview') {
        require('./presentation').overview(c.value);
        if (!sourceChange && (before.overview.kind === 'note' || c.value.kind !== before.overview.kind || c.value.note !== before.overview.note))
          throw new Error('Use Overview source controls, or edit the canonical note');
      }
      if (before.type === 'curriculum' && edits.some(c => !['title', 'overview'].includes(c.action))) throw new Error('Use curriculum controls to edit educational content');
      if (this.validateOverview) for (const c of edits) if (c.action === 'overview') await this.validateOverview(before, c.value);
      check();
      if (input.source.workflow) {
        const runtime = await this.workflows.current(), changes = this.nativeChanges(before, edits, domain);
        await runtime.apply({ operationId: input.operationId, action: 'board', workflow: input.source.workflow, expectedRevision: input.expectedRevision, changes }, check);
      } else {
        await this.goals.revise(input.source.plan, plan => {
          check(); if (digest(publicPlan(plan)) !== input.expectedRevision) throw Object.assign(new Error('The board changed. Reload before editing.'), { code: 'WORKFLOW_CONFLICT' });
          return this.editLegacy(plan, before, edits, domain, directUser);
        });
      }
      check(); this.changed(); return this.inspect(input.source);
    };
    const next = this.queue.then(run, run); this.queue = next.catch(() => {}); return next;
  }
  expand(before, changes, domain) {
    return changes.map(c => {
      if (c.action === 'editCard') {
        domain.exact(c, ['action', 'id', 'patch']); domain.exact(c.patch, [], ['title', 'detail', 'parent', 'due', 'materials']);
        const old = before.nodes.find(n => n.id === c.id); if (!old || old.legacyAssessment) throw new Error('Choose an editable goal');
        const node = { ...old, ...c.patch }; delete node.status; delete node.legacyAssessment; return { action: 'put', node };
      }
      if (c.action === 'addCard') {
        domain.exact(c, ['action', 'title'], ['parent', 'kind', 'detail', 'due', 'individual']);
        return { action: 'put', node: { id: newId(), title: c.title, detail: c.detail || '', kind: c.kind || 'goal', parent: c.parent || null,
          due: c.due || null, dependencies: [], contribution: c.individual ? 'individual' : 'group', policy: c.individual ? 'individual' : 'any', materials: [] } };
      }
      return c;
    });
  }
  nativeChanges(before, changes, domain) {
    const nodes = structuredClone(before.nodes), out = [];
    for (const c of changes) {
      if (c.action === 'title' || c.action === 'overview') {
        domain.exact(c, ['action', 'value']);
        out.push({ action: 'edit', patch: { [c.action === 'title' ? 'title' : 'overview']: c.value } });
      } else if (c.action === 'arrange') { domain.exact(c, ['action', 'board']); out.push(c); }
      else if (c.action === 'remove') { domain.exact(c, ['action', 'id']); out.push({ action: 'removeItem', item: c.id }); }
      else if (c.action === 'put') {
        domain.exact(c, ['action', 'node']); const n = structuredClone(c.node);
        delete n.status; delete n.legacyAssessment;
        domain.item(n); const i = nodes.findIndex(v => v.id === n.id); if (i >= 0) nodes[i] = n; else nodes.push(n);
        out.push({ action: 'upsertItem', item: n });
      } else throw new Error('Unknown board content command');
    }
    return out;
  }
  editLegacy(plan, before, changes, domain, directUser) {
    let data = structuredClone(plan.board || initialBoard(plan, legacyNodes(plan)));
    for (const c of changes) {
      if (c.action === 'title') { domain.exact(c, ['action', 'value']); domain.text(c.value, 200); plan.title = c.value; }
      else if (c.action === 'overview') { domain.exact(c, ['action', 'value']); plan.overview = require('./presentation').overview(c.value); }
      else if (c.action === 'arrange') {
        domain.exact(c, ['action', 'board']); domain.board(c.board);
        const positions = Object.fromEntries(Object.entries(data.positions).filter(([id]) => Object.hasOwn(c.board.positions, id)));
        for (const [id, p] of Object.entries(c.board.positions))
          if (JSON.stringify(p) !== JSON.stringify(before.board.positions[id])) positions[id] = structuredClone(p);
        data = { positions, links: structuredClone(c.board.links) };
      }
      else if (c.action === 'complete') {
        if (!directUser) throw new Error('Completion requires a direct user command');
        domain.exact(c, ['action', 'id', 'value']); domain.assert(typeof c.value === 'boolean');
        const n = [...walk(plan.children)].find(h => h.node.id === c.id)?.node;
        if (!n || ['problems', 'frame'].includes(n.kind)) throw new Error('This card cannot be completed here');
        n.status = c.value ? 'done' : 'open'; n.completedAt = c.value ? Date.now() : null;
      } else if (c.action === 'put') {
        domain.exact(c, ['action', 'node']); const n = c.node; domain.item(n);
        domain.text(n.title, 200); domain.text(n.detail, 4000);
        if (n.policy !== 'any' || n.contribution !== 'group') throw new Error('Individual responsibilities require an upgraded workflow');
        const hits = [...walk(plan.children)], old = hits.find(h => h.node.id === n.id);
        domain.validateContainment([...legacyNodes(plan).filter(v => v.id !== n.id), n]);
        if (!/^[a-z0-9]{4,16}$/.test(n.id)) throw new Error('Invalid legacy card identity');
        if (old?.node.kind === 'problems') throw new Error('Existing assessment content is preserved until curriculum migration');
        const target = n.parent ? hits.find(h => h.node.id === n.parent)?.node : plan;
        if (!target) throw new Error('Missing parent');
        let at = null;
        if (old) { const list = old.parent ? old.parent.children : plan.children; if ((old.parent?.id || null) === n.parent) at = list.indexOf(old.node); list.splice(list.indexOf(old.node), 1); }
        const node = Object.assign(old?.node || { id: n.id, status: 'open', children: [] }, { title: n.title, detail: n.detail,
          kind: n.kind === 'goal' || !n.kind ? 'task' : n.kind, due: n.due || null });
        // Existing private/external attachments survive; portable vault references are edited independently.
        const originals = node.materials || [];
        node.materials = n.materials.map(m => {
          const original = originals.find(v => digest(v.path).slice(0, 16) === m.id);
          if (original) return original;
          if (m.reference.startsWith('attachment_')) throw new Error('Unknown attachment');
          return { path: m.reference, name: m.title, vault: plan.shared?.root || this.vault.root };
        });
        (target.children ||= []).splice(at ?? target.children.length, 0, node);
      } else if (c.action === 'remove') {
        domain.exact(c, ['action', 'id']); const hit = [...walk(plan.children)].find(h => h.node.id === c.id);
        if (!hit || hit.node.children?.length || hit.node.kind === 'problems') throw new Error('Move children first; existing assessment content is preserved');
        const list = hit.parent ? hit.parent.children : plan.children; list.splice(list.indexOf(hit.node), 1);
      } else throw new Error('Unknown board command');
    }
    const nodes = legacyNodes(plan); domain.validateContainment(nodes);
    const ids = new Set(nodes.map(n => n.id));
    data.positions = Object.fromEntries(Object.entries(data.positions).filter(([id]) => ids.has(id)));
    data.links = data.links.filter(l => ids.has(l.from) && ids.has(l.to)); domain.board(data, ids);
    plan.board = data; return plan;
  }
  async create({ title = 'Untitled board', shared = false, native = false, group = null } = {}) {
    if ((!native && !group) || !this.vault.isOpen) return this.inspect({ plan: (await this.goals.save({ title, mode: 'manual', points: false, children: [], board: emptyBoard() })).id });
    const owner = capture(this.vault), check = () => assertCurrent(this.vault, owner), runtime = await this.workflows.current(); check();
    if (!runtime.shared.local && !runtime.checkpoint) throw new Error('The vault creator must enable shared boards first');
    const selected = group && require('../collab/groups').readGroups(runtime.shared.docs.index).find(g => g.id === group);
    if (group && (!selected || selected.home?.archived)) throw new Error('Choose an active group');
    const id = newId(), now = new Date().toISOString();
    await runtime.apply({ operationId: crypto.randomUUID(), action: 'create', expectedRevision: null, plan: {
      schema: 1, id, vault: runtime.shared.id, group, parentGroup: selected?.home?.parent || null, type: 'goal', revision: 0, title, items: [], requirements: [],
      mode: null, objectives: [], overview: { kind: 'inline', content: '', note: null }, board: emptyBoard(), created: now, updated: now,
    } }, check);
    return this.inspect({ workflow: id });
  }
}
module.exports = { BoardService, legacyNodes, initialBoard };
