const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('native library restore and readiness resync visibility without requiring focus', () => {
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
  vm.runInContext(source.slice(source.indexOf('  const libraryVisibility ='), source.indexOf('  tray = new Tray')), context);
  events.hide();
  visible = true; events.show();
  webEvents['dom-ready']();
  minimized = true; events.minimize();
  minimized = false; events.restore();
  assert.deepEqual(sent, [true, false, false, true, false]);
  assert.equal(cancelled, 2);
  assert.equal(events.blur, undefined);
});
