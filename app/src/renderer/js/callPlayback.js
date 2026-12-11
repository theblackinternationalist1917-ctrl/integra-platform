import { unpack } from './callPacket.js';
export class Playback {
  constructor(canvasFor) { this.canvasFor = canvasFor; this.decoders = new Map(); this.context = new AudioContext({ sampleRate: 48000 }); }
  receive({ source, kind, data }) {
    const packet = unpack(data), id = `${source}:${kind}`;
    let entry = this.decoders.get(id);
    if (!entry) {
      if (this.decoders.size >= 80 || (kind !== 'audio' && !this.canvasFor(source, kind))) return;
      entry = { next: 0, seq: -1, time: Date.now() };
      const error = () => { this.decoders.delete(id); if (entry.decoder.state !== 'closed') entry.decoder.close(); };
      entry.decoder = kind === 'audio' ? new AudioDecoder({ error, output: frame => {
        try {
          if (frame.numberOfFrames > 5760 || frame.numberOfChannels !== 1) return;
          const samples = new Float32Array(frame.numberOfFrames); frame.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
          if (entry.next > this.context.currentTime + 0.2) return;
          const buffer = this.context.createBuffer(1, samples.length, frame.sampleRate); buffer.copyToChannel(samples, 0);
          const node = this.context.createBufferSource(); node.buffer = buffer; node.connect(this.context.destination);
          entry.next = Math.max(this.context.currentTime + 0.04, entry.next); node.start(entry.next); entry.next += buffer.duration;
        } finally { frame.close(); }
      } }) : new VideoDecoder({ error, output: frame => {
        try {
          const canvas = this.canvasFor(source, kind);
          if (canvas && frame.displayWidth <= 1920 && frame.displayHeight <= 1080) {
            canvas.width = frame.displayWidth; canvas.height = frame.displayHeight; canvas.getContext('2d').drawImage(frame, 0, 0);
          }
        } finally { frame.close(); }
      } });
      entry.decoder.configure(kind === 'audio' ? { codec: 'opus', sampleRate: 48000, numberOfChannels: 1 } : { codec: 'vp8' });
      this.decoders.set(id, entry);
    }
    entry.time = Date.now();
    // Paths can reorder frames. Late packets are discarded instead of growing a jitter queue.
    if (packet.timestamp <= entry.seq || entry.decoder.decodeQueueSize > 3) return;
    entry.seq = packet.timestamp;
    try { entry.decoder.decode(kind === 'audio' ? new EncodedAudioChunk(packet) : new EncodedVideoChunk(packet)); }
    catch { this.decoders.delete(id); if (entry.decoder.state !== 'closed') entry.decoder.close(); }
  }
  prune(ids) {
    for (const [id, entry] of this.decoders) if (!ids.includes(id.split(':')[0]) || Date.now() - entry.time > 10000) {
      if (entry.decoder.state !== 'closed') entry.decoder.close(); this.decoders.delete(id);
    }
  }
  close() { for (const entry of this.decoders.values()) if (entry.decoder.state !== 'closed') entry.decoder.close(); this.decoders.clear(); this.context.close(); }
}
