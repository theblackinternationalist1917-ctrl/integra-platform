/*
 * Local, zero-dependency animated SVG charts & gauges for OpenUI Lang responses.
 * Pure native SVG via createElementNS (zero innerHTML, zero network fetches, 100% offline).
 * Styled strictly in Integra's monochrome + crimson + sand editorial palette.
 */

const NS = 'http://www.w3.org/2000/svg';
const SERIES_COLORS = [
  'var(--accent)',
  'var(--heading)',
  'var(--sand)',
  '#7a9cc6',
  '#7ab896',
  '#b589a8',
];

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = String(text ?? '');
  return n;
};

const svgEl = (tag, attrs = {}, text) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (text !== undefined) n.textContent = String(text);
  return n;
};

const str = (v) => (['string', 'number', 'boolean'].includes(typeof v) ? String(v) : '');
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const fmtNum = (n) => (Math.abs(n) >= 1000 ? n.toLocaleString(undefined, { maximumFractionDigits: 1 }) : Number(n.toFixed(2)).toString());

/** Normalize single-series `[10, 20]` OR OpenUI `[Series("A", [10, 20]), ...]` into uniform series objects. */
export function normalizeSeries(raw, expectedLen, { allowNegative = false } = {}) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 40) throw new Error('This chart has invalid data.');
  if (raw.every(isNum)) {
    if (raw.length !== expectedLen) throw new Error('Chart labels and values must match in length.');
    if (!allowNegative && raw.some((v) => v < 0)) throw new Error('Chart values must be nonnegative.');
    return [{ name: '', values: raw }];
  }
  if (raw.length > 6) throw new Error('Chart supports at most 6 series.');
  return raw.map((item, idx) => {
    const props = item?.type === 'element' && item.typeName === 'Series' ? item.props : item;
    const values = props?.values;
    if (!Array.isArray(values) || values.length !== expectedLen || values.some((v) => !isNum(v) || (!allowNegative && v < 0))) {
      throw new Error('This chart series could not be displayed.');
    }
    return { name: str(props?.name) || `Series ${idx + 1}`, values };
  });
}

function chartHead(title, defaultReadout = '') {
  const head = el('div', 'aui-chart-head');
  const h = el('h4', '', str(title));
  const readout = el('span', 'aui-chart-readout', defaultReadout);
  head.append(h, readout);
  return { head, readout };
}

function chartLegend(series) {
  if (series.length <= 1 && !series[0]?.name) return null;
  const legend = el('div', 'aui-legend');
  series.forEach((s, i) => {
    const item = el('span', 'aui-legend-item');
    const sw = el('span', 'aui-legend-swatch');
    sw.style.background = SERIES_COLORS[i % SERIES_COLORS.length];
    item.append(sw, el('span', '', s.name));
    legend.append(item);
  });
  return legend;
}

/** Animated horizontal or grouped multi-series bar chart. */
export function renderBarChart(props) {
  const labels = props?.labels;
  if (!Array.isArray(labels) || !labels.length || labels.length > 40) throw new Error('This chart could not be displayed.');
  const series = normalizeSeries(props.values ?? props.series, labels.length, { allowNegative: false });
  const wrap = el('figure', 'aui-barchart aui-viz');
  const { head, readout } = chartHead(props.title || 'Comparison');
  wrap.append(head);
  const leg = chartLegend(series);
  if (leg) wrap.append(leg);

  const allVals = series.flatMap((s) => s.values);
  const max = Math.max(1e-9, ...allVals);

  if (series.length === 1) {
    labels.forEach((label, i) => {
      const val = series[0].values[i];
      const row = el('div', 'aui-bar-row');
      const track = el('div', 'aui-bar-track');
      const bar = el('div', 'aui-bar');
      bar.style.width = `${(val / max) * 100}%`;
      bar.style.animationDelay = `${Math.min(i * 45, 360)}ms`;
      track.append(bar);
      row.append(el('span', '', str(label)), el('strong', '', fmtNum(val)), track);
      row.addEventListener('mouseenter', () => { readout.textContent = `${str(label)} · ${fmtNum(val)}`; });
      wrap.append(row);
    });
    return wrap;
  }

  // Multi-series grouped SVG bar chart with staggered rise animation & hover readout
  const W = 520, H = 220, padL = 42, padR = 14, padT = 14, padB = 34;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'aui-svg-chart', role: 'img', 'aria-label': str(props.title || 'Bar chart') });
  for (let g = 0; g <= 4; g++) {
    const y = padT + (plotH * g) / 4;
    svg.append(svgEl('line', { x1: padL, y1: y, x2: W - padR, y2: y, class: 'aui-grid-line' }));
    const tick = max * (1 - g / 4);
    svg.append(svgEl('text', { x: padL - 6, y: y + 3, 'text-anchor': 'end', class: 'aui-axis-label' }, fmtNum(tick)));
  }
  const groupW = plotW / labels.length;
  const barW = Math.max(4, Math.min(26, (groupW - 10) / series.length));
  labels.forEach((lbl, li) => {
    const gx = padL + li * groupW + (groupW - barW * series.length) / 2;
    series.forEach((s, si) => {
      const v = s.values[li], bh = (v / max) * plotH, y = padT + plotH - bh;
      const rect = svgEl('rect', {
        x: gx + si * barW + 1, y, width: Math.max(2, barW - 2), height: Math.max(1, bh),
        rx: 2, fill: SERIES_COLORS[si % SERIES_COLORS.length], class: 'aui-svg-bar',
      });
      rect.style.animationDelay = `${Math.min((li * series.length + si) * 35, 420)}ms`;
      rect.addEventListener('mouseenter', () => { readout.textContent = `${str(lbl)} · ${s.name}: ${fmtNum(v)}`; });
      svg.append(rect);
    });
    svg.append(svgEl('text', { x: padL + (li + 0.5) * groupW, y: H - 10, 'text-anchor': 'middle', class: 'aui-axis-label' }, str(lbl).slice(0, 12)));
  });
  wrap.append(svg);
  return wrap;
}

/** Animated SVG LineChart or AreaChart with stroke-dashoffset drawing & interactive point inspection. */
export function renderLineOrAreaChart(props, { area = false } = {}) {
  const labels = props?.labels;
  if (!Array.isArray(labels) || labels.length < 2 || labels.length > 40) throw new Error('Line/Area charts need 2 to 40 labels.');
  const series = normalizeSeries(props.series ?? props.values, labels.length, { allowNegative: true });
  const wrap = el('figure', `aui-linechart ${area ? 'is-area' : ''} aui-viz`);
  const { head, readout } = chartHead(props.title || (area ? 'Trend area' : 'Trend'));
  wrap.append(head);
  const leg = chartLegend(series);
  if (leg) wrap.append(leg);

  const W = 520, H = 224, padL = 44, padR = 16, padT = 16, padB = 34;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const all = series.flatMap((s) => s.values);
  let minV = Math.min(...all), maxV = Math.max(...all);
  if (minV > 0 && area) minV = 0;
  if (maxV === minV) { maxV += 1; minV -= 1; }
  const xAt = (i) => padL + (i / (labels.length - 1)) * plotW;
  const yAt = (v) => padT + plotH - ((v - minV) / (maxV - minV)) * plotH;

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'aui-svg-chart', role: 'img', 'aria-label': str(props.title || 'Trend chart') });
  const defs = svgEl('defs');
  series.forEach((s, si) => {
    if (!area) return;
    const grad = svgEl('linearGradient', { id: `aui-area-${si}-${labels.length}`, x1: 0, y1: 0, x2: 0, y2: 1 });
    const color = SERIES_COLORS[si % SERIES_COLORS.length];
    grad.append(svgEl('stop', { offset: '0%', 'stop-color': color, 'stop-opacity': '0.32' }));
    grad.append(svgEl('stop', { offset: '100%', 'stop-color': color, 'stop-opacity': '0.02' }));
    defs.append(grad);
  });
  svg.append(defs);

  for (let g = 0; g <= 4; g++) {
    const y = padT + (plotH * g) / 4;
    svg.append(svgEl('line', { x1: padL, y1: y, x2: W - padR, y2: y, class: 'aui-grid-line' }));
    const tick = maxV - ((maxV - minV) * g) / 4;
    svg.append(svgEl('text', { x: padL - 6, y: y + 3, 'text-anchor': 'end', class: 'aui-axis-label' }, fmtNum(tick)));
  }

  const labelStep = Math.max(1, Math.ceil(labels.length / 7));
  labels.forEach((lbl, i) => {
    if (i % labelStep !== 0 && i !== labels.length - 1) return;
    svg.append(svgEl('text', { x: xAt(i), y: H - 10, 'text-anchor': 'middle', class: 'aui-axis-label' }, str(lbl).slice(0, 12)));
  });

  series.forEach((s, si) => {
    const color = SERIES_COLORS[si % SERIES_COLORS.length];
    const coords = s.values.map((v, i) => [xAt(i), yAt(v)]);
    const lineD = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    if (area) {
      const areaD = `${lineD} L ${coords.at(-1)[0].toFixed(1)} ${(padT + plotH).toFixed(1)} L ${coords[0][0].toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;
      const fillPath = svgEl('path', { d: areaD, fill: `url(#aui-area-${si}-${labels.length})`, class: 'aui-area-fill' });
      fillPath.style.animationDelay = `${si * 120 + 180}ms`;
      svg.append(fillPath);
    }
    const strokePath = svgEl('path', { d: lineD, fill: 'none', stroke: color, pathLength: 100, class: 'aui-line-path' });
    strokePath.style.animationDelay = `${si * 110}ms`;
    svg.append(strokePath);

    coords.forEach(([x, y], i) => {
      const dot = svgEl('circle', { cx: x, cy: y, r: 3.4, fill: color, class: 'aui-line-dot' });
      dot.style.animationDelay = `${Math.min(280 + i * 30, 700)}ms`;
      const hit = svgEl('circle', { cx: x, cy: y, r: 10, fill: 'transparent', class: 'aui-hit-dot' });
      const msg = `${str(labels[i])}${s.name ? ` · ${s.name}` : ''}: ${fmtNum(s.values[i])}`;
      hit.addEventListener('mouseenter', () => { readout.textContent = msg; dot.setAttribute('r', '5.2'); });
      hit.addEventListener('mouseleave', () => { dot.setAttribute('r', '3.4'); });
      svg.append(dot, hit);
    });
  });

  const lastIdx = labels.length - 1;
  readout.textContent = `${str(labels[lastIdx])} · ${series.map((s) => `${s.name ? `${s.name} ` : ''}${fmtNum(s.values[lastIdx])}`).join(' · ')}`;
  wrap.append(svg);
  return wrap;
}

/** Animated SVG Donut / Pie chart with radial segment sweep & live hover center readout. */
export function renderDonutChart(props, { donut = true } = {}) {
  const labels = props?.labels, values = props?.values;
  if (!Array.isArray(labels) || !Array.isArray(values) || !labels.length || labels.length !== values.length || values.length > 12
    || values.some((v) => !isNum(v) || v < 0)) {
    throw new Error('This donut chart could not be displayed.');
  }
  const total = values.reduce((a, b) => a + b, 0);
  if (total <= 0) throw new Error('Chart total must be positive.');

  const wrap = el('figure', 'aui-donutchart aui-viz');
  const { head, readout } = chartHead(props.title || 'Breakdown', `Total ${fmtNum(total)}`);
  wrap.append(head);

  const body = el('div', 'aui-donut-body');
  const R = donut ? 62 : 44, strokeW = donut ? 18 : 88;
  const svg = svgEl('svg', { viewBox: '0 0 180 180', class: 'aui-donut-svg', role: 'img', 'aria-label': str(props.title || 'Breakdown chart') });
  const centerVal = svgEl('text', { x: 90, y: 88, 'text-anchor': 'middle', class: 'aui-donut-val' }, fmtNum(total));
  const centerLbl = svgEl('text', { x: 90, y: 105, 'text-anchor': 'middle', class: 'aui-donut-lbl' }, 'TOTAL');

  let offset = 0;
  const legend = el('div', 'aui-donut-legend');
  values.forEach((v, i) => {
    const pct = (v / total) * 100;
    const color = SERIES_COLORS[i % SERIES_COLORS.length];
    const seg = svgEl('circle', {
      cx: 90, cy: 90, r: R, fill: 'none', stroke: color, 'stroke-width': strokeW,
      pathLength: 100, 'stroke-dasharray': `${Math.max(0.5, pct - (donut ? 0.6 : 0))} 100`,
      'stroke-dashoffset': String(-offset), class: 'aui-donut-seg',
    });
    seg.style.animationDelay = `${i * 70}ms`;
    offset += pct;

    const item = el('button', 'aui-donut-item');
    item.type = 'button';
    const sw = el('span', 'aui-legend-swatch'); sw.style.background = color;
    item.append(sw, el('span', 'aui-donut-name', str(labels[i])), el('strong', '', `${pct.toFixed(1)}%`));
    const focus = () => {
      centerVal.textContent = `${pct.toFixed(1)}%`;
      centerLbl.textContent = str(labels[i]).slice(0, 14).toUpperCase();
      readout.textContent = `${str(labels[i])} · ${fmtNum(v)} (${pct.toFixed(1)}%)`;
    };
    const reset = () => {
      centerVal.textContent = fmtNum(total);
      centerLbl.textContent = 'TOTAL';
      readout.textContent = `Total ${fmtNum(total)}`;
    };
    seg.addEventListener('mouseenter', focus); seg.addEventListener('mouseleave', reset);
    item.addEventListener('mouseenter', focus); item.addEventListener('mouseleave', reset);
    item.addEventListener('focus', focus); item.addEventListener('blur', reset);
    svg.append(seg);
    legend.append(item);
  });
  if (donut) svg.append(centerVal, centerLbl);
  body.append(svg, legend);
  wrap.append(body);
  return wrap;
}

/** Compact KPI Metric with animated SVG sparkline trend. */
export function renderSparkline(props) {
  const values = props?.values;
  if (!Array.isArray(values) || values.length < 2 || values.length > 40 || values.some((v) => !isNum(v))) {
    throw new Error('Sparkline requires 2 to 40 finite numbers.');
  }
  const box = el('div', 'aui-sparkline');
  const copy = el('div', 'aui-spark-copy');
  copy.append(el('span', 'aui-label', str(props.label)), el('strong', 'aui-value', str(props.value)));
  if (props.delta) copy.append(el('span', 'aui-detail', str(props.delta)));

  const W = 128, H = 40, minV = Math.min(...values), maxV = Math.max(...values);
  const span = maxV - minV || 1;
  const pts = values.map((v, i) => [4 + (i / (values.length - 1)) * (W - 8), H - 5 - ((v - minV) / span) * (H - 10)]);
  const d = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'aui-spark-svg', 'aria-hidden': 'true' });
  svg.append(
    svgEl('path', { d, fill: 'none', stroke: 'var(--accent)', pathLength: 100, class: 'aui-line-path' }),
    svgEl('circle', { cx: pts.at(-1)[0], cy: pts.at(-1)[1], r: 3, fill: 'var(--accent)', class: 'aui-spark-end' }),
  );
  box.append(copy, svg);
  return box;
}

/** Animated editorial Progress gauge. */
export function renderProgress(props) {
  const val = Number(props?.value ?? 0), max = Math.max(1e-9, Number(props?.max ?? 100));
  if (!Number.isFinite(val) || !Number.isFinite(max)) throw new Error('Invalid progress value.');
  const pct = Math.max(0, Math.min(100, (val / max) * 100));
  const box = el('div', 'aui-progress');
  const top = el('div', 'aui-progress-top');
  top.append(el('span', 'aui-label', str(props.label)), el('strong', 'aui-progress-pct', `${pct.toFixed(0)}%`));
  const track = el('div', 'aui-bar-track'), bar = el('div', 'aui-bar');
  bar.style.width = `${pct}%`;
  track.append(bar);
  box.append(top, track);
  if (props.detail) box.append(el('span', 'aui-detail', str(props.detail)));
  return box;
}
