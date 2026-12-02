const test = require('node:test');
const assert = require('node:assert/strict');
const { AnimationSync } = require('../app/animation-sync');
const { RhythmDrive } = require('../app/rhythm-drive');
const actor = fps => ({ fps, nativeFPS: 60, messages: [], isDestroyed: () => false, webContents: { send() {} } });
function tracked(fps = 0) { const a = actor(fps); a.webContents.send = (name, value) => a.messages.push({ name, value }); return a; }

test('animation sync only changes explicitly opted-in overlays', () => {
  let now = 1000; const sync = new AnimationSync(() => now);
  const a = tracked(), b = tracked(24), independent = tracked(45);
  sync.set(a, true);
  assert.equal(sync.has(a), true); assert.equal(sync.has(b), false);
  assert.equal(sync.fps, 60); assert.equal(b.messages.length, 0);
  sync.set(b, true); const epoch = sync.epoch;
  sync.setFPS(a, 50);
  assert.equal(sync.epoch, epoch); assert.equal(sync.fps, 50);
  assert.equal(b.fps, 24); assert.equal(independent.fps, 45);
  assert.equal(independent.messages.length, 0);
  const next = tracked(); assert.equal(sync.has(next), false);
  sync.set(b, false);
  assert.equal(b.messages.at(-1).value.enabled, false); assert.equal(sync.has(a), true);
  const old = a.messages.length;
  sync.restart(independent); assert.equal(independent.messages.at(-1).name, 'restart'); assert.equal(a.messages.length, old);
  now += 100; sync.restart(a); assert.ok(sync.epoch > epoch); assert.equal(sync.has(b), false);
  assert.equal(b.messages.at(-1).value.enabled, false);
});

test('Beat Sync defaults to 1x and slow tempos cannot push the base below 0.9x', () => {
  const idle = new RhythmDrive(); assert.equal(idle.push([0, 0, 0], 0, 0).drive, 1);
  function run(bpm) {
    const rhythm = new RhythmDrive(); let result;
    for (let i = 0; i < 1800; i++) {
      const t = i / 100, pulse = (t % .5) < .03 ? 1 : .01;
      result = rhythm.push([pulse, pulse * .4, pulse * .2], .01, t, bpm);
    }
    return result;
  }
  const slow = run(90), fast = run(150);
  assert.ok(slow.baseline > 0); assert.equal(slow.learning, false);
  assert.ok(slow.drive >= .9 && slow.drive < 1);
  assert.ok(fast.drive > slow.drive + .2);
});


test('dense rhythm ramps gently and cannot exceed 2x', () => {
  function run(bpm, period) {
    const rhythm = new RhythmDrive(); let previous = 1, max = 1, largestStep = 0, first;
    for (let i = 0; i < 1600; i++) {
      const t = i / 100, gap = t < 8 ? .5 : period;
      const pulse = t % gap < .02 ? 1 : .01;
      const state = rhythm.push([pulse, pulse * .4, pulse * .2], .01, t, bpm);
      if (i === 799) first = state.drive;
      if (i >= 800) { max = Math.max(max, state.drive); largestStep = Math.max(largestStep, state.drive - previous); }
      previous = state.drive;
    }
    return { max, largestStep, first };
  }
  const double = run(120, .25), extreme = run(180, .06);
  assert.ok(double.max > double.first + .1, 'denser rhythms should still speed up');
  assert.ok(double.max < 1.75, 'double density should stay gentle');
  assert.ok(extreme.max <= 2 && extreme.max > 1.5, 'extreme density must be capped');
  assert.ok(extreme.largestStep < .05, 'acceleration should be gradual');
});


test('sustained rhythm changes become normal while brief fills do not', () => {
  function simulate(brief) {
    const rhythm = new RhythmDrive(); let initial, early, final;
    for (let i = 0; i < 4500; i++) {
      const t = i / 100, changed = t >= 10 && (!brief || t < 11);
      const pulse = t % (changed ? .25 : .5) < .02 ? 1 : .01;
      const state = rhythm.push([pulse, pulse * .4, pulse * .2], .01, t, changed ? 150 : 120);
      if (i === 999) initial = state.baseline;
      if (i === 1150) early = state.baseline;
      final = state;
    }
    return { initial, early, final };
  }
  const sustained = simulate(false), fill = simulate(true);
  assert.ok(sustained.final.baseline > sustained.initial * 1.6, 'new density must replace opening baseline');
  assert.ok(Math.abs(sustained.final.drive - 1.25) < .12, '150 BPM settles to its tempo-based normal without extra density acceleration');
  assert.ok(Math.abs(fill.early - fill.initial) < fill.initial * .1, 'a short fill must not reset normal');
  assert.ok(Math.abs(fill.final.drive - 1) < .1);
});
