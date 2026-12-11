'use strict';
const { makeHub, canonicalHubDir } = require('./files');
const path = require('node:path');
const crypto = require('node:crypto');
const network = require('../collab/network');
const keys = require('../collab/keys');
const { serialQueue } = require('../collab/privateFile');
const PREFIX = 'integra-network:v1:';
const defaults = require('./defaultNetwork');
class Networks {
  constructor({ service, ready, dataDir, kernel = null }) {
    Object.assign(this, { service, ready, dataDir, kernel });
    this.queue = serialQueue();
  }
  async entries() {
    await this.ready;
    this.dataDir = await canonicalHubDir(this.dataDir);
    const { vaults } = await this.service.registry.read();
    return Object.entries(vaults).filter(([, v]) => v.kind !== 'direct');
  }
  async current(id) {
    if (!network.ID.test(id) || !(await this.entries()).some(([key]) => key === id)) throw new Error('Join this network first');
    const shared = this.service.live(id);
    if (!shared) throw new Error(this.service.paused.get(id) || 'This network is paused; try reconnecting');
    const access = require('../collab/contentAccess').access(shared);
    if (access.blocked) throw new Error(access.reason || 'Network recovery must finish before its contents can be read');
    if (shared.disabled) throw new Error('This network membership is no longer active');
    return shared;
  }
  async list() {
    const out = [], legacy = [];
    for (const [id, entry] of await this.entries()) {
      const shared = this.service.live(id);
      const accessible = shared && !shared.disabled && !require('../collab/contentAccess').access(shared).blocked;
      const profile = accessible ? network.profile(shared.docs.index) : null;
      const standalone = !profile?.workspace && (entry.kind === 'network' || !!profile);
      if (standalone && entry.kind !== 'network') await this.service.registry.markNetwork?.(id);
      (standalone ? out : legacy).push({ id, name: profile?.name || entry.name, about: profile?.about || '',
        parentGlobalId: profile?.parentGlobalId || null,
        waiting: !accessible || !shared.permissions.ready, cacheReady: !!accessible && shared.permissions.ready, offline: !this.service.open.get(id)?.swarm?.online, paused: this.service.paused.get(id) || this.service.notices.get(id) || '', peers: shared?.peers.size || 0 });
    }
    if (legacy.length) out.push(defaults.summary(legacy.sort((a, b) => a.name.localeCompare(b.name))));
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
  async create({ name, about = '', alias = '', parentGlobalId = null, carryOver = false }) {
    const clean = keys.cleanName(name, 60);
    if (!clean || typeof about !== 'string' || about.length > 12000) throw new Error('Give the network a name and a short overview');
    const parent = parentGlobalId ? String(parentGlobalId) : null;
    await this.ready;
    const savedAlias = (await this.service.registry.read()).alias || 'Member';
    const cleanAlias = String(alias || '').trim() || savedAlias;
    keys.cleanAlias(cleanAlias);
    const root = path.join(this.dataDir, crypto.randomBytes(16).toString('hex'));
    await makeHub(root);
    const { id } = await this.service.createShared({ root, name: clean, alias: cleanAlias, kind: 'network' });
    const shared = await this.current(id);
    await shared.workflows.upgrade('network_v1', [], { directCreator: true, consumers: ['goals-v1', 'curricula-v1', 'overview-v1'] });
    await network.mutate(shared, map => map.set('profile', {
      version: 1, name: clean, about, contributors: [], revision: 0,
      ...(parent ? { parentGlobalId: parent } : {}),
    }));
    await network.saveResource(shared, { kind: 'core', title: 'Start here', body: about || 'Introduce your network.', revision: -1 });
    // Optional Organic Centralism carry-over: seed a new subnet with its parent network's core docs & templates.
    if (parent && carryOver) {
      try {
        const parentShared = await this.current(parent);
        const { parseRef } = require('./libraryStore');
        const parentMap = parentShared.docs.index.getMap(network.ROOT);
        for (const [key, res] of parentMap.entries()) {
          if (key === 'profile' || !res || !['core', 'document-template', 'plan', 'curriculum', 'atlas', 'feeds'].includes(res.kind)) continue;
          if (res.kind === 'core' && res.title === 'Start here') continue;
          if (parseRef(res)) continue;
          await network.saveResource(shared, {
            kind: res.kind, title: res.title, body: res.body || '', url: res.url || '',
            files: Array.isArray(res.files) ? res.files : [], revision: -1,
          });
        }
      } catch { /* parent may be offline or paused; subnet still initializes cleanly solo */ }
    }
    try {
      if (this.kernel?.topology && !this.kernel.topology.scopes.has(id)) {
        this.kernel.topology.createScope({ id, kind: parent ? 'subnet' : 'global', title: clean, parentGlobalId: parent });
      }
    } catch { /* non-fatal if scope mirror already exists */ }
    return id;
  }
  async join({ invite, alias }) {
    if (typeof invite !== 'string') throw new Error('Paste a network invite code');
    const code = invite.startsWith(PREFIX) ? invite.slice(PREFIX.length) : invite, decoded = keys.decodeInvite(code);
    if (decoded.direct) throw new Error('That is a private contact code. Use Connect in Community.');
    keys.cleanAlias(alias);
    await this.ready;
    if ((await this.entries()).some(([id]) => id === decoded.vaultId)) return decoded.vaultId;
    const root = path.join(this.dataDir, decoded.vaultId);
    await makeHub(root);
    const { id } = await this.service.join({ invite: code, root, alias, ...(invite.startsWith(PREFIX) ? { kind: 'network' } : {}) });
    return id;
  }
  leave(id) { return this.queue(async () => {
    if (!(await this.entries()).some(([key]) => key === id)) throw new Error('You are not a member of this network');
    await this.service.handoff(id);
    // The template cache is copies of what members can fetch again; it is not archived with the membership.
    const live = this.service.live?.(id);
    if (live) await require('node:fs/promises').rm(path.join(live.dataDir, id, 'library'), { recursive: true, force: true }).catch(() => {});
    await this.service.leave(id);
    return { left: true };
  }); }
  async invite(id) { await this.current(id); const standalone = (await this.list()).some(n => n.id === id); return (standalone ? PREFIX : '') + await this.service.invite(id); }
  async state(id, channel = '') {
    const group = (await this.list()).find(n => n.collection);
    if (id === defaults.ID) return defaults.state(group);
    const shared = await this.current(id);
    if (typeof channel !== 'string' || (channel && !network.ID.test(channel))) throw new Error('Choose a chatroom');
    const entry = (await this.entries()).find(([key]) => key === id)[1];
    const library = network.state(shared);
    if (!library.profile && shared.permissions.ready) library.profile = { version: 1, name: entry.name, about: '', contributors: [], revision: -1, workspace: true };
    const chat = require('../collabChatIpc').channelState(shared, id, channel);
    return { id, ...library, ...(group?.workspaces.some(w => w.id === id) ? { parentId: defaults.ID, parentName: defaults.NAME } : {}), chat, peopleCount: require('../collabChatIpc').people(shared).length, members: shared.members().map(m => ({ device: m.device, name: m.alias, you: m.you,
      creator: m.creator, admin: shared.permissions.isAdmin(m.device), contributor: library.profile?.contributors.includes(m.device) || false })),
      blocked: require('../collabChatIpc').blocked(shared), peers: shared.peers.size };
  }
  save(id, input) { return this.queue(async () => network.saveResource(await this.current(id), input)); }
  configure(id, input) { return this.queue(async () => {
    const shared = await this.current(id);
    const nextParent = Object.hasOwn(input || {}, 'parentGlobalId') ? (input.parentGlobalId || null) : undefined;
    if (nextParent === id) throw new Error('A network cannot be fused into itself');
    if (nextParent) {
      const byId = new Map((await this.list()).map(n => [n.id, n]));
      let cur = byId.get(nextParent), seen = new Set([id]);
      while (cur?.parentGlobalId) {
        if (seen.has(cur.parentGlobalId)) throw new Error('A network cannot be fused into one of its own subnets');
        seen.add(cur.parentGlobalId);
        cur = byId.get(cur.parentGlobalId);
      }
    }
    await network.mutate(shared, map => {
      const old = map.get('profile');
      if ((old?.revision ?? -1) !== input?.revision) throw new Error('Network settings changed; reload before saving');
      const parentVal = nextParent !== undefined ? nextParent : old?.parentGlobalId;
      map.set('profile', { version: 1, name: input.name, about: input.about, contributors: input.contributors, revision: (old?.revision ?? -1) + 1,
        ...(parentVal ? { parentGlobalId: parentVal } : {}),
        ...((input.cover ?? old?.cover) !== undefined ? { cover: input.cover ?? old.cover } : {}),
        ...(!old || old.workspace ? { workspace: true } : {}) });
    });
    if (nextParent !== undefined && this.kernel?.topology?.scopes.has(id)) {
      try { this.kernel.topology.fuseAsSubnet(id, nextParent); } catch { /* topology mirror optional */ }
    }
  }); }
  remove(id, resource, revision) { return this.queue(async () => {
    const shared = await this.current(id);
    if (!network.ID.test(resource)) throw new Error('Choose a resource');
    await network.mutate(shared, map => {
      if (map.get(resource)?.revision !== revision) throw new Error('This resource changed; reload before removing it');
      map.delete(resource);
    });
  }); }
  async resource(id, resource) {
    const shared = await this.current(id);
    if (!network.ID.test(resource)) throw new Error('Choose a resource');
    const item = shared.docs.index.getMap(network.ROOT).get(resource);
    if (!network.validResource(item)) throw new Error('This resource is no longer available');
    return item;
  }
}
module.exports = { Networks, PREFIX };
