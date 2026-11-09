// Integrate the same beat envelope as the desktop renderer, without seeking.
const motion = typeof module !== 'undefined' ? require('./beat-motion').BeatMotion : globalThis.BeatMotion;
class BeatPlaybackClock {
  update(now, loopMs, state, startingPosition = 0, wallTime = Date.now()) {
    const nativeRate = 1000 / loopMs, bpm = state.bpm || 120;
    const targetBeats = Math.max(1, Math.round(loopMs * bpm / 60000));
    if (this.position === undefined) { this.position = startingPosition; this.beats = targetBeats; this.rate = 1000 / loopMs; this.lastTime = now; }
    const dt = Math.max(0, Math.min(.1, (now - this.lastTime) / 1000)); this.lastTime = now;
    const rate = nativeRate * motion.rate(state, wallTime);
    this.position += (this.rate + rate) * .5 * dt; this.rate = rate;
    return { position: this.position, rate, beats: this.beats };
  }
}
if (typeof module !== 'undefined') module.exports = { BeatPlaybackClock };
else globalThis.BeatPlaybackClock = BeatPlaybackClock;
