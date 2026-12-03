const { app, BrowserWindow, ipcMain, dialog, screen, protocol, net, Tray, Menu, desktopCapturer, shell } = require('./desktop-host');
const { parseWorkshopPage } = require('./workshop');
const { checkForUpdate } = require('./release-update');
const { downloadWithSteam, uploadWithSteam } = require('./steam-client');
const { MediaCache } = require('./media-cache');
const { NativeRenderer } = require('./native-renderer');
const { restoreBounds } = require('./stage-bounds');
const { AnimationSync } = require('./animation-sync');
const { BeatMotion } = require('./beat-motion');
const { readStartup, setStartup } = require('./startup-registry');
const { MediaTools } = require('./media-tools');
const { webmAlphaCodec } = require('./video-background');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const crypto = require('node:crypto');
const nativeUI = process.env.DANCEDECK_NATIVE_UI === '1';
const formats = new Set(['.gif', '.apng', '.webp', '.png', '.mp4', '.webm', '.m4v']);
const assets = new Map(), dancers = new Map();
protocol.setAssetResolver(id => assets.get(id));
const assetInfo = new Map(), hashJobs = new Map(), deleteJobs = new Map();
let indexDirty = false, libraryModal = false;
const workshopMetadata = new Map();
const downloading = new Map(), workshopRequests = new Map();
let main, settings, settingsPath, mediaCache, nativeRenderer;
function protectNativeUI() { nativeRenderer?.protect([libraryModal && !nativeUI ? main : null, controlWindow]); }
let controlWindow, controlTarget, controlAssetId, tray, quitting = false;
let saveQueue = Promise.resolve();
let restoringStage = false;
function saveStage(failedRecords = []) {
  if (quitting || restoringStage || !settings) return Promise.resolve();
  settings.stage = [...dancers.values()].filter(w => !w.isDestroyed()).map(w => ({ id: w.assetId, file: assets.get(w.assetId), bounds: w.getBounds(), size: w.targetSize, fps: w.fps, opacity: w.characterOpacity, flipX: !!w.flipX, flipY: !!w.flipY, locked: !!w.locked, animationSync: animationSync.has(w) })).concat(failedRecords);
  settings.animationClock = { fps: animationSync.fps };
  return save();
}
let captureDeadline = 0;
let beatState = { enabled: false, bpm: 0, drive: 1, epoch: Date.now() };
ipcMain.handle('beat-settings-get', event => main && event.sender === main.webContents ? BeatMotion.settings(settings.beatMotion) : null);
ipcMain.handle('beat-settings-set', async (event, value) => {
  if (!main || event.sender !== main.webContents) return;
  settings.beatMotion = BeatMotion.settings(value); await save(); return settings.beatMotion;
});
ipcMain.handle('beat-enabled-get', event => main && event.sender === main.webContents ? settings.beatSyncEnabled === true : false);
ipcMain.handle('beat-enabled-set', async (event, enabled) => {
  if (!main || event.sender !== main.webContents || typeof enabled !== 'boolean') return;
  settings.beatSyncEnabled = enabled; await save(); return enabled;
});
ipcMain.handle('beat-arm', event => { if (main && event.sender === main.webContents) captureDeadline = Date.now() + 15000; });
ipcMain.on('beat-update', (event, value) => {
  if (!main || event.sender !== main.webContents || !value || typeof value.enabled !== 'boolean') return;
  beatState = { enabled: value.enabled, bpm: Number.isFinite(value.bpm) && value.bpm >= 65 && value.bpm <= 180 ? value.bpm : 0, epoch: Number.isFinite(value.epoch) ? value.epoch : Date.now(), drive: Number.isFinite(value.drive) ? Math.max(.9, Math.min(2, value.drive)) : 1, rhythmActive: !!value.rhythmActive, learningBaseline: !!value.learningBaseline, updatedAt: Date.now(), ...BeatMotion.settings(value), ...BeatMotion.selection(value) };
  main.webContents.setBackgroundThrottling(!beatState.enabled);
  for (const w of dancers.values()) w.webContents.send('beat-state', beatState);
  main.webContents.send('beat-state', beatState);
});
const appIcon = path.join(__dirname, 'assets', 'icon.ico');
const animationSync = new AnimationSync();
const workshop = process.platform === 'win32' ? 'C:\\Program Files (x86)\\Steam\\steamapps\\workshop\\content\\3474900' : null;
// Isolate Chromium's disposable caches from older/running app versions and
// elevated profiles, while keeping preferences in the existing userData path.
const sessionCache = path.join(app.getPath('temp'), 'DanceDeck-cache', String(process.pid));
const mediaTools = new MediaTools(
  path.join(process.env.DANCEDECK_DATA || process.env.LOCALAPPDATA || app.getPath('userData'), 'DanceDeck', 'media-tools'),
  active => app.setMediaToolActive(active),
);
const toolFiles = new Map();
let toolPickerOpen = false;
require('node:fs').mkdirSync(sessionCache, { recursive: true });
app.setPath('sessionData', sessionCache);
app.commandLine.appendSwitch('disk-cache-dir', path.join(sessionCache, 'Cache'));
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', (_, argv) => { if (!argv.includes('--startup') && main && !main.isDestroyed()) { main.show(); main.restore(); main.focus(); } });
function startupOptions() { return { name: 'Dance Deck', path: process.env.DANCEDECK_DESKTOP_EXE || process.execPath, args: app.isPackaged ? ['--startup'] : [`"${app.getAppPath()}"`, '--startup'] }; }
function startupState() { return readStartup(startupOptions()); }
let startupUpdateChecked = false, releaseCheck;
ipcMain.handle('app-updates', async (event, action, value) => {
  if (!main || event.sender !== main.webContents) return;
  if (action === 'preference') return settings.hideUpdatePrompt === true;
  if (action === 'set-preference' && typeof value === 'boolean') {
    settings.hideUpdatePrompt = value;
    await save();
    return value;
  }
  if (action === 'open-release' && typeof value === 'string') return shell.openReleasePage(value);
  if (action === 'startup') {
    if (startupUpdateChecked || settings.hideUpdatePrompt || !main.isVisible() || main.isMinimized() || process.argv.includes('--self-test')) return null;
    startupUpdateChecked = true;
  } else if (action !== 'check') return;
  releaseCheck ??= (async () => {
    const manifest = await fs.readFile(path.join(__dirname, 'package.json'), 'utf8')
      .catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return fs.readFile(path.join(__dirname, '..', 'package.json'), 'utf8');
      });
    return checkForUpdate(JSON.parse(manifest).version, net.fetch);
  })().finally(() => { releaseCheck = null; });
  const result = await releaseCheck;
  return action === 'startup' && settings.hideUpdatePrompt ? null : result;
});
ipcMain.handle('startup-get', () => startupState());
ipcMain.handle('startup-set', async (_, enabled) => {
  if (typeof enabled !== 'boolean') throw new Error('Invalid startup setting.');
  await setStartup(startupOptions(), enabled);
  const actual = await startupState();
  if (actual !== enabled) throw new Error('Windows did not apply the startup change. Please try again.');
  return actual;
});
protocol.registerSchemesAsPrivileged([{ scheme: 'dance-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
async function save() {
  const json = JSON.stringify(settings, null, 2);
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    await fs.mkdir(path.dirname(settingsPath), { recursive: true });
    const temporary = settingsPath + '.next'; await fs.writeFile(temporary, json);
    for (let attempt = 0; ; attempt++) {
      try { await fs.rename(temporary, settingsPath); break; }
      catch (error) { if (attempt >= 3 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error; await new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1))); }
    }
  });
  await saveQueue;
}
function digest(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
async function fileHash(info) {
  const cached = settings.fingerprints[info.key], stamp = `${info.key}\0${info.size}\0${info.mtime}`;
  if (cached?.size === info.size && cached?.mtime === info.mtime) return cached.hash;
  if (!hashJobs.has(stamp)) hashJobs.set(stamp, (async () => {
    try {
      const hash = crypto.createHash('sha256');
      for await (const chunk of require('node:fs').createReadStream(info.file)) hash.update(chunk);
      const value = hash.digest('hex'); settings.fingerprints[info.key] = { size: info.size, mtime: info.mtime, hash: value }; indexDirty = true; return value;
    } catch { return null; }
    finally { hashJobs.delete(stamp); }
  })());
  return hashJobs.get(stamp);
}
function removed(id) {
  const info = assetInfo.get(id);
  return !!(settings.hiddenAssets.includes(id) || (info && (settings.deletedPaths[info.key] || (!isImported(info) && info.hash && settings.deletedContents.includes(info.hash)))));
}
function importFolders() {
  const profile = path.dirname(settingsPath);
  return ['Imported Media', 'Imported GIFs'].map(name => path.join(profile, name));
}
function isImported(info) {
  return importFolders().some(folder => info.key.startsWith(folder.toLowerCase() + path.sep));
}
function displayName(id) { const file = assets.get(id); return settings.labels[id] || (file ? path.basename(file, path.extname(file)) : 'Animation'); }
function preferences(id) { return { size: 260, fps: 0, opacity: 1, flipX: false, flipY: false, ...settings.animations?.[id] }; }
async function indexFile(file) {
  const canonical = await fs.realpath(file).catch(() => null); if (!canonical) return null;
  const stat = await fs.stat(canonical).catch(() => null); if (!stat) return null;
  const key = canonical.toLowerCase(), id = digest(key), legacyIds = [...new Set([digest(file), digest(canonical)])];
  assets.set(id, canonical);
  const info = assetInfo.get(id) || {};
  if (info.size !== stat.size || info.mtime !== stat.mtimeMs) delete info.hash;
  Object.assign(info, { file: canonical, key, legacyIds, size: stat.size, mtime: stat.mtimeMs }); assetInfo.set(id, info);
  if (settings.deletedContents.length) info.hash = await fileHash(info);
  for (const legacy of legacyIds) {
    if (legacy !== id && settings.animations[legacy] && !settings.animations[id]) { settings.animations[id] = settings.animations[legacy]; indexDirty = true; }
    for (const record of settings.stage || []) if (legacy !== id && record.id === legacy) { record.id = id; indexDirty = true; }
    if (settings.hiddenAssets.includes(legacy)) {
      if (!settings.deletedPaths[key]) { settings.deletedPaths[key] = true; indexDirty = true; }
      const hash = await fileHash(info); info.hash = hash;
      if (hash && !settings.deletedContents.includes(hash)) { settings.deletedContents.push(hash); indexDirty = true; }
    }
  }
  const itemId = file.match(/[\\/]3474900[\\/](\d+)[\\/]/)?.[1];
  return { id, name: displayName(id), format: path.extname(file).slice(1).toUpperCase(), url: `dance-asset://media/${id}`, fps: preferences(id).fps, itemId, subscribers: workshopMetadata.get(itemId)?.subscribers ?? null, source: itemId ? 'STEAM WORKSHOP' : 'YOUR FILES' };
}
async function scan(folder, depth = 0) {
  if (depth > 5) return [];
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
  const result = [];
  for (const entry of entries) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) result.push(...await scan(file, depth + 1));
    else if (entry.isFile() && formats.has(path.extname(file).toLowerCase())) {
      const item = await indexFile(file); if (item) result.push(item);
    }
  }
  return result;
}
async function library() {
  const items = (await Promise.all([...settings.folders, ...importFolders()].map(f => scan(f)))).flat();
  const unique = [...new Map(items.map(i => [i.id, i])).values()];
  if (settings.deletedContents.length) for (const item of unique) { const info = assetInfo.get(item.id); info.hash = await fileHash(info); }
  if (indexDirty) { indexDirty = false; await save(); }
  return unique.filter(item => !removed(item.id));
}
function state() { return [...dancers].map(([id, w]) => ({ id, locked: w.locked || false })); }
function changed() {
  if (main && !main.isDestroyed()) main.webContents.send('dancers-changed', state());
  if (controlWindow && !controlWindow.isDestroyed()) controlWindow.webContents.send('controls-state', controlState());
}
function controlState() {
  const file = assets.get(controlAssetId); if (!file) return null;
  const live = controlTarget && !controlTarget.isDestroyed() ? controlTarget : null, pref = preferences(controlAssetId);
  const origin = live?.getBounds();
  const alignmentTargets = [...dancers.values()].filter(w => w !== live && !w.isDestroyed()).map((w, i) => {
    const bounds = w.getBounds();
    return { id: w.id, name: `${displayName(w.assetId)} (${i + 1})`, distance: origin ? Math.hypot(bounds.x + bounds.width / 2 - origin.x - origin.width / 2, bounds.y + bounds.height / 2 - origin.y - origin.height / 2) : 0 };
  }).sort((a, b) => a.distance - b.distance);
  return { snapAlignment: settings.snapAlignment !== false, alignmentTargets, name: displayName(controlAssetId), format: path.extname(file).slice(1).toUpperCase(), size: live?.targetSize ?? pref.size, originalSize: live?.originalSize || 260, fps: animationSync.has(live) ? animationSync.fps : live?.fps ?? pref.fps, opacity: live?.characterOpacity ?? pref.opacity, locked: !!live?.locked, synced: animationSync.has(live), flipX: live ? !!live.flipX : pref.flipX, flipY: live ? !!live.flipY : pref.flipY, active: !!live };
}
async function getJSON(url, options) {
  const response = await net.fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Steam returned ${response.status}. Try again shortly.`);
  return response.json();
}
async function details(ids) {
  const body = new URLSearchParams({ itemcount: String(ids.length) });
  ids.forEach((id, i) => body.set(`publishedfileids[${i}]`, id));
  const data = await getJSON('https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/', { method: 'POST', body: body.toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  return (data.response?.publishedfiledetails || []).filter(i => i.result === 1 && Number(i.consumer_app_id) === 3474900).map(i => {
    const entry = { id: i.publishedfileid, title: i.title, preview: /^https:\/\//.test(i.preview_url || '') ? i.preview_url : '', subscribers: Number.isFinite(i.subscriptions) ? i.subscriptions : null, bytes: Number(i.file_size) || null };
    workshopMetadata.set(entry.id, entry); return entry;
  });
}
app.whenReady().then(async () => {
  app.setAppUserModelId('com.dancedeck.desktop');
  settingsPath = path.join(app.getPath('userData'), 'settings.json');
  mediaCache = new MediaCache(path.join(app.getPath('userData'), 'media-cache-v1'));
  let nativeFfmpeg = require('ffmpeg-static');
  if (nativeFfmpeg.includes('app.asar')) nativeFfmpeg = nativeFfmpeg.replace('app.asar', 'app.asar.unpacked');
  nativeRenderer = new NativeRenderer({
    executable: app.isPackaged ? path.join(process.resourcesPath, 'native', 'DanceDeck.Renderer.exe') : path.join(__dirname, 'native', 'publish', 'DanceDeck.Renderer.exe'),
    ffmpeg: nativeFfmpeg,
    toPixels: bounds => screen.dipToScreenRect(null, bounds),
    toDips: bounds => screen.screenToDipRect(null, { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height })
  });
  nativeRenderer.on('failure', message => { console.error('Character renderer failed:', message); if (main && !main.isDestroyed()) main.webContents.send('native-error', message); });
  mediaCache.onProgress = (file, progress) => { if (main && !main.isDestroyed()) main.webContents.send('prepare-progress', { id: digest(file.toLowerCase()), progress }); };
  settings = JSON.parse(await fs.readFile(settingsPath, 'utf8').catch(() => fs.readFile(path.join(app.getPath('appData'), 'dance-deck', 'settings.json'), 'utf8').catch(() => '{"folders":[]}')));
  if (!Array.isArray(settings.folders)) settings.folders = [];
  settings.animations ||= {}; settings.hiddenAssets ||= [];
  nativeRenderer.snapEnabled = settings.snapAlignment !== false;
  if (Number.isFinite(settings.animationClock?.fps)) animationSync.fps = Math.max(1, Math.min(120, settings.animationClock.fps));
  settings.workshopCache ||= {};
  settings.labels ||= {}; settings.deletedPaths ||= {}; settings.deletedContents ||= []; settings.fingerprints ||= {};
  if (!settings.autoCurveMigration) {
    settings.beatMotion = { ...BeatMotion.settings(settings.beatMotion), curve: 'auto' };
    settings.autoCurveMigration = true; await save();
  }
  if (!settings.originalTimingMigration) {
    for (const pref of Object.values(settings.animations)) if (pref.fps === 45) pref.fps = 0;
    settings.originalTimingMigration = true; await save();
  }
  if (workshop && process.env.DANCEDECK_TEST_LIBRARY_ONLY !== '1' && !settings.folders.includes(workshop)) settings.folders.push(workshop);
  protocol.handle('dance-asset', async request => {
    const id = new URL(request.url).pathname.slice(1), file = assets.get(id);
    if (!file) return new Response('Not found', { status: 404 });
    const response = await net.fetch(pathToFileURL(file).href, { headers: request.headers.has('range') ? { Range: request.headers.get('range') } : {} });
    const headers = new Headers(response.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    const mediaType = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.webp': 'image/webp' }[path.extname(file).toLowerCase()];
    if (mediaType) headers.set('Content-Type', mediaType);
    return new Response(response.body, { status: response.status, headers });
  });
  main = new BrowserWindow({ show: !process.argv.includes('--startup'), icon: appIcon, width: 1220, height: 850, minWidth: 820, minHeight: 600, backgroundColor: '#f5f0e6', autoHideMenuBar: true });
  main.on('close', event => { if (!quitting) { event.preventDefault(); main.hide(); if (controlWindow && !controlWindow.isDestroyed()) controlWindow.close(); } });
  const libraryVisibility = () => {
const paused = !main.isVisible() || main.isMinimized();
    if (paused) mediaCache.cancelPreviews();
    main.webContents.send('library-hidden', paused);
  };
  for (const event of ['hide', 'show', 'minimize', 'restore']) main.on(event, libraryVisibility);
  main.webContents.on('dom-ready', libraryVisibility);
  main.webContents.session.setDisplayMediaRequestHandler(async (request, callback) => {
    const frame = main.webContents.mainFrame;
    if (Date.now() > captureDeadline || !request.audioRequested || request.frame?.routingId !== frame.routingId || request.frame?.processId !== frame.processId) { callback({}); return; }
    captureDeadline = 0;
    try { const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }); callback(sources.length ? { video: sources[0], audio: 'loopback' } : {}); }
    catch { callback({}); }
  });
  tray = new Tray(appIcon); tray.setToolTip('Dance Deck');
  const show = () => { main.show(); main.restore(); main.focus(); changed(); };
  tray.on('click', show);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Dance Deck', click: show },
    { label: 'Unlock all characters', click: () => { for (const w of dancers.values()) lockDancer(w, false); } },
    { label: 'Clear all characters', click: () => { for (const w of dancers.values()) w.close(); } },
    { type: 'separator' },
    { label: 'Exit Dance Deck', click: () => { quitting = true; app.quit(); } }
  ]));
  main.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  main.webContents.on('will-navigate', event => event.preventDefault());
  const libraryLoaded = main.loadFile(path.join(__dirname, 'index.html'));
  // Native dancers can restore while the hidden library initializes.
  libraryLoaded.catch(error => console.error('Library startup failed:', error.message));
  if (process.argv.includes('--startup')) {
    const saved = (settings.stage || []).slice(0, 16), failed = [];
    // Older settings need one full scan; new records contain their exact source path.
    if (saved.some(record => !record.file)) await library();
    for (const record of saved) if (record.file && formats.has(path.extname(record.file).toLowerCase())) {
      const item = await indexFile(record.file);
      if (item && !removed(item.id)) record.id = item.id;
    }
    const available = new Set([...assets.keys()].filter(id => !removed(id)));
    restoringStage = true;
    try { for (const record of saved) if (available.has(record.id)) { try { await spawnDancer(record.id, record); } catch (error) { failed.push(record); console.error('Character restore failed:', error.message); } } }
    finally { restoringStage = false; }
    await saveStage(failed);
  }
  await libraryLoaded;
});
function mediaURL(file) {
  if (nativeUI) return pathToFileURL(file).href;
  const id = digest(file.toLowerCase()); assets.set(id, file); return `dance-asset://media/${id}`;
}
async function mediaSource(id, preview = false, edge) {
  if (!assets.has(id) || removed(id)) throw new Error('Animation unavailable.');
  const file = assets.get(id);
  const media = preview ? await mediaCache.preview(file, preferences(id).fps, nativeUI && edge === 256 ? edge : 176)
    : await mediaCache.playback(file, Number.isFinite(edge) ? edge : 4096);
  return { ...media, file: undefined, url: mediaURL(media.file) };
}
ipcMain.handle('media-source', (_, id, preview, edge) => mediaSource(id, !!preview, edge));
ipcMain.handle('media-tool', async (event, action, value) => {
  if (!main || event.sender !== main.webContents) throw new Error('Open Tools in the Dance Deck library.');
  const report = tool => state => {
    if (main.isDestroyed()) return;
    if (state.preview && (!main.isVisible() || main.isMinimized())) {
      const { preview, ...progress } = state;
      event.sender.send('media-tool-progress', { tool, ...progress });
      return;
    }
    event.sender.send('media-tool-progress', { tool, ...state });
  };
  switch (action) {
    case 'status': return mediaTools.status();
    case 'pick': {
      if (!['source', 'image', 'video'].includes(value) || toolPickerOpen) return null;
      toolPickerOpen = true;
      try {
        const chosen = await dialog.showToolFile(main, value);
        if (!chosen) return null;
        toolFiles.set(value, chosen);
        return path.basename(chosen);
      } finally { toolPickerOpen = false; }
    }
    case 'setup': await mediaTools.setupModel(value, report('background')); return mediaTools.status();
    case 'process': {
      const { mode, color, cleanStripes, modelId, speed } = value || {};
      if (!['transparent', 'apng', 'color', 'image', 'video'].includes(mode)) throw new Error('Choose an output background.');
      const file = toolFiles.get('source');
      const background = toolFiles.get(mode);
      if (!file || (['image', 'video'].includes(mode) && !background)) throw new Error('Choose the source and background files first.');
      if (mode === 'color' && (typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color))) throw new Error('Choose a background color.');
      return mediaTools.removeBackground({ file, mode, color, background, modelId, fast: speed === 'fast', preview: true, cleanStripes: cleanStripes === true }, shell.downloadsPath, report('background'));
    }
    case 'download': return mediaTools.download(value, shell.downloadsPath, report('download'));
    case 'update': await mediaTools.updateDownloader(report('download')); return mediaTools.status();
    case 'cancel':
      if (value === 'background' || value === 'download') mediaTools.cancel(value);
      return true;
    case 'downloads': await shell.openDownloads(); return true;
    default: throw new Error('Unknown media tool action.');
  }
});
ipcMain.handle('media-poster', async (_, id) => {
  if (!assets.has(id) || removed(id)) return null;
  return mediaURL(await mediaCache.poster(assets.get(id)));
});
ipcMain.handle('library', library);
ipcMain.handle('add-folder', async () => {
  const chosen = await dialog.showOpenDialog(main, { properties: ['openDirectory'] });
  if (!chosen.canceled && !settings.folders.includes(chosen.filePaths[0])) { settings.folders.push(chosen.filePaths[0]); await save(); }
  return library();
});
async function spawnDancer(id, restored) {
  if (process.platform !== 'win32') throw new Error('Desktop characters currently require Windows.');
  if (!assets.has(id) || removed(id)) throw new Error('Refresh the library and try again.');
  if (dancers.size >= 16) throw new Error('The stage is full! Remove a dancer first.');
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const pref = { ...preferences(id), ...restored }, size = Math.max(80, Math.min(5000, pref.size));
  const bounds = { x: area.x + Math.max(12, area.width - size - 24 - dancers.size % 4 * 40), y: area.y + Math.max(12, area.height - size - 24), width: size, height: size };
  if (restored?.bounds) {
    Object.assign(bounds, restoreBounds(restored.bounds, size, screen.getAllDisplays()));
  }
  const token = crypto.randomUUID(), w = nativeRenderer.create(token, assets.get(id), bounds);
  Object.assign(w, { assetId: id, fps: pref.fps, targetSize: size, flipX: pref.flipX, flipY: pref.flipY, characterOpacity: pref.opacity });
  dancers.set(token, w);
  w.on('menu', () => { openControls(id, w).catch(error => main?.webContents.send('native-error', error.message)); });
  w.on('moved', final => { if (final) saveStage().catch(() => {}); });
  w.on('render-error', error => { w.playbackFailed = true; console.error('Character playback failed:', error.message); if (main && !main.isDestroyed()) main.webContents.send('native-error', error.message); });
  w.on('closed', () => { animationSync.remove(w); if (controlTarget === w && controlWindow && !controlWindow.isDestroyed()) controlWindow.close(); dancers.delete(token); changed(); if (!w.playbackFailed) saveStage().catch(() => {}); });
  try {
    if (main && !main.isDestroyed()) main.webContents.send('prepare-progress', { id, progress: .1 });
    w.inputCodec = await webmAlphaCodec(assets.get(id));
    await w.open();
    if (removed(id)) { w.close(); throw new Error('Animation unavailable.'); }
    w.setOpacity(pref.opacity); w.webContents.send('fps', w.fps); w.webContents.send('flip', { x: !!pref.flipX, y: !!pref.flipY });
    animationSync.set(w, !!restored?.animationSync, { preserveFPS: true }); w.webContents.send('beat-state', beatState);
    if (restored?.locked) lockDancer(w, true);
    protectNativeUI(); w.showInactive();
    await saveStage(); changed(); return state();
  } catch (error) { w.close(); if (!w.isDestroyed()) w.finish(); throw error; }
}
ipcMain.handle('spawn', (_, id) => spawnDancer(id));
function resizeDancer(w, size) {
  const n = Math.max(80, Math.min(5000, Math.round(size)));
  w.targetSize = n;
  const [width, height] = w.getSize(), [x, y] = w.getPosition();
  const area = screen.getDisplayMatching(w.getBounds()).bounds;
  w.setBounds({ x: Math.max(area.x, Math.min(area.x + area.width - n, Math.round(x + (width - n) / 2))), y: Math.max(area.y, Math.min(area.y + area.height - n, Math.round(y + height - n))), width: n, height: n });
  changed();
}
function lockDancer(w, locked) {
  if (locked) { w.dragSession = null; w.interacting = false; }
  w.locked = locked; w.alphaIgnoring = locked; w.setIgnoreMouseEvents(locked, { forward: true });
  w.webContents.send('locked', locked); changed();
}
// Windows can raise its taskbar after our initial always-on-top request.
// Reassert z-order without focus; the editor is always raised last.
const layerTimer = setInterval(() => {
  if (!app.isReady()) return;
  for (const w of dancers.values()) if (!w.isDestroyed() && w.isVisible()) { w.setAlwaysOnTop(true, 'screen-saver'); w.moveTop(); }
  if (libraryModal && !nativeUI && main && !main.isDestroyed() && main.isVisible()) main.moveTop();
  if (controlWindow && !controlWindow.isDestroyed() && controlWindow.isVisible()) { controlWindow.setAlwaysOnTop(true, 'screen-saver'); controlWindow.moveTop(); }
}, 1000);
layerTimer.unref();
async function openControls(id, w) {
  if (controlWindow && !controlWindow.isDestroyed()) controlWindow.close();
  controlTarget = w; controlAssetId = id; if (w) w.dragSession = null;
  const cursor = screen.getCursorScreenPoint(), area = screen.getDisplayNearestPoint(cursor).workArea;
  const panelHeight = Math.min(690, area.height - 16);
  const panel = new BrowserWindow({ width: 360, height: panelHeight, x: Math.max(area.x, Math.min(cursor.x, area.x + area.width - 360)), y: Math.max(area.y, Math.min(cursor.y, area.y + area.height - panelHeight)), frame: false, resizable: false, skipTaskbar: true, alwaysOnTop: true, backgroundColor: '#f5f0e6', show: false });
  controlWindow = panel;
  panel.setAlwaysOnTop(true, 'screen-saver');
  panel.on('closed', () => { if (controlWindow === panel) { controlWindow = null; controlTarget = null; protectNativeUI(); } });
  panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  await panel.loadFile(path.join(__dirname, 'controls.html'));
  if (!panel.isDestroyed()) { panel.show(); panel.focus(); protectNativeUI(); }
}
ipcMain.handle('library-configure', (_, id) => {
  if (!assets.has(id) || removed(id)) throw new Error('This animation is no longer available.');
  return openControls(id, [...dancers.values()].find(w => w.assetId === id));
});
ipcMain.handle('library-import-media', async (_, files) => {
  const [folder] = importFolders();
  await fs.mkdir(folder, { recursive: true });
  let imported = 0;
  for (const file of files) {
    if (!path.isAbsolute(file) || !formats.has(path.extname(file).toLowerCase())) continue;
    let destination;
    try {
      if (!(await fs.stat(file)).isFile()) continue;
      const dir = await fs.mkdtemp(path.join(folder, 'media-'));
      destination = path.join(dir, 'import.part');
      await fs.copyFile(file, destination);
      await fs.rename(destination, path.join(dir, path.basename(file)));
      imported++;
    } catch {
      if (destination) {
        await fs.unlink(destination).catch(() => {});
        await fs.rmdir(path.dirname(destination)).catch(() => {});
      }
    }
  }
  return { imported, skipped: files.length - imported };
});
ipcMain.handle('library-delete', (_, id) => {
  if (deleteJobs.has(id)) return deleteJobs.get(id);
  const job = (async () => {
  if (!assets.has(id)) throw new Error('This animation is no longer available.');
  const info = assetInfo.get(id), imported = isImported(info), hash = imported ? null : await fileHash(info);
  await Promise.all([...dancers.values()].filter(w => w.assetId === id).map(w => new Promise(resolve => { w.once('closed', resolve); w.close(); })));
  if (controlAssetId === id && controlWindow && !controlWindow.isDestroyed()) controlWindow.close();
  try { await fs.access(info.file); await shell.trashItem(info.file); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('Windows could not move this file to the Recycle Bin. Close any other app using it and try again.'); }
  if (imported) await fs.rmdir(path.dirname(info.file)).catch(() => {});
  settings.deletedPaths[info.key] = true;
  if (hash && !settings.deletedContents.includes(hash)) settings.deletedContents.push(hash);
  if (!settings.hiddenAssets.includes(id)) settings.hiddenAssets.push(id);
  assets.delete(id); await save(); return { deleted: true };
  })().finally(() => deleteJobs.delete(id));
  deleteJobs.set(id, job); return job;
});
ipcMain.handle('library-rename', async (_, id, name) => {
  if (!assets.has(id) || removed(id)) throw new Error('This animation is no longer available.');
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 120 || /[\u0000-\u001f]/.test(name)) throw new Error('Enter a name between 1 and 120 characters.');
  settings.labels[id] = name.trim().normalize('NFC'); await save(); changed(); return { id, name: settings.labels[id] };
});
ipcMain.on('library-modal', (event, active) => {
  if (!main || event.sender !== main.webContents) return;
  libraryModal = !!active;
  if (libraryModal && controlWindow && !controlWindow.isDestroyed()) controlWindow.close();
  if (!nativeUI) {
    main.setAlwaysOnTop(libraryModal, libraryModal ? 'screen-saver' : 'normal');
    if (libraryModal) main.moveTop();
  }
  protectNativeUI();
});
ipcMain.handle('controls-get', event => BrowserWindow.fromWebContents(event.sender) === controlWindow ? controlState() : null);
ipcMain.handle('controls-action', async (event, action, value) => {
  if (BrowserWindow.fromWebContents(event.sender) !== controlWindow || !controlAssetId) return;
  const w = controlTarget;
  if (action === 'dismiss') { controlWindow.close(); return; }
  if (action === 'remove') { if (w) w.close(); else controlWindow.close(); return; }
  const pref = preferences(controlAssetId);
  if (action === 'snap') { settings.snapAlignment = !!value; nativeRenderer.snapEnabled = !!value; nativeRenderer.send({ op: 'snap-settings', enabled: !!value }); }
  if (action === 'align') {
    if (!w || w.isDestroyed() || w.locked) throw new Error('Choose an unlocked character on the desktop first.');
    const target = dancers.get(value?.target);
    if (!target || target === w || target.isDestroyed() || !['height', 'feet', 'top', 'middle', 'left', 'right'].includes(value?.mode)) throw new Error('Choose another character to align with.');
    await w.align(target.id, value.mode); pref.size = w.targetSize;
  }
  if (action === 'opacity' && Number.isFinite(value)) { pref.opacity = Math.max(0, Math.min(1, value)); if (w) { w.characterOpacity = pref.opacity; w.setOpacity(pref.opacity); } }
  if (action === 'size' && Number.isFinite(value)) { value = value / 100 * (w?.originalSize || 260); pref.size = Math.max(80, Math.min(5000, Math.round(value))); if (w) resizeDancer(w, pref.size); }
  if (action === 'fps' && Number.isFinite(value)) {
    pref.fps = value === 0 && !animationSync.has(w) ? 0 : Math.max(1, Math.min(120, Math.round(value)));
    if (w) animationSync.setFPS(w, pref.fps);
  }
  if (action === 'lock' && w) lockDancer(w, !!value);
  if (action === 'flipX' || action === 'flipY') {
    pref[action] = !!value;
    if (w) { w[action] = !!value; w.webContents.send('flip', { x: !!w.flipX, y: !!w.flipY }); }
  }
  if (action === 'sync' && w) animationSync.set(w, !!value);
  if (action === 'restart' && w) animationSync.restart(w);
  settings.animations[controlAssetId] = pref; await saveStage();
  changed(); return controlState();
});
ipcMain.handle('stage', (_, action) => {
  if (action === 'sync') { if (controlTarget) animationSync.set(controlTarget, !animationSync.has(controlTarget)); changed(); return state(); }
  for (const w of dancers.values()) {
    if (action === 'clear') w.close();
    else if (action === 'unlock') lockDancer(w, false);
    else if (action === 'lock') lockDancer(w, true);
  }
  changed(); return state();
});
function workshopOptions(options = {}) {
  return { query: String(options.query || '').trim().slice(0, 120), page: Math.max(1, Math.min(10000, Number(options.page) || 1)), sort: options.sort === 'popular' ? 'popular' : 'recent' };
}
async function fetchWorkshop(options) {
  const { query, page, sort } = options;
  if ((process.argv.includes('--self-test') || process.env.DANCEDECK_VISUAL_COMPARE === '1') && process.env.DANCEDECK_WORKSHOP_FIXTURE) {
    const items = JSON.parse(await fs.readFile(process.env.DANCEDECK_WORKSHOP_FIXTURE, 'utf8'));
    return { items: items.slice((page - 1) * 30, page * 30), page, total: items.length, hasMore: page * 30 < items.length };
  }
  const url = new URL('https://steamcommunity.com/workshop/browse/');
  url.search = new URLSearchParams({ appid: '3474900', searchtext: query, browsesort: sort === 'popular' ? 'trend' : 'mostrecent', section: 'readytouse', days: '-1', p: String(page), numperpage: '30', l: 'english' });
  const response = await net.fetch(url.href, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('Steam Workshop is unavailable. Try opening it in Steam.');
  const html = await response.text();
  const { ids, total } = parseWorkshopPage(html);
  if (!ids.length && /captcha|Access Denied/i.test(html)) throw new Error('Steam temporarily blocked the request. Try again shortly.');
  return { items: ids.length ? await details(ids) : [], page, total, hasMore: total === null ? ids.length >= 30 : page * 30 < total };
}
ipcMain.handle('workshop-search', (event, input = {}) => {
  const options = workshopOptions(input), key = JSON.stringify(options);
  const cached = settings.workshopCache[key];
  if (!workshopRequests.has(key)) {
    const job = fetchWorkshop(options).then(async result => {
      const changed = JSON.stringify(cached?.result) !== JSON.stringify(result);
      settings.workshopCache[key] = { result, checked: Date.now() };
      const oldest = Object.keys(settings.workshopCache).sort((a, b) => settings.workshopCache[b].checked - settings.workshopCache[a].checked);
      for (const old of oldest.slice(40)) delete settings.workshopCache[old];
      await save();
      if (changed && !event.sender.isDestroyed()) event.sender.send('workshop-updated', { options, result });
      return result;
    }).finally(() => workshopRequests.delete(key));
    workshopRequests.set(key, job);
    // A failed background check must leave the last successful page available.
    job.catch(() => {});
  }
  return cached ? cached.result : workshopRequests.get(key);
});
ipcMain.handle('workshop-item', (_, id) => /^\d{1,20}$/.test(String(id)) ? details([String(id)]) : Promise.reject(new Error('Enter the numeric Workshop item ID.')));
ipcMain.handle('workshop-open', (_, id) => /^\d{1,20}$/.test(String(id)) ? shell.openWorkshopPage(String(id)) : Promise.reject(new Error('Invalid Workshop item.')));
const workshopPreviews = new Set(['.png', '.jpg', '.jpeg', '.gif']);
let workshopUpload = {}, workshopUploadBusy = false;
async function validateWorkshopFile(file, allowed, maxBytes = Infinity) {
  if (!file || !allowed.has(path.extname(file).toLowerCase())) throw new Error('Choose a supported file.');
  const stat = await fs.stat(file);
  if (!stat.isFile() || !stat.size) throw new Error('Choose a file that is not empty.');
  if (stat.size > maxBytes) throw new Error('Choose a Workshop preview image smaller than 1 MB.');
}
ipcMain.handle('workshop-upload', async (event, action, input) => {
  if (!main || event.sender !== main.webContents) return;
  if (workshopUploadBusy) throw new Error('The Workshop upload form is busy.');
  workshopUploadBusy = true;
  let staging;
  try {
    if (action === 'reset') { workshopUpload = {}; return; }
    if (action === 'agreement') return await shell.openWorkshopPage('agreement');
    if (action === 'view' && workshopUpload.id) return await shell.openWorkshopPage(String(workshopUpload.id));
    if (action === 'content' || action === 'preview') {
      const file = await dialog.showToolFile(main, `workshop-${action}`);
      if (!file) return null;
      await validateWorkshopFile(file, action === 'content' ? formats : workshopPreviews, action === 'preview' ? 999999 : Infinity);
      workshopUpload[action] = file;
      return path.basename(file);
    }
    const updating = action === 'update';
    if ((!updating && action !== 'publish') || workshopUpload.published) throw new Error('Open a new Workshop upload form.');
    let draft = workshopUpload;
    if (updating) {
      if (typeof input?.id !== 'string' || !/^\d{1,20}$/.test(input.id)) throw new Error('Enter a valid Workshop item ID.');
      const id = BigInt(input.id);
      if (id === 0n || id > 0xffffffffffffffffn) throw new Error('Enter a valid Workshop item ID.');
      draft = { id };
    }
    const title = typeof input?.title === 'string' ? input.title.trim() : '';
    const description = typeof input?.description === 'string' ? input.description.trim() : '';
    const visibility = input?.visibility;
    if ((!updating && !title) || Buffer.byteLength(title) >= 129) throw new Error('Use a title of up to 128 UTF-8 bytes.');
    if (Buffer.byteLength(description) >= 8000) throw new Error('Use a description shorter than 8,000 UTF-8 bytes.');
    if (!(updating && visibility === null) && ![0, 1, 2, 3].includes(visibility)) throw new Error('Choose a visibility setting.');
    const { content, preview: previewSource } = workshopUpload;
    if (!updating || content) await validateWorkshopFile(content, formats);
    if (!updating || previewSource) await validateWorkshopFile(previewSource, workshopPreviews, 999999);
    if (updating && !content && !previewSource && !title && !description && visibility === null) {
      throw new Error('Choose at least one field or file to update.');
    }
    let folder, preview;
    if (content || previewSource) staging = await fs.mkdtemp(path.join(sessionCache, 'workshop-'));
    if (content) {
      folder = path.join(staging, 'content');
      await fs.mkdir(folder);
      await fs.copyFile(content, path.join(folder, path.basename(content)));
    }
    if (previewSource) {
      preview = path.join(staging, path.basename(previewSource));
      await fs.copyFile(previewSource, preview);
    }
    const result = await uploadWithSteam({
      folder, preview, title: title || undefined,
      description: updating && !description ? undefined : description,
      visibility,
    }, draft);
    workshopUpload.id = draft.id;
    workshopUpload.published = true;
    return result;
  } finally {
    if (staging) await fs.rm(staging, { recursive: true, force: true }).catch(console.error);
    workshopUploadBusy = false;
  }
});
ipcMain.handle('download-item', async (event, id) => {
  if (!/^\d{1,20}$/.test(String(id))) throw new Error('Invalid Workshop item.');
  if (downloading.has(String(id))) return downloading.get(String(id));
  const job = (async () => {
  try {
    const metadata = await details([String(id)]);
    if (!metadata.length) throw new Error('This is not an available AnimaEngine Workshop item.');
    const onProgress = message => {
      if (!event.sender.isDestroyed()) event.sender.send('download-progress', { id, message });
    };
    onProgress('Connecting to your Steam client…');
    const folder = await downloadWithSteam(id, onProgress);
    const root = path.dirname(folder);
    if (!settings.folders.includes(root)) { settings.folders.push(root); await save(); }
    const files = await scan(folder);
    // An explicit re-download restores the user's choice, including content tombstones.
    const restoredIds = new Set(), restoredPaths = new Set(), restoredHashes = new Set();
    for (const file of files) {
      const info = assetInfo.get(file.id);
      restoredIds.add(file.id); restoredIds.add(digest(info.file));
      for (const legacy of info.legacyIds || []) restoredIds.add(legacy);
      restoredPaths.add(info.key);
      info.hash = await fileHash(info); if (info.hash) restoredHashes.add(info.hash);
    }
    settings.hiddenAssets = settings.hiddenAssets.filter(id => !restoredIds.has(id));
    for (const key of restoredPaths) delete settings.deletedPaths[key];
    settings.deletedContents = settings.deletedContents.filter(hash => !restoredHashes.has(hash));
    await save();
    return { count: files.length, formats: [...new Set(files.map(file => file.format))] };
  } finally { downloading.delete(String(id)); }
  })();
  downloading.set(String(id), job); return job;
});
let quitFlushed = false;
app.on('before-quit', event => {
  quitting = true;
  if (!quitFlushed) { event.preventDefault(); Promise.allSettled([saveQueue, mediaTools.stop()]).finally(() => { quitFlushed = true; app.quit(); }); }
});
app.on('will-quit', () => { nativeRenderer?.close(); clearInterval(layerTimer); tray?.destroy(); });
app.on('window-all-closed', () => {});
