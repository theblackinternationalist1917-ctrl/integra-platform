/*
 * The Assistant workspace is the panel's own wide layout (assistantView.js): the same
 * conversation, composer and pages, trading places with the note. Opening it from a shell
 * entry — the Hub's workspaces list, the module strip — is one move:
 *
 *   the Hub steps aside exactly as it does for any module, because the workspace takes the
 *   wide column and the Hub is a centre view;
 *   the workspace opens exactly as it was — the elements are the same ones, so the active
 *   draft and any in-flight run carry over, and nothing about the conversation is
 *   retargeted or shown anew;
 *   the composer takes focus, ready for the next line.
 */

export function openAssistantWorkspace({ centreViews, wideAssistant, focus = () => {} } = {}) {
  if (centreViews?.get('hub')?.isOpen()) centreViews.close('hub', { animate: false });
  wideAssistant?.open();
  focus();
}

/** The strip's button toggles, as its neighbours do; open is what a closed workspace needs. */
export function toggleAssistantWorkspace(deps) {
  if (deps?.wideAssistant?.wide) { deps.wideAssistant.toggle(); return; }
  openAssistantWorkspace(deps);
}
