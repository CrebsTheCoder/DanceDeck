const test = require('node:test');
const assert = require('node:assert/strict');
const { callRust, closeRust } = require('../app/rust-services');
const restoreBounds = (...args) => callRust('stage-restore-bounds', ...args);
const displays = [{ bounds: { x: 0, y: 0, width: 2560, height: 1440 } }];

test.after(closeRust);

test('restart preserves placements with transparent padding beyond screen edges', async () => {
  for (const saved of [
    { x: -157, y: 713, width: 945, height: 945 },
    { x: 1764, y: 707, width: 945, height: 945 },
    { x: -400, y: -300, width: 945, height: 945 },
  ]) {
    let current = saved;
    for (let restart = 0; restart < 5; restart++) current = await restoreBounds(current, 945, displays);
    assert.deepEqual(current, saved);
  }
});

test('restart preserves negative coordinates on a connected secondary monitor', async () => {
  const saved = { x: -1700, y: 200, width: 945, height: 945 };
  assert.deepEqual(await restoreBounds(saved, 945, [...displays, { bounds: { x: -1920, y: 0, width: 1920, height: 1080 } }]), saved);
});

test('restart recovers characters on a disconnected monitor and oversized windows', async () => {
  assert.deepEqual(await restoreBounds({ x: 4000, y: 200 }, 945, displays), { x: 1615, y: 200, width: 945, height: 945 });
  assert.deepEqual(await restoreBounds({ x: -8000, y: -8000 }, 5000, displays), { x: 0, y: 0, width: 5000, height: 5000 });
});
