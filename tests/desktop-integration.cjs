const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const build = path.resolve(process.env.DANCEDECK_TEST_APP_ROOT || path.join(root, 'build-native'));
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'dance-deck-desktop-'));
function files(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? files(file) : [file];
  });
}
const payload = files(build);
assert.ok(payload.some(file => path.basename(file).toLowerCase() === 'dance-deck-backend.exe'), 'Rust backend is missing from the app bundle.');
assert.ok(!payload.some(file => path.basename(file).toLowerCase() === 'node.exe'), 'The app bundle must not contain Node.js.');
assert.ok(!payload.some(file => path.relative(path.join(build, 'app'), file).split(path.sep)[0] !== '..'
  && ['.js', '.cjs', '.mjs'].includes(path.extname(file).toLowerCase())), 'Runtime JavaScript files must not be staged.');
assert.ok(!payload.some(file => file.toLowerCase().includes(`${path.sep}node_modules${path.sep}`)), 'Node modules must not be staged.');
const folder = path.join(temporary, 'assets'); fs.mkdirSync(folder);
const ffmpeg = require('ffmpeg-static');
const fixture = path.join(folder, 'fixture.apng');
function encode(args) {
  const result = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args], { windowsHide: true });
  assert.equal(result.status, 0, result.stderr?.toString());
}
encode(['-f', 'lavfi', '-i', 'testsrc2=size=96x96:rate=12:duration=2', '-plays', '0', fixture]);
for (const format of ['gif', 'webm', 'mp4']) encode(['-i', fixture, path.join(folder, `preview-01.${format}`)]);
for (let i = 4; i < 18; i++) fs.copyFileSync(fixture, path.join(folder, `preview-${i}.apng`));
fs.writeFileSync(path.join(temporary, 'settings.json'), JSON.stringify({ folders:[folder],beatSyncEnabled:false,beatMotion:{curve:'hero',intensity:.85,offset:0} }));
const workshop = path.join(temporary, 'workshop.json');
fs.writeFileSync(workshop, JSON.stringify(Array.from({ length: 120 }, (_, i) => ({
  id: String(i + 1), title: i <= 30 && i % 2 === 0 ? `Workshop item ${i + 1} [18+]` : `Workshop item ${i + 1}`,
  tags: i <= 31 && i % 2 === 1 ? [{ tag: 'NSFW' }] : [], subscribers: 42,
  preview: pathToFileURL(path.join(folder, 'preview-01.gif')).href,
}))));
const report = path.join(temporary, 'self-test.json');
const systemRoot = process.env.SystemRoot || 'C:\\Windows';
const result = spawnSync(path.join(build, 'Dance Deck.exe'), ['--self-test'], {
  windowsHide:true, timeout:240000,
  env:{...process.env,PATH:`${systemRoot}\\System32;${systemRoot}`,DANCEDECK_DATA:temporary,
    DANCEDECK_TEST_LIBRARY_ONLY:'1',DANCEDECK_NATIVE_TEST_HIDDEN:'1',DANCEDECK_WORKSHOP_FIXTURE:workshop},
});
assert.equal(result.status, 0, result.error?.message || result.stderr?.toString());
const summary = JSON.parse(fs.readFileSync(report)); assert.equal(summary.ok,true,JSON.stringify(summary));
assert.equal(summary.libraryItems, 18);
assert.ok(summary.local >= 6);
assert.ok(summary.workshop >= 6);
const settings = JSON.parse(fs.readFileSync(path.join(temporary,'settings.json')));
const workshopPages = Object.entries(settings.workshopCache)
  .filter(([key]) => key.startsWith('filtered:')).map(([, entry]) => entry.result);
const firstPage = workshopPages.find(page => page.page === 1);
assert.deepEqual(firstPage.items, []);
assert.equal(firstPage.hasMore, true);
const secondPage = workshopPages.find(page => page.page === 2);
assert.deepEqual(secondPage.items.map(item => item.id), Array.from({ length: 28 }, (_, i) => String(i + 33)));
const unfilteredPage = Object.entries(settings.workshopCache)
  .find(([key, entry]) => key.startsWith('unfiltered:') && entry.result.page === 1)[1].result;
assert.deepEqual(unfilteredPage.items.map(item => item.id), Array.from({ length: 30 }, (_, i) => String(i + 1)));
assert.equal(settings.workshopShowNsfw, false);
assert.equal(settings.stage.length,2); assert.equal(settings.stage[0].animationSync,true); assert.equal(settings.stage[0].opacity,.7);
assert.deepEqual(settings.beatMotion,{curve:'auto',intensity:.85,offset:0});
assert.equal(settings.autoCurveMigration,true);
assert.equal(settings.beatSyncEnabled,false);
assert.equal(settings.snapAlignment,false);
console.log(JSON.stringify({...summary,testData:temporary},null,2));
