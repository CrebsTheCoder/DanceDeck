const assert = require('node:assert/strict');
const path = require('node:path');
const { NativeRenderer } = require('../app/native-renderer');
const { AnimationSync } = require('../app/animation-sync');
process.env.DANCEDECK_NATIVE_TEST_HIDDEN = '1';
const host = new NativeRenderer({ executable: path.join(__dirname, 'publish', 'DanceDeck.Renderer.exe'), ffmpeg: require('ffmpeg-static'), toPixels: b => b, toDips: b => b });
const sync = new AnimationSync();
const file = process.argv[2] || 'C:\\Program Files (x86)\\Steam\\steamapps\\workshop\\content\\3474900\\3828587753\\mikubuenahall.apng';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const stats = actor => new Promise(resolve => { actor.once('stats', resolve); host.send({ op: 'stats', id: actor.id }); });
const beat = (actor, drive) => actor.webContents.send('beat-state', { enabled: true, drive, bpm: 90, rhythmActive: true });
const distance = (a, b, n) => { const d = Math.abs((a % n + n) % n - (b % n + n) % n); return Math.min(d, n - d); };
async function aligned(a, b) {
  const start = Date.now(); let result;
  while (Date.now() - start < 10000) {
    const sa = await stats(a), sb = await stats(b); result = { a: sa, b: sb };
    if (distance(sa.frame, Math.floor(sa.clock), a.nativeFrameCount) <= 2 && distance(sb.frame, Math.floor(sb.clock), b.nativeFrameCount) <= 2) return result;
    await delay(150);
  }
  throw new Error('Shared phases did not converge: ' + JSON.stringify(result));
}
(async () => {
  const a = host.create('a', file, { x: 0, y: 0, width: 260, height: 260 }); a.fps = 0; await a.open(); beat(a, .8);
  await delay(400);
  const b = host.create('b', file, { x: 0, y: 0, width: 260, height: 260 }); b.fps = 0; await b.open(); beat(b, .8);
  const independentA = await stats(a), independentB = await stats(b);
  assert.equal(independentA.shared, false); assert.equal(independentB.shared, false);
  assert.ok(independentA.clock > independentB.clock + .2);
  sync.set(a, true); await delay(100);
  assert.equal((await stats(a)).shared, true); assert.equal((await stats(b)).shared, false);
  sync.set(b, true); let group = await aligned(a, b);
  const before = group.a.clock; beat(a, .6); beat(b, .6); await delay(400);
  group = await aligned(a, b); assert.ok(group.a.clock > before && group.a.clock < before + 60);
  const epoch = sync.epoch; sync.setFPS(a, 72); assert.equal(sync.epoch, epoch);
  group = await aligned(a, b);
  sync.restart(a); await delay(1200); group = await aligned(a, b);
  await delay(11000); group = await aligned(a, b); assert.ok(group.a.frame >= a.nativeFrameCount);
  sync.set(b, false); await delay(200); assert.equal((await stats(b)).shared, false);
  const beforeRestart = (await stats(a)).clock; sync.restart(b); await delay(1000);
  assert.ok((await stats(a)).clock > beforeRestart);
  assert.equal((await stats(b)).shared, false);
  beat(b, 16); await delay(100);
  const stressStart = await stats(b); await delay(2000); const stressEnd = await stats(b);
  assert.equal(stressEnd.rate, 2, 'native Beat Sync clamps even oversized requests');
  assert.ok(stressEnd.rendered - stressStart.rendered >= 10, 'overload must keep presenting frames');
  console.log(JSON.stringify({ cappedRate: stressEnd.rate, overloadFramesPresented: stressEnd.rendered - stressStart.rendered, independentPhases: [independentA.clock, independentB.clock], groupAligned: true, loopBoundaryAligned: group.a.frame >= a.nativeFrameCount, rateChangesContinuous: true, restartScoped: true, uncheckedOverlayIndependent: true, groupFrames: [group.a.frame, group.b.frame], groupClock: [group.a.clock, group.b.clock] }));
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => { await host.close(); });
