'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { capture, assertCurrent } = require('../vaultBoundary');
const { insideVault } = require('../goals/store');
const { importFiles } = require('../vaultFiles');

/** File paths come only from a native picker or preload's dropped File objects. */
class BoardMaterials {
  constructor({ boards, goals, vault }) { Object.assign(this, { boards, goals, vault }); }
  async attach(input, files, owner = this.vault.isOpen ? capture(this.vault) : null) {
    const check = () => { if (owner) assertCurrent(this.vault, owner); };
    check();
    let board = await this.boards.inspect(input.source); check();
    if (board.revision !== input.expectedRevision) throw new Error('The board changed. Try attaching again.');
    if (!board.editable.includes(input.item) || board.conflict || board.archivedGroup
      || board.nodes.find(n => n.id === input.item)?.legacyAssessment) throw new Error('Choose an editable goal');
    const chosen = [];
    for (const file of files.slice(0, 50)) {
      if (typeof file !== 'string' || !path.isAbsolute(file)) continue;
      if ((await fs.stat(file).catch(() => null))?.isFile()) chosen.push(file);
      check();
    }
    if (!chosen.length) throw new Error('No files could be attached. Choose files and try again.');
    const root = owner?.root;
    const paths = root ? insideVault(root, chosen).paths : [];
    const outside = chosen.filter(file => !root || !insideVault(root, [file]).paths.length);
    if (board.shared && input.source.workflow) for (const file of chosen) {
      const reference = insideVault(root, [file]).paths[0] || path.basename(file);
      if (!require('../collab/paths').cleanPath(reference)) throw new Error(`This resource cannot be shared in a vault: ${path.basename(file)}`);
    }
    if (outside.length && input.source.plan) {
      await this.goals.attachExternal(input.source.plan, input.item, outside);
      board = await this.boards.inspect(input.source); check();
    } else if (outside.length) {
      // Native shared boards carry vault references, so dropped resources are copied
      // into the vault and travel through its existing file sync.
      if (!root) throw new Error('Open the board’s vault before attaching resources');
      paths.push(...await importFiles(this.vault, outside, '')); check();
    }
    if (!paths.length) return board;
    const node = board.nodes.find(n => n.id === input.item);
    const materials = structuredClone(node.materials);
    for (const reference of paths) if (!materials.some(m => m.reference === reference)) {
      materials.push({ id: crypto.randomUUID(), title: reference.split('/').at(-1), reference });
    }
    return this.boards.apply({ source: input.source, expectedRevision: board.revision,
      operationId: input.operationId, changes: [{ action: 'editCard', id: input.item, patch: { materials } }] }, { directUser: true, guard: check });
  }
}
module.exports = { BoardMaterials };
