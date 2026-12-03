const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..'), build = path.join(root, 'build-native');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'dance-deck-desktop-'));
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
  id: String(i + 1), title: `Workshop item ${i + 1}`, subscribers: 42,
  preview: pathToFileURL(path.join(folder, 'preview-01.gif')).href,
}))));
const report = path.join(temporary, 'self-test.json');
const result = spawnSync(path.join(build, 'Dance Deck.exe'), ['--self-test'], { windowsHide:true, timeout:110000, env:{...process.env,DANCEDECK_DATA:temporary,DANCEDECK_TEST_LIBRARY_ONLY:'1',DANCEDECK_NATIVE_TEST_HIDDEN:'1',DANCEDECK_WORKSHOP_FIXTURE:workshop} });
assert.equal(result.status, 0, result.error?.message || result.stderr?.toString());
const summary = JSON.parse(fs.readFileSync(report)); assert.equal(summary.ok,true,JSON.stringify(summary));
assert.equal(summary.local, 18);
assert.ok(summary.workshop >= 12);
const settings = JSON.parse(fs.readFileSync(path.join(temporary,'settings.json')));
assert.equal(settings.stage.length,2); assert.equal(settings.stage[0].animationSync,true); assert.equal(settings.stage[0].opacity,.7);
assert.deepEqual(settings.beatMotion,{curve:'auto',intensity:.85,offset:0});
assert.equal(settings.autoCurveMigration,true);
assert.equal(settings.beatSyncEnabled,false);
assert.equal(settings.snapAlignment,false);
console.log(JSON.stringify({...summary,testData:temporary},null,2));
