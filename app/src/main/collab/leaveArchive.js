'use strict';
/*
 * What leaving a vault keeps. The vault's folder and notes stay where they are; its data (plans,
 * comments, chat, history) is moved to `left/` beside the other vaults', never deleted, with its
 * plans written out as readable JSON. A creator once left and lost a plan built over hours.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { readPlans } = require('./agenda');
const { writePrivateJson } = require('./privateFile');

/** The vault's plans as a person would read them; [] if they cannot be read (the archive still holds them). */
function plansOf(live) {
  try { return live?.shared.docs?.index ? readPlans(live.shared.docs.index, { root: live.shared.root || '' }) : []; } catch { return []; }
}

/** Moves `<dataDir>/<id>` to `<dataDir>/left/<id>-<time>` and writes `plans.json` in it. Returns where. */
async function archive(dataDir, id, name, plans) {
  const from = path.join(dataDir, id), to = path.join(dataDir, 'left', `${id}-${Date.now()}`);
  await fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
  try { await fs.rename(from, to); } catch (error) { if (error?.code !== 'ENOENT') throw error; await fs.mkdir(to, { recursive: true, mode: 0o700 }); }
  // Best effort: the data is already safe beside it, so a plan too big to write out must not stop leaving.
  if (plans.length) await writePrivateJson(path.join(to, 'plans.json'), { vault: id, name: name || '', left: Date.now(), plans }).catch(() => {});
  return to;
}

module.exports = { archive, plansOf };
