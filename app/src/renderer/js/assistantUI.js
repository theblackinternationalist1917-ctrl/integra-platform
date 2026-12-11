/*
 * Local OpenUI Lang renderer (@openuidev/lang-core), 100% offline inside Integra's chat view.
 * Parses & streams declarative OpenUI blocks into native animated SVG charts, interactive tabs,
 * accordions, timelines, flow diagrams, sortable tables, KPIs, and callouts — with zero host
 * mutations, zero innerHTML, zero remote requests, and zero arbitrary script execution.
 */
import { renderMedia } from './assistantMedia.js';
import { flowDiagram } from './assistantDiagram.js';
import {
  renderBarChart, renderLineOrAreaChart, renderDonutChart,
  renderSparkline, renderProgress,
} from './assistantCharts.js';
import { createParser } from '@openuidev/lang-core';

const CATALOG = {
  Stack: ['children'],
  Columns: ['children'],
  Card: ['title', 'description', 'children'],
  Header: ['title', 'subtitle'],
  Text: ['text'],
  Callout: ['variant', 'title', 'text'],
  Metric: ['label', 'value', 'detail'],
  Sparkline: ['label', 'value', 'delta', 'values'],
  Progress: ['label', 'value', 'max', 'detail'],
  Table: ['columns', 'rows'],
  Series: ['name', 'values'],
  BarChart: ['title', 'labels', 'values'],
  LineChart: ['title', 'labels', 'series'],
  AreaChart: ['title', 'labels', 'series'],
  PieChart: ['title', 'labels', 'values'],
  DonutChart: ['title', 'labels', 'values'],
  Timeline: ['title', 'items'],
  TimelineItem: ['date', 'title', 'detail'],
  Tabs: ['items'],
  TabItem: ['label', 'children'],
  Accordion: ['items'],
  AccordionItem: ['title', 'children'],
  FlowDiagram: ['title', 'nodes', 'edges'],
  Media: ['src', 'caption'],
  FollowUp: ['label', 'prompt'],
};

const CHILD_CONTAINERS = new Set(['Stack', 'Columns', 'Card', 'TabItem', 'AccordionItem']);
const ITEM_CONTAINERS = { Tabs: 'TabItem', Accordion: 'AccordionItem', Timeline: 'TimelineItem' };

const schema = { properties: {}, $defs: {} };
for (const [name, keys] of Object.entries(CATALOG)) {
  schema.properties[name] = {};
  schema.$defs[name] = { properties: Object.fromEntries(keys.map((key) => [key, {}])) };
}
const parser = createParser(schema);

function validateTree(root, { partial = false } = {}) {
  let count = 0;
  function check(node, depth = 0) {
    if (!node || node.type !== 'element' || !Object.hasOwn(CATALOG, node.typeName) || ++count > 200 || depth > 16) {
      throw new Error('This view contains an unsupported component.');
    }
    if (node.hasDynamicProps !== false) throw new Error('This view contains unsupported expressions.');
    if (CHILD_CONTAINERS.has(node.typeName)) {
      if (!Array.isArray(node.props.children)) {
        if (partial) return;
        throw new Error('This view is missing its content.');
      }
      for (const child of node.props.children) {
        if (partial && (!child || child.type !== 'element')) continue;
        check(child, depth + 1);
      }
    }
    if (Object.hasOwn(ITEM_CONTAINERS, node.typeName)) {
      const expected = ITEM_CONTAINERS[node.typeName];
      const items = node.props.items;
      if (!Array.isArray(items)) {
        if (partial) return;
        throw new Error(`This ${node.typeName} is missing its items.`);
      }
      for (const item of items) {
        if (partial && (!item || item.type !== 'element')) continue;
        check(item, depth + 1);
        if (item.typeName !== expected) throw new Error(`${node.typeName} requires ${expected} children.`);
      }
    }
    if (['BarChart', 'LineChart', 'AreaChart'].includes(node.typeName)) {
      const arr = node.props.series ?? node.props.values;
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (item && typeof item === 'object' && item.type === 'element') check(item, depth + 1);
        }
      }
    }
  }
  check(root);
  return root;
}

/** Strict fail-closed OpenUI parser for completed blocks. */
export function parseUI(source) {
  if (typeof source !== 'string' || source.length > 60000) throw new Error('This view is too large to display.');
  const result = parser.parse(source);
  if (!result.root || result.meta.incomplete || result.meta.errors.length || result.meta.unresolved.length) {
    throw new Error('This view could not be displayed.');
  }
  return validateTree(result.root, { partial: false });
}

/** Progressive streaming OpenUI parser: renders arrived elements while still strictly allowlisting components. */
export function parsePartialUI(source) {
  if (typeof source !== 'string' || source.length > 60000) return null;
  try {
    const result = parser.parse(source);
    if (!result.root) return null;
    if (result.meta.errors.some((e) => e.code === 'unknown-component' || e.code === 'unknown-function')) return null;
    return validateTree(result.root, { partial: true });
  } catch {
    return null;
  }
}

// Only explicit fenced blocks are interpreted; ordinary prose and code keep their meaning.
export function responseParts(text) {
  const parts = []; let last = 0;
  const fence = /^```openui\s*\n([\s\S]*?)(?:^```\s*$|(?![\s\S]))/gm;
  for (const match of text.matchAll(fence)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index) });
    parts.push({ ui: match[1], complete: /\n```\s*$/.test(match[0]) });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

const node = (tag, className, text) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = String(text ?? '');
  return el;
};
const str = (value) => (['string', 'number', 'boolean'].includes(typeof value) ? String(value) : '');

function renderTable(p) {
  if (!Array.isArray(p.columns) || !Array.isArray(p.rows) || p.columns.length > 20 || p.rows.length > 100) {
    throw new Error('This table could not be displayed.');
  }
  const el = node('div', 'aui-table');
  const table = node('table', ''), head = node('thead', ''), header = node('tr', ''), body = node('tbody', '');
  const rows = p.rows.map((r) => {
    if (!Array.isArray(r)) throw new Error('This table could not be displayed.');
    return r;
  });
  let sortCol = -1, sortAsc = true;

  const paintRows = () => {
    body.replaceChildren();
    const ordered = sortCol < 0 ? rows : [...rows].sort((a, b) => {
      const av = a[sortCol], bv = b[sortCol];
      const na = Number(av), nb = Number(bv);
      const cmp = Number.isFinite(na) && Number.isFinite(nb) && av !== '' && bv !== ''
        ? na - nb
        : str(av).localeCompare(str(bv), undefined, { numeric: true });
      return sortAsc ? cmp : -cmp;
    });
    for (const values of ordered) {
      const tr = node('tr', '');
      p.columns.forEach((label, i) => {
        const td = node('td', '', str(values[i]));
        td.dataset.label = str(label);
        tr.append(td);
      });
      body.append(tr);
    }
  };

  p.columns.forEach((label, idx) => {
    const th = node('th', 'is-sortable', str(label));
    th.scope = 'col';
    th.addEventListener('click', () => {
      if (sortCol === idx) sortAsc = !sortAsc;
      else { sortCol = idx; sortAsc = true; }
      paintRows();
    });
    header.append(th);
  });
  head.append(header);
  paintRows();
  table.append(head, body);
  el.tabIndex = 0; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Response table');
  el.append(table);
  return el;
}

function renderTabs(p, followUp, partial) {
  const items = (p.items || []).filter((i) => i?.type === 'element' && i.typeName === 'TabItem');
  const wrap = node('div', 'aui-tabs');
  if (!items.length) return wrap;
  const bar = node('div', 'aui-tab-bar'); bar.setAttribute('role', 'tablist');
  const stage = node('div', 'aui-tab-stage');
  let active = 0;

  const buttons = items.map((item, idx) => {
    const btn = node('button', 'aui-tab-btn', str(item.props.label) || `Tab ${idx + 1}`);
    btn.type = 'button'; btn.setAttribute('role', 'tab');
    btn.addEventListener('click', () => select(idx));
    bar.append(btn);
    return btn;
  });

  function select(idx) {
    active = idx;
    buttons.forEach((b, i) => { b.classList.toggle('is-active', i === active); b.setAttribute('aria-selected', String(i === active)); });
    const panel = node('div', 'aui-tab-panel'); panel.setAttribute('role', 'tabpanel');
    for (const child of items[active]?.props?.children || []) {
      const rendered = safeDraw(child, followUp, partial);
      if (rendered) panel.append(rendered);
    }
    stage.replaceChildren(panel);
  }
  wrap.append(bar, stage);
  select(0);
  return wrap;
}

function renderAccordion(p, followUp, partial) {
  const items = (p.items || []).filter((i) => i?.type === 'element' && i.typeName === 'AccordionItem');
  const wrap = node('div', 'aui-accordion');
  items.forEach((item, idx) => {
    const row = node('div', 'aui-acc-item');
    const btn = node('button', 'aui-acc-trigger'); btn.type = 'button';
    const diamond = node('span', 'aui-acc-diamond'); diamond.setAttribute('aria-hidden', 'true');
    btn.append(node('span', '', str(item.props.title) || `Section ${idx + 1}`), diamond);
    const body = node('div', 'aui-acc-body'); body.hidden = idx !== 0;
    for (const child of item.props.children || []) {
      const rendered = safeDraw(child, followUp, partial);
      if (rendered) body.append(rendered);
    }
    row.classList.toggle('is-open', idx === 0);
    btn.setAttribute('aria-expanded', String(idx === 0));
    btn.addEventListener('click', () => {
      const open = body.hidden;
      body.hidden = !open;
      row.classList.toggle('is-open', open);
      btn.setAttribute('aria-expanded', String(open));
    });
    row.append(btn, body);
    wrap.append(row);
  });
  return wrap;
}

function renderTimeline(p) {
  const items = (p.items || []).filter((i) => i?.type === 'element' && i.typeName === 'TimelineItem');
  const wrap = node('section', 'aui-timeline');
  if (p.title) wrap.append(node('h4', '', str(p.title)));
  const list = node('div', 'aui-tl-list');
  items.forEach((item, idx) => {
    const entry = node('div', 'aui-tl-item');
    entry.style.animationDelay = `${Math.min(idx * 55, 380)}ms`;
    if (item.props.date) entry.append(node('span', 'aui-tl-date', str(item.props.date)));
    entry.append(node('strong', '', str(item.props.title)));
    if (item.props.detail) entry.append(node('p', '', str(item.props.detail)));
    list.append(entry);
  });
  wrap.append(list);
  return wrap;
}

function safeDraw(tree, followUp, partial) {
  if (!tree || tree.type !== 'element') return null;
  try {
    return draw(tree, followUp, partial);
  } catch (err) {
    if (partial) return null;
    throw err;
  }
}

function draw(tree, followUp, partial = false) {
  const p = tree.props || {}, name = tree.typeName;
  if (name === 'FlowDiagram') return flowDiagram(p);
  if (name === 'Media') return renderMedia(p.src, p.caption);
  if (name === 'BarChart') return renderBarChart(p);
  if (name === 'LineChart') return renderLineOrAreaChart(p, { area: false });
  if (name === 'AreaChart') return renderLineOrAreaChart(p, { area: true });
  if (name === 'DonutChart') return renderDonutChart(p, { donut: true });
  if (name === 'PieChart') return renderDonutChart(p, { donut: false });
  if (name === 'Sparkline') return renderSparkline(p);
  if (name === 'Progress') return renderProgress(p);
  if (name === 'Table') return renderTable(p);
  if (name === 'Tabs') return renderTabs(p, followUp, partial);
  if (name === 'Accordion') return renderAccordion(p, followUp, partial);
  if (name === 'Timeline') return renderTimeline(p);

  const el = node('div', `aui-${name.toLowerCase()}`);
  if (['Stack', 'Columns'].includes(name)) {
    for (const child of p.children || []) {
      const rendered = safeDraw(child, followUp, partial);
      if (rendered) el.append(rendered);
    }
  } else if (name === 'Header') {
    el.append(node('h3', '', str(p.title)));
    if (p.subtitle) el.append(node('p', '', str(p.subtitle)));
  } else if (name === 'Card') {
    if (p.title) el.append(node('h3', '', str(p.title)));
    if (p.description) el.append(node('p', 'aui-desc', str(p.description)));
    for (const child of p.children || []) {
      const rendered = safeDraw(child, followUp, partial);
      if (rendered) el.append(rendered);
    }
  } else if (name === 'Callout') {
    const variant = ['info', 'warn', 'success', 'danger'].includes(str(p.variant).toLowerCase()) ? str(p.variant).toLowerCase() : 'danger';
    el.dataset.variant = variant;
    if (p.title) el.append(node('strong', '', str(p.title)));
    if (p.text) el.append(node('p', '', str(p.text)));
  } else if (name === 'Text') {
    el.textContent = str(p.text);
  } else if (name === 'Metric') {
    el.append(node('span', 'aui-label', str(p.label)), node('strong', 'aui-value', str(p.value)), node('span', 'aui-detail', str(p.detail)));
  } else if (name === 'FollowUp') {
    const action = node('button', '', str(p.label)); action.type = 'button';
    action.addEventListener('click', () => followUp(str(p.prompt)));
    el.append(action);
  }
  return el;
}

export function renderUI(source, { followUp, complete = true } = {}) {
  const shell = node('section', 'assistant-ui');
  shell.dataset.uiKey = `${complete ? '1' : '0'}:${source}`;
  const cb = followUp || (() => {});
  if (!complete) {
    const partialTree = parsePartialUI(source);
    if (partialTree) {
      const rendered = safeDraw(partialTree, cb, true);
      if (rendered) shell.append(rendered);
    }
    shell.append(node('span', 'aui-streaming-bar', 'Streaming view…'));
    return shell;
  }
  try {
    shell.append(draw(parseUI(source), cb, false));
  } catch (error) {
    const fallback = node('details', 'aui-fallback');
    fallback.append(node('summary', '', error.message), node('pre', '', source));
    shell.append(fallback);
  }
  return shell;
}
