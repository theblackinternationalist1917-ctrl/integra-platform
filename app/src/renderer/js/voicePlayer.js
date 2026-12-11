/* Compact voice-note player shared by chats and saved drafts. Audio never plays until asked. */
const make = (tag, className) => Object.assign(document.createElement(tag), { className });
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const BARS = 36;
let decoder;
let decoding = 0;
const queue = [];

// Decode only visible clips, locally, and draw their actual amplitude; silence stays a short bar.
async function waveform(bytes) {
  const Context = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Context) return null;
  decoder ||= new Context(1, 1, 44100);
  const buffer = await decoder.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const samples = buffer.getChannelData(0), peaks = [];
  for (let i = 0; i < BARS; i++) {
    const from = Math.floor(i * samples.length / BARS), to = Math.floor((i + 1) * samples.length / BARS);
    let sum = 0;
    // A bounded sample count keeps long recordings inexpensive to analyse.
    const step = Math.max(1, Math.floor((to - from) / 512));
    let count = 0;
    for (let j = from; j < to; j += step) { sum += samples[j] * samples[j]; count++; }
    peaks.push(Math.sqrt(sum / Math.max(1, count)));
  }
  const max = Math.max(...peaks, 0.001);
  return peaks.map((n) => Math.max(0.12, Math.min(1, Math.sqrt(n / max))));
}

// A long conversation can reveal many notes at once. Limit decoding so it cannot
// monopolise the renderer or allocate all the decoded audio simultaneously.
function queueWaveform(bytes, isGone, apply) {
  queue.push({ bytes, isGone, apply });
  function drain() {
    while (decoding < 2 && queue.length) {
      const job = queue.shift();
      if (job.isGone()) continue;
      decoding++;
      waveform(job.bytes).then((levels) => { if (!job.isGone() && levels) job.apply(levels); }).catch(() => {}).finally(() => { decoding--; drain(); });
    }
  }
  drain();
}

export function voicePlayer(voice) {
  const el = make('div', 'voice-bubble'), audio = document.createElement('audio');
  audio.preload = 'none';
  const raw = atob(voice.data), bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: voice.mime }));
  audio.src = url;
  const button = make('button', 'voice-play'); button.type = 'button';
  const glyph = make('span', 'voice-play-icon'); glyph.setAttribute('aria-hidden', 'true'); button.append(glyph);
  const body = make('div', 'voice-body'), wave = make('div', 'voice-wave'); wave.setAttribute('aria-hidden', 'true');
  const bars = Array.from({ length: BARS }, () => { const bar = make('span', 'voice-bar'); wave.append(bar); return bar; });
  const seek = document.createElement('input'); seek.type = 'range'; seek.className = 'voice-seek';
  seek.min = '0'; seek.max = '1000'; seek.value = '0'; seek.setAttribute('aria-label', 'Voice note position');
  const time = make('span', 'voice-time');
  const track = make('div', 'voice-track'); track.append(wave, seek); body.append(track, time); el.append(button, body, audio);
  let destroyed = false;
  const duration = () => Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Math.max(0, (Number(voice.duration) || 0) / 1000);
  const update = () => {
    const total = duration(), position = Math.min(total, audio.currentTime || 0), ratio = total ? position / total : 0;
    seek.value = String(Math.round(ratio * 1000)); seek.setAttribute('aria-valuetext', `${clock(position)} of ${clock(total)}`);
    time.textContent = `${clock(position)} / ${clock(total)}`;
    bars.forEach((bar, i) => bar.classList.toggle('is-played', i < ratio * BARS));
    const playing = !audio.paused && !audio.ended;
    button.classList.toggle('is-playing', playing); button.setAttribute('aria-label', playing ? 'Pause voice note' : 'Play voice note');
  };
  button.addEventListener('click', () => { if (audio.paused || audio.ended) audio.play().catch(() => { button.setAttribute('aria-label', 'Unable to play voice note'); }); else audio.pause(); });
  seek.addEventListener('input', () => { if (duration()) audio.currentTime = duration() * Number(seek.value) / 1000; update(); });
  for (const event of ['play', 'pause', 'timeupdate', 'durationchange', 'ended']) audio.addEventListener(event, update);
  audio.addEventListener('play', () => window.dispatchEvent(new CustomEvent('integra:voice-playing', { detail: audio })));
  const anotherPlayer = (event) => { if (event.detail !== audio) audio.pause(); };
  window.addEventListener('integra:voice-playing', anotherPlayer);
  const pause = () => audio.pause(); window.addEventListener('integra:content-blocked', pause);
  let observer;
  const analyse = () => { observer?.disconnect(); queueWaveform(bytes, () => destroyed, (levels) => levels.forEach((v, i) => bars[i].style.setProperty('--level', String(v)))); };
  if ('IntersectionObserver' in window) { observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) analyse(); }); observer.observe(el); }
  else analyse();
  update();
  return { el, audio, destroy() { destroyed = true; observer?.disconnect(); window.removeEventListener('integra:voice-playing', anotherPlayer); window.removeEventListener('integra:content-blocked', pause); audio.pause(); audio.removeAttribute('src'); audio.load(); URL.revokeObjectURL(url); } };
}
