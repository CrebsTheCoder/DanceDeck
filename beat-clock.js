// Phase-locked playback clock. Correct speed gradually; never seek or jump frames.
class BeatPlaybackClock {
  update(now, loopMs, state, startingPosition = 0, wallTime = Date.now()) {
    const nativeRate = 1000 / loopMs, bpm = state.bpm || 120, drive = Math.max(.5, Math.min(2, state.drive ?? .8));
    const targetBeats = Math.max(1, Math.round(loopMs * bpm / 60000));
    if (this.position === undefined) { this.position = startingPosition; this.beats = targetBeats; this.rate = 1000 / loopMs; this.lastTime = now; }
    const dt = Math.max(0, Math.min(.1, (now - this.lastTime) / 1000)); this.lastTime = now;
    const desiredRate = state.rhythmActive ? nativeRate * drive : bpm / 60 / this.beats;
    this.rate += (desiredRate - this.rate) * Math.min(1, dt * (desiredRate > this.rate ? 8 : 3));
    const target = Math.max(0, wallTime - state.epoch) / 1000 * desiredRate;
    const error = ((target - this.position + .5) % 1 + 1) % 1 - .5;
    const correction = state.bpm && (!state.rhythmActive || Math.abs(drive - 1) > .02) ? Math.max(-desiredRate * .08, Math.min(desiredRate * .08, error * .2)) : 0;
    const speed = Math.min(nativeRate * 2, Math.max(nativeRate * .45, this.rate + correction));
    this.position += speed * dt;
    return { position: this.position, rate: speed, beats: this.beats };
  }
}
if (typeof module !== 'undefined') module.exports = { BeatPlaybackClock };
else globalThis.BeatPlaybackClock = BeatPlaybackClock;
