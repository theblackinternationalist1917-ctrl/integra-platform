/*
 * Apple Intelligence, in Settings → AI and in Auto's setup: whether this Mac can use it, and which
 * jobs it takes. Goals (plans, problem sets, grading) and Auto's vault build each go through a
 * pipeline the engine built for its small on-device model (goals_apple.py, build_apple.py). The main
 * model keeps everything else, and takes these jobs back whenever Apple Intelligence cannot do them.
 */

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

function choice(label, detail, on) {
  const row = el('label', 'apple-choice');
  const box = el('input');
  box.type = 'checkbox';
  box.checked = on === true;
  const words = el('span');
  words.append(el('strong', null, label), el('small', null, detail));
  row.append(box, words);
  return { row, box };
}

/** `api.apple()` answers {available, message}; `saved` holds apple_goals and apple_build. */
export function appleSection(api, saved = {}) {
  const offMac = ['linux', 'win32']; // Apple Intelligence exists only on macOS
  if (offMac.includes(globalThis.integra?.platform) || offMac.includes(document.body?.dataset?.platform)) {
    return { element: document.createDocumentFragment(), values: () => ({ apple_goals: false, apple_build: false }), buildsAlone: () => false };
  }
  const box = el('fieldset', 'assistant-keys assistant-apple');
  const status = el('small', 'apple-status', 'Checking this Mac…');
  const goals = choice('Use for Goals', 'Plans, problem sets and grading', saved.apple_goals);
  const build = choice('Use for Auto', 'Building a new vault', saved.apple_build);
  box.append(el('legend', null, 'Apple Intelligence'),
    el('p', null, 'Runs selected tasks on this Mac. '
      + 'The main model handles other tasks and '
      + 'provides a fallback when needed.'),
    status, goals.row, build.row);
  let available = null;
  const ask = api.apple ? api.apple() : Promise.resolve({ available: false, message: 'Unavailable on this device.' });
  ask.then((s) => { available = Boolean(s?.available); status.textContent = available ? 'Available on this Mac.' : s?.message || 'Not available.'; },
    () => { available = false; status.textContent = 'Could not check this Mac.'; })
    .finally(() => box.classList.toggle('is-ready', available === true));
  return {
    element: box,
    values: () => ({ apple_goals: goals.box.checked, apple_build: build.box.checked }),
    /** Whether Auto can build without a provider key: Apple Intelligence is on for it, and ready. */
    buildsAlone: () => build.box.checked && available === true,
  };
}
