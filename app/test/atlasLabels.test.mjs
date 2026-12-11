import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { atlasLayerSpecs, baseStyle, countryLabelPoints } from '../src/renderer/js/atlasStyle.js';
import styleSpec from '@maplibre/maplibre-gl-style-spec';

test('country labels use one designated point per country, including fragmented countries', () => {
  const countries = JSON.parse(readFileSync(new URL('../assets/basemap/countries.geojson', import.meta.url)));
  const labels = countryLabelPoints(countries);
  assert.equal(labels.features.length, countries.features.length);
  for (const name of ['United States of America', 'Canada', 'Bahamas']) {
    const country = countries.features.find((f) => f.properties.name === name);
    const matches = labels.features.filter((f) => f.properties.name === name);
    assert.equal(matches.length, 1);
    assert.deepEqual(matches[0].geometry, { type: 'Point', coordinates: [country.properties.lx, country.properties.ly] });
  }
  const style = baseStyle({});
  assert.equal(style.layers.find((layer) => layer.id === 'country-names').source, 'country-labels');
});

test('country label points omit missing or invalid coordinates', () => {
  const features = [{ name: 'Valid', lx: 0, ly: 0 }, { name: 'Missing', lx: null, ly: 0 },
    { name: 'Out of range', lx: 181, ly: 0 }, { lx: 1, ly: 1 }].map((properties) => ({ properties }));
  assert.deepEqual(countryLabelPoints({ features }).features.map((f) => f.properties.name), ['Valid']);
});

test('regional labels cover countries and use a valid zoom-dependent map style', () => {
  const regions = JSON.parse(readFileSync(new URL('../assets/basemap/regions.geojson', import.meta.url)));
  for (const [name, country] of [['Michigan', 'USA'], ['Ontario', 'CAN'], ['Bayern', 'DEU'], ['Maharashtra', 'IND']]) {
    assert.ok(regions.features.some((f) => f.properties.name === name && f.properties.country === country), `${name} is available`);
  }
  assert.ok(regions.features.every((f) => f.geometry.type === 'Point' && f.geometry.coordinates.every(Number.isFinite) && Number.isFinite(f.properties.minZoom)));
  const colour = { water: '#111', land: '#222', border: '#333', muted: '#aaa', halo: '#111' };
  const style = baseStyle(colour);
  assert.deepEqual(styleSpec.validateStyleMin(style).map((error) => error.message), []);
  assert.equal(style.layers.find((layer) => layer.id === 'region-names').source, 'regions');
  assert.equal(style.layers.find((layer) => layer.id === 'region-names').minzoom, 4);
  assert.ok(style.layers.find((layer) => layer.id === 'country-names').paint['text-opacity']);
  assert.ok(style.layers.find((layer) => layer.id === 'place-names'));
});

test('ink keeps its width and color while existing map lines keep their styles', () => {
  const line = atlasLayerSpecs('drawn', '#bd2636', {}).find(layer => layer.id === 'atlas:drawn:line');
  const evalPaint = (property, properties) => {
    const expression = styleSpec.expression.createPropertyExpression(line.paint[property], property, styleSpec.latest.paint_line[property]);
    assert.equal(expression.result, 'success');
    return expression.value.evaluate({ zoom: 5 }, { properties });
  };
  const ink = { kind: 'stroke', inkWidth: 7, inkColor: '#2f6f8f' };
  assert.equal(evalPaint('line-width', ink), 7);
  assert.equal(evalPaint('line-width', { ...ink, inkWidth: 100 }), 16);
  assert.equal(evalPaint('line-width', { ...ink, inkWidth: 'bad' }), 2);
  assert.equal(evalPaint('line-width', { kind: 'connection' }), 2.2);
  assert.equal(evalPaint('line-width', { kind: 'flow', value: 9, scale: 1 }), 4);
  assert.deepEqual(evalPaint('line-color', ink), styleSpec.Color.parse('#2f6f8f'));
  assert.deepEqual(evalPaint('line-color', { kind: 'stroke', inkColor: 'invalid' }), styleSpec.Color.parse('#bd2636'));
});
