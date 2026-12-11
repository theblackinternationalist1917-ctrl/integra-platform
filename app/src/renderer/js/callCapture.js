import { pack } from './callPacket.js';
export class Capture {
  constructor(publish, problem, ended = () => {}) { this.ended = ended; this.publish = publish; this.problem = problem; this.tracks = new Map(); this.generation = 0; }
  async audio() {
    const generation = this.generation;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    if (generation !== this.generation) { stream.getTracks().forEach(t => t.stop()); return; }
    const context = new AudioContext({ sampleRate: 48000 });
    let encoder, source, worklet, stopped = false;
    const stop = () => { stopped = true; stream.getTracks().forEach(t => t.stop()); source?.disconnect(); worklet?.disconnect(); if (encoder?.state !== 'closed') encoder?.close(); context.close(); };
    this.tracks.set('audio', { stream, stop });
    try {
      const config = { codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 32000 };
      if (!(await AudioEncoder.isConfigSupported(config)).supported) throw new Error('Opus encoding is unavailable on this device');
      if (stopped) return;
      encoder = new AudioEncoder({ output: chunk => this.publish('audio', pack(chunk)), error: this.problem }); encoder.configure(config);
      await context.audioWorklet.addModule(new URL('./callAudioWorklet.js', import.meta.url));
      if (stopped || generation !== this.generation) return;
      source = context.createMediaStreamSource(stream); worklet = new AudioWorkletNode(context, 'integra-call-input');
      let timestamp = 0;
      worklet.port.onmessage = ({ data }) => {
        timestamp += 20000;
        if (encoder.state !== 'configured' || encoder.encodeQueueSize > 2 || data.reduce((sum, x) => sum + x * x, 0) / data.length < 0.00001) return;
        const frame = new AudioData({ format: 'f32', sampleRate: 48000, numberOfFrames: data.length, numberOfChannels: 1, timestamp, data });
        encoder.encode(frame); frame.close();
      };
      const silent = context.createGain(); silent.gain.value = 0;
      source.connect(worklet).connect(silent).connect(context.destination); await context.resume();
    } catch (error) { this.stop('audio'); throw error; }
  }
  async video(kind) {
    const generation = this.generation;
    const stream = kind === 'screen' ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
      : await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 12, max: 12 } }, audio: false });
    if (generation !== this.generation) { stream.getTracks().forEach(t => t.stop()); return; }
    const video = document.createElement('video'); video.muted = true; video.srcObject = stream;
    const canvas = document.createElement('canvas'); canvas.width = kind === 'screen' ? 960 : 480; canvas.height = kind === 'screen' ? 540 : 270;
    const ctx = canvas.getContext('2d'); let encoder, timer, index = 0, stopped = false;
    const stop = () => { stopped = true; clearInterval(timer); stream.getTracks().forEach(t => t.stop()); video.srcObject = null; if (encoder?.state !== 'closed') encoder?.close(); };
    this.tracks.set(kind, { stream, stop });
    stream.getVideoTracks()[0].onended = () => { this.stop(kind); this.ended(kind); this.problem(new Error(`${kind === 'screen' ? 'Screen sharing' : 'Camera'} stopped`)); };
    try {
      const config = { codec: 'vp8', width: canvas.width, height: canvas.height, bitrate: kind === 'screen' ? 600000 : 220000,
        framerate: kind === 'screen' ? 5 : 12, latencyMode: 'realtime' };
      if (!(await VideoEncoder.isConfigSupported(config)).supported) throw new Error('Video encoding is unavailable on this device');
      if (stopped) return;
      encoder = new VideoEncoder({ output: chunk => this.publish(kind, pack(chunk)), error: this.problem }); encoder.configure(config);
      await video.play(); if (stopped || generation !== this.generation) return;
      timer = setInterval(() => {
        if (encoder.state !== 'configured' || encoder.encodeQueueSize > 1 || !video.videoWidth) return;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const frame = new VideoFrame(canvas, { timestamp: Math.round(performance.now() * 1000) });
        encoder.encode(frame, { keyFrame: index++ % config.framerate === 0 }); frame.close();
      }, 1000 / config.framerate);
      return stream;
    } catch (error) { this.stop(kind); throw error; }
  }
  stop(kind) { const item = this.tracks.get(kind); this.tracks.delete(kind); item?.stop(); }
  close() { this.generation++; for (const kind of [...this.tracks.keys()]) this.stop(kind); }
}
