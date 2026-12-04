const test = require('node:test');
const assert = require('node:assert/strict');
const { BeatMotion } = require('../app/beat-motion');
const { BeatPlaybackClock } = require('../app/beat-clock');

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

test('automatic changes blend for one beat while manual curves override the selection', () => {
  const auto = state('auto', { activeCurve: 'bullet', previousCurve: 'hero', curveChangedAt: 1000, curveTransitionMs: 500 });
  assert.equal(BeatMotion.rate(auto, 1000), BeatMotion.shape(0, 'hero'));
  assert.ok(Math.abs(BeatMotion.rate(auto, 1250) - (BeatMotion.shape(.5, 'hero') + BeatMotion.shape(.5, 'bullet')) / 2) < 1e-10);
  assert.equal(BeatMotion.rate(auto, 1500), BeatMotion.shape(0, 'bullet'));
  assert.equal(BeatMotion.rate({ ...auto, curve: 'jump' }, 1000), BeatMotion.shape(0, 'jump'));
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
