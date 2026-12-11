'use strict';
const { serialQueue } = require('./privateFile');
/** Serialize authority changes with the final durable commit and publication of work.
 * Preparation happens outside this gate, so a slow ACL write cannot delay lockdown. */
class Authority {
  constructor() { this.queue = serialQueue(); this.revision = 0; }
  commit(work) { return this.queue(work); }
  transition(work) { return this.queue(() => { this.revision++; return work(); }); }
}
module.exports = { Authority };
