const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { NativeRenderer } = require('../app/native-renderer');
const ffmpeg = require('ffmpeg-static');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'dancedeck-memory-'));
const keeperFile = path.join(temporary, 'keeper.png'), animation = path.join(temporary, 'animated.apng');
execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=size=4x4', '-frames:v', '1', keeperFile], { windowsHide: true });
execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=45:duration=1', '-plays', '0', animation], { windowsHide: true });
process.env.DANCEDECK_NATIVE_TEST_HIDDEN = '1';
const host = new NativeRenderer({ executable: path.join(__dirname, 'publish', 'DanceDeck.Renderer.exe'), ffmpeg, toPixels: b => b, toDips: b => b });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const stats = actor => new Promise((resolve, reject) => {
  const timer = setTimeout(() => { actor.off('stats', received); reject(Error('Stats timed out')); }, 5000);
  const received = result => { clearTimeout(timer); resolve(result); };
  actor.once('stats', received); host.send({ op: 'stats', id: actor.id });
});
(async () => {
  const keeper = host.create('keeper', keeperFile, { x: 0, y: 0, width: 80, height: 80 }); await keeper.open();
  const initial = (await stats(keeper)).frameStorageBytes;
  for (let i = 0; i < 15; i++) {
    const actor = host.create('cycle-' + i, animation, { x: 0, y: 0, width: 80, height: 80 }); await actor.open();
    await delay(60);
    const running = await stats(actor);
    assert.ok(running.frameStorageBytes > initial, 'Animated storage must be visible in diagnostics.');
    const closed = new Promise(resolve => actor.once('closed', resolve)); actor.close(); await closed;
    let remaining;
    for (let retry = 0; retry < 40; retry++) {
      remaining = await stats(keeper);
      if (remaining.frameStorageBytes === initial) break;
      await delay(50);
    }
    assert.equal(remaining.frameStorageBytes, initial, 'Closing a character must release every pixel buffer, including in-flight I/O.');
  }
  console.log('15 add/play/remove cycles released all character pixel storage without a garbage collection.');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => { await host.close(); fs.rmSync(temporary, { recursive: true, force: true }); });
