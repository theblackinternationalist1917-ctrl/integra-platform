'use strict';
// Private conversation state shares the task service's vault identity, including explicit moves.
const path = require('node:path');
const { createHash } = require('node:crypto');
const appFiles = require('./appFiles');
class ConversationStore {
  constructor(tasks) { this.tasks = tasks; this.queue = new Map(); }
  async file(root, chat) {
    if (!this.tasks.identity.keys.has(root)) await this.tasks.identity.resolve(root);
    return path.join(this.tasks.base, 'conversations', path.basename(this.tasks.file(root), '.json'),
      createHash('sha256').update(chat).digest('hex') + '.json');
  }
  async raw(file) {
    const state = await appFiles.readJson(file, () => null);
    if (state && state.schema !== 1) throw new Error('Unsupported conversation state schema');
    return state;
  }
  async handle(root, chat, name, args, guard = () => {}) {
    const file = await this.file(root, chat); guard();
    if (name === 'conversation.read') {
      await this.queue.get(file); guard();
      return { state: await this.raw(file) };
    }
    if (name !== 'conversation.write') throw new Error('Unknown conversation state operation');
    const run = (this.queue.get(file) || Promise.resolve()).then(async () => {
      const previous = await this.raw(file), state = structuredClone(args.state);
      if (!state || state.schema !== 1 || !Array.isArray(state.rules) || !Array.isArray(state.edits)
        || !Array.isArray(state.forgotten) || JSON.stringify(state).length > 12000000)
        throw new Error('Invalid conversation state');
      if (!Number.isInteger(args.expected_revision) || args.expected_revision !== (previous?.revision || 0))
        throw new Error('Conversation state changed; reopen it before editing');
      state.revision = args.expected_revision + 1;
      guard(); await appFiles.writeText(file, JSON.stringify(state));
      return { revision: state.revision };
    });
    this.queue.set(file, run.catch(() => {})); return run;
  }
}
module.exports = { ConversationStore };
