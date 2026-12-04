const curves = ['hero', 'bullet', 'jump'];

// Apply the user's curve settings to Rust's sample-clock analysis.
class NativeBeatInput {
  constructor(report, config) {
    this.report = report;
    this.config = config;
    this.reset();
  }

  reset() {
    this.lastReport = -Infinity;
    this.anchor = null;
  }

  push({ at, reset, frames }) {
    if (!frames?.length) return;
    if (reset) this.reset();
    const anchor = at - frames.at(-1).Time * 1000;
    // Smooth short wake-up jitter without shifting phase to the IPC receipt time.
    this.anchor = this.anchor === null || Math.abs(anchor - this.anchor) > 100
      ? anchor : this.anchor + (anchor - this.anchor) * .15;
    this.dispose();
    this.idle = setTimeout(() => {
      this.reset();
      this.report({ enabled: true, ...this.config(), bpm: 0, epoch: Date.now(), drive: 1, rhythmActive: false });
    }, 1250);
    this.idle.unref();
    for (const frame of frames) this.analyze(frame);
  }

  dispose() { clearTimeout(this.idle); }

  analyze({ Time: time, Bpm: bpm, Epoch: epoch, Drive: drive, Onset: onset, Flags: flags,
    CurveChangedAt: changedAt, CurveTransitionMs: transitionMs, ActiveCurve: activeCurve, PreviousCurve: previousCurve }) {
    if (time - this.lastReport < .05 && onset < 0) return;
    this.lastReport = time;
    this.report({ enabled: true, ...this.config(), bpm,
      epoch: this.anchor + epoch * 1000,
      drive, rhythmActive: !!(flags & 1), learningBaseline: !!(flags & 2),
      activeCurve: curves[activeCurve], previousCurve: curves[previousCurve],
      curveChangedAt: changedAt >= 0 ? this.anchor + changedAt * 1000 : 0,
      curveTransitionMs: transitionMs,
    });
  }
}

module.exports = { NativeBeatInput };
