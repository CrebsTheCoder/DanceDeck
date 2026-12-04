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

module.exports = { BeatMotion };
