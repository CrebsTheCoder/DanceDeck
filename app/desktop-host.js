// Windows WebView2 adapter. The existing app services run in plain Node, not Electron.
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const { fileURLToPath, pathToFileURL } = require('node:url');
const readline = require('node:readline');
const crypto = require('node:crypto');
const windows = new Map(), pending = new Map(), handlers = new Map(), schemes = new Map();
let next = 0, origin, readyResolve, initialized = false;
const nativeUI = process.env.DANCEDECK_NATIVE_UI === '1';
let resolveAsset;
let audio;
let desktop = { cursor: { x: 0, y: 0 }, displays: [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }] };
const ready = new Promise(resolve => readyResolve = resolve);
function send(value) { process.stdout.write(JSON.stringify(value) + '\n'); }
function request(op, data = {}, timeout = 30000) { const id = ++next; return new Promise((resolve, reject) => { const timer = timeout ? setTimeout(() => { pending.delete(id); reject(new Error(`Windows operation timed out: ${op}`)); }, timeout) : null; pending.set(id, { resolve, reject, timer }); send({ type: 'host', id, op, ...data }); }); }
function command(op, data = {}) { send({ type: 'host', op, ...data }); }
function rewrite(value) {
  if (typeof value === 'string') {
    const id = /^dance-asset:\/\/media\/([a-f0-9]{64})$/.exec(value)?.[1];
    if (!id) return value;
    if (!nativeUI) return origin + 'media/' + id;
    const file = resolveAsset?.(id);
    return file ? pathToFileURL(file).href : null;
  }
  if (Array.isArray(value)) return value.map(rewrite);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewrite(v)]));
  return value;
}
const ipcMain = new EventEmitter(); ipcMain.handle = (channel, fn) => handlers.set(channel, fn);
readline.createInterface({ input: process.stdin }).on('line', async line => {
  try {
    const m = JSON.parse(line);
    if (m.type === 'reply') { const p = pending.get(m.id); if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(m.error)) : p.resolve(m.value); } }
    if (m.type === 'trim-memory' && typeof global.gc === 'function') global.gc();
    if (m.type === 'desktop' && m.value.displays?.length) desktop = m.value;
    if (m.type === 'init') { if (m.desktop.displays?.length) desktop = m.desktop; initialized = true; readyResolve(); }
    if (nativeUI && m.type === 'native-audio') {
      const w = windows.get(m.window);
      if (!w || w.page !== 'index.html') return;
      const event = { sender: w.webContents };
      const report = value => ipcMain.emit('beat-update', event, value);
      if (m.enabled) {
        const { NativeBeatInput } = require('./native-beat-input');
        audio = new NativeBeatInput(report, () => handlers.get('beat-settings-get')(event));
      } else { audio = null; report({ enabled: false, ...handlers.get('beat-settings-get')(event) }); }
    }
    if (nativeUI && m.type === 'native-pcm') audio?.push(m);
    if (m.type === 'window') {
      const w = windows.get(m.window); if (!w) return;
      if (m.state) Object.assign(w, m.state);
      if (m.event === 'closed') { w.destroyed = true; windows.delete(w.id); }
      if (m.event === 'dom-ready') { w.webContents.emit('dom-ready'); w.loaded?.(); }
      else w.emit(m.event);
      if (m.event === 'dom-ready') {
        const stage = handlers.get('stage'); if (stage) w.webContents.send('dancers-changed', await stage({ sender: w.webContents }, 'read'));
      }
    }
    if (m.type === 'ipc') {
      const w = windows.get(m.window); if (!w || w.destroyed) return;
      const event = { sender: w.webContents };
      // No legacy dancer IPC can originate in a library or controls WebView.
      const allowed = w.page === 'controls.html' ? new Set(['controls-get', 'controls-action']) : new Set(['media-source','media-poster','media-tool','library','startup-get','startup-set','app-updates','beat-arm','beat-update','beat-settings-get','beat-settings-set','beat-enabled-get','beat-enabled-set','library-configure','library-delete','library-rename','library-import-media','library-modal','add-folder','spawn','stage','workshop-search','workshop-item','workshop-open','download-item','workshop-upload']);
      if (!allowed.has(m.channel)) throw new Error('This window cannot perform that action.');
      try {
        if (m.invoke) { const fn = handlers.get(m.channel); if (!fn) throw new Error('Unknown action.'); const value = await fn(event, ...(m.args || [])); send({ type: 'result', window: w.id, id: m.id, value: rewrite(value) }); }
        else ipcMain.emit(m.channel, event, ...(m.args || []));
      } catch (error) { send({ type: 'result', window: w.id, id: m.id, error: error.message }); }
    }
    if (m.type === 'tray') trayInstance?.menu?.[m.index]?.click?.();
    if (m.type === 'quit') app.quit();
    if (m.type === 'second-instance') app.emit('second-instance', {}, m.args || []);
  } catch (error) { console.error(error); }
});
process.stdin.on('end', () => app.quit());
class BrowserWindow extends EventEmitter {
  constructor(options) {
    super(); this.id = ++next; this.options = options; this.bounds = { x: options.x || 80, y: options.y || 80, width: options.width, height: options.height }; this.visible = options.show !== false; this.focused = this.visible; this.destroyed = false; this.hwnd = '0'; windows.set(this.id, this);
    this.webContents = new EventEmitter();
    Object.assign(this.webContents, { send: (channel, value) => command('event', { window: this.id, channel, value: rewrite(value) }), isDestroyed: () => this.destroyed, setBackgroundThrottling: value => command('beat-active', { value: !value }), setWindowOpenHandler() {}, session: { setDisplayMediaRequestHandler() {} } });
    this.created = request('create', { window: this.id, options }).then(state => { Object.assign(this, state); });
  }
  async loadFile(file) { await this.created; this.page = path.basename(file); const loaded = new Promise(resolve => this.loaded = resolve); await request('navigate', { window: this.id, url: nativeUI ? this.page : origin + this.page }); return loaded; }
  isDestroyed() { return this.destroyed; } isVisible() { return this.visible; } isMinimized() { return !!this.minimized; } isFocused() { return !!this.focused; }
  getBounds() { return this.bounds; }
  getNativeWindowHandle() { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(this.hwnd)); return b; }
  show() { this.visible = true; command('show', { window: this.id }); } hide() { this.visible = false; command('hide', { window: this.id }); }
  restore() { command('restore', { window: this.id }); } focus() { command('focus', { window: this.id }); }
  close() { if (!this.destroyed) command('close', { window: this.id }); }
  setAlwaysOnTop(value) { command('topmost', { window: this.id, value }); }
  moveTop() { command('raise', { window: this.id }); }
  static fromWebContents(contents) { return [...windows.values()].find(w => w.webContents === contents); }
  static getAllWindows() { return [...windows.values()]; }
}
const app = new EventEmitter();
Object.assign(app, {
  isPackaged: true, isReady: () => initialized, whenReady: () => ready.then(() => listening),
  getPath(name) {
    const os = require('node:os');
    const appData = process.env.APPDATA || (process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'));
    return { userData: process.env.DANCEDECK_DATA || path.join(appData, 'Dance Deck'), appData, temp: os.tmpdir() }[name];
  },
  setPath() {}, commandLine: { appendSwitch() {} }, requestSingleInstanceLock: () => true, setAppUserModelId() {},
  setMediaToolActive: value => command('media-tool-active', { value }),
  setLoginItemSettings: options => {
    // Keep the synchronous Electron contract, using the existing Windows registry executable.
    const { execFileSync } = require('node:child_process');
    const args = options.openAtLogin ? ['add','HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run','/v',options.name,'/t','REG_SZ','/d',`"${options.path}" --startup`,'/f'] : ['delete','HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run','/v',options.name,'/f'];
    execFileSync('reg.exe', args, { windowsHide: true });
    if (options.openAtLogin) { try { execFileSync('reg.exe', ['delete','HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run','/v',options.name,'/f'], { windowsHide: true, stdio: 'ignore' }); } catch {} }
  },
  quit() { const event = { prevented: false, preventDefault() { this.prevented = true; } }; app.emit('before-quit', event); if (event.prevented) return; app.emit('will-quit'); server?.close(); command('exit'); setTimeout(() => process.exit(0), 1800).unref(); }
});
function nearest(rect) { return desktop.displays.reduce((best, d) => { const cx = rect.x + (rect.width || 0) / 2, cy = rect.y + (rect.height || 0) / 2; const distance = r => Math.max(r.x - cx, 0, cx - r.x - r.width) ** 2 + Math.max(r.y - cy, 0, cy - r.y - r.height) ** 2; return distance(d.bounds) < distance(best.bounds) ? d : best; }); }
// Host and native overlays both use physical screen coordinates (PerMonitorV2).
const screen = { getCursorScreenPoint: () => desktop.cursor, getAllDisplays: () => desktop.displays, getDisplayNearestPoint: nearest, getDisplayMatching: nearest, dipToScreenRect: (_, b) => b, screenToDipRect: (_, b) => b };
let trayInstance;
class Tray { constructor() { trayInstance = this; } setToolTip() {} on(event, fn) { if (event === 'click') this.open = fn; } setContextMenu(menu) { this.menu = menu; command('tray', { items: menu.map(({ label, type }) => ({ label, type })) }); } destroy() {} }
async function localFetch(url, options = {}) {
  if (!String(url).startsWith('file:')) return fetch(url, options);
  const file = fileURLToPath(url), stat = await fsp.stat(file), range = new Headers(options.headers).get('range');
  let start = 0, end = stat.size - 1, status = 200;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
    start = match[1] ? Number(match[1]) : Math.max(0, stat.size - Number(match[2])); end = match[1] && match[2] ? Math.min(end, Number(match[2])) : end;
    if (start > end || start >= stat.size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } }); status = 206;
  }
  const headers = { 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes', 'Content-Type': mime(file) };
  if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
  return new Response(stat.size ? Readable.toWeb(fs.createReadStream(file, { start, end })) : null, { status, headers });
}
function mime(file) { return ({ '.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.gif':'image/gif','.apng':'image/apng','.webp':'image/webp','.ico':'image/x-icon','.mp4':'video/mp4','.m4v':'video/mp4','.webm':'video/webm' })[path.extname(file)] || 'application/octet-stream'; }
const token = nativeUI ? '' : crypto.randomBytes(24).toString('hex');
const server = nativeUI ? null : require('node:http').createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (!pathname.startsWith('/' + token + '/')) { res.writeHead(404).end(); return; }
    const relative = decodeURIComponent(pathname.slice(token.length + 2));
    let response;
    if (relative.startsWith('media/')) {
      if (!/^media\/[a-f0-9]{64}$/.test(relative)) { res.writeHead(404).end(); return; }
      response = await schemes.get('dance-asset')(new Request('dance-asset://media/' + relative.slice(6), { headers: req.headers.range ? { range: req.headers.range } : {} }));
    } else {
      const allowed = /^(index\.html|controls\.html|style\.css|controls\.css|design\.css|renderer\.js|tools-panel\.js|controls\.js|player\.js|smart-audio\.js|rhythm-drive\.js|beat-motion\.js|beat-clock\.js|gpu-presenter\.js|beat-worklet\.js|desktop-bridge\.js|assets\/[a-zA-Z0-9_./-]+)$/;
      if (!allowed.test(relative) || relative.split('/').includes('..')) { res.writeHead(404).end(); return; }
      const file = path.join(__dirname, relative); let data = await fsp.readFile(file);
      if (relative.endsWith('.html')) data = Buffer.from(data.toString().replace("media-src dance-asset:", "media-src 'self' dance-asset:").replace('connect-src dance-asset:', "connect-src 'self' dance-asset:").replace('</head>', '<script src="desktop-bridge.js"></script></head>'));
      response = new Response(data, { headers: { 'Content-Type': mime(file) } });
    }
    res.writeHead(response.status, { ...Object.fromEntries(response.headers), 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
    if (req.method === 'HEAD') { await response.body?.cancel(); res.end(); } else if (response.body) {
      const stream = Readable.fromWeb(response.body);
      res.once('close', () => stream.destroy());
      stream.on('error', () => res.destroy()).pipe(res);
    } else res.end();
  } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
});
const listening = !server ? Promise.resolve() : new Promise(resolve => server.listen(0, '127.0.0.1', () => { origin = `http://127.0.0.1:${server.address().port}/${token}/`; resolve(); }));
const dialog = {
  showOpenDialog: w => request('folder', { window: w.id }),
  showToolFile: (w, kind) => request('tool-file', { window: w.id, kind }, 0),
};
const shell = {
  trashItem: file => request('trash', { file }),
  downloadsPath: () => request('downloads-path'),
  openDownloads: () => request('open-downloads'),
  openReleasePage: tag => request('open-release-page', { tag }),
  openWorkshopPage: target => request('open-workshop-page', { target }),
};
module.exports = { app, BrowserWindow, ipcMain, screen, Tray, Menu: { buildFromTemplate: v => v }, protocol: { registerSchemesAsPrivileged() {}, handle: (name, fn) => schemes.set(name, fn), setAssetResolver: fn => { resolveAsset = fn; } }, net: { fetch: localFetch }, dialog, shell, desktopCapturer: {} };
