const test = require('node:test');
const assert = require('node:assert/strict');
const { AnimationSync } = require('../app/animation-sync');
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
