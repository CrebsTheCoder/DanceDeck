const path = require('node:path');
const { NativeRenderer } = require('../app/native-renderer');
const host = new NativeRenderer({ executable: path.join(__dirname, 'publish', 'DanceDeck.Renderer.exe'), ffmpeg: require('ffmpeg-static'), toPixels: b => b, toDips: b => b });
host.on('failure', message => console.error(message));
(async () => {
  const actor = host.create('live-display-check', process.argv[2], { x: 0, y: 495, width: 945, height: 945 });
  actor.on('render-error', error => { console.error(error); process.exitCode = 1; });
  await actor.open(); actor.webContents.send('locked', true); actor.setOpacity(.6); actor.showInactive();
  await new Promise(resolve => setTimeout(resolve, Number(process.env.DANCEDECK_TEST_DURATION || 3000)));
  if (actor.isDestroyed()) throw Error('Renderer exited during the fullscreen transition.');
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('Renderer stopped responding')), 3000);
    actor.once('stats', value => { clearTimeout(timeout); console.log(JSON.stringify(value)); resolve(); });
    host.send({ op: 'stats', id: actor.id });
  });
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => host.close());
