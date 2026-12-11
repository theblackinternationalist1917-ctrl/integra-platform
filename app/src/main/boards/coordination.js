'use strict';
const { capture, assertCurrent } = require('../vaultBoundary');
const support = require('../workflows/support');
async function coordinate(boards, input, { directUser = false, guard = () => {} } = {}) {
  if (JSON.stringify(input).length > 2 * 1024 * 1024) throw new Error('Responsibility command too large');
  const owner = capture(boards.vault), check = () => { assertCurrent(boards.vault, owner); guard(); };
  const runtime = await boards.workflows.current(); check();
  runtime.domain.exact(input, ['operationId', 'source', 'expectedRevision', 'action'], ['item', 'requirement', 'expectedRequirementRevision', 'message', 'reason', 'resolve']);
  runtime.domain.exact(input.source, ['workflow']);
  runtime.domain.id(input.operationId); runtime.domain.id(input.source.workflow);
  const base = { operationId: input.operationId, workflow: input.source.workflow, expectedRevision: input.expectedRevision };
  if (input.action === 'support') {
    if (!directUser) throw new Error('Private requests require a direct user command');
    await support.submit(runtime, { ...base, item: input.item, message: input.message, reason: input.reason, ...(input.resolve ? { resolve: input.resolve } : {}) }, check);
  } else if (input.action === 'prepare') {
    if (!directUser) throw new Error('Credential provisioning requires a direct user command');
    const state = runtime.head(base.workflow);
    if (!state || state.conflict || state.record.plan.revision !== base.expectedRevision) require('../workflows/commands').conflict();
    await runtime.prepareCredentials(base.workflow);
  } else {
    if (!['nominate', 'configureResponsibility', 'publishRequirements'].includes(input.action)) throw new Error('Unknown responsibility action');
    await runtime.apply({ ...base, action: input.action,
      ...(input.item ? { item: input.item } : {}), ...(input.requirement ? { requirement: input.requirement } : {}),
      ...(input.expectedRequirementRevision !== undefined ? { expectedRequirementRevision: input.expectedRequirementRevision } : {}) }, check);
  }
  check(); boards.changed(); return boards.inspect(input.source);
}
async function activate(boards, { directUser = false } = {}) {
  if (!directUser) throw new Error('Creator-controlled enablement required');
  const owner = capture(boards.vault), runtime = await boards.workflows.current(); assertCurrent(boards.vault, owner);
  if (!runtime.shared.permissions.isCreator) throw new Error('Only the vault creator can enable shared boards');
  if (!runtime.checkpoint) await runtime.storage.serial(async () => {
    if (runtime.checkpoint) return;
    assertCurrent(boards.vault, owner);
    // Empty source set: enable new native boards, without upgrading any legacy plan/course.
    const result = await runtime.ingest(runtime.checkpointFor('shared_boards_v1', []), { local: true, guard: () => assertCurrent(boards.vault, owner) });
    if (result.rejected) throw new Error(result.reason);
  });
  return { enabled: true };
}
module.exports = { coordinate, activate };
