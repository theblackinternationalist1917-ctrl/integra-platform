import { flatten } from './notes.js';
import { el, button } from './networkElements.js';
import { TOOLS } from './networkPlaces.js';
export async function networkFeatures({ api, id, view, host, name, back, notify, backLabel = 'Network' }) {
  const source = window.integra;
  const call = (channel, ...args) => api.feature(id, channel, args);
  const events = new Set();
  const listen = fn => { events.add(fn); return () => events.delete(fn); };
  const proxy = (prefix, aliases = {}) => new Proxy({}, { get: (_target, method) => String(method).startsWith('on') ? listen : (...args) => call(`${prefix}:${aliases[method] || method}`, ...args) });
  const scoped = { platform: source.platform, networks: source.networks, atlas: proxy('atlas'), news: proxy('news'), boards: proxy('boards'),
    courses: proxy('courses', { importCourse: 'import', exportCourse: 'export' }), curricula: proxy('curricula'), learning: proxy('learning'),
    collab: proxy('collab'), goals: proxy('goals'), vault: proxy('vault'),
    prefs: { get: () => source.prefs.get() },
    browser: { go: url => call('external:open', url) },
    calls: { open: async () => { throw new Error('Calls are available in shared workspace vaults'); } },
    voice: { status: async () => ({ available: false }) },
    quickNotes: { list: async () => [], save: async () => { throw new Error('Open Quick notes in your personal vault'); } } };
  const toolbar = el('div', 'net-native-toolbar'); toolbar.append(button(backLabel, back), el('span', null, `${name} · ${TOOLS.find(tool => tool[0] === view)?.[1] || view}`));
  const section = el('section', view === 'atlas' ? 'atlas-view' : view === 'news' ? 'news' : view === 'community' ? 'community' : view === 'curriculum' ? 'goals curriculum' : 'goals');
  section.setAttribute('aria-label', `Network ${view}`);
  const stage = el('div', 'net-native-stage'); stage.append(section); host.replaceChildren(toolbar, stage);
  const escapes = [];
  const files = flatten(await call('vault:tree'));
  const options = { api: scoped, section, getFiles: () => files, pushEscape: fn => { escapes.push(fn); return () => escapes.splice(escapes.indexOf(fn), 1); }, openSettings: () => notify('Configure AI in your vault.'), onTitle() {}, onState() {}, onChange() {}, openPath: () => notify('Open Assets for shared files.'), openCurriculum() {} };
  let instance;
  if (view === 'atlas') { instance = (await import('./atlasView.js')).atlasView({ api: scoped, section, setStatus: notify, pinNotes: false }); await instance.show(); requestAnimationFrame(() => instance.resize()); }
  else if (view === 'news') { instance = (await import('./newsView.js')).newsView({ api: scoped, section, setStatus: notify }); await instance.show(); }
  else if (view === 'community') { instance = (await import('./communityView.js')).communityView({ api: scoped, collab: { state: await call('collab:state'), presence: () => [], async refresh() { this.state = await call('collab:state'); } }, section, setStatus: notify }); await instance.show(); }
  else if (view === 'curriculum') { instance = (await import('./curriculumView.js')).curriculumView(section, options); await instance.load(); }
  else { instance = (await import('./goalsView.js')).goalsView(section, options); await instance.load(); }
  const off = api.onChanged(() => {
    for (const fn of events) Promise.resolve().then(fn).catch(error => notify(error.message));
    if (view === 'news') Promise.resolve(instance.refresh()).catch(error => notify(error.message));
  });
  return { save: async () => instance.save?.(), async close() { await instance.save?.(); instance.hide?.(); instance.destroy?.(); off(); events.clear(); } };
}
