// Exercise real decoded frames and native clocks, rather than only the JS model.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { NativeRenderer } = require('../app/native-renderer');
const { BeatMotion } = require('../app/beat-motion');
const ffmpeg = require('ffmpeg-static');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'dancedeck-beat-motion-'));
const file = path.join(temporary, 'dancer.gif');
execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=24:duration=2', '-loop', '0', file], { windowsHide: true });
process.env.DANCEDECK_NATIVE_TEST_HIDDEN = '1';
const host = new NativeRenderer({ executable: path.join(__dirname, 'publish', 'DanceDeck.Renderer.exe'), ffmpeg, toPixels: b => b, toDips: b => b });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const stats = actor => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Error('Native stats timed out')), 3000);
  actor.once('stats', value => { clearTimeout(timer); resolve(value); }); host.send({ op: 'stats', id: actor.id });
});
let refresh;
(async () => {
  const actors = [];
  for (const id of ['group-a', 'group-b', 'independent']) {
    const actor = host.create(id, file, { x: 0, y: 0, width: 100, height: 100 }); await actor.open(); actors.push(actor);
  }
  const epoch = Date.now();
  for (const actor of actors.slice(0, 2)) actor.webContents.send('timeline', { enabled: true, epoch, fps: actor.nativeFPS });
  let beat = { enabled: true, rhythmActive: true, bpm: 120, epoch, drive: 1, intensity: 1, curve: 'hero', offset: 0 };
  const send = () => { beat.updatedAt = Date.now(); for (const actor of actors) actor.webContents.send('beat-state', beat); };
  refresh = setInterval(send, 40); send();
  const report = [];
  for (const curve of ['hero', 'bullet', 'jump', 'auto']) {
    beat.curve = curve;
    if (curve === 'auto') Object.assign(beat, { previousCurve: 'hero', activeCurve: 'bullet', curveChangedAt: Date.now() + 100, curveTransitionMs: 500 });
    send(); await delay(80);
    let low = Infinity, high = 0, previous = -Infinity, first, last;
    for (let i = 0; i < 45; i++) {
      const start = Date.now();
      const group = Promise.all(actors.slice(0, 2).map(stats));
      const independentStats = stats(actors[2]);
      const [a, b] = await group, groupEnd = Date.now();
      const independent = await independentStats, end = Date.now();
      // Stats can observe the previous render tick; compare its possible window.
      const expected = [];
      for (let t = start - 40; t <= end + 5; t++) expected.push(BeatMotion.rate(beat, t));
      assert.ok(independent.rate >= Math.min(...expected) - .02 && independent.rate <= Math.max(...expected) + .02, JSON.stringify({ curve, independent, expected: [Math.min(...expected), Math.max(...expected)] }));
      // The renderer can advance the shared clock between the two replies.
      // At most 3.5 times the group frame rate can elapse in that interval.
      const maxAdvance = (groupEnd - start + 2) / 1000 * actors[0].nativeFPS * 3.5;
      assert.ok(a.shared && b.shared, 'both actors must use the shared transport');
      assert.ok(Math.abs(a.clock - b.clock) <= maxAdvance, 'shared transport drifted');
      assert.ok(a.clock >= previous, 'curve change rewound the group'); previous = a.clock;
      low = Math.min(low, independent.rate); high = Math.max(high, independent.rate);
      first ??= independent; last = independent; await delay(17);
    }
    assert.ok(high - low > 1, `${curve} envelope was flattened: ${low}..${high}`);
    assert.ok(last.rendered > first.rendered + 5, 'rate modulation stopped presenting frames');
    report.push({ curve, minRate: low, maxRate: high, presented: last.rendered - first.rendered });
  }
  beat.intensity = 0; send(); await delay(80); assert.equal((await stats(actors[2])).rate, 1);
  beat.intensity = 1; beat.rhythmActive = false; beat.drive = .2; send(); await delay(80); assert.equal((await stats(actors[2])).rate, .9);
  const independent = actors[2];
  independent.webContents.send('fps', independent.nativeFPS / 2);
  await delay(80); assert.equal((await stats(independent)).rate, .45);
  independent.webContents.send('fps', independent.nativeFPS * 2);
  await delay(80); assert.equal((await stats(independent)).rate, 1.8);
  clearInterval(refresh); await delay(850); assert.equal((await stats(independent)).rate, 2);
  beat.enabled = false; send(); await delay(80); assert.equal((await stats(independent)).rate, 2);
  independent.webContents.send('fps', 0);
  await delay(80); assert.equal((await stats(independent)).rate, 1);
  console.log(JSON.stringify({ curves: report, sharedTransportAligned: true, silenceAndDisable: true }));
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  clearInterval(refresh); await host.close(); fs.rmSync(temporary, { recursive: true, force: true });
});
