import { Capture } from './callCapture.js';
import { Playback } from './callPlayback.js';
import { plainError } from './dom.js';
const api = window.call, $ = id => document.getElementById(id);
let joined = false, capture, playback, state, page = 0, watched = '', pending = 0, generation = 0, screenId = '';
const canvases = new Map();
api.context().then(context => {
  $('room-name').textContent = context.name;
  $('call-title').textContent = context.name;
  document.title = `${context.name} — Integra call`;
  document.documentElement.dataset.palette = context.palette;
}).catch(error => { $('problem').textContent = error.message; });
const report = error => { $('problem').textContent = plainError(error); };
const mbps = bytes => (bytes * 8 / 1000000).toFixed(2);
async function publish(kind, bytes) {
  if (!joined || pending >= 3 || bytes.length > 96 * 1024) return;
  pending++;
  try { await api.publish(kind, bytes); } catch (error) { report(error); } finally { pending--; }
}
function draw() {
  if (!state || !joined) return;
  const people = state.participants.filter(p => p.id !== state.id).sort((a, b) => a.id.localeCompare(b.id));
  page = Math.min(page, Math.max(0, Math.ceil(people.length / 6) - 1));
  const screen = people.find(p => p.screen); screenId = screen?.id || '';
  $('screen-stage').hidden = !screen; $('screen-label').textContent = screen ? `${screen.alias} is sharing` : '';
  const visible = people.slice(page * 6, page * 6 + 6), ids = visible.map(p => p.id), signature = ids.join(',') + ':' + screenId;
  if (signature !== watched) {
    watched = signature; canvases.clear(); $('tiles').replaceChildren();
    for (const person of visible) {
      const tile = document.createElement('div'); tile.className = 'tile';
      const canvas = document.createElement('canvas'); canvas.width = 480; canvas.height = 270;
      const label = document.createElement('span'); label.textContent = person.alias;
      tile.append(canvas, label); $('tiles').append(tile); canvases.set(person.id, canvas);
    }
    api.watch(ids, screenId).catch(report);
  }
  playback?.prune(people.map(p => p.id));
  $('waiting').hidden = people.length > 0;
  $('tiles').hidden = people.length === 0;
  document.querySelector('nav').hidden = people.length <= 6;
  $('count').dataset.ready = String(state.ready);
  $('count').textContent = `${state.participants.length} ${state.participants.length === 1 ? 'participant' : 'participants'} · ${state.ready ? 'End-to-end encrypted' : people.length ? 'Connecting…' : 'Waiting for others'}`;
  $('page').textContent = people.length ? `${page + 1} / ${Math.ceil(people.length / 6)}` : 'Waiting for other members to join';
  $('previous').disabled = page === 0; $('next').disabled = (page + 1) * 6 >= people.length;
  $('metrics').textContent = `Upload budget: ${mbps(state.capacity)} Mbps (${state.samples ? 'path estimate' : 'initial estimate'}) · Maximum ${mbps(state.limit)} Mbps · Forwarded ${(state.forwarded / 1048576).toFixed(1)} MB · Dropped frames: ${state.dropped}`;
  $('participants').replaceChildren(...state.participants.map(p => {
    const li = document.createElement('li'); li.textContent = `${p.alias}${p.id === state.id ? ' (you)' : ''} — ${mbps(p.capacity)} Mbps available`; return li;
  }));
}
api.onStatus(value => { state = value; draw(); });
api.onProblem(message => { report(message); leave(); });
api.onMedia(message => { try { if (joined) playback?.receive(message); } catch { /* malformed media never reaches the editor */ } finally { api.consumed().catch(() => {}); } });
$('join').onclick = async () => {
  if (joined) return;
  const own = ++generation; $('join').disabled = true; $('join').textContent = 'Joining…'; $('problem').textContent = '';
  try {
    if (!window.AudioEncoder || !window.VideoEncoder) throw new Error('Calling is unavailable in this build. Please update Integra and try again.');
    playback = new Playback((id, kind) => kind === 'screen' ? (id === screenId ? $('screen-canvas') : null) : canvases.get(id)); await playback.context.resume();
    await api.join(Number($('limit').value)); if (own !== generation) return;
    joined = true; capture = new Capture(publish, report, kind => {
      const id = kind === 'audio' ? 'mic' : kind;
      $(id).textContent = kind === 'screen' ? 'Share screen' : kind === 'camera' ? 'Start camera' : 'Unmute';
      $(id).setAttribute('aria-pressed', 'false');
      if (kind === 'camera') { $('self-preview').hidden = true; $('preview').srcObject = null; }
      if (kind === 'screen') api.screen(false).catch(report);
    }); $('lobby').hidden = true; $('meeting').hidden = false; draw();
  } catch (error) { report(error); await leave(); } finally { $('join').disabled = false; $('join').textContent = 'Join call'; }
};
async function leave() {
  generation++; joined = false; capture?.close(); playback?.close(); capture = null; playback = null;
  $('preview').srcObject = null; $('self-preview').hidden = true;
  $('count').textContent = 'Up to 64 participants'; delete $('count').dataset.ready; watched = ''; state = null; canvases.clear();
  $('meeting').hidden = true; $('lobby').hidden = false; $('picker').hidden = true;
  for (const [id, label] of [['mic', 'Unmute'], ['camera', 'Start camera'], ['screen', 'Share screen']]) {
    $(id).textContent = label; $(id).setAttribute('aria-pressed', 'false');
  }
  await api.leave().catch(report);
}
$('leave').onclick = leave;
$('mic').onclick = async () => {
  if (!capture) return;
  $('mic').disabled = true;
  try {
    if (capture.tracks.has('audio')) capture.stop('audio'); else await capture.audio();
    const on = capture?.tracks.has('audio'); $('mic').textContent = on ? 'Mute' : 'Unmute'; $('mic').setAttribute('aria-pressed', String(Boolean(on)));
  } catch (error) { report(error); } finally { $('mic').disabled = false; }
};
$('camera').onclick = async () => {
  if (!capture) return;
  $('camera').disabled = true;
  try {
    if (capture.tracks.has('camera')) { capture.stop('camera'); $('preview').srcObject = null; }
    else $('preview').srcObject = await capture.video('camera');
    const on = capture?.tracks.has('camera'); $('self-preview').hidden = !on; $('camera').textContent = on ? 'Stop camera' : 'Start camera'; $('camera').setAttribute('aria-pressed', String(Boolean(on)));
  } catch (error) { report(error); } finally { $('camera').disabled = false; }
};
$('screen').onclick = async () => {
  if (!capture) return;
  if (capture.tracks.has('screen')) { capture.stop('screen'); await api.screen(false); $('screen').textContent = 'Share screen'; $('screen').setAttribute('aria-pressed', 'false'); return; }
  try {
    const sources = await api.sources(); $('sources').replaceChildren(...sources.map(source => { const option = document.createElement('option'); option.value = source.id; option.textContent = source.name; return option; }));
    $('picker').hidden = false;
  } catch (error) { report(error); }
};
$('share').onclick = async () => {
  try {
    await api.selectSource($('sources').value); await capture.video('screen'); await api.screen(true); $('picker').hidden = true;
    $('screen').textContent = 'Stop sharing'; $('screen').setAttribute('aria-pressed', 'true');
  } catch (error) { report(error); }
};
$('cancel-share').onclick = () => { $('picker').hidden = true; };
$('previous').onclick = () => { page = Math.max(0, page - 1); draw(); };
$('next').onclick = () => { page++; draw(); };
window.addEventListener('beforeunload', () => { capture?.close(); playback?.close(); });
