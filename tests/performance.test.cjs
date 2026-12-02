const test = require('node:test');
const assert = require('node:assert/strict');
const { MediaCache } = require('../app/media-cache');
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
