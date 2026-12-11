/*
 * Runs before the stylesheets and before any module — the only script in the app that is
 * not a module, deliberately.
 *
 * Its whole job is to paint the right background before the first frame. Without it, the
 * window shows the default dark ground for a beat and then repaints when the stylesheet
 * and preferences load, which reads as a flash on every launch and is especially ugly on a
 * light palette. Ten lines here removes a bug that is otherwise very hard to fix later.
 *
 * It reads localStorage only. Preferences live in the main process and arrive later; this
 * is a cache of the last known values, and being slightly stale is fine because the real
 * preferences overwrite it a few milliseconds afterwards.
 */
(function () {
  'use strict';
  try {
    var root = document.documentElement;
    var palette = localStorage.getItem('integra:palette');
    var density = localStorage.getItem('integra:density');
    var corners = localStorage.getItem('integra:corners');
    var motion = localStorage.getItem('integra:motion');
    var bg = localStorage.getItem('integra:bg');

    if (palette) root.setAttribute('data-palette', palette);
    var theme = localStorage.getItem('integra:theme'), layout = localStorage.getItem('integra:layout');
    if (theme) root.setAttribute('data-theme', theme);
    var treeStyle = localStorage.getItem('integra:tree-style');
    if (['compact', 'cards', 'panels'].includes(treeStyle)) root.setAttribute('data-tree-style', treeStyle);
    if (layout) root.setAttribute('data-layout', layout);
    if (density) root.setAttribute('data-density', density);
    if (corners) root.setAttribute('data-corners', corners);
    if (localStorage.getItem('integra:logo') === 'emblem') root.setAttribute('data-logo', 'emblem');
    // The fonts chosen in Settings, as resolved stacks keyed by custom property.
    var fonts = JSON.parse(localStorage.getItem('integra:fonts') || '{}');
    for (var prop in fonts) root.style.setProperty(prop, fonts[prop]);

    // The OS preference is read once, synchronously, and only ever downgrades what the
    // user asked for. Reading it later would mean changing it mid-animation.
    var reduced =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    root.setAttribute('data-motion', motion === 'off' ? 'off' : reduced ? 'reduced' : motion || 'full');

    // Painted directly rather than waiting for the stylesheet to resolve --bg.
    if (bg) root.style.background = bg;
  } catch (err) {
    // A private window, cleared site data, or a blocked accessor all land here. The app
    // must still start; the only cost is one frame of the default background.
  }
})();
