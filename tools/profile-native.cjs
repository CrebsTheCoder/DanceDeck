// Controlled playback profile; hidden windows, original files, no user preferences.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const { NativeRenderer } = require('../app/native-renderer');
const files = process.argv.slice(2);
if (files.length !== 2 || files.some(file => !fs.existsSync(file))) throw Error('Pass two animation file paths.');
process.env.DANCEDECK_NATIVE_TEST_HIDDEN = '1';
const host = new NativeRenderer({ executable: path.resolve('native/publish/DanceDeck.Renderer.exe'), ffmpeg: require('ffmpeg-static'), toPixels: b => b, toDips: b => b });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const stats = actor => new Promise((resolve, reject) => {
  const timer = setTimeout(() => { actor.off('stats', receive); reject(Error('Stats timeout')); }, 5000);
  const receive = value => { clearTimeout(timer); resolve(value); };
  actor.once('stats', receive); host.send({ op: 'stats', id: actor.id });
});
const samples = [];
const prefix = process.env.DANCEDECK_PROFILE_PREFIX || ''; 
async function stage(label, actors, count) {
  const sampling = run('pwsh', ['-NoProfile', '-File', path.resolve('tools/profile-memory.ps1'), '-RootProcessId', String(host.child.pid), '-Samples', String(count), '-Label', label, '-OutputPath', path.resolve(`reports/memory-${prefix}${label}.json`)], { windowsHide: true });
  for (let i = 0; i < count; i++) {
    samples.push({ label, time: new Date().toISOString(), actors: await Promise.all(actors.map(stats)) });
    await delay(1000);
  }
  const result = await sampling; process.stdout.write(result.stdout); process.stderr.write(result.stderr);
}
(async () => {
  await host.start();
  await stage('native-empty', [], 5);
  const a = host.create('miku', files[0], { x: 0, y: 0, width: 1000, height: 1000 });
  await a.open(); a.webContents.send('fps', 45);
  await stage('native-one', [a], 12);
  const b = host.create('teto', files[1], { x: 0, y: 0, width: 1000, height: 1000 });
  await b.open(); b.webContents.send('fps', 45);
  await stage('native-two', [a, b], 30);
  b.close(); await delay(1500);
  await stage('native-one-after-remove', [a], 12);
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  fs.mkdirSync(path.resolve('reports'), { recursive: true });
  fs.writeFileSync(path.resolve(`reports/${prefix}native-playback-stats.json`), JSON.stringify(samples, null, 2));
  await host.close();
});
