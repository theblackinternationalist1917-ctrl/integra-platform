export function button(label, action) {
  const el = document.createElement('button'); el.type = 'button'; el.textContent = label;
  el.addEventListener('click', async () => {
    el.disabled = true;
    try { await action(); } catch (e) { el.title = e.message; } finally { el.disabled = false; }
  });
  return el;
}

export function warningHeading(applied) {
  return applied ? 'Written anyway — the verifier could not account for this:' : 'Check before accepting:';
}
