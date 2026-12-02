const test = require('node:test');
const assert = require('node:assert/strict');
const { BeatMotion, BeatTracker, AutoCurveSelector } = require('../app/beat-motion');
const { BeatPlaybackClock } = require('../app/beat-clock');
const { RhythmDrive } = require('../app/rhythm-drive');

const state = (curve = 'hero', extra = {}) => ({ enabled: true, rhythmActive: true, bpm: 120, epoch: 1000, drive: 1, intensity: 1, curve, ...extra });

test('all speed curves hit on the beat, slow between beats and preserve average tempo', () => {
  for (const curve of ['hero', 'bullet', 'jump']) {
    let sum = 0;
    for (let i = 0; i < 10000; i++) sum += BeatMotion.rate(state(curve), 1000 + i * .05);
    assert.ok(Math.abs(sum / 10000 - 1) < .001, `${curve} changed the average speed`);
    assert.ok(BeatMotion.rate(state(curve), 1000) > BeatMotion.rate(state(curve), 1250) + 1);
    assert.equal(BeatMotion.rate(state(curve), 1000), BeatMotion.rate(state(curve), 1500));
    assert.equal(BeatMotion.rate(state(curve, { intensity: 0 }), 1250), 1);
    assert.equal(BeatMotion.rate(state(curve, { offset: 125 }), 1125), BeatMotion.rate(state(curve), 1250));
  }
});

test('motion stays bounded, stops pulsing in silence and releases playback when disabled', () => {
  for (const curve of ['hero', 'bullet', 'jump']) for (let i = -100; i < 1000; i++) {
    const rate = BeatMotion.rate(state(curve, { drive: 2 }), i * 10);
    assert.ok(rate >= .15 && rate <= 3.5);
  }
  assert.equal(BeatMotion.rate(state('bullet', { rhythmActive: false, drive: .2 }), 1000), .9);
  assert.equal(BeatMotion.rate(state('bullet', { rhythmActive: false, drive: 1 }), 1000), 1);
  assert.equal(BeatMotion.rate(state('bullet', { updatedAt: 1000 }), 1800), 1);
  assert.equal(BeatMotion.rate(state('bullet', { enabled: false }), 1000), 1);
  assert.deepEqual(BeatMotion.settings({ curve: 'bad', intensity: 500, offset: -500 }), { curve: 'auto', intensity: 1, offset: -250 });
  assert.deepEqual(BeatMotion.settings(null), BeatMotion.settings());
});

function feedAuto(selector, style, start, duration, volume = 1) {
  const changes = [];
  for (let i = 0; i < duration * 100; i++) {
    const time = start + i / 100, gap = style === 'busy' ? .25 : .5;
    const local = i % Math.round(gap * 100), hit = local === 0;
    const rms = (style === 'smooth' ? 1 + .1 * Math.sin(time * 3) : local < 4 ? 1 : .02) * volume;
    const previous = selector.curve;
    selector.push({ active: true, onset: hit ? { time } : null }, rms, time, { bpm: 120, epoch: 0 });
    if (selector.curve !== previous) changes.push({ curve: selector.curve, time, effectiveAt: selector.changedAt });
  }
  return changes;
}

test('Auto chooses from actual music dynamics and density, independent of volume', () => {
  for (const volume of [.02, 1, 5]) for (const [style, expected] of [['smooth', 'hero'], ['punchy', 'bullet'], ['busy', 'jump']]) {
    const auto = new AutoCurveSelector(); feedAuto(auto, style, 0, 8, volume);
    assert.equal(auto.curve, expected, `${style} at volume ${volume}`);
  }
  assert.equal(BeatMotion.settings().curve, 'auto');
});

test('Auto ignores brief fills, adapts to sustained sections on a beat, and resets in silence', () => {
  const auto = new AutoCurveSelector(); feedAuto(auto, 'punchy', 0, 8);
  feedAuto(auto, 'busy', 8, .5); assert.equal(auto.curve, 'bullet');
  feedAuto(auto, 'punchy', 8.5, 4); assert.equal(auto.curve, 'bullet');
  const changes = feedAuto(auto, 'busy', 12.5, 8); assert.equal(auto.curve, 'jump');
  assert.equal(changes.length, 1); assert.equal(changes[0].effectiveAt % .5, 0);
  assert.ok(changes[0].effectiveAt >= changes[0].time);
  auto.push({ active: false }, 0, 23, { bpm: 0 }); assert.equal(auto.curve, 'hero');
});

test('automatic changes blend for one beat while manual curves override the selection', () => {
  const auto = state('auto', { activeCurve: 'bullet', previousCurve: 'hero', curveChangedAt: 1000, curveTransitionMs: 500 });
  assert.equal(BeatMotion.rate(auto, 1000), BeatMotion.shape(0, 'hero'));
  assert.ok(Math.abs(BeatMotion.rate(auto, 1250) - (BeatMotion.shape(.5, 'hero') + BeatMotion.shape(.5, 'bullet')) / 2) < 1e-10);
  assert.equal(BeatMotion.rate(auto, 1500), BeatMotion.shape(0, 'bullet'));
  assert.equal(BeatMotion.rate({ ...auto, curve: 'jump' }, 1000), BeatMotion.shape(0, 'jump'));
});

test('sample onsets acquire tempo and phase before the slower library estimate arrives', () => {
  for (const bpm of [90, 120, 150, 180]) {
    const rhythm = new RhythmDrive(), tracker = new BeatTracker(), period = 60 / bpm;
    let result;
    for (let i = 0; i < 600; i++) {
      const t = i / 100, phase = ((t - .23) % period + period) % period;
      const pulse = phase < .025 ? 1 : .001;
      const reaction = rhythm.push([pulse, pulse * .4, pulse * .2], .01, t);
      result = tracker.push(reaction.onset, t);
    }
    assert.ok(Math.abs(result.bpm - bpm) < 3, JSON.stringify({ bpm, result }));
    const phaseError = ((result.epoch - .23 + period / 2) % period + period) % period - period / 2;
    assert.ok(Math.abs(phaseError) < .035, `phase was not acquired from the actual hit: ${phaseError}`);
  }
});

test('off-grid fills do not move locked beats, tempo changes preserve phase, reset reacquires', () => {
  const tracker = new BeatTracker();
  for (let t = .2; t < 3; t += .5) tracker.push({ time: t }, t + .01, 120);
  const before = tracker.epoch;
  tracker.push({ time: 3.45 }, 3.46, 120);
  assert.ok(Math.abs(tracker.epoch - before) < 1e-10);
  const phase = (4 - tracker.epoch) * tracker.bpm / 60;
  tracker.push(null, 4, 150);
  assert.ok(Math.abs((4 - tracker.epoch) * tracker.bpm / 60 - phase) < 1e-10);
  tracker.reset(); assert.equal(tracker.bpm, 0); assert.equal(tracker.epoch, null);
  tracker.push({ time: 10.38 }, 10.39, 90); assert.equal(tracker.epoch, 10.38);
});

test('curve playback stays continuous when timing and curve change mid-animation', () => {
  const clock = new BeatPlaybackClock();
  const first = clock.update(0, 1000, state(), .37, 1000);
  assert.equal(first.position, .37);
  let previous = first.position;
  for (let now = 10; now <= 2000; now += 10) {
    const next = clock.update(now, 1000, state(now < 1000 ? 'hero' : 'jump', { offset: now < 1000 ? 0 : 50 }), 0, 1000 + now);
    assert.ok(next.position >= previous);
    assert.ok(next.position - previous <= .035 + 1e-9);
    previous = next.position;
  }
  assert.ok(previous > 2 && previous < 2.6);
});
