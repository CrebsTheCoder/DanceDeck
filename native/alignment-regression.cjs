const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { NativeRenderer } = require('../app/native-renderer');
const ffmpeg = require('ffmpeg-static');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'dancedeck-alignment-'));
const aFile = path.join(temporary, 'padded.png'), bFile = path.join(temporary, 'tall.png');
for (const [file, box] of [[aFile, 'x=20:y=40:w=40:h=40'], [bFile, 'x=10:y=10:w=60:h=80']]) {
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=black@0.0:s=100x100,format=rgba,drawbox=${box}:color=red@1:t=fill:replace=1`, '-frames:v', '1', file], { windowsHide: true });
}
process.env.DANCEDECK_NATIVE_TEST_HIDDEN = '1';
const host = new NativeRenderer({ executable: path.join(__dirname, 'publish', 'DanceDeck.Renderer.exe'), ffmpeg, toPixels: b => b, toDips: b => b });
const stats = actor => new Promise(resolve => { actor.once('stats', resolve); host.send({ op: 'stats', id: actor.id }); });
const close = (a, b, label) => assert.ok(Math.abs(a - b) <= 1, `${label}: ${a} versus ${b}`);
(async () => {
  const a = host.create('padded', aFile, { x: -600, y: 150, width: 200, height: 200 }); await a.open();
  const b = host.create('tall', bFile, { x: -300, y: 310, width: 200, height: 200 }); await b.open();
  const before = await stats(a), target = await stats(b);
  close(before.content.Height, 80, 'source visible height'); close(target.content.Height, 160, 'target visible height');
  await a.align(b.id, 'height');
  let result = await stats(a);
  close(result.content.Height, target.content.Height, 'visible heights match despite different padding');
  close(result.content.Y + result.content.Height, before.content.Y + before.content.Height, 'resizing keeps feet in place');
  close(a.targetSize, 400, 'native resize reaches the saved scale');
  for (const mode of ['feet', 'top', 'middle', 'left', 'right']) {
    await a.align(b.id, mode); result = await stats(a);
    if (mode === 'feet') close(result.content.Bottom, target.content.Bottom, mode);
    if (mode === 'top') close(result.content.Y, target.content.Y, mode);
    if (mode === 'middle') close(result.content.CenterY, target.content.CenterY, mode);
    if (mode === 'left') close(result.content.X, target.content.X, mode);
    if (mode === 'right') close(result.content.Right, target.content.Right, mode);
  }
  a.webContents.send('flip', { x: true, y: true });
  await a.align(b.id, 'feet'); result = await stats(a);
  close(result.content.Bottom, target.content.Bottom, 'flipped sprite feet');
  a.webContents.send('locked', true);
  await assert.rejects(a.align(b.id, 'height'), /Choose another/);
  host.send({ op: 'snap-settings', enabled: false }); assert.equal((await stats(a)).snapEnabled, false);
  console.log('Visible height, preserved feet, five alignment anchors, flipped padding, locked safety, snap setting and saved scale passed.');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => { await host.close(); fs.rmSync(temporary, { recursive: true, force: true }); });
