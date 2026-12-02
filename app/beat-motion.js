// Unit-mean speed envelopes: changing the curve does not change the beat period.
const BeatMotion = {
  settings(value = {}) {
    value ||= {};
    return { curve: ['auto', 'hero', 'bullet', 'jump'].includes(value.curve) ? value.curve : 'auto',
      intensity: Number.isFinite(value.intensity) ? Math.max(0, Math.min(1, value.intensity)) : .85,
      offset: Number.isFinite(value.offset) ? Math.max(-250, Math.min(250, value.offset)) : 0 };
  },
  selection(value = {}) {
    const curve = name => ['hero', 'bullet', 'jump'].includes(name) ? name : 'hero';
    return { activeCurve: curve(value.activeCurve), previousCurve: curve(value.previousCurve),
      curveChangedAt: Number.isFinite(value.curveChangedAt) ? value.curveChangedAt : 0,
      curveTransitionMs: Number.isFinite(value.curveTransitionMs) ? Math.max(100, Math.min(2000, value.curveTransitionMs)) : 500 };
  },
  shape(phase, curve) {
    const p = ((phase % 1) + 1) % 1;
    if (curve === 'jump') return p < .18 ? 3.4 : 97 / 205;
    const wave = (1 + Math.cos(2 * Math.PI * p)) / 2;
    return curve === 'bullet' ? .2 + 2.56 * wave ** 3 : .35 + 1.3 * wave;
  },
  rate(state, wallTime = Date.now()) {
    if (!state.enabled) return 1;
    if (Number.isFinite(state.updatedAt) && wallTime - state.updatedAt > 750) return 1;
    const drive = Math.max(.9, Math.min(2, state.drive ?? 1));
    if (!state.rhythmActive || !state.bpm || !Number.isFinite(state.epoch)) return drive;
    const config = this.settings(state);
    const phase = (wallTime + config.offset - state.epoch) * state.bpm / 60000;
    let shape = this.shape(phase, config.curve);
    if (config.curve === 'auto') {
      const selected = this.selection(state), blend = Math.max(0, Math.min(1, (wallTime - selected.curveChangedAt) / selected.curveTransitionMs));
      shape = this.shape(phase, selected.previousCurve) * (1 - blend) + this.shape(phase, selected.activeCurve) * blend;
    }
    return Math.max(.15, Math.min(3.5, drive * (1 + config.intensity * (shape - 1))));
  },
};

// Classify two seconds of volume-normalized dynamics and transient density.
// Require a sustained candidate, hold each choice for four beats, then blend
// from the next beat so a short fill cannot keep switching the choreography.
class AutoCurveSelector {
  constructor() { this.reset(); }
  reset() { this.samples = []; this.hits = []; this.curve = this.previousCurve = 'hero'; this.changedAt = null; this.lastSignal = -Infinity; this.pending = null; this.transitionMs = 500; }
  push(reaction, rms, time, beat = {}) {
    if (rms > .0005) this.lastSignal = time;
    if (time - this.lastSignal > 1.25) { this.reset(); return this; }
    this.samples.push({ time, rms }); this.samples = this.samples.filter(s => time - s.time <= 2);
    if (reaction.onset) this.hits.push(reaction.onset.time);
    this.hits = this.hits.filter(t => time - t <= 2);
    if (!reaction.active || this.samples.length < 50) { this.pending = null; return this; }
    const meanPower = this.samples.reduce((sum, s) => sum + s.rms ** 2, 0) / this.samples.length;
    const crest = this.samples.reduce((max, s) => Math.max(max, s.rms), 0) / Math.sqrt(meanPower + 1e-12);
    const period = beat.bpm ? 60 / beat.bpm : .5;
    const window = Math.max(.5, Math.min(2, time - this.samples[0].time));
    const hitsPerBeat = this.hits.length / window * period;
    const candidate = crest >= 1.6 && hitsPerBeat >= 1.45 ? 'jump' : crest >= 1.8 ? 'bullet' : 'hero';
    if (candidate === this.curve) { this.pending = null; return this; }
    if (candidate !== this.pending) { this.pending = candidate; this.pendingSince = time; }
    if (time - this.pendingSince >= .8 && (this.changedAt === null || time - this.changedAt >= Math.max(2, period * 4))) {
      this.previousCurve = this.curve; this.curve = candidate;
      this.changedAt = Number.isFinite(beat.epoch) ? beat.epoch + Math.ceil((time - beat.epoch) / period) * period : time;
      this.transitionMs = period * 1000; this.pending = null;
    }
    return this;
  }
}

// Acquire phase from actual attacks, including before the slower BPM analyzer locks.
// Once locked, off-grid fills cannot drag the beat clock around.
class BeatTracker {
  constructor() { this.reset(); }
  reset() { this.bpm = 0; this.epoch = null; this.hits = []; this.lastHit = -Infinity; }
  push(hit, time, tempo = 0) {
    if (hit && hit.time - this.lastHit >= .25) {
      this.lastHit = hit.time; this.hits.push(hit.time);
      this.hits = this.hits.filter(t => time - t < 4).slice(-9);
    }
    let next = tempo;
    if (!next && this.hits.length >= 4) {
      const intervals = this.hits.slice(1).map((t, i) => t - this.hits[i]).filter(t => t >= .32 && t <= 60 / 65 + .01);
      if (intervals.length >= 3) {
        intervals.sort((a, b) => a - b);
        const median = intervals[Math.floor(intervals.length / 2)];
        const inliers = intervals.filter(t => Math.abs(t - median) < median * .12);
        if (inliers.length >= intervals.length * .7) next = Math.max(65, Math.min(180, 60 * inliers.length / inliers.reduce((a, b) => a + b, 0)));
      }
    }
    if (next >= 65 && next <= 180) {
      // Preserve current phase when the tempo estimate changes.
      if (this.bpm && this.epoch !== null) this.epoch = time - (time - this.epoch) * this.bpm / next;
      this.bpm = next;
      if (this.epoch === null && this.hits.length) this.epoch = this.hits.at(-1);
    }
    if (hit && this.bpm && this.epoch !== null) {
      const period = 60 / this.bpm, n = Math.round((hit.time - this.epoch) / period);
      const error = hit.time - this.epoch - n * period;
      if (Math.abs(error) < period * .22) this.epoch += Math.max(-period * .06, Math.min(period * .06, error * .3));
    }
    return { bpm: this.bpm, epoch: this.epoch };
  }
}
if (typeof module !== 'undefined') module.exports = { BeatMotion, BeatTracker, AutoCurveSelector };
else Object.assign(globalThis, { BeatMotion, BeatTracker, AutoCurveSelector });
