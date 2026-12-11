/*
 * "Unencrypted originals beside this vault · Decide": a thin strip above the vault footer while a converted
 * vault still has its plain originals next to it. Decide asks Move to Trash or Keep (native dialog); the strip
 * goes once answered. Checked each time a vault becomes current.
 */
export function originalsBanner(footer, integra = window.integra) {
  const bar = document.createElement('div');
  bar.className = 'originals-banner'; bar.hidden = true; bar.setAttribute('role', 'status');
  const text = document.createElement('span'); text.textContent = 'Unencrypted originals beside this vault';
  const decide = document.createElement('button'); decide.type = 'button'; decide.textContent = 'Decide';
  bar.append(text, decide);
  footer.before(bar);
  const show = (answer) => { bar.hidden = !answer?.beside; };
  decide.addEventListener('click', () => integra.originals.decide().then(show, () => {}));
  return { refresh: () => (integra.originals ? integra.originals.status().then(show, () => { bar.hidden = true; }) : undefined) };
}
