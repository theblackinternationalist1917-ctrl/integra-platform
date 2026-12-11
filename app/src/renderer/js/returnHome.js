/* Return the centre to its empty state without losing an edit or reopening a Goals note. */
export async function returnHome({ editor, split, bar, backlinks, tree, explorer, centreViews, wideAssistant, els, setEmptyState, setStatus }) {
  try {
    await Promise.all([editor.flush(), split.saveAll()]);
  } catch (error) {
    setStatus(`Couldn't return Home: ${error.message}`);
    return;
  }
  explorer.close();
  for (const id of ['goals', 'curriculum', 'atlas', 'news', 'browser', 'community', 'networks']) {
    centreViews.close(id, { animate: false, restore: false });
  }
  if (wideAssistant.wide) wideAssistant.toggle();
  split.reset();
  editor.close();
  bar.setVisible(false);
  backlinks.clear();
  tree.setActive(null);
  els.crumb.textContent = '';
  setEmptyState(els.emptyState.dataset.mode === 'no-vault' ? 'no-vault' : 'no-note');
}
