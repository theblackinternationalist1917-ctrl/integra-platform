/*
 * Wiring. Everything this file does is connect the four pieces that do the actual work —
 * tree, editor, assistant, keymap — so that none of them has to know about the others.
 */
import { pluginSetup } from './pluginSetup.js';
import { desktopEdition, hideUnavailableModules, loadDesktopModules } from './desktopEdition.js';
import { Tree } from './tree.js';
import { flushAll } from './flushAll.js';
import { Editor } from './editor.js';
import { Assistant } from './assistant.js';
import { Keymap, DEFAULTS, normalize, formatCombo } from './keys.js';
import { paletteSetup } from './paletteSetup.js';
import { Backlinks } from './backlinks.js';
import { flatten, titleOf, withoutMedia } from './notes.js';
import * as vocabulary from './vocabulary.js';
import { draggable, toggleStandard } from './resizers.js';
import { studioLayout } from './studioLayout.js';
import { zoom } from './view.js';
import { toggleMode } from './looks.js';
import { noteBar } from './noteBar.js';
import { parseTarget, findNote, lineOf } from './wikilinks.js';
import { keyHints } from './keyHints.js';
import { inlineTitle } from './inlineTitle.js';
import { emptyState } from './emptyState.js';
import { mediaViewer, opensInViewer, configureMedia, mediaOptions, openViewerAt } from './mediaView.js';
import { wireExplorer } from './explorerSetup.js';
import { statusLine } from './statusLine.js';
import { assistantView } from './assistantView.js';
import { openAssistantWorkspace, toggleAssistantWorkspace } from './assistantWorkspace.js';
import { treeHeader } from './treeHeader.js';
import { activity } from './activity.js';
import { centreViews } from './centreViews.js';
import { setupModuleStrip } from './moduleStrip.js';
import { assistantAttach } from './assistantAttach.js';
import { pdfExporter } from './pdfExport.js';
import { withMoves } from './followMoves.js';
import { editorStatus } from './editorStatus.js';
import { pinsView } from './pinsView.js';
import { Collab } from './collab.js';
import { collabSetup } from './collabSetup.js';
import { vaultSwitcher } from './vaultSwitcher.js';
import { crumbRename } from './crumbRename.js';
import { panes } from './panes.js';
import { startApp } from './appBoot.js';
import { setupHub } from './hub.js';
// The open note follows a rename or move of its file, whoever made it (followMoves.js).
const api = withMoves(window.integra, (from, to) => { editor.followMove(from, to); viewer.followMove(from, to); split.followMove(from, to); });
const $ = (id) => document.getElementById(id);
const els = {
  vaultName: $('vault-name'), tree: $('tree'),
  editorHost: $('editor-host'),
  emptyState: $('empty-state'), crumb: $('crumb'),
  saveState: $('save-state'),
  chat: $('chat'),
  prompt: $('prompt'),
  assistantPill: $('assistant-pill'),
  panelLeft: $('panel-left'),
  panelRight: $('panel-right'),
  statusbar: $('statusbar'),
  toolbarHost: $('toolbar-host'),
};
document.body.dataset.platform = api.platform;
const edition = desktopEdition(api.desktopModules);
hideUnavailableModules(edition);
const { networkSetup, goalsSetup, browserView, atlasSetup, newsSetup, communitySetup } = await loadDesktopModules(edition);
const setStatus = statusLine(els.saveState);
const networkPanel = networkSetup?.({ api, setStatus, getCurrent: () => split.currentPath }) ?? {};
const toggleNetworks = () => Promise.resolve(networkPanel.toggle?.()).catch((e) => setStatus(e.message));
const vaultPicker = vaultSwitcher({ button: $('vault-switcher'), name: els.vaultName, api, setStatus });
// --- pieces -------------------------------------------------------------------------------
// Shared vaults: the open note live, members' presence (collab.js; wired in collabSetup.js).
const collab = new Collab(api);
const editor = new Editor(els.editorHost, {
  vault: api.vault,
  collab,
  /** Transient messages from the editor — attachment progress, and its failures. */
  onStatus: (text) => setStatus(text),
  /** The vault's notes, for `[[` completion. A function: the list changes as files do. */
  getNotes: () => flatFiles,
  /** `[[Note]]`, `[[Note#Heading]]`, `[[#Heading]]`, `[[Note#^id]]`: open, then go to the place
   * (wikilinks.js). An unresolved link is left alone rather than creating a file: a typo
   * should look like a typo. */
  async onOpenWikiLink(target, event, context) {
    const link = parseTarget(target);
    const hit = link.name ? findNote(link.name, flatFiles, context) : editor.isOpen && { path: editor.path };
    const media = !hit && opensInViewer(link.name) && findNote(link.name, flatten(await api.vault.tree(), [], true), context);
    if (media) { await tree.onOpenFile(media.path, mediaOptions(target.split('#')[1])); return; }
    if (!hit) { setStatus(`No note called "${link.name}"`); return; }
    if (event?.metaKey || event?.ctrlKey) await tree.openBeside(hit.path, 'right'); else if (hit.path !== editor.path) await tree.onOpen(hit.path); // ⌘-click: beside (panes.js)
    const line = lineOf(editor.value, link);
    if (line) editor.gotoLine(line);
    else if (link.heading || link.block) setStatus(`No "${link.heading || `^${link.block}`}" in ${titleOf(hit.path)}`);
  },
  /** Tags have no index yet, so this hands the question to the assistant instead. */
  onOpenTag(target) {
    els.panelRight.dataset.open = 'true';
    els.prompt.value = `Which notes are tagged ${target}?`;
    els.prompt.focus();
  },
  // The status bar's counts and the save state (editorStatus.js).
  ...editorStatus({ els, api, getEditor: () => editor, getTitle: () => title }),
});
const setEmptyState = emptyState(els, () => viewer.hide(), { run: (id) => keymap.handlers.get(id)?.(), label: (id) => (keymap.bindings[id] ? formatCombo(keymap.bindings[id], api.platform) : '') });
/* PDFs, recordings, films and pictures clicked in the file list (mediaView.js). */
const viewer = mediaViewer(els.editorHost);
configureMedia({ api, setStatus, openFile: (path, options) => tree.onOpenFile(path, options) });

const backlinks = new Backlinks(els.editorHost, {
  api,
  /** A mention is a link: clicking one opens that note at the line the mention is on. */
  async onOpen(path, line) {
    await tree.onOpen(path);
    if (line) editor.gotoLine(line);
  },
});

/* The formatting bar. It reaches into the editor for the live view, because every command
   it runs acts on the selection that view is holding. */
const { bar, layout } = noteBar({ host: els.toolbarHost, editor, api, setStatus,
  getTitle: () => title, exportPdf: path => exportPdf(path), publishToNetwork: networkPanel.publish,
  close: () => keymap.handlers.get('closeTab')(),
});
bar.setVisible(false);

/* The open file's name in the note bar, renamed in place (crumbRename.js). */
crumbRename({ el: els.crumb, api, tree: { setActive: (p) => tree.setActive(p) }, refresh: () => refresh(), setStatus, afterRename: () => { title.refresh(); if (editor.isOpen) backlinks.show(editor.path); } });
/* The note's name as an editable title above it (inlineTitle.js). */
const title = inlineTitle({
  editor, api, getFiles: () => flatFiles, setStatus,
  onRenamed: async to => {
    await refresh(); tree.setActive(to); els.crumb.textContent = to;
    title.refresh(); backlinks.show(to);
  },
});

const tree = new Tree(els.tree, {
  async onOpen(path) {
    networkPanel.hide?.(); await title.flush();
    viewer.hide();
    if (!(await editor.open(path))) return;
    tree.setActive(path);
    els.crumb.textContent = path;
    setEmptyState('note');
    bar.setVisible(true);
    title.refresh();
    // Deliberately not awaited: the first call after a vault opens scans it, and the note
    // should be on screen and editable long before the mentions under it are known.
    backlinks.show(path);
  },
  /** A folder clicked in the tree steers the explorer, when it is open. */
  onFolder: (path) => explorer.follow(path),
  /** A file that is not a note: shown in the viewer if it is media or a Word document, left alone otherwise. */
  async onOpenFile(path, options) {
    if (!opensInViewer(path)) return; networkPanel.hide?.();
    await editor.flush();
    editor.close();
    bar.setVisible(false);
    backlinks.clear();
    setEmptyState('note');
    tree.setActive(path);
    els.crumb.textContent = path;
    await viewer.show(path, options);
  },
});

const assistant = new Assistant({
  chatEl: els.chat,
  promptEl: els.prompt,
  pillEl: els.assistantPill,
  assistant: api.assistant,
  openPlan: id => goals.openPlan?.(id),
  async getContext() {
    if (editor.isOpen) await api.assistant.buffer({ path: editor.path, content: editor.value });
    const active = editor.isOpen ? { path: editor.path, title: titleOf(editor.path), section: editor.sectionAtCursor()?.text || '' } : {};
    if (goals.context) active.goal_plan = goals.context;
    return active;
  },
  async openSource(source) {
    // A citation into a PDF names a line of its text, which the reader cannot jump to: it opens the
    // page that line came from (mediaView.js, over the host's line-to-page map).
    if (opensInViewer(source.path)) return openViewerAt(api, source, (path, options) => tree.onOpenFile(path, options));
    await tree.onOpen(source.path);
    editor.gotoLine(Math.max(1, Math.min(source.start_line || 1, editor.view.state.doc.lines)));
    editor.view.focus();
  },
  async onApplied(change) {
    // Never flush the stale pre-acceptance buffer back over the accepted content.
    if (editor.shared || editor.path !== change.path || editor.value !== change.old_text) return; // live: arrives by sync
    if (change.deleted) { editor.close(); setEmptyState('no-note'); bar.setVisible(false); return; }
    if (change.moved_to) { await tree.onOpen(change.moved_to); return; }
    const note = await api.vault.read(change.path);
    if (editor.path === change.path && editor.value === change.old_text) {
      editor.setContent(note.content);
      await api.assistant.buffer({ path: change.path, content: note.content });
    }
  },
});

/* Notes and folders attached to a question — paperclip, @, or dragged from the tree (assistantAttach.js). */
assistantAttach({ panel: els.panelRight, assistant, setStatus, api });

/* Export to PDF (pdfExport.js), from the command, its key, and the explorer's menu. */
const exportPdf = pdfExporter({ api, setStatus, flush: () => editor.flush() });
const explorer = wireExplorer({
  api, els, editor, tree, refresh: () => refresh(), setStatus, exportPdf, publishToNetwork: networkPanel.publish,
  keymap: { pushEscape: (fn) => keymap.pushEscape(fn) }, // made further down; used on open
  closeNote: () => keymap.handlers.get('closeTab')(),
});

/* The assistant panel's other pages: scheduled tasks, edits, AI activity (activity.js); Up next joins from goalsSetup. */
const pages = activity({ panel: els.panelRight, api, assistant, setStatus, getOpenPath: () => editor.path, openNote: (p) => tree.onOpen(p),
  afterRestore: async (p) => { if (editor.path === p && !editor.shared) editor.setContent((await api.vault.read(p)).content); await refresh(); } });
/* Bookmarks: the note footer seal and the unified section above the file tree. */
pinsView({ tree, api, editor, mark: $('general-pin'), setStatus });
/* The Files header: new note and folder, sort, auto-reveal, collapse (treeHeader.js). */
const header = treeHeader({ tree, api, refresh: () => refresh(), setStatus, getFiles: () => flatFiles, editor, keymap: { pushEscape: (fn) => keymap.pushEscape(fn), bindings: () => keymap.bindings }, exportPdf, publishToNetwork: networkPanel.publish, closeNote: () => keymap.handlers.get('closeTab')() });
const goals = goalsSetup?.({ api, els, editor, tree, keymap: { pushEscape: (fn) => keymap.pushEscape(fn) }, getFiles: () => flatFiles, closeNote: () => keymap.handlers.get('closeTab')(), pages }) ?? {};
/* Notes side by side: open to the right or left, drag the divider, close either (panes.js). */
const split = panes({ root: $('panes'), editor, viewer, tree, api, getNotes: () => flatFiles, emptyState: els.emptyState });
const shared = collabSetup({ api, collab, editor, tree, setStatus, pages });
const wideAssistant = assistantView({ row: document.querySelector('.body-row'), assistant: els.panelRight,
  editorColumn: document.querySelector('.center'), toggle: $('assistant-expand'),
  onChange: (wide) => $('toggle-assistant')?.setAttribute('aria-pressed', String(wide)) });
// The Hub's entry and the module strip's button open the same Assistant workspace (assistantWorkspace.js).
const assistantEntries = { centreViews, wideAssistant, focus: () => els.prompt.focus() };

// --- vault ---------------------------------------------------------------------------------

let flatFiles = [];

/*
 * The attachments folder is visible on disk and hidden in the tree.
 *
 * Those are separate questions and Obsidian answers them as one. On disk it has to be a
 * real, plainly-named folder or the vault stops being portable — GitHub, Obsidian and every
 * other markdown tool resolve `media/x.png` and would not resolve a dotfolder. In the tree
 * it is a list of hashes nobody reads, so it is filtered out by default — along with image
 * files anywhere else in the vault — and `Ctrl+Shift+M` brings it back.
 */
let showMedia = false;

async function refresh() {
  const nodes = await api.vault.tree();
  flatFiles = flatten(nodes);
  // `flatten` only keeps editable files, so quick open, wikilink completion and the search
  // never saw attachments in the first place — this is only the tree.
  tree.setNodes(
    showMedia ? nodes : withoutMedia(nodes, api.vault.mediaDir),
  );
  // Not awaited: the tree is the thing being waited for, and the properties card reads
  // whatever snapshot exists when it draws. A late answer costs one missing suggestion.
  vocabulary.refresh(api);
  shared.redraw(); // the file list was redrawn: put the presence dots back
}

async function openVault(root) {
  if (!root) return;
  els.vaultName.textContent = document.title = root.split('/').pop();
  vaultPicker.setCurrent(root);
  explorer.close();
  split.reset();
  // Switching vaults closes whatever was open: the old note is not in the new vault, and
  // leaving it on screen would mean editing a file the tree no longer lists.
  editor.close();
  bar.setVisible(false);
  backlinks.clear();
  // Empty, not a dash. A placeholder glyph where a filename goes reads as a rendering
  // fault rather than as "nothing open" — which the empty state says in words anyway.
  els.crumb.textContent = '';
  tree.setActive(null);
  tree.resetMotion();
  setEmptyState('no-note');
  await refresh();
}

// --- keybindings ----------------------------------------------------------------------------
const togglePanel = (panel) => { panel.dataset.open = panel.dataset.open === 'true' ? 'false' : 'true'; };

const keymap = new Keymap({ platform: api.platform, bindings: DEFAULTS })
  .on('toggleLeftPanel', () => toggleStandard(els.panelLeft, '--left-width', api.prefs))
  .on('toggleRightPanel', () => toggleStandard(els.panelRight, '--right-width', api.prefs))
  .on('openNetworks', toggleNetworks)
  .on('toggleBrowser', () => centreViews.toggle('browser'))
  .on('toggleAtlas', () => centreViews.toggle('atlas'))
  .on('toggleNews', () => centreViews.toggle('news'))
  .on('toggleCommunity', toggleNetworks)
  .on('toggleGoals', () => centreViews.toggle('goals'))
  .on('toggleCurriculum', () => centreViews.toggle('curriculum'))
  .on('toggleBothPanels', () => {
    const open = els.panelLeft.dataset.open === 'true' || els.panelRight.dataset.open === 'true';
    for (const [panel, name] of [[els.panelLeft, '--left-width'], [els.panelRight, '--right-width']]) {
      if ((panel.dataset.open === 'true') === open) toggleStandard(panel, name, api.prefs);
    }
  })
  .on('focusPrompt', () => { els.panelRight.dataset.open = 'true'; els.prompt.focus(); })
  .on('saveNow', () => (goals.isOpen && !goals.split ? goals.save() : split.focusedViewer.open ? split.focusedViewer.save() : editor.flush()))
  .on('quickOpen', () => palette.open('notes'))
  .on('commandPalette', () => palette.open('commands'))
  .on('outline', () => palette.open('headings'))
  .on('toggleMedia', async () => {
    tree.resetMotion();
    showMedia = !showMedia;
    await refresh();
    setStatus(showMedia ? 'Showing attachments' : 'Attachments hidden');
  })
  .on('closeTab', async (event) => {
    // ⌘W over the explorer closes the explorer, not the note under it. (Called without an
    // event, by the explorer itself, it closes a note that was trashed.)
    if (event && explorer.isOpen) { explorer.close(); return; }
    if (split.closeActive()) return; // beside another pane, the pane goes and its neighbour widens
    // Nothing to close is not an error. Flushing first means the key never costs an edit.
    if (!editor.isOpen && !viewer.open) return;
    await editor.flush();
    editor.close();
    bar.setVisible(false);
    backlinks.clear();
    tree.setActive(null);
    els.crumb.textContent = '';
    setEmptyState('no-note');
  })
  .on('showHome', () => { focusModuleStrip(); return centreViews.open('hub'); })
  .on('cyclePalette', () => toggleMode({ prefs: api.prefs, onStatus: setStatus }))
  .on('toggleReading', () => editor.isOpen && bar.toggleReading())
  .on('exportPdf', () => exportPdf(editor.path))
  .on('toggleExplorer', () => explorer.toggle())
  .on('searchVault', () => header.search())
  .on('toggleAssistantView', () => wideAssistant.toggle())
  .on('openSettings', () => document.querySelector('#settings').click())
  .on('zoomIn', () => split.focusedViewer.zoom(1) || zoom(1, { prefs: api.prefs })) // a PDF showing zooms itself
  .on('zoomOut', () => split.focusedViewer.zoom(-1) || zoom(-1, { prefs: api.prefs }))
  .on('newNote', () => header.newNote())
  .on('newDocument', () => header.create('document'))
  .on('newSpreadsheet', () => header.create('spreadsheet'))
  .on('newPresentation', () => header.create('presentation'))
  .on('present', () => split.focusedViewer.present() || import('./slides.js').then((m) => m.presentNote(editor, api.vault, setStatus)));

const palette = paletteSetup({ keymap, platform: api.platform, editor, tree, getNotes: () => flatFiles });

keymap.attach();

const hints = keyHints({ keymap, platform: api.platform, bar });
const showKeys = hints.show;
showKeys();

window.addEventListener('integra:editor-options', (event) => editor.setOptions(event.detail));
// Settings → General → Keyboard shortcuts rebinds live.
window.addEventListener('integra:keys-changed', (event) => {
  keymap.bindings = normalize(event.detail);
  showKeys();
});

// --- resizers --------------------------------------------------------------------------------

draggable($('resize-left'), els.panelLeft, '--left-width',
  { min: 160, max: 560, prefs: api.prefs, onToggle: togglePanel });
draggable($('resize-right'), els.panelRight, '--right-width',
  { min: 220, max: 640, invert: true, prefs: api.prefs, onToggle: togglePanel });
studioLayout({ row: document.querySelector('.body-row'), files: els.panelLeft, assistant: els.panelRight, wide: wideAssistant });
// --- events -----------------------------------------------------------------------------------

for (const [id, panel] of [['toggle-left', els.panelLeft], ['toggle-right', els.panelRight]]) $(id).addEventListener('click', () => togglePanel(panel));
// Settings → General opens a vault in the main process, then hands the window the root.
window.addEventListener('integra:vault-opened', event => openVault(event.detail).then(() => event.note && tree.onOpen(event.note)));
// Settings switches vaults itself; a pending save lands in the vault it was typed in.
window.addEventListener('integra:vault-leaving', (event) => event.detail.wait.push((async () => {
  await Promise.all([editor.flush(), split.saveAll()]);
  if (editor.isOpen && editor.writable && !editor.session && editor.revision !== editor.savedRevision) {
    throw new Error('Save or resolve the current note before switching vaults.');
  }
})()));
window.integra.app?.onFlush(() => flushAll([() => editor.flush(), () => split.saveAll(), () => goals.isOpen ? goals.save() : null]));

$('composer').addEventListener('submit', (event) => event.preventDefault());
els.prompt.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    assistant.send(els.prompt.value);
  }
});

api.vault.onChanged(() => refresh());

// --- start --------------------------------------------------------------------------------------

const startup = startApp({ api, keymap, showKeys, editor, layout, openVault, setEmptyState, assistant, tree });

const browser = browserView?.({ api, keymap });
atlasSetup?.({ api, keymap, setStatus, tree });
newsSetup?.({ api, keymap, setStatus });
setupHub({ api, edition, setStatus, openAssistant: () => openAssistantWorkspace(assistantEntries) });
const focusModuleStrip = setupModuleStrip();
$('toggle-assistant')?.addEventListener('click', () => toggleAssistantWorkspace(assistantEntries));
startup.then(() => { centreViews.open('hub'); pages.restore(); }).catch(error => setStatus(error.message));
communitySetup?.({ api, collab, pages, setStatus });
window.addEventListener('integra:status', (e) => setStatus(e.detail));
pluginSetup({ api, editor, browser, setStatus });
