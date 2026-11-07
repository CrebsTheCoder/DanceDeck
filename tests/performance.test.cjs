const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { MediaCache } = require('../media-cache');
const turn = () => new Promise(resolve => setImmediate(resolve));

test('preparation shares futures and prioritises desktop work within its memory budget', async () => {
  const cache = new MediaCache('unused', { cores: 24, memory: 16 * 1024 ** 3 });
  const started = [], release = {};
  const task = name => () => new Promise(resolve => { started.push(name); release[name] = resolve; });
  const first = cache.enqueue('first', 0, task('first'));
  const second = cache.enqueue('second', 0, task('second'));
  assert.equal(cache.enqueue('first', 0, () => assert.fail('duplicate job')), first);
  const poster = cache.enqueue('poster', 1, task('poster'));
  const desktop = cache.enqueue('desktop', 0, task('desktop'), 2);
  await turn(); assert.deepEqual(started, ['first', 'second']);
  release.first(); await first; await turn();
  assert.deepEqual(started, ['first', 'second']); // Heavy job waits for both slots.
  release.second(); await second; await turn();
  assert.deepEqual(started, ['first', 'second', 'desktop']);
  release.desktop(); await desktop; await turn();
  assert.equal(started.at(-1), 'poster');
  release.poster(); await poster; await turn(); assert.equal(cache.activeCost, 0);
});

test('preparation recovers from failure and limits small machines to one job', async () => {
  const cache = new MediaCache('unused', { cores: 2, memory: 4 * 1024 ** 3 });
  assert.equal(cache.capacity, 1); assert.equal(cache.threads, 1);
  const failed = cache.enqueue('failure', 0, () => { throw new Error('expected'); });
  const next = cache.enqueue('next', 0, () => 42, 2);
  await assert.rejects(failed, /expected/); assert.equal(await next, 42);
});

test('hitboxes do no pixel reads away from the cursor and only send changed masks', () => {
  let now = 1000, reads = 0, sends = 0;
  const handlers = {}, events = {}, pixels = new Uint8ClampedArray(128 * 128 * 4);
  pixels[3] = 255;
  const element = () => ({ style: {}, classList: { toggle() {} }, setPointerCapture() {}, hidden: true });
  const elements = new Map();
  const dance = new Proxy({
    hitMask(mask) { assert.equal(mask.length, 2048); sends++; },
    onHitTestActive(fn) { handlers.interest = fn; },
    onLock(fn) { handlers.lock = fn; },
  }, { get(target, key) { return target[key] || (() => {}); } });
  const context = vm.createContext({
    URLSearchParams, Uint8Array, console, performance: { now: () => now },
    location: { search: '' }, innerWidth: 260, innerHeight: 260, devicePixelRatio: 1,
    setTimeout, clearTimeout,
    document: {
      body: element(),
      getElementById(id) { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); },
    },
    window: { dance, addEventListener(name, fn) { events[name] = fn; } },
    OffscreenCanvas: class { getContext() { return { clearRect() {}, drawImage() {}, getImageData() { reads++; return { data: pixels }; } }; } },
    AnimationPlayer: class {
      constructor() { this.canvas = { width: 128, height: 128 }; }
      start() {} destroy() {} setFPS() {} setBeat() {} setTimeline() {}
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../dancer.js'), 'utf8'), context);
  const frame = () => { now += 60; vm.runInContext('player.onFrame?.(player.canvas)', context); };
  for (let i = 0; i < 600; i++) frame(); assert.equal(reads, 0);
  handlers.interest(true); assert.equal(reads, 1); assert.equal(sends, 1);
  for (let i = 0; i < 10; i++) frame(); assert.equal(sends, 1);
  pixels[7] = 255; frame(); assert.equal(sends, 2);
  handlers.interest(false); const before = reads;
  for (let i = 0; i < 600; i++) frame(); assert.equal(reads, before);
  handlers.lock(true); handlers.interest(true); frame(); assert.equal(reads, before);
  handlers.lock(false); frame(); assert.equal(reads, before + 1);
  events.pointerdown({ button: 0, pointerId: 1 }); const sentBeforeDrag = sends;
  now += 150; frame(); assert.equal(sends, sentBeforeDrag);
  events.pointerup({ button: 0 }); frame(); assert.equal(sends, sentBeforeDrag);
});
