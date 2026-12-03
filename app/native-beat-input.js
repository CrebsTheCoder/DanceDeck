const { BeatTracker, AutoCurveSelector } = require('./beat-motion');
const { RhythmDrive } = require('./rhythm-drive');

// Native loopback supplies the same float PCM that previously drove the audio
// worklet. Keep phase, transient density and curve selection on the sample clock.
class NativeBeatInput {
  constructor(report, config) {
    this.report = report;
    this.config = config;
    this.reset();
  }

  reset() {
    this.tracker = new BeatTracker();
    this.curve = new AutoCurveSelector();
    this.rhythm = new RhythmDrive();
    this.low = this.mid = this.samples = this.total = this.lastReport = 0;
    this.bands = [0, 0, 0];
    this.power = 0;
    this.anchor = Date.now();
    this.lastSignal = 0;
  }

  push({ pcm, rate, channels }) {
    if (!Number.isFinite(rate) || rate < 8000 || rate > 384000 || !Number.isInteger(channels) || channels < 1 || channels > 32) return;
    if (this.rate !== rate) { this.rate = rate; this.reset(); }
    const data = Buffer.from(pcm, 'base64');
    const stride = channels * 4;
    if (!data.length || data.length > rate * stride || data.length % stride) return;
    const lowAlpha = 1 - Math.exp(-2 * Math.PI * 180 / rate);
    const midAlpha = 1 - Math.exp(-2 * Math.PI * 2500 / rate);
    this.anchor = Date.now() - (this.total + data.length / stride) / rate * 1000;
    for (let offset = 0; offset < data.length; offset += stride) {
      let sample = 0;
      for (let channel = 0; channel < channels; channel++) sample += data.readFloatLE(offset + channel * 4) / channels;
      if (!Number.isFinite(sample)) sample = 0;
      this.low += lowAlpha * (sample - this.low);
      this.mid += midAlpha * (sample - this.mid);
      this.bands[0] += this.low ** 2;
      this.bands[1] += (this.mid - this.low) ** 2;
      this.bands[2] += (sample - this.mid) ** 2;
      this.power += sample ** 2;
      this.total++;
      this.samples++;
      if (this.samples >= rate / 100) this.analyze();
    }
  }

  analyze() {
    const time = this.total / this.rate;
    const rms = Math.sqrt(this.power / this.samples);
    const reaction = this.rhythm.push(this.bands.map(energy => energy / this.samples), rms, time, this.tracker.bpm);
    this.bands.fill(0);
    this.power = this.samples = 0;
    if (rms > .0005) this.lastSignal = time;
    if (time - this.lastSignal > 1.25) this.tracker.reset();
    const beat = this.tracker.push(reaction.onset, time);
    this.curve.push(reaction, rms, time, beat);
    if (time - this.lastReport < .05 && !reaction.onset) return;
    this.lastReport = time;
    this.report({ enabled: true, ...this.config(), bpm: beat.bpm,
      epoch: beat.epoch === null ? Date.now() : this.anchor + beat.epoch * 1000,
      drive: reaction.drive, rhythmActive: reaction.active, learningBaseline: reaction.learning,
      activeCurve: this.curve.curve, previousCurve: this.curve.previousCurve,
      curveChangedAt: this.curve.changedAt === null ? 0 : this.anchor + this.curve.changedAt * 1000,
      curveTransitionMs: this.curve.transitionMs,
    });
  }
}

module.exports = { NativeBeatInput };
