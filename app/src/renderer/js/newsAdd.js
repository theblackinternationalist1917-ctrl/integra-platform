/*
 * Paste links to preview recent updates. Following keeps the selected sources in the active set.
 */
import { el } from './explorerItems.js';
import { ask } from './newsSets.js';

/** A closable overlay inside the news view. Returns `{ open }`. */
export function addDialog(host, { api, sets, setStatus, onChanged }) {
  let box = null;

  function close() { box?.remove(); box = null; }

  function resultRow(r) {
    const row = el('div', 'news-add-result');
    const ready = r.found === 'feed' || r.found === 'website';
    const check = el('input'); check.type = 'checkbox'; check.checked = ready; check.disabled = !ready;
    const title = el('span', 'news-add-title', ready ? (r.title || r.url) : r.url);
    check.setAttribute('aria-label', `Follow ${title.textContent}`);
    const text = el('div', 'news-add-text'); text.append(title);
    if (ready && r.sample?.length) {
      for (const sample of r.sample) text.append(el('span', 'news-add-sub', sample));
    } else text.append(el('span', 'news-add-sub', ready ? r.url : (r.reason || 'Could not find updates to follow')));
    row.append(check, text);
    row._result = r;
    row._check = check;
    return row;
  }

  /** `urls` are looked up at once; `sources` (from an imported feed list) are offered ticked, with no lookup. */
  async function open(defaultSet = 'all', { urls = [], sources = [] } = {}) {
    close();
    const panel = el('div', 'news-add'); box = panel;
    const head = el('div', 'news-add-head', 'Follow a link');
    const input = el('textarea', 'news-add-input');
    input.placeholder = 'Paste a website or feed link';
    input.rows = 2;
    input.setAttribute('aria-label', 'Links to add');
    const find = el('button', 'news-add-find', 'Preview'); find.type = 'button';
    const status = el('div', 'news-add-sub'); status.hidden = true; status.setAttribute('role', 'status');
    const results = el('div', 'news-add-results');
    const setRow = el('label', 'news-add-set'); setRow.append(el('span', null, 'Add to'));
    const setSelect = el('select');
    const list = sets();
    for (const s of list) { const o = el('option', null, s.title); o.value = s.path; setSelect.append(o); }
    if (list.some(s => s.path === defaultSet)) setSelect.value = defaultSet;
    setRow.hidden = list.length < 2;
    setRow.append(setSelect);
    const actions = el('div', 'news-add-actions');
    const add = el('button', '', 'Follow'); add.type = 'button'; add.disabled = true;
    const pin = el('button', '', 'Pin a link…'); pin.type = 'button';
    const cancel = el('button', '', 'Cancel'); cancel.type = 'button';
    actions.append(add, pin, cancel);
    panel.append(head, input, find, status, results, setRow, actions);
    host.append(panel);

    let ticket = 0, following = false;
    const chosen = () => [...results.children].filter(row => row._check.checked).map(row => row._result);
    const message = text => { status.textContent = text; status.hidden = !text; };
    const paint = rows => { results.replaceChildren(...rows.map(resultRow)); add.disabled = !chosen().length; };
    results.addEventListener('change', () => { add.disabled = following || !chosen().length; });
    async function preview() {
      const urls = input.value.trim().split(/\s+/).filter(Boolean);
      if (!urls.length || following) return;
      const current = ++ticket;
      find.disabled = true; paint([]); message('Looking for updates…'); results.setAttribute('aria-busy', 'true');
      try {
        const rows = await api.news.discover({ urls });
        if (box !== panel || ticket !== current) return;
        paint(rows); message('');
      } catch (error) {
        if (box === panel && ticket === current) message(String(error?.message || error));
      } finally { if (ticket === current) { find.disabled = false; results.removeAttribute('aria-busy'); } }
    }
    find.addEventListener('click', preview);
    input.addEventListener('input', () => { ++ticket; paint([]); find.disabled = !input.value.trim(); message(''); results.removeAttribute('aria-busy'); });
    input.addEventListener('paste', event => {
      const text = event.clipboardData?.getData('text').trim();
      if (!text || following) return;
      event.preventDefault(); input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end'); preview();
    });

    add.addEventListener('click', async () => {
      const sources = chosen();
      if (following || !sources.length) return;
      following = true; input.disabled = add.disabled = find.disabled = true; message('Following…');
      try {
        const followed = await api.news.addSources({ set: setSelect.value || null, sources });
        if (box !== panel) return;
        close(); await onChanged(followed.path);
      } catch (e) {
        if (box === panel) message(String(e?.message || e));
      } finally { following = false; input.disabled = find.disabled = false; add.disabled = !chosen().length; }
    });

    pin.addEventListener('click', async () => {
      const title = await ask(host, 'Pin a link', '');
      if (!title) return;
      const url = await ask(host, 'Address', 'https://');
      if (!url || url === 'https://') return;
      let target = setSelect.value;
      try {
        if (!target) target = (await api.news.createSet({ title: 'Following' })).path;
        await api.news.addPin({ set: target, title, url });
        close();
        await onChanged(target);
      } catch (e) { setStatus(String(e?.message || e)); }
    });

    cancel.addEventListener('click', close);
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); preview(); }
    });
    if (sources.length) { paint(sources.map(r => ({ ...r, found: 'feed' }))); input.hidden = find.hidden = true; head.textContent = 'Import feeds'; }
    else if (urls.length) { input.value = urls.join('\n'); preview(); }
    else { find.disabled = true; input.focus(); }
  }

  return { open, close };
}
