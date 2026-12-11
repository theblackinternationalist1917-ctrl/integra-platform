import { noteChunks, chunksFromBlocks, chunkAt } from './text.js';

const PLAY = ['M7 5l11 7-11 7z'], PAUSE = ['M8 5v14', 'M16 5v14'], PREV = ['M6 5v14', 'M18 5l-9 7 9 7z'], NEXT = ['M18 5v14', 'M6 5l9 7-9 7z'];
const SKIP = ['M4 6l7 6-7 6', 'M12 6l7 6-7 6'];
const SPEAKER = ['M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z', 'M15.5 9a4 4 0 010 6', 'M18 6.5a8 8 0 010 11'];
const SPEEDS = [1, 1.25, 1.5, 0.85];
let cleanup;

function b64(s) { const bin = atob(s), out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }

/** The natural voice: sentences synthesised ahead in the main process, played back to back. */
function naturalEngine(api) {
  const ctx = new AudioContext({ latencyHint: 'playback' });
  const cache = new Map(); let source = null, token = 0;
  const key = (i, voice, speed) => `${i}|${voice}|${speed}`;
  let rtf = 0; // synthesis time over audio time, smoothed: above ~0.8 the next sentence is awaited before this one starts
  const fetchChunk = (list, i, voice, speed) => {
    const k = key(i, voice, speed), started = performance.now();
    if (!cache.has(k)) cache.set(k, api.invoke('synth', list[i].text, voice, speed).then(r => {
      const took = (performance.now() - started) / 1000; const pcm = new Int16Array(b64(r.pcm).buffer), buffer = ctx.createBuffer(1, pcm.length, r.rate), f = buffer.getChannelData(0);
      for (let n = 0; n < pcm.length; n++) f[n] = pcm[n] / 32768;
      const ratio = took / buffer.duration; rtf = rtf ? rtf * 0.6 + ratio * 0.4 : ratio;
      return buffer;
    }).catch(e => { cache.delete(k); throw e; }));
    return cache.get(k);
  };
  return {
    kind: 'natural',
    prefetch(list, from, voice, speed, count = 3) { for (let i = from; i < Math.min(list.length, from + count); i++) fetchChunk(list, i, voice, speed).catch(() => {}); },
    async play(list, i, voice, speed, started) {
      this.cancel(false); const mine = ++token;
      const buffer = await fetchChunk(list, i, voice, speed);
      if (mine !== token) return false;
      if (rtf > 0.8 && i + 1 < list.length) { try { await fetchChunk(list, i + 1, voice, speed); } catch { /* reported when it is played */ } if (mine !== token) return false; }
      await ctx.resume();
      if (mine !== token) return false;
      await new Promise(resolve => {
        source = ctx.createBufferSource(); source.buffer = buffer; source.connect(ctx.destination);
        source.onended = resolve; source.start(); started();
      });
      if (mine !== token) return false;
      for (const k of cache.keys()) if (Number(k.split('|')[0]) <= i) cache.delete(k);
      return true;
    },
    pause() { return ctx.suspend(); },
    resume() { return ctx.resume(); },
    cancel(clear = true) { token++; try { source?.stop(); } catch { /* not started */ } source = null; if (clear) cache.clear(); ctx.resume(); },
    flush() { cache.clear(); },
    destroy() { this.cancel(); ctx.close().catch(() => {}); },
  };
}

/** The system voice: instant, and the fallback until the natural voice is downloaded. */
function systemEngine() {
  const synth = window.speechSynthesis; let token = 0;
  const pick = () => {
    const voices = synth.getVoices().filter(v => /^en/i.test(v.lang));
    const score = v => (/premium|enhanced|siri|neural|natural/i.test(v.name) ? 4 : 0) + (/en[-_]US/i.test(v.lang) ? 1 : 0) + (v.localService ? 0.5 : 0);
    return voices.sort((a, b) => score(b) - score(a))[0] || null;
  };
  return {
    kind: 'system',
    prefetch() {}, flush() {},
    play(list, i, _voice, speed, started) {
      const mine = ++token; synth.cancel();
      return new Promise((resolve, reject) => {
        const u = new SpeechSynthesisUtterance(list[i].text); u.rate = speed; const v = pick(); if (v) u.voice = v;
        u.onstart = () => { if (mine === token) started(); };
        u.onend = () => resolve(mine === token); u.onerror = e => (e.error === 'canceled' || e.error === 'interrupted' ? resolve(false) : reject(new Error('The system voice failed')));
        synth.speak(u);
      });
    },
    pause() { synth.pause(); }, resume() { synth.resume(); }, cancel() { token++; synth.cancel(); }, destroy() { token++; synth.cancel(); },
  };
}

export function activate(api) {
  let status = { runtime: false, engines: { natural: { installed: false, voices: [], megabytes: 326 }, light: { installed: false, voices: [], megabytes: 41 } } };
  let engine = null, list = [], index = 0, state = 'idle', run = 0, downloading = null;
  let speed = api.prefs.get('speed', 1), voice = api.prefs.get('voice', 'af_heart');
  const SETS = [['natural', 'Natural'], ['light', 'Light']];
  const allVoices = () => SETS.flatMap(([k]) => (status.engines[k].installed ? status.engines[k].voices : []));
  /** The voice to speak with: the chosen one if its set is installed, else the first installed voice. */
  const chosen = () => (status.runtime && (allVoices().find(v => v.id === voice) || allVoices()[0])) || null;
  const natural = () => !!chosen();

  // --- the pill: small, hairline, out of the way ----------------------------------------------
  const pill = document.createElement('div'); pill.className = 'ra-pill'; pill.hidden = true; pill.setAttribute('role', 'region'); pill.setAttribute('aria-label', 'Read aloud');
  const line = document.createElement('div'); line.className = 'ra-line'; line.setAttribute('aria-live', 'off');
  const bar = document.createElement('div'); bar.className = 'ra-bar'; const fill = document.createElement('i'); bar.append(fill);
  const controls = document.createElement('div'); controls.className = 'ra-controls';
  const btn = (path, label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'ra-btn'; b.setAttribute('aria-label', label); b.title = label; b.append(api.ui.icon(path, 14)); b.addEventListener('click', fn); return b; };
  const prev = btn(PREV, 'Previous sentence', () => go(index - 1)), toggle = btn(PLAY, 'Pause', () => (state === 'playing' ? pause() : resume())), next = btn(NEXT, 'Next sentence', () => go(index + 1));
  const skip = btn(SKIP, 'Skip item', () => {
    const item = list[index];
    if (!item?.kind) return;
    let after = index + 1;
    while (after < list.length && (list[after].group ?? list[after].start) === (item.group ?? item.start)) after++;
    if (after < list.length) go(after);
    else stop();
  });
  const speedBtn = document.createElement('button'); speedBtn.type = 'button'; speedBtn.className = 'ra-text ra-speed'; speedBtn.title = 'Speed';
  speedBtn.addEventListener('click', () => { speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]; api.prefs.set('speed', speed); engine?.flush?.(); speedBtn.textContent = `${speed}×`; if (state !== 'idle') go(index); });
  const voiceBtn = document.createElement('button'); voiceBtn.type = 'button'; voiceBtn.className = 'ra-text'; voiceBtn.title = 'Voice';
  const menu = document.createElement('div'); menu.className = 'ra-menu'; menu.hidden = true; menu.setAttribute('role', 'listbox');
  const drawMenu = () => {
    menu.replaceChildren();
    const heading = text => { const h = document.createElement('div'); h.className = 'ra-heading'; h.textContent = text; menu.append(h); };
    const pick = v => { voice = v.id; api.prefs.set('voice', voice); menu.hidden = true; engine?.flush?.(); drawVoice(); if (state !== 'idle') go(index); };
    for (const [key, label] of SETS) {
      const set = status.engines[key];
      if (!set.installed) {
        const get = document.createElement('button'); get.type = 'button'; get.textContent = `Get ${label.toLowerCase()} voices`; const size = document.createElement('small'); size.textContent = `${set.megabytes} MB`; get.append(size);
        get.addEventListener('click', () => { menu.hidden = true; startDownload(key); }); menu.append(get); continue;
      }
      heading(label);
      for (const v of set.voices) {
        const item = document.createElement('button'); item.type = 'button'; item.setAttribute('role', 'option'); item.setAttribute('aria-selected', String(v.id === chosen()?.id));
        const name = document.createElement('span'); name.textContent = v.name; const note = document.createElement('small'); note.textContent = v.note; item.append(name, note);
        item.addEventListener('click', () => pick(v)); menu.append(item);
      }
    }
  };
  voiceBtn.addEventListener('click', () => {
    drawMenu(); menu.hidden = !menu.hidden;
  });
  const dismissMenu = e => { if (!menu.hidden && !menu.contains(e.target) && e.target !== voiceBtn) menu.hidden = true; };
  document.addEventListener('pointerdown', dismissMenu, true);
  const close = btn(['M7 7l10 10', 'M17 7L7 17'], 'Stop reading', () => stop());
  controls.append(prev, toggle, next, skip, speedBtn, voiceBtn, close);
  pill.append(menu, line, bar, controls);

  const drawVoice = () => {
    const v = chosen();
    voiceBtn.textContent = downloading != null ? `Downloading ${downloading}%` : v ? v.name : status.runtime ? 'Get voices' : 'System voice';
    voiceBtn.title = v ? 'Change voice' : status.runtime ? 'Download a natural voice' : 'System voice';
  };
  speedBtn.textContent = `${speed}×`;

  const draw = () => {
    pill.hidden = state === 'idle';
    const kind = list[index]?.kind;
    skip.hidden = !kind;
    skip.title = kind === 'table' ? 'Skip table' : kind === 'footnote' ? 'Skip footnote' : 'Skip description';
    skip.setAttribute('aria-label', skip.title);
    toggle.replaceChildren(api.ui.icon(state === 'playing' || state === 'loading' ? PAUSE : PLAY, 14)); toggle.setAttribute('aria-label', state === 'paused' ? 'Resume' : 'Pause');
    line.textContent = list[index]?.text || ''; fill.style.width = list.length ? `${Math.round((index / list.length) * 100)}%` : '0';
    button.setPressed(state !== 'idle');
  };

  async function refresh() { try { status = await api.invoke('status'); } catch { /* plugin main not running */ } drawVoice(); }
  async function startDownload(which) {
    if (downloading != null) return; downloading = 0; drawVoice();
    try { await api.invoke('download', which); await refresh(); const first = status.engines[which].voices[0]; if (first) { voice = first.id; api.prefs.set('voice', voice); } api.ui.toast('Voice ready'); }
    catch (e) { api.ui.toast(`Voice download: ${e.message}`); } finally { downloading = null; drawVoice(); }
  }
  api.onEvent((event, p) => { if (event === 'progress' && downloading != null) { downloading = Math.min(99, Math.round((p.done / p.total) * 100)); drawVoice(); } });

  // --- reading --------------------------------------------------------------------------------
  async function loop(mine) {
    while (mine === run && index < list.length) {
      const current = index;
      const vid = chosen()?.id || voice;
      engine.prefetch(list, current + 1, vid, speed);
      state = 'playing'; draw();
      let finished;
      try { finished = await engine.play(list, current, vid, speed, () => { if (mine === run) api.note.highlight?.(list[current]); }); }
      catch (e) {
        if (mine !== run) return;
        if (engine.kind === 'natural') { api.ui.toast(`Natural voice: ${e.message}. Using the system voice.`); engine.destroy(); engine = systemEngine(); status = { ...status, runtime: false }; drawVoice(); continue; }
        api.ui.toast(e.message); return stop();
      }
      if (mine !== run) return;
      if (!finished) { if (index === current) return; continue; } // interrupted by a jump: the jump started its own loop
      await new Promise(r => setTimeout(r, (list[current].pause || 0.2) * 1000 / speed));
      if (mine !== run) return;
      index = current + 1;
    }
    if (mine === run) stop();
  }
  function go(i) {
    if (!list.length) return; index = Math.max(0, Math.min(list.length - 1, i));
    engine.cancel(false); const mine = ++run; loop(mine);
  }
  function pause() { if (state !== 'playing') return; state = 'paused'; engine.pause(); draw(); }
  function resume() { if (state !== 'paused') return; state = 'playing'; engine.resume(); draw(); }
  function stop() { run++; engine?.destroy(); engine = null; state = 'idle'; list = []; index = 0; menu.hidden = true; api.note.highlight?.(null); draw(); }

  async function read() {
    const note = api.note.current();
    if (!note?.reading) return;
    if (state === 'paused') return resume();
    if (state !== 'idle') return pause();
    const mine = ++run;
    await refresh();
    if (mine !== run) return;
    list = note.blocks ? chunksFromBlocks(note.blocks) : noteChunks(note);
    if (!list.length) { api.ui.toast('Nothing to read here'); return; }
    index = note.selection ? 0 : chunkAt(list, note.cursor || 0);
    try { engine = natural() ? naturalEngine(api) : systemEngine(); } catch { engine = systemEngine(); }
    if (engine.kind === 'system' && !('speechSynthesis' in window)) { api.ui.toast('No voice is available'); return; }
    state = 'loading'; draw(); loop(mine);
  }

  const button = api.ui.noteButton({ path: SPEAKER, title: 'Read aloud (⌥⇧R)', onClick: read });
  api.ui.dock(pill);
  const syncReading = () => {
    stop();
    const note = api.note.current();
    button.placeInReader?.(note?.kind === 'web');
    button.element.hidden = !note?.reading;
  };
  const key = e => {
    if (button.element.hidden) return;
    if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyR') { e.preventDefault(); read(); }
    else if (e.key === 'Escape' && state !== 'idle' && pill.contains(document.activeElement)) { e.preventDefault(); e.stopPropagation(); stop(); }
  };
  document.addEventListener('keydown', key, true);
  api.note.onChange(syncReading);
  syncReading();
  window.addEventListener('beforeunload', stop);
  cleanup = () => {
    document.removeEventListener('keydown', key, true);
    document.removeEventListener('pointerdown', dismissMenu, true);
    window.removeEventListener('beforeunload', stop);
    stop();
  };
}
export function deactivate() { cleanup?.(); cleanup = null; }
