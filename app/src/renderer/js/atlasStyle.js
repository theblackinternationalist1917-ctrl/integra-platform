/*
 * The atlas's map style (plan 02 §5.2): a quiet base map drawn from the app's own colour tokens, so it sits on Paper
 * and Dark like every other surface, and the data reads first. Tokens are resolved through a probe element because
 * several are `color-mix()` expressions MapLibre cannot read.
 */

/** Resolved `rgb(...)` strings for the tokens the map uses. */
export function mapColours() {
  const probe = document.createElement('span');
  probe.style.display = 'none';
  document.body.append(probe);
  // getComputedStyle answers color-mix() in oklab, which MapLibre cannot read: a 1-pixel canvas turns it into rgb().
  const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const read = (expr) => {
    probe.style.color = ''; probe.style.color = expr;
    ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = getComputedStyle(probe).color; ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
  };
  const dark = document.documentElement.getAttribute('data-palette') === 'dark' || getComputedStyle(document.documentElement).colorScheme === 'dark';
  const c = {
    dark,
    page: read('var(--bg)'),
    land: read('color-mix(in oklab, var(--bg) 88%, var(--text))'),
    water: read('color-mix(in oklab, var(--bg) 96%, #6f8fa8)'),
    border: read('color-mix(in oklab, var(--text) 22%, var(--bg))'),
    text: read('var(--text)'),
    muted: read('var(--muted)'),
    accent: read('#bd2636'),
    halo: read('var(--bg)'),
  };
  probe.remove();
  return c;
}

/** Feature colours for layers without one of their own: the Goals palette's order, crimson first. */
export const LAYER_COLOURS = ['#bd2636', '#2f6f8f', '#5b7f3a', '#8a5a9e', '#c07a2c', '#3f8f86', '#a0526f', '#6b6f2a'];

const FONT = ['Noto Sans Regular'];

/** Natural Earth's chosen label point gives each country one label, even across islands and map tiles. */
export function countryLabelPoints(countries) {
  return { type: 'FeatureCollection', features: countries.features.flatMap(({ properties }) => {
    const { lx, ly, name } = properties || {};
    if (!name || !Number.isFinite(lx) || !Number.isFinite(ly) || Math.abs(lx) > 180 || Math.abs(ly) > 90) return [];
    return [{ type: 'Feature', properties: { name }, geometry: { type: 'Point', coordinates: [lx, ly] } }];
  }) };
}

/** The base style: background, land, borders, lakes, rivers and a few labels. Basemap sources are filled later. */
export function baseStyle(c) {
  const empty = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
  return {
    version: 8,
    glyphs: 'integra-map://fonts/{fontstack}/{range}.pbf',
    sources: { countries: empty, 'country-labels': empty, lakes: empty, rivers: empty, places: empty, regions: empty },
    layers: [
      { id: 'water', type: 'background', paint: { 'background-color': c.water } },
      { id: 'land', type: 'fill', source: 'countries', paint: { 'fill-color': c.land } },
      { id: 'lakes', type: 'fill', source: 'lakes', paint: { 'fill-color': c.water } },
      { id: 'rivers', type: 'line', source: 'rivers', minzoom: 3, paint: { 'line-color': c.water, 'line-width': 0.8 } },
      { id: 'borders', type: 'line', source: 'countries', paint: { 'line-color': c.border, 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.4, 6, 1] } },
      { id: 'country-names', type: 'symbol', source: 'country-labels', minzoom: 2.5, maxzoom: 7.5,
        layout: { 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 11, 'text-max-width': 8, 'symbol-placement': 'point' },
        paint: { 'text-color': c.muted, 'text-halo-color': c.halo, 'text-halo-width': 1.2,
          'text-opacity': ['interpolate', ['linear'], ['zoom'], 5.5, 1, 7.5, 0] } },
      { id: 'region-names', type: 'symbol', source: 'regions', minzoom: 4,
        filter: ['<=', ['get', 'minZoom'], ['interpolate', ['linear'], ['zoom'], 4, 3.5, 5, 5, 11, 11]],
        layout: { 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 11, 'text-max-width': 8, 'symbol-sort-key': ['get', 'minZoom'] },
        paint: { 'text-color': c.muted, 'text-halo-color': c.halo, 'text-halo-width': 1.2,
          'text-opacity': ['interpolate', ['linear'], ['zoom'], 4, 0, 5, 1] } },
      { id: 'place-names', type: 'symbol', source: 'places', minzoom: 4,
        filter: ['<=', ['get', 'rank'], ['interpolate', ['linear'], ['zoom'], 4, 2, 7, 6, 9, 10]],
        layout: { 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 10, 'text-offset': [0, 0.8], 'text-anchor': 'top' },
        paint: { 'text-color': c.muted, 'text-halo-color': c.halo, 'text-halo-width': 1 } },
    ],
  };
}

/** The map layers for one atlas layer (its source is `atlas:<id>`). Connections are lines with an arrow-free label. */
export function atlasLayerSpecs(id, colour, c) {
  const source = `atlas:${id}`;
  const notLabel = ['!=', ['get', 'kind'], 'label'];
  const stroke = ['==', ['get', 'kind'], 'stroke'];
  const inkWidth = ['to-number', ['coalesce', ['get', 'inkWidth'], 2], 2];
  const flowValue = ['to-number', ['get', 'value'], 0];
  const flowScale = ['max', 1, ['to-number', ['get', 'scale'], 1]];
  return [
    { id: `${source}:area`, type: 'fill', source, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': colour, 'fill-opacity': 0.18 } },
    { id: `${source}:area-edge`, type: 'line', source, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'line-color': colour, 'line-width': 1.5 } },
    { id: `${source}:line`, type: 'line', source, filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['case', stroke, ['to-color', ['get', 'inkColor'], colour], colour], 'line-opacity': ['case', ['==', ['get', 'kind'], 'flow'], 0.55, 1],
        // Flows (trade, finance) are as wide as their value, on a square-root scale so small ones still show.
        'line-width': ['case', stroke, ['max', 1, ['min', 16, inkWidth]],
          ['==', ['get', 'kind'], 'flow'], ['min', 14, ['+', 1, ['sqrt', ['/', flowValue, flowScale]]]],
          ['==', ['get', 'kind'], 'connection'], 2.2, 1.8] } },
    { id: `${source}:line-label`, type: 'symbol', source, filter: ['all', ['==', ['geometry-type'], 'LineString'], ['has', 'title']],
      layout: { 'symbol-placement': 'line-center', 'text-field': ['get', 'title'], 'text-font': FONT, 'text-size': 11, 'text-offset': [0, -0.8] },
      paint: { 'text-color': c.text, 'text-halo-color': c.halo, 'text-halo-width': 1.4 } },
    { id: `${source}:point`, type: 'circle', source, filter: ['all', ['==', ['geometry-type'], 'Point'], notLabel],
      paint: { 'circle-radius': ['case', ['boolean', ['feature-state', 'selected'], false], 7, 5], 'circle-color': ['case', ['==', ['get', 'precision'], 'country'], c.page, colour],
        'circle-stroke-color': colour, 'circle-stroke-width': 1.6 } },
    { id: `${source}:point-label`, type: 'symbol', source, filter: ['==', ['geometry-type'], 'Point'],
      layout: { 'text-field': ['coalesce', ['get', 'title'], ''], 'text-font': FONT, 'text-size': ['case', ['==', ['get', 'kind'], 'label'], 13, 11],
        'text-offset': ['case', ['==', ['get', 'kind'], 'label'], ['literal', [0, 0]], ['literal', [0, 1.1]]], 'text-anchor': ['case', ['==', ['get', 'kind'], 'label'], 'center', 'top'], 'text-max-width': 10 },
      paint: { 'text-color': c.text, 'text-halo-color': c.halo, 'text-halo-width': 1.4 } },
  ];
}
