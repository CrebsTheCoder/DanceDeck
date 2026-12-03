const test = require('node:test');
const assert = require('node:assert/strict');
const { NativeDancer } = require('../app/native-renderer');
const { MediaCache } = require('../app/media-cache');

test('native resize changes physical bounds without raising or recreating the character', () => {
  const commands = [];
  const host = {
    windows: new Map(), send: value => commands.push(value),
    toPixels: r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v * 1.25)])),
    toDips: r => ({ x: r.x / 1.25, y: r.y / 1.25, width: r.width / 1.25, height: r.height / 1.25 }),
  };
  const dancer = new NativeDancer(host, 'dancer', 'source.apng', { x: 0, y: 0, width: 260, height: 260 });
  host.windows.set('dancer', dancer);
  for (const size of [80, 1000, 260, 1000]) dancer.setBounds({ x: 100, y: 200, width: size, height: size });
  assert.equal(commands.length, 4);
  assert.ok(commands.every(command => command.op === 'bounds'));
  assert.equal(commands.at(-1).width, 1250);
  dancer.webContents.send('flip', { x: true, y: false });
  dancer.webContents.send('locked', true);
  dancer.webContents.send('fps', 60);
  assert.deepEqual(commands.slice(-3).map(c => c.op), ['flip', 'locked', 'fps']);
  let closed = 0, finalMoves = 0;
  dancer.on('closed', () => closed++);
  dancer.on('moved', final => { if (final) finalMoves++; });
  dancer.receive({ type: 'bounds', x: 125, y: 250, width: 1250, height: 1250, final: false });
  dancer.receive({ type: 'bounds', x: 125, y: 250, width: 1250, height: 1250, final: true });
  assert.equal(finalMoves, 1);
  assert.deepEqual(dancer.getBounds(), { x: 100, y: 200, width: 1000, height: 1000 });
  dancer.receive({ type: 'closed' }); dancer.receive({ type: 'closed' });
  assert.equal(closed, 1); assert.equal(host.windows.size, 0);
});

test('hiding the library aborts preview work and removes queued preview futures', async () => {
  const cache = new MediaCache('unused', { cores: 2, memory: 4 * 1024 ** 3 });
  let release;
  const running = cache.enqueue('poster', 1, () => new Promise(resolve => { release = resolve; }));
  const queuedPoster = cache.enqueue('queued-poster', 1, () => assert.fail('cancelled poster ran'));
  const preview = cache.enqueue('preview', 2, () => assert.fail('cancelled preview ran'));
  const controller = new AbortController(); cache.previewControllers.add(controller);
  await new Promise(resolve => setImmediate(resolve));
  cache.cancelPreviews(); assert.ok(controller.signal.aborted);
  await assert.rejects(queuedPoster, /Preview paused/);
  await assert.rejects(preview, /Preview paused/);
  release(); await running;
});

// Desktop startup must not wait for a whole-animation transcode again.
test('desktop opens original animation directly without a preparation pass', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(require('node:path').join(__dirname, '../app/main.js'), 'utf8');
  const spawn = source.slice(source.indexOf('async function spawnDancer'), source.indexOf("ipcMain.handle('spawn'"));
  assert.match(spawn, /nativeRenderer\.create\(token, assets\.get\(id\), bounds\)/);
  assert.doesNotMatch(spawn, /mediaCache\.(?:nativePlayback|playback)/);
});
