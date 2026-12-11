/** A transient line in the editor header — for things that are not a save state. */
export function statusLine(el) {
  let timer = null;
  return function setStatus(text) {
    el.dataset.state = 'info';
    el.textContent = text;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (el.dataset.state === 'info') el.textContent = '';
    }, 2600);
  };
}
