class BeatEnvelope extends AudioWorkletProcessor {
  constructor() { super(); this.low = 0; this.mid = 0; this.energy = 0; this.power = 0; this.midPower = 0; this.highPower = 0; this.samples = 0; this.alpha = 1 - Math.exp(-2 * Math.PI * 180 / sampleRate); this.midAlpha = 1 - Math.exp(-2 * Math.PI * 2500 / sampleRate); }
  process(inputs, outputs) {
    const channels = inputs[0];
    if (channels?.length) for (let i = 0; i < channels[0].length; i++) {
      let sample = 0; for (const channel of channels) sample += channel[i] / channels.length;
      this.low += this.alpha * (sample - this.low); this.mid += this.midAlpha * (sample - this.mid);
      this.energy += this.low * this.low; this.midPower += (this.mid - this.low) ** 2; this.highPower += (sample - this.mid) ** 2; this.power += sample * sample; this.samples++;
      if (this.samples >= sampleRate / 100) {
        this.port.postMessage({ energy: this.energy / this.samples, bands: [this.energy / this.samples, this.midPower / this.samples, this.highPower / this.samples], rms: Math.sqrt(this.power / this.samples), time: currentTime + i / sampleRate });
        this.samples = 0; this.energy = 0; this.power = 0; this.midPower = 0; this.highPower = 0;
      }
    }
    // Silent output keeps the graph processing without replaying captured audio.
    for (const channel of outputs[0] || []) channel.fill(0);
    return true;
  }
}
registerProcessor('beat-envelope', BeatEnvelope);
