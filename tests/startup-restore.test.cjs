const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const source = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8');

test('the desktop host resolves the default user data directory without a test override', () => {
  const host = path.join(__dirname, '../app/desktop-host.js');
  const appData = path.join(__dirname, 'fixture-appdata');
  const env = { ...process.env, APPDATA: appData };
  delete env.DANCEDECK_DATA;
  const actual = execFileSync(process.execPath, ['-e',
    'require("node:fs").writeFileSync(1, require(process.argv[1]).app.getPath("userData")); process.exit(0)', host],
    { env, encoding: 'utf8', timeout: 5000 });
  assert.equal(actual, path.join(appData, 'Dance Deck'));
});

test('startup restores saved file paths without waiting for library load or a full scan', async () => {
  const begin = source.indexOf("  if (process.argv.includes('--startup')) {");
  const code = source.slice(begin, source.indexOf('\n  await libraryLoaded;', begin));
  const records = [{ id: 'old', file: 'C:\\dancers\\one.apng' }], assets = new Map(), spawned = [];
  let scans = 0, saves = 0;
  const context = vm.createContext({
    process: { argv: ['--startup'] }, settings: { stage: records }, assets,
    path, formats: new Set(['.apng']), console, restoringStage: false,
    library: async () => { scans++; assets.set('legacy', 'legacy.apng'); },
    indexFile: async file => { assets.set('canonical', file); return { id: 'canonical' }; },
    removed: () => false, spawnDancer: async id => { spawned.push(id); }, saveStage: async () => { saves++; }
  });
  await vm.runInContext(`(async () => { ${code} })()`, context);
  assert.equal(scans, 0); assert.deepEqual(spawned, ['canonical']); assert.equal(saves, 1);
  records[0] = { id: 'legacy' }; spawned.length = 0;
  await vm.runInContext(`(async () => { ${code} })()`, context);
  assert.equal(scans, 1); assert.deepEqual(spawned, ['legacy']);
});
