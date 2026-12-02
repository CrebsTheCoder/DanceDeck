// Short-window transient density complements the slower musical-tempo estimate.
// Normalising spectral changes against recent signal energy avoids a volume knob
// simply becoming a playback-speed knob.
class RhythmDrive {
  constructor() { this.fluxes = []; this.hits = []; this.previousBands = [0, 0, 0]; this.drive = 1; this.previousFlux = 0; this.beforeFlux = 0; this.lastHit = -Infinity; this.lastSignal = -Infinity; this.referenceSamples = []; this.baseline = null; this.densityWindow = []; }
  push(bands, rms, time, bpm = 0) {
    this.started ??= time; const dt = Math.max(.001, Math.min(.1, time - (this.lastTime ?? time - .01))); this.lastTime = time;
    const energy = bands.reduce((a, b) => a + b, 0);
    this.meanEnergy = this.meanEnergy === undefined ? energy : this.meanEnergy + (energy - this.meanEnergy) * (1 - Math.exp(-dt / 1.5));
    const weights = [1, .9, .7];
    const flux = bands.reduce((sum, value, i) => sum + weights[i] * Math.sqrt(Math.max(0, value - this.previousBands[i])), 0) / Math.sqrt(this.meanEnergy + 1e-8);
    this.previousBands = bands.slice();
    const mean = this.fluxes.reduce((sum, value) => sum + value, 0) / Math.max(1, this.fluxes.length);
    const deviation = Math.sqrt(this.fluxes.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, this.fluxes.length));
    if (rms > .0005) this.lastSignal = time;
    let onset = null;
    if (rms > .0005 && this.fluxes.length > 15 && this.previousFlux > this.beforeFlux && this.previousFlux >= flux && this.previousFlux > Math.max(.06, mean * 1.1 + deviation * .35) && time - this.lastHit > .055) {
      onset = { time: this.previousTime ?? time - .01, weight: Math.max(.2, Math.min(1, this.previousFlux)) };
      this.hits.push(onset); this.lastHit = time;
    }
    this.beforeFlux = this.previousFlux; this.previousFlux = flux; this.previousTime = time;
    this.fluxes.push(flux); if (this.fluxes.length > 80) this.fluxes.shift();
    this.hits = this.hits.filter(hit => time - hit.time <= 1);
    const rate = this.hits.reduce((sum, hit) => sum + hit.weight, 0);
    const active = time - this.started >= .7 && time - this.lastSignal < 1.25 && time - this.lastHit < 1.5;
    this.measuredRate = this.measuredRate === undefined ? rate : this.measuredRate + (rate - this.measuredRate) * (1 - Math.exp(-dt / .22));
    if (active && !this.baseline) {
      this.learningStarted ??= time;
      this.referenceSamples.push(this.measuredRate);
      if (time - this.learningStarted >= 3 && this.referenceSamples.length >= 100) {
        const sorted = this.referenceSamples.slice().sort((a, b) => a - b);
        this.baseline = Math.max(.25, sorted[Math.floor(sorted.length / 2)]); this.referenceSamples = [];
      }
    }
    // A recent median ignores brief fills; sustained changes become the norm.
    if (active && this.baseline && time - (this.lastDensitySample ?? -Infinity) >= .1) {
      this.lastDensitySample = time;
      this.densityWindow.push({ time, rate: this.measuredRate });
      this.densityWindow = this.densityWindow.filter(sample => time - sample.time <= 6);
      if (this.densityWindow.length >= 30) {
        const recent = this.densityWindow.map(sample => sample.rate).sort((a, b) => a - b);
        const normal = Math.max(.25, recent[Math.floor(recent.length / 2)]);
        const elapsed = Math.min(.5, time - (this.lastBaselineUpdate ?? time));
        this.baseline += (normal - this.baseline) * (1 - Math.exp(-elapsed / 4));
      }
      this.lastBaselineUpdate = time;
    }
    if (time - this.lastSignal > 3) { this.baseline = null; this.referenceSamples = []; this.learningStarted = null; this.densityWindow = []; this.lastDensitySample = this.lastBaselineUpdate = undefined; }
    const ratio = this.baseline ? this.measuredRate / this.baseline : 1;
    // Gentle density response: double the hits adds about 41% speed.
    const response = ratio > 1 ? Math.sqrt(ratio) : ratio ** .75;
    const base = Math.max(.9, Math.min(1.6, (bpm > 0 ? bpm / 120 : 1)));
    const density = active && this.baseline && Math.abs(ratio - 1) > .15 ? response : 1;
    const target = active ? Math.max(.9, Math.min(2, base * density)) : 1;
    const tau = target > this.drive ? .4 : .65;
    this.drive += (target - this.drive) * (1 - Math.exp(-dt / tau));
    return { drive: active ? this.drive : 1, active, rate, learning: active && !this.baseline, baseline: this.baseline, onset };
  }
}
if (typeof module !== 'undefined') module.exports = { RhythmDrive };
else globalThis.RhythmDrive = RhythmDrive;
