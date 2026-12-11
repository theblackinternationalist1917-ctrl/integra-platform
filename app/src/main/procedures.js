'use strict';

// The engine owns proposal provenance, measured comparisons, explicit decisions and rollback.
// This host validates renderer requests and uses fresh engine processes with saved provider settings.
// Index reads omit the procedure key; history reads require a nonempty explicit name.

const ASK_TIMEOUT = 20000;

/** A reply this host could not read. Never raised for a store that is simply empty. */
class ProceduresUnreadable extends Error {}

const whole = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);

/**
 * The engine's index, as rows a surface can draw — or a refusal.
 *
 * An empty store answers `{procedures: [], count: 0}`, which is a real answer: it holds nothing.
 * A reply that carries no list at all is this host failing to read the answer, and it is refused by
 * name so the two cannot be confused — an empty list shown to a person says "there are none", which
 * is the one thing a failed read must never say.
 */
function shapeIndex(reply) {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) {
    throw new ProceduresUnreadable('the engine answered no procedure index');
  }
  const rows = reply.procedures;
  if (!Array.isArray(rows)) throw new ProceduresUnreadable('the engine answered no procedure list');
  if (reply.count !== rows.length) {
    throw new ProceduresUnreadable(`the engine's index lists ${rows.length} procedures but counts ${reply.count}`);
  }
  return {
    count: rows.length,
    procedures: rows.map((row) => {
      if (!row || typeof row !== 'object' || typeof row.procedure !== 'string' || !row.procedure) {
        throw new ProceduresUnreadable('a procedure row names no procedure');
      }
      const adopted = row.adopted;
      return {
        procedure: row.procedure,
        versions: whole(row.versions),
        adopted: adopted && typeof adopted === 'object'
          ? {
            candidate: adopted.candidate ?? null,
            version: adopted.version ?? null,
            digest: adopted.digest ?? null,
            // The store records who decided an adoption and on what basis; a version adopted
            // before that rule existed reads `decided: false` rather than being taken for decided.
            decided: adopted.decided === true,
            decision: adopted.decided === true ? (adopted.decision ?? null) : null,
          }
          : null,
        candidates: whole(row.candidates),
        rejected: whole(row.rejected),
        rolledBack: whole(row.rolled_back),
        evidence: whole(row.evidence),
      };
    }),
  };
}

/**
 * One short-lived engine per read, closed afterwards (engineSettings.js's `askFreshEngine` shape), so
 * showing the store never waits on — or disturbs — a live assistant session.
 */
function createProcedures({ EngineClient, command, loadState, context = async () => ({}), timeout = ASK_TIMEOUT }) {
  let evaluation = null;
  async function ask(op, fields, comparing = false) {
    if (comparing && evaluation) throw new Error('A procedure comparison is already running');
    const state = await loadState();
    const resolved = comparing ? await context() : {};
    if (comparing && evaluation) throw new Error('A procedure comparison is already running');
    const wait = comparing ? 15 * 60000 : timeout;
    const once = new EngineClient(command(state), { timeout: wait, env: resolved.env || {} });
    if (comparing) evaluation = once;
    try {
      const hello = await once.hello();
      if (comparing && !hello.capabilities.includes('procedure_evaluation')) {
        throw new Error('Update the assistant engine to run measured procedure comparisons.');
      }
      return await once.request(op, { ...fields, ...(comparing ? { settings: resolved.settings || {} } : {}) }, { timeout: wait });
    } catch (error) {
      if (once.procedureCancelled) throw new Error('Comparison cancelled.');
      throw error;
    } finally {
      once.close({ silent: true });
      if (evaluation === once) evaluation = null;
    }
  }
  const text = (value, name, max = 500) => {
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`Enter ${name} (up to ${max} characters)`);
    return value.trim();
  };
  const decision = value => ({ by: text(value.by, 'your name'), why: text(value.why, 'a reason') });
  const changed = async (op, fields) => {
    const answer = await ask(op, fields);
    if (!answer || answer.status === 'refused') throw new Error(answer?.reason_text || refusal(answer?.reason));
    return answer;
  };
  return {
    /** What the store holds, summarised. `{count, procedures: [...]}`. */
    list: async () => shapeIndex(await ask('procedures.inspect', {})),
    async inspect(name) {
      const result = await ask('procedures.inspect', { procedure: text(name, 'a procedure name') });
      if (!Array.isArray(result?.versions) || !Array.isArray(result?.evidence)) throw new ProceduresUnreadable('the engine answered no procedure history');
      return result;
    },
    propose(value) {
      if (!['trusted', 'external'].includes(value.trust)) throw new Error('Choose an instruction origin');
      return changed('procedures.propose', {
      procedure: text(value.procedure, 'a procedure name'), body: text(value.body, 'instructions', 16000),
      provenance: { source: text(value.source, 'the source'), trust: value.trust === 'external' ? 'external' : 'trusted' },
      ...(value.scope?.trim() ? { applicability: { scope: text(value.scope, 'an applicability scope') } } : {}),
      });
    },
    async evaluate(value) {
      const answer = await ask('procedures.evaluate', { candidate: text(value.candidate, 'a candidate'), cases: value.cases }, true);
      if (answer?.status !== 'compared') throw new Error(refusal(answer?.reason || answer?.status));
      return answer;
    },
    adopt: value => changed('procedures.adopt', { candidate: text(value.candidate, 'a candidate'),
      evidence_id: text(value.evidenceId, 'comparison evidence'), decision: decision(value) }),
    reject: value => changed('procedures.reject', { candidate: text(value.candidate, 'a candidate'), reason: text(value.why, 'a reason') }),
    rollback: value => changed('procedures.rollback', { procedure: text(value.procedure, 'a procedure name'),
      expected_candidate: text(value.expectedCandidate, 'the current version'), decision: decision(value) }),
    cancel() { if (evaluation) { evaluation.procedureCancelled = true; evaluation.close({ silent: true }); } },
  };
}

function refusal(reason) {
  return ({ stale_baseline: 'The adopted version changed. Reload and compare again.',
    stale_evidence: 'The comparison is against an older version. Run it again.',
    insufficient_evidence: 'The comparison does not meet the adoption requirements.',
    external_source: 'Imported reference material cannot be adopted as trusted instructions.',
    no_prior: 'There is no earlier adopted version to restore.',
    worker_still_running: 'A model request exceeded its deadline. No new comparison was recorded.',
    cancelled: 'Comparison cancelled.' })[reason] || `The procedure operation was refused: ${reason || 'unreadable reply'}`;
}

/** The page's channel onto the store: `ipcRenderer.invoke('procedures:list')` (preload.js). */
function registerProcedures({ ipcMain, ...deps }) {
  const procedures = createProcedures(deps);
  ipcMain.handle('procedures:list', () => procedures.list());
  ipcMain.handle('procedures:history', (_event, name) => procedures.inspect(name));
  for (const action of ['propose', 'evaluate', 'adopt', 'reject', 'rollback']) {
    ipcMain.handle(`procedures:${action}`, (_event, value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Procedure fields are required');
      return procedures[action](value);
    });
  }
  ipcMain.handle('procedures:cancel', () => procedures.cancel());
  return procedures;
}

module.exports = { createProcedures, registerProcedures, shapeIndex, ProceduresUnreadable };
