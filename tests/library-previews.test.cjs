const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('visible library cards animate automatically within a budget and stop in the background', async () => {
  let created = 0, destroyed = 0, rendered = 0;
  const source = fs.readFileSync(path.join(__dirname, '../renderer.js'), 'utf8');
  const helpers = source.slice(source.indexOf('const previewLimit'), source.indexOf('function render()'));
  const context = vm.createContext({
    setTimeout, clearTimeout, console,
    document: { hidden: false, hasFocus: () => true, querySelectorAll: () => [] },
    window: { dance: { mediaSource: async id => ({ url: id, format: 'webm' }) } },
    IntersectionObserverEntry: class {},
    IntersectionObserver: class { disconnect() {} },
    AnimationPlayer: class { constructor() { created++; } async start() {} destroy() { destroyed++; } },
    render() { rendered++; },
  });
  vm.runInContext('const players = new Map(); let libraryHidden = false;', context);
  vm.runInContext(helpers, context);
  vm.runInContext(`for(let i=0;i<9;i++) players.set({title:''},{item:{id:String(i)},visible:true}); refreshPreviews();`, context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(created, 8); assert.equal(destroyed, 0);
  vm.runInContext('players.values().next().value.visible=false; refreshPreviews();', context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(created, 9); assert.equal(destroyed, 1);
  vm.runInContext('setLibraryPaused(true)', context);
  assert.equal(destroyed, 9); assert.equal(vm.runInContext('players.size', context), 0);
  vm.runInContext('setLibraryPaused(false)', context); assert.equal(rendered, 1);
});
