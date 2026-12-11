'use strict';
/** Quit waits for accepted lifecycle operations and workflow commits, including
 * startup before a swarm has been registered. A timeout cannot certify a commit. */
function installShutdown({ app, dialog, service, calls }) {
  let closing = false;
  app.on('will-quit', event => {
    calls.stop(); event.preventDefault();
    if (closing) return;
    closing = true;
    // Anyone who keeps a vault (creator, administrators) takes this Mac's latest notes and plans first; bounded, so quitting stays quick.
    Promise.resolve(service.handoffAll?.({ timeoutMs: 2500, quietMs: 600 })).catch(() => {}).then(() => service.close()).then(() => app.exit(0), async error => {
      console.error('[collab] Shared-vault shutdown did not finish:', error);
      try {
        await dialog.showMessageBox({ type: 'error', message: 'Some shared vaults could not finish closing.',
          detail: 'Restart Integra to retry recovery before continuing work in shared vaults.', buttons: ['Quit'] });
      } finally { app.exit(1); }
    }).catch(error => console.error('[collab] Could not report shutdown failure:', error));
  });
}
module.exports = { installShutdown };
