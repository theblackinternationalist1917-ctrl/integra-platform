'use strict';
// Server-side transport observations only: finish is not proof the engine parsed the reply.
function trackResponse(response, changed = () => {}) {
  const delivery = { startedAt: new Date().toISOString(), finishedAt: null, closedAt: null, closedBeforeFinish: null };
  response.once('finish', () => { delivery.finishedAt = new Date().toISOString(); changed(); });
  response.once('close', () => {
    delivery.closedAt = new Date().toISOString();
    delivery.closedBeforeFinish = !response.writableFinished;
    changed();
  });
  return delivery;
}
module.exports = { trackResponse };
