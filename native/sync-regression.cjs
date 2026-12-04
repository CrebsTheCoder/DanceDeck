const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { NativeRenderer } = require('../app/native-renderer');
const ffmpeg = require('ffmpeg-static');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'dancedeck-sync-'));
const format = process.env.DANCEDECK_SYNC_FORMAT === 'apng' ? 'apng' : 'gif';
const file = path.join(temporary, 'long.' + format);
execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=12:duration=10', format === 'gif' ? '-loop' : '-plays', '0', file], { windowsHide: true });
process.env.DANCEDECK_NATIVE_TEST_HIDDEN = '1';
const host = new NativeRenderer({ executable: process.env.DANCEDECK_SYNC_TEST_EXE || path.join(__dirname, 'publish', 'DanceDeck.Renderer.exe'), ffmpeg, toPixels: b => b, toDips: b => b });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const stats = actor => new Promise(resolve => { actor.once('stats', resolve); host.send({ op: 'stats', id: actor.id }); });
const distance = (a, b, n) => { const d = Math.abs((a % n + n) % n - (b % n + n) % n); return Math.min(d, n - d); };
(async () => {
  const a = host.create('shared', file, { x: 0, y: 0, width: 100, height: 100 }); await a.open();
  a.webContents.send('timeline', { enabled: true, epoch: Date.now() - 8000, fps: 12 });
  await delay(700);
  const joined = await stats(a);
  assert.ok(distance(joined.frame, Math.floor(joined.clock), 120) <= 3, JSON.stringify(joined));
  assert.ok(joined.decoded < 30, 'joining late must seek instead of decoding a full catch-up sequence: ' + JSON.stringify(joined));
  const b = host.create('independent', file, { x: 0, y: 0, width: 100, height: 100 }); await b.open();
  async function framesAt(fps) {
    b.webContents.send('fps', fps);
    const start = await stats(b);
    await delay(450);
    const end = await stats(b);
    assert.ok(Math.abs(end.rate - fps / 12) < .05, JSON.stringify(end));
    return (end.frame - start.frame + 120) % 120;
  }
  const slow = await framesAt(12);
  const fast = await framesAt(48);
  assert.ok(slow > 0 && fast >= slow * 2, `FPS should advance more source frames: ${slow} at 12 vs ${fast} at 48`);
  const before = await stats(a);
  b.webContents.send('beat-state', { enabled: true, drive: 2 });
  await delay(400);
  const after = await stats(a);
  assert.ok(Math.abs(after.rate - before.rate) < 1e-9, 'unchecked character must not change shared playback speed');
  assert.ok(after.clock - before.clock < 8, JSON.stringify({ before, after }));
  await delay(1500);
  const loop = await stats(a);
  assert.ok(distance(loop.frame, Math.floor(loop.clock), 120) <= 3, 'seek stays aligned across loop: ' + JSON.stringify(loop));
  console.log('Late join seeks directly to phase, stays aligned across looping, and independent beat changes cannot speed up the group.');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => { await host.close(); fs.rmSync(temporary, { recursive: true, force: true }); });


