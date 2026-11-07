// Like-for-like legacy-shell baseline: same tiny APNG, one visible preview and one dancer.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname,'..'), temporary = fs.mkdtempSync(path.join(root,'.electron-memory-'));
app.setPath('userData',temporary); process.env.DANCEDECK_TEST_LIBRARY_ONLY='1'; process.env.DANCEDECK_NATIVE_TEST_HIDDEN='1';
const fixtureFolder = path.join(temporary,'assets'); fs.mkdirSync(fixtureFolder);
const fixture = spawnSync(require('ffmpeg-static'), ['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=96x96:rate=12:duration=2','-plays','0',path.join(fixtureFolder,'fixture.apng')], {windowsHide:true});
if(fixture.status!==0)throw Error(fixture.stderr?.toString()||'Could not create memory-test fixture');
fs.mkdirSync(path.join(root,'releases'),{recursive:true});
fs.writeFileSync(path.join(temporary,'settings.json'),JSON.stringify({folders:[fixtureFolder]}));
const wait = ms => new Promise(r=>setTimeout(r,ms));
function measure(label) { const file=path.join(temporary,label+'.json'); const p=spawnSync(path.join(root,'desktop','bin','Release','net10.0-windows','win-x64','Dance Deck.exe'),['--memory',String(process.pid),file],{windowsHide:true}); if(p.status!==0)throw Error('Memory helper failed'); return JSON.parse(fs.readFileSync(file)); }
require('../main');
app.whenReady().then(async()=>{
  let w; for(let i=0;i<200;i++){w=BrowserWindow.getAllWindows()[0];if(w&&!w.webContents.isLoadingMainFrame())break;await wait(100);}
  w.show();w.focus();await wait(1500);
  await w.webContents.executeJavaScript("(async()=>{const a=(await dance.library())[0];await dance.spawn(a.id);})()");await wait(3000);
  const visibleMemory=measure('visible');w.hide();await wait(15000);const hiddenMemory=measure('hidden');
  fs.writeFileSync(path.join(root,'releases','electron-memory.json'),JSON.stringify({visibleMemory,hiddenMemory},null,2));app.quit();
}).catch(e=>{console.error(e);app.exit(1)});
