export function applyModuleStrip(value) {
  document.documentElement.dataset.moduleStrip = value === 'always' ? 'always' : 'auto';
}

export function setupModuleStrip() {
  const strip = document.querySelector('.module-strip');
  const reveal = document.getElementById('module-strip-reveal');
  const home = document.getElementById('toggle-hub');
  let previousFocus;
  let hovered = false;
  const show = () => { strip.dataset.revealed = ''; };
  const hide = () => { delete strip.dataset.revealed; };
  const focusHome = () => {
    if (!strip.contains(document.activeElement)) previousFocus = document.activeElement;
    show();
    home.focus();
  };
  reveal.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') { hovered = true; show(); }
  });
  reveal.addEventListener('click', focusHome);
  strip.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') { hovered = true; show(); }
  });
  strip.addEventListener('pointerleave', event => {
    if (event.pointerType !== 'mouse') return;
    hovered = false;
    if (!strip.contains(document.activeElement)) hide();
  });
  strip.addEventListener('focusin', event => {
    if (!strip.contains(event.relatedTarget)) previousFocus = event.relatedTarget;
  });
  strip.addEventListener('focusout', event => {
    if (!hovered && !strip.contains(event.relatedTarget)) hide();
  });
  strip.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (previousFocus?.isConnected && previousFocus !== document.body) previousFocus.focus();
    else home.blur();
    hide();
    if (document.documentElement.dataset.moduleStrip !== 'always' && strip.contains(document.activeElement)) reveal.focus();
  });
  for (const scroll of strip.querySelectorAll('.module-strip-scroll')) {
    scroll.addEventListener('wheel', event => {
      if (event.ctrlKey || event.deltaX || scroll.scrollWidth <= scroll.clientWidth) return;
      event.preventDefault();
      scroll.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : 1);
    }, { passive: false });
  }
  return focusHome;
}
