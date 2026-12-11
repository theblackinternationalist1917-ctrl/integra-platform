class CallInput extends AudioWorkletProcessor {
  constructor() { super(); this.samples = new Float32Array(960); this.offset = 0; }
  process(inputs) {
    const data = inputs[0]?.[0]; if (!data) return true;
    for (const sample of data) {
      this.samples[this.offset++] = sample;
      if (this.offset === 960) { this.port.postMessage(this.samples); this.offset = 0; }
    }
    return true;
  }
}
registerProcessor('integra-call-input', CallInput);
