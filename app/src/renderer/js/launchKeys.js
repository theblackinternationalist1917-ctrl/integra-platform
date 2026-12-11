/*
 * The launch window's keys page: before any vault is listed, this computer either has no keys yet (first-run setup:
 * an optional passcode, then the recovery key shown once with one group typed back) or has a passcode to ask for
 * (the lock screen, with "Use recovery key" for a forgotten passcode or a new computer). Key bytes never reach
 * this page; the recovery key text arrives once, at setup, and is never kept.
 */
const $ = (id) => document.getElementById(id);

/** Resolves once the keys are ready (set up and unlocked), so the caller can show the vault list. */
export function keysStep(api, go) {
  const form = $('keys-form'), status = $('keys-status'), go1 = $('keys-go'), swap = $('keys-switch');
  const text = { title: $('keys-title'), sub: $('keys-sub'), pass: $('keys-pass'), pass2: $('keys-pass2'), rk: $('keys-rk'), quiz: $('keys-quiz') };
  let mode = 'setup', recovery = '', asked = 0;

  const say = (message) => { status.textContent = message || ''; };
  /** Show the fields that belong to `next`. */
  function show(next, { title, sub, button, switchLabel = '' }) {
    mode = next;
    text.title.textContent = title; text.sub.textContent = sub; go1.textContent = button;
    swap.hidden = !switchLabel; swap.textContent = switchLabel;
    for (const node of form.querySelectorAll('[data-for]')) node.hidden = !node.dataset.for.split(' ').includes(next);
    $('keys-pass-label').textContent = next === 'recover' ? 'New passcode (optional)' : 'Passcode';
    say('');
    go('keys');
    (next === 'recover' ? text.rk : next === 'recovery' ? text.quiz : text.pass).focus();
  }
  const showSetup = () => show('setup', { title: 'Protect your vaults', sub: 'Choose a passcode, or leave it empty.', button: 'Continue' });
  const showLock = () => show('unlock', { title: 'Integra is locked', sub: '', button: 'Unlock', switchLabel: 'Use recovery key' });
  const showRecover = () => show('recover', { title: 'Recovery key', sub: '', button: 'Unlock', switchLabel: 'Back' });

  function showKey(key) {
    recovery = key;
    const groups = key.split('-');
    asked = Math.floor(Math.random() * groups.length);
    $('keys-key').replaceChildren(...groups.map((g, i) => Object.assign(document.createElement('span'), { textContent: g, className: i === asked ? 'is-asked' : '' })));
    $('keys-quiz-label').textContent = `Type group ${asked + 1}`;
    text.quiz.value = '';
    show('recovery', { title: 'Your recovery key', sub: 'Keep it somewhere safe. Without it, a forgotten passcode cannot be undone.', button: 'Done' });
  }

  const call = async (op, input) => {
    const out = await api.keys(op, input).catch((e) => ({ error: e.message }));
    if (out?.error) { const e = new Error(out.error); e.waitMs = out.waitMs; throw e; }
    return out;
  };

  return new Promise((resolve) => {
    const ready = () => { text.pass.value = text.pass2.value = text.rk.value = ''; recovery = ''; resolve(); };
    $('keys-copy').addEventListener('click', async () => {
      try { const result = await api.copyRecovery(recovery); say(result.copied ? 'Copied' : result.error || 'Could not copy'); }
      catch { say('Could not copy'); }
    });
    swap.addEventListener('click', () => (mode === 'unlock' ? showRecover() : showLock()));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (go1.disabled) return;
      go1.disabled = true;
      try {
        if (mode === 'setup') {
          if (text.pass.value !== text.pass2.value) { say('The two do not match.'); text.pass2.focus(); return; }
          showKey((await call('setup', { passcode: text.pass.value })).recoveryKey);
          return;
        }
        if (mode === 'recovery') {
          const groups = recovery.split('-');
          if (text.quiz.value.trim().toUpperCase() !== groups[asked]) { say('That is not the group. Check the key and try again.'); text.quiz.focus(); return; }
          ready(); return;
        }
        if (mode === 'unlock') await call('unlock', { passcode: text.pass.value });
        else await call('unlockWithRecovery', { recoveryKey: text.rk.value, passcode: text.pass.value });
        ready();
      } catch (error) {
        say(error.waitMs > 500 ? `${error.message}. Wait ${Math.ceil(error.waitMs / 1000)} s.` : error.message);
        text.pass.select?.();
      } finally { go1.disabled = false; }
    });

    (async () => {
      const state = await call('status').catch(() => null);
      if (!state) { resolve(); return; }              // no key service to ask: the vault list shows as it did
      if (!state.initialised) { showSetup(); return; }
      if (!state.locked) { resolve(); return; }
      if (!state.hasPasscode) { await call('unlock', {}).catch(() => {}); resolve(); return; }
      showLock();
    })();
  });
}
