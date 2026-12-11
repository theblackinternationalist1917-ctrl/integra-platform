'use strict';
/*
 * Shared curricula: a Fixed course an administrator publishes to a shared vault or one of its
 * groups. Three parts, each kept where it belongs:
 *
 *   the curriculum   a workflow (workflows/): one task per lesson or practice set, one shared
 *                    phase per unit, every current participant required — so group progress is
 *                    each person's own declaration, counted by the same reducer as Goals
 *   its content      an admin-signed `content` record beside it, carried peer to peer; every
 *                    member can read the course, as with any vault material
 *   your study       a local copy of the content in curricula/<vault>/ with this person's
 *                    progress, never sent anywhere — answers are marked here, as for any course
 *
 * Passing practice or finishing a lesson never declares completion. The learner marks their own
 * part complete, and may do so for any unit, ahead of the group.
 */
const path = require('node:path');
const crypto = require('node:crypto');
const { CourseStore } = require('../goals/courses');
const { envelope, hash } = require('../workflows/crypto');
const { context, people } = require('../workflows/commands');
const { readGroups } = require('../collab/groups');

/** The local copy's id: CourseStore ids are short; workflow ids need not be. */
const localId = workflow => `s${crypto.createHash('sha256').update(workflow).digest('hex').slice(0, 24)}`;

class SharedCurricula {
  constructor({ workflows, courses, dataDir }) {
    Object.assign(this, { workflows, courses, dataDir });
    this.stores = new Map();
  }

  async runtime() {
    const runtime = await this.workflows.current();
    if (runtime.shared.local) throw new Error('Open a shared vault to share curricula');
    return runtime;
  }
  store(runtime) {
    const id = runtime.shared.id;
    if (!this.stores.has(id)) this.stores.set(id, new CourseStore(path.join(this.dataDir, 'curricula', id), { linear: false }));
    return this.stores.get(id);
  }

  /** The published content as a local course, refreshed when a newer revision arrives. */
  async local(runtime, workflow) {
    const course = runtime.content(workflow);
    if (!course) throw new Error('This curriculum’s lessons have not arrived yet');
    const store = this.store(runtime), id = localId(workflow), copy = { ...course, id };
    const kept = await store.course(id).catch(() => null);
    if (!kept || JSON.stringify(kept) !== JSON.stringify(copy)) await store.add(copy);
    return { store, id };
  }

  /** Every published curriculum with content: yours to study, or the vault's to browse. */
  async list() {
    const runtime = await this.workflows.current();
    if (runtime.shared.local) return { shared: false, admin: false, enabled: false, curricula: [], groups: [] };
    const actor = context(runtime), groups = readGroups(runtime.shared.docs.index);
    const curricula = [];
    for (const w of await runtime.list()) {
      if (w.type !== 'curriculum' || !runtime.content(w.id)) continue;
      const plan = runtime.head(w.id).record.plan, group = groups.find(g => g.id === plan.group);
      let members = [];
      try { members = people(runtime, plan); } catch { /* an archived group: browse only */ }
      const { store, id } = await this.local(runtime, w.id);
      const summary = await store.summary(await store.course(id), await store.progress(id));
      const view = await runtime.inspect(w.id);
      const phases = Object.values(view.progress.phases);
      curricula.push({ ...summary, id: w.id, mode: plan.mode, shared: true, revision: plan.revision, conflict: w.conflict,
        group: plan.group, groupName: group?.name || null, archived: !!group?.home?.archived, assigned: members.includes(actor.person),
        units: phases.length, unitsReady: phases.filter(p => p.ready).length });
    }
    return { shared: true, admin: actor.admin, enabled: !!runtime.checkpoint, curricula,
      groups: groups.filter(g => !g.home?.archived).map(g => ({ id: g.id, name: g.name, parent: g.home?.parent || null })) };
  }

  /** The course without its keys, your progress, and where you and the group stand on each unit. */
  async open(workflow) {
    const runtime = await this.runtime(), { store, id } = await this.local(runtime, workflow);
    const opened = await store.open(id), view = await runtime.inspect(workflow), actor = context(runtime);
    const plan = view.plan;
    let members = [];
    try { members = people(runtime, plan); } catch { /* archived: read only */ }
    const mine = Object.fromEntries(view.private.responsibilities.filter(r => r.person === actor.person)
      .map(r => [r.item, { state: r.state === 'excused' ? 'excused' : r.completion.state, ready: r.provisioning === 'ready' }]));
    const items = Object.fromEntries(plan.items.map(i => {
      const req = plan.requirements.find(r => r.work.some(w => w.item === i.id));
      return [i.id, { group: !!view.progress.work[`${req?.id}:${i.id}`]?.complete, mine: mine[i.id] || null }];
    }));
    const units = Object.fromEntries(Object.entries(view.progress.phases).map(([unit, p]) => [unit, { ready: p.ready }]));
    opened.course.id = workflow;
    return { ...opened, shared: { workflow, revision: plan.revision, assigned: members.includes(actor.person), conflict: view.conflict, items, units } };
  }

  async check(workflow, question, response) { const { store, id } = await this.local(await this.runtime(), workflow); return store.check(id, question, response); }
  async step(workflow, item, index, done) { const { store, id } = await this.local(await this.runtime(), workflow); return store.step(id, item, index, done); }
  async submit(workflow, item, answers) { const { store, id } = await this.local(await this.runtime(), workflow); return store.submit(id, item, answers); }

  /** Get your completion credentials ready, so marking your part complete works straight away. */
  async prepare(workflow) {
    const runtime = await this.runtime();
    if (!runtime.head(workflow)) throw new Error('That curriculum does not exist');
    return runtime.prepareCredentials(workflow);
  }

  /**
   * Publish one of your approved courses to the vault (`group` null) or a group. Retrying with
   * the same operation finishes whatever an interrupted attempt left undone.
   */
  async publish({ operationId, course: courseId, group = null }, guard = () => {}) {
    if (typeof operationId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(operationId)) throw new Error('An operation ID is required');
    const runtime = await this.runtime(), actor = context(runtime);
    if (!actor.admin) throw new Error('Only administrators can share curricula with the vault');
    if (!runtime.checkpoint) throw new Error('The vault creator must enable shared workflows first');
    const course = await this.courses.course(String(courseId)); guard();
    if (course.status === 'draft') throw new Error('Review and approve the course before sharing it');
    const selected = group && readGroups(runtime.shared.docs.index).find(g => g.id === group);
    if (group && (!selected || selected.home?.archived)) throw new Error('Choose an active group');
    const content = { ...course, id: null };
    if (Buffer.byteLength(JSON.stringify(content)) > 1.5 * 1024 * 1024) throw new Error('Courses over 1.5 MB cannot be shared through the vault yet; share it as a file');
    const id = `cur_${hash({ curriculum: operationId, vault: runtime.shared.id }).slice(0, 32)}`;
    if (!runtime.head(id)) {
      const now = new Date().toISOString();
      const plan = { schema: 1, id, vault: runtime.shared.id, group, parentGroup: selected?.home?.parent || null, type: 'curriculum', revision: 0,
        title: course.title.slice(0, 500), mode: course.mode, objectives: [], requirements: [],
        items: course.units.flatMap(u => u.items.map(i => ({ id: i.id, title: i.title, detail: '', parent: null, dependencies: [],
          contribution: 'group', policy: 'participants', materials: [] }))),
        overview: { kind: 'inline', content: course.summary || '', note: null }, created: now, updated: now };
      if (!people(runtime, plan).length) throw new Error('That group has no members yet');
      await runtime.apply({ operationId: `${operationId}_create`, action: 'create', expectedRevision: null, plan }, guard);
    }
    // One shared phase per unit: everyone currently in the group, each declaring their own part.
    for (const [n, unit] of course.units.entries()) {
      const state = runtime.head(id);
      if (state.record.plan.requirements.some(r => r.id === unit.id)) continue;
      await runtime.apply({ operationId: `${operationId}_unit${n}`, action: 'publishRequirements', workflow: id,
        expectedRevision: state.record.plan.revision, expectedRequirementRevision: 0,
        requirement: { id: unit.id, scope: 'phase', work: unit.items.map(i => ({ item: i.id })) } }, guard);
    }
    if (JSON.stringify(runtime.content(id)) !== JSON.stringify(runtime.domain.checkCourse(structuredClone(content)))) {
      const previous = runtime.contents.get(id);
      await runtime.storage.serial(async () => {
        guard();
        const record = envelope(runtime.shared, 'content', { workflow: id, sequence: previous ? previous.sequence + 1 : 0, course: runtime.domain.checkCourse(structuredClone(content)) });
        const accepted = await runtime.ingest(record, { local: true, guard });
        if (accepted.rejected) throw new Error(accepted.reason);
      });
    }
    return { id };
  }
}

module.exports = { SharedCurricula, localId };
