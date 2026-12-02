const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('preview colors keep the dominant hue and shade it with the dark secondary color', () => {
  const source = fs.readFileSync(path.join(__dirname, '../app/renderer.js'), 'utf8');
  const context = vm.createContext({ pixels: new Uint8ClampedArray([
    200, 32, 100, 255, 220, 48, 108, 255,
    16, 16, 16, 255, 16, 16, 16, 255, 16, 16, 16, 255,
    0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0,
  ]) });
  vm.runInContext(source.slice(source.indexOf('function previewColors'), source.indexOf('function stylePreview')), context);
  assert.deepEqual(Array.from(vm.runInContext('previewColors(pixels)', context)), ['rgb(213, 22, 94)', 'rgb(187, 21, 84)']);
  assert.equal(vm.runInContext('previewColors(pixels.subarray(20)).length', context), 0);
});

test('preview zoom lifts padded artwork and preserves artwork near an edge', () => {
  const source = fs.readFileSync(path.join(__dirname, '../app/renderer.js'), 'utf8');
  const pixels = new Uint8ClampedArray(10 * 10 * 4);
  const context = vm.createContext({ pixels });
  vm.runInContext(source.slice(source.indexOf('function previewScale'), source.indexOf('function stylePreview')), context);
  assert.equal(vm.runInContext('previewScale(pixels, 10, 10)', context), 1);
  pixels[(4 * 10 + 5) * 4 + 3] = 255;
  assert.equal(vm.runInContext('previewScale(pixels, 10, 10)', context), 1.4);
  pixels[(4 * 10 + 9) * 4 + 3] = 255;
  assert.equal(vm.runInContext('previewScale(pixels, 10, 10)', context), 1);
});

test('visible library cards animate automatically without hover and stop in the background', async () => {
  let created = 0, destroyed = 0, rendered = 0;
  const source = fs.readFileSync(path.join(__dirname, '../app/renderer.js'), 'utf8');
  const helpers = source.slice(source.indexOf('// Animate every visible card'), source.indexOf('function render()'));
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
  assert.equal(created, 9); assert.equal(destroyed, 0);
  vm.runInContext('players.values().next().value.visible=false; refreshPreviews();', context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(created, 9); assert.equal(destroyed, 1);
  vm.runInContext('setLibraryPaused(true)', context);
  assert.equal(destroyed, 9); assert.equal(vm.runInContext('players.size', context), 0);
  vm.runInContext('document.hasFocus = () => false; setLibraryPaused(false)', context); assert.equal(rendered, 1);
});

test('restored previews use geometry even when browser visibility tracking is stale', () => {
  const source = fs.readFileSync(path.join(__dirname, '../app/renderer.js'), 'utf8');
  let callback, options, refreshed = 0;
  const target = {};
  const record = { poster: {}, item: {} };
  const context = vm.createContext({
    players: new Map([[target, record]]), libraryHidden: false,
    IntersectionObserver: class { constructor(cb, opts) { callback = cb; options = opts; } },
    refreshPreviews() { refreshed++; }, stopPreview() {},
  });
  vm.runInContext(source.slice(source.indexOf('const observerOptions'), source.indexOf('function cleanup()')), context);
  callback([{ target, isIntersecting: true, intersectionRatio: 1, isVisible: false }]);
  assert.equal(record.visible, true);
  assert.equal(options.trackVisibility, undefined);
  assert.equal(refreshed, 1);
});

test('download progress distinguishes waiting from measured completion', () => {
  const source = fs.readFileSync(path.join(__dirname, '../app/renderer.js'), 'utf8');
  const classes = new Set(), attributes = {}, styles = {};
  const button = {
    dataset: { progressLocal: 'false' },
    classList: { add: c => classes.add(c), toggle: (c, on) => on ? classes.add(c) : classes.delete(c) },
    style: { setProperty: (key, value) => styles[key] = value },
    setAttribute: (key, value) => attributes[key] = value,
  };
  const context = vm.createContext({ button });
  vm.runInContext(source.slice(source.indexOf('function paintProgress'), source.indexOf('function clearProgress')), context);
  vm.runInContext('paintProgress(button, null)', context);
  assert.equal(button.textContent, 'WAITING FOR STEAM...');
  assert.ok(classes.has('progress-pending'));
  vm.runInContext('paintProgress(button, 1)', context);
  assert.equal(button.textContent, 'DOWNLOADING 100%');
  assert.equal(styles['--progress'], '100%');
  assert.equal(classes.has('progress-pending'), false);
});

test('tray restore and recreated WebViews resync visibility without requiring focus', () => {
  const source = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8');
  const events = {}, webEvents = {}, sent = [];
  let visible = false, minimized = false, cancelled = 0;
  const context = vm.createContext({
    main: {
      isVisible: () => visible, isMinimized: () => minimized, isFocused: () => false,
      on: (event, callback) => events[event] = callback,
      webContents: { on: (event, callback) => webEvents[event] = callback, send: (_, value) => sent.push(value) },
    },
    mediaCache: { cancelPreviews: () => cancelled++ },
  });
  vm.runInContext(source.slice(source.indexOf('  const libraryVisibility ='), source.indexOf('  main.webContents.session.setDisplayMediaRequestHandler')), context);
  events.hide();
  visible = true; events.show();
  webEvents['dom-ready']();
  minimized = true; events.minimize();
  minimized = false; events.restore();
  assert.deepEqual(sent, [true, false, false, true, false]);
  assert.equal(cancelled, 2);
  assert.equal(events.blur, undefined);
});
