const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8');
const renderer = fs.readFileSync(path.join(__dirname, '../app/renderer.js'), 'utf8');

test('clicking the current tab does not clear or reload the library', () => {
  const context = vm.createContext({ mode: 'local' });
  vm.runInContext(renderer.slice(renderer.indexOf('function tab('), renderer.indexOf('function searchOptions(')), context);
  // No UI or IPC dependencies are provided: an active-tab click must return immediately.
  vm.runInContext("tab('local')", context);
});

test('Workshop serves saved results immediately and publishes only changed refreshes', async () => {
  let handler, resolveFetch, calls = 0, saved = 0;
  const events = [];
  const options = { query: '', page: 1, sort: 'recent' };
  const result = { items: [{ id: '1' }], page: 1, total: 1, hasMore: false };
  const settings = { workshopCache: { [JSON.stringify(options)]: { result, checked: 1 } } };
  const context = vm.createContext({
    settings, workshopRequests: new Map(),
    workshopOptions: x => x,
    fetchWorkshop: () => { calls++; return new Promise(resolve => resolveFetch = resolve); },
    save: async () => saved++,
    ipcMain: { handle: (name, fn) => handler = fn },
  });
  vm.runInContext(main.slice(main.indexOf("ipcMain.handle('workshop-search'"), main.indexOf("ipcMain.handle('workshop-item'")), context);
  const event = { sender: { isDestroyed: () => false, send: (...args) => events.push(args) } };
  assert.equal(handler(event, options), result);
  assert.equal(handler(event, options), result);
  assert.equal(calls, 1);
  resolveFetch(result); await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.length, 0); assert.equal(saved, 1);
  handler(event, options);
  resolveFetch({ ...result, total: 2 }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.length, 1);
  assert.equal(settings.workshopCache[JSON.stringify(options)].result.total, 2);
  // An offline update keeps the last cached page available.
  context.fetchWorkshop = async () => { throw Error('offline'); };
  assert.equal(handler(event, options).total, 2);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.length, 1);
});

test('explicit re-download restores path, content, and legacy deletion records', async () => {
  let handler;
  const settings = { folders: [], hiddenAssets: ['gif', 'legacy', 'other'], deletedPaths: { '/pack/gif': true, '/other': true }, deletedContents: ['hash', 'otherhash'] };
  const context = vm.createContext({
    settings, downloading: new Map(),
    ipcMain: { handle: (_, fn) => handler = fn },
    details: async () => [{}], downloadWithSteam: async () => '/pack',
    path: { dirname: () => '/' }, save: async () => {},
    scan: async () => [{ id: 'gif', format: 'GIF' }],
    assetInfo: new Map([['gif', { file: '/pack/gif', key: '/pack/gif', legacyIds: ['legacy'] }]]),
    digest: () => 'legacy', fileHash: async () => 'hash',
  });
  vm.runInContext(main.slice(main.indexOf("ipcMain.handle('download-item'"), main.indexOf('let quitFlushed')), context);
  const result = await handler({ sender: { isDestroyed: () => false, send() {} } }, '123');
  assert.equal(result.count, 1);
  assert.deepEqual(Array.from(settings.hiddenAssets), ['other']);
  assert.deepEqual(Array.from(settings.deletedContents), ['otherhash']);
  assert.equal(settings.deletedPaths['/pack/gif'], undefined);
  assert.equal(settings.deletedPaths['/other'], true);
});

test('Workshop loads one batch at a time and ignores results from a replaced search', async () => {
  const calls = [];
  const elements = { search: { value: '' }, sort: { value: 'recent' }, grid: { replaceChildren() {} }, workshopRetry: {} };
  let intersect, publish;
  const context = vm.createContext({
    mode: 'steam', libraryHidden: false, workshopFeed: null, workshopCards: new Map(),
    $: id => elements[id],
    document: { hidden: false },
    IntersectionObserver: class {
      constructor(callback, options) { intersect = callback; assert.equal(options.rootMargin, '0px 0px 600px'); }
      observe() {}
      disconnect() {}
    },
    window: {
      scrollTo() {},
      dance: {
        onWorkshopUpdated(listener) { publish = listener; },
        search(options) { return new Promise((resolve, reject) => calls.push({ options, resolve, reject })); }
      }
    }
  });
  const source = renderer.slice(renderer.indexOf('function searchOptions('), renderer.indexOf("$('add').onclick"));
  vm.runInContext(source, context);
  vm.runInContext('renderWorkshop = () => {}; startWorkshop()', context);
  const hit = () => intersect([{ isIntersecting: true }]);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  hit(); hit();
  assert.equal(calls.length, 1);
  publish({ options: calls[0].options, result: { items: [{ id: 'fresh' }], hasMore: true } });
  calls[0].resolve({ items: [{ id: 'cached' }], hasMore: false });
  await flush();
  assert.equal(vm.runInContext('workshopFeed.pages.get(1).items[0].id', context), 'fresh');
  assert.equal(calls.length, 1);
  hit(); hit();
  assert.equal(calls[1].options.page, 2);
  calls[1].reject(Error('offline'));
  await flush();
  hit();
  assert.equal(calls.length, 2);
  elements.workshopRetry.onclick();
  assert.equal(calls[2].options.page, 2);
  elements.search.value = 'cats';
  vm.runInContext('startWorkshop()', context);
  calls[2].resolve({ items: [{ id: 'old' }], hasMore: false });
  calls[3].resolve({ items: [{ id: 'cat' }], hasMore: false });
  await flush();
  hit();
  assert.equal(calls.length, 4);
  assert.equal(calls[3].options.page, 1);
  assert.equal(calls[3].options.query, 'cats');
  assert.equal(vm.runInContext('workshopFeed.pages.size', context), 1);
  assert.equal(vm.runInContext('workshopFeed.pages.get(1).items[0].id', context), 'cat');
});
