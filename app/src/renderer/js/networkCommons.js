// Public Commons & Blind Seed mirror browser inside the native Networks view.
// Allows Solo users, Subnets, and Global Networks to connect blind HTTP seed mirrors,
// verify Ed25519-signed `.integra` packages, and install or export them cleanly.
import { el, button } from './networkElements.js';
import { networkIcon } from './networkIcons.js';

const KINDS = [
  ['', 'All'], ['plan', 'Plans'], ['curriculum', 'Curricula'], ['atlas', 'Atlases'],
  ['news_set', 'News'], ['widget', 'Widgets'], ['skill', 'Skills'], ['lora', 'LoRA'], ['drop', 'Drops'],
  ['module', 'Modules'],
];

const ICON_FOR = {
  plan: 'goals', curriculum: 'curriculum', atlas: 'atlas', news_set: 'news',
  widget: 'templates', skill: 'core', lora: 'packages', drop: 'work',
};

const fmtBytes = (n) => {
  const b = Number(n || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
};

export function renderCommonsPage({ host, kernelApi, targetScopeId = 'solo-local', targetName = 'Solo workspace', back = null, selectedHash = null, notify = () => {} }) {
  const commonsApi = kernelApi?.commons;
  let query = '', kind = '', seeds = [], packages = [], alive = true;
  let request = 0;

  const page = el('div', 'net-commons');
  const head = el('header', 'net-page-head'), copy = el('div');
  copy.append(
    el('h1', 'net-page-title', 'Public Commons'),
    el('p', 'net-about', 'Signed, non-commercial .integra packages verified via Ed25519 & BLAKE2b — identical for solo vaults, subnets, and global networks.'),
  );
  const actions = el('div', 'net-actions');
  if (back) actions.append(button('‹ Back', back, 'net-ghost'));
  const importBtn = button('Import .integra…', async () => {
    if (!commonsApi?.importFile) return;
    try {
      const res = await commonsApi.importFile({ targetScopeId });
      if (res) { notify(`Imported "${res.manifest?.title || 'package'}" into ${targetName}`); await refresh(); }
    } catch (e) { notify(e.message); }
  }, 'net-ghost');
  const syncBtn = button('Sync mirrors', async () => {
    if (!commonsApi?.syncSeeds) return;
    syncBtn.disabled = true;
    try {
      const res = await commonsApi.syncSeeds({ query });
      const status = [`Synced ${res.synced} signed packages`];
      if (res.errors?.length) status.push(`${res.errors.length} catalog sync errors`);
      if (res.approvalErrors?.length) status.push(`${res.approvalErrors.length} approval sync errors`);
      notify(status.join('. '));
      await refresh();
    } catch (e) { notify(e.message); }
    finally { syncBtn.disabled = false; }
  }, 'net-primary');
  actions.append(importBtn, syncBtn);
  head.append(copy, actions);
  page.append(head);

  // --- Blind Encrypted Seed Mirrors ---
  const seedPanel = el('section', 'net-panel');
  const seedHead = el('header', 'net-panel-head');
  const seedCount = el('span', 'net-count', '0');
  seedHead.append(el('h2', null, 'Blind Seed Mirrors'), seedCount);
  seedPanel.append(seedHead);

  const seedForm = el('form', 'net-seed-form');
  const seedInput = el('input');
  seedInput.type = 'url'; seedInput.placeholder = 'Attach seed mirror URL (e.g. http://127.0.0.1:7742)';
  seedInput.setAttribute('aria-label', 'Blind seed mirror URL');
  const seedAdd = el('button', 'net-ghost', 'Attach mirror'); seedAdd.type = 'submit';
  seedForm.append(seedInput, seedAdd);
  seedForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = seedInput.value.trim();
    if (!url || !commonsApi?.addSeed) return;
    seedAdd.disabled = true;
    try {
      const added = await commonsApi.addSeed(url);
      seedInput.value = '';
      notify(added.online ? `Attached blind seed mirror ${added.id}` : `Added mirror ${added.url} (currently offline)`);
      await commonsApi.syncSeeds().catch(() => {});
      await refresh();
    } catch (err) { notify(err.message); }
    finally { seedAdd.disabled = false; }
  });
  const seedList = el('div', 'net-seed-list');
  seedPanel.append(seedForm, seedList);
  page.append(seedPanel);

  // --- Filter & Search Bar ---
  const controls = el('div', 'net-commons-bar');
  const searchWrap = el('label', 'net-search');
  const searchInput = el('input');
  searchInput.type = 'search'; searchInput.placeholder = 'Filter signed packages…';
  searchInput.setAttribute('aria-label', 'Filter Public Commons packages');
  searchWrap.append(networkIcon('search'), searchInput);
  if (selectedHash) controls.append(button('Show all packages', event => {
    selectedHash = null;
    event.currentTarget.remove();
    loadPackages();
    searchInput.focus();
  }, 'net-ghost'));
  const filters = el('div', 'net-commons-filters');
  const filterButtons = [];
  for (const [val, label] of KINDS) {
    const b = button(label, () => { kind = val; drawFilters(); loadPackages(); }, 'net-filter-chip');
    b.dataset.kind = val;
    filters.append(b);
    filterButtons.push(b);
  }
  controls.append(searchWrap, filters);
  page.append(controls);

  const pkgPanel = el('section', 'net-panel');
  const pkgHead = el('header', 'net-panel-head');
  const pkgCount = el('span', 'net-count', '0');
  pkgHead.append(el('h2', null, 'Verified Packages'), pkgCount);
  const pkgHost = el('div', 'net-commons-grid');
  pkgPanel.append(pkgHead, pkgHost);
  page.append(pkgPanel);
  host.append(page);

  function drawFilters() {
    for (const b of filterButtons) b.classList.toggle('is-on', b.dataset.kind === kind);
  }

  function drawSeeds() {
    seedCount.textContent = String(seeds.length);
    seedList.replaceChildren();
    if (!seeds.length) {
      seedList.append(el('p', 'net-none', 'No remote mirrors attached — run bin/integra-seed.js or attach a community mirror URL above.'));
      return;
    }
    for (const s of seeds) {
      const chip = el('div', 'net-seed-chip');
      const dot = el('span', `net-seed-dot ${s.online ? 'is-online' : ''}`);
      dot.setAttribute('aria-hidden', 'true');
      const copyBox = el('span', 'net-seed-copy');
      copyBox.append(el('strong', null, s.id || s.url), el('small', null, `${s.url} · ${s.online ? 'Blind ciphertext online' : 'Offline'}`));
      const rm = button('Remove', async () => {
        try { await commonsApi.removeSeed(s.url); await refresh(); }
        catch (e) { notify(e.message); }
      }, 'net-ghost');
      chip.append(dot, copyBox, rm);
      seedList.append(chip);
    }
  }

  function drawPackages() {
    pkgCount.textContent = String(packages.length);
    pkgHost.replaceChildren();
    if (!packages.length) {
      pkgHost.append(el('p', 'net-none', 'No signed packages match yet. Import a .integra archive or sync a blind seed mirror.'));
      return;
    }
    const cards = el('div', 'net-cards');
    for (const pkg of packages) {
      const card = el('article', 'net-card net-commons-card');
      const top = el('span', 'net-card-top');
      top.append(networkIcon(ICON_FOR[pkg.kind] || 'packages'), el('span', null, pkg.kind));
      const meta = [fmtBytes(pkg.totalBytes), pkg.author ? `ed25519:${pkg.author.slice(0, 8)}` : ''].filter(Boolean).join(' · ');
      card.append(top, el('strong', null, pkg.title));
      if (pkg.summary) card.append(el('span', 'net-card-excerpt', pkg.summary));
      card.append(el('span', 'net-card-meta', meta));

      const rowActions = el('div', 'net-commons-actions');
      const installBtn = button(pkg.kind === 'module' ? 'Install module' : `Install to ${targetName}`, async () => {
        installBtn.disabled = true;
        try {
          const result = await commonsApi.install(pkg.manifestHash, { targetScopeId });
          notify(pkg.kind === 'module' ? `Installed module "${result.name}"` : `Installed "${pkg.title}" into ${targetName}`);
        } catch (e) { notify(e.message); }
        finally { installBtn.disabled = false; }
      }, 'net-primary');
      const exportBtn = button('Export .integra', async () => {
        try {
          const out = await commonsApi.exportFile(pkg.manifestHash);
          if (out?.saved) notify(`Exported ${pkg.title} (${fmtBytes(out.bytes)})`);
        } catch (e) { notify(e.message); }
      }, 'net-ghost');
      rowActions.append(installBtn, exportBtn);
      card.append(rowActions);
      cards.append(card);
    }
    pkgHost.append(cards);
  }

  async function loadPackages() {
    if (!commonsApi?.search) return;
    const current = ++request;
    const found = await commonsApi.search({ query, kind: kind || null }).catch(() => []);
    if (!alive || current !== request) return;
    packages = Array.isArray(found) ? found.filter(pkg => !selectedHash || pkg.manifestHash === selectedHash) : [];
    drawPackages();
  }

  async function refresh() {
    if (!commonsApi) return;
    const [seedListRes] = await Promise.all([
      commonsApi.seeds?.().catch(() => []),
      loadPackages(),
    ]);
    if (!alive) return;
    seeds = Array.isArray(seedListRes) ? seedListRes : [];
    drawSeeds();
  }

  searchInput.addEventListener('input', () => { query = searchInput.value; loadPackages(); });
  drawFilters();
  refresh().catch(() => {});

  return { destroy() { alive = false; } };
}
