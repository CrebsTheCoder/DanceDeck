// JSON message bridge between the Avalonia host and Node services.
const { EventEmitter } = require('node:events');
const path = require('node:path');
const readline = require('node:readline');
const windows = new Map(), pending = new Map(), handlers = new Map();
let next = 0, readyResolve, initialized = false;
let audio;
let desktop = { cursor: { x: 0, y: 0 }, displays: [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }] };
const ready = new Promise(resolve => readyResolve = resolve);
function send(value) { process.stdout.write(JSON.stringify(value) + '\n'); }
function request(op, data = {}, timeout = 30000) { const id = ++next; return new Promise((resolve, reject) => { const timer = timeout ? setTimeout(() => { pending.delete(id); reject(new Error(`Windows operation timed out: ${op}`)); }, timeout) : null; pending.set(id, { resolve, reject, timer }); send({ type: 'host', id, op, ...data }); }); }
function command(op, data = {}) { send({ type: 'host', op, ...data }); }
const ipcMain = new EventEmitter(); ipcMain.handle = (channel, fn) => handlers.set(channel, fn);
readline.createInterface({ input: process.stdin }).on('line', async line => {
  try {
    const m = JSON.parse(line);
    if (m.type === 'reply') { const p = pending.get(m.id); if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(m.error)) : p.resolve(m.value); } }
    if (m.type === 'trim-memory' && typeof global.gc === 'function') global.gc();
    if (m.type === 'desktop' && m.value.displays?.length) desktop = m.value;
    if (m.type === 'init') { if (m.desktop.displays?.length) desktop = m.desktop; initialized = true; readyResolve(); }
    if (m.type === 'native-audio') {
      const w = windows.get(m.window);
      if (!w || w.isControls) return;
      const event = { sender: w.webContents };
      const report = value => ipcMain.emit('beat-update', event, value);
      audio?.dispose();
      if (m.enabled) {
        const { NativeBeatInput } = require('./native-beat-input');
        audio = new NativeBeatInput(report, () => handlers.get('beat-settings-get')(event));
        report({ enabled: true, ...handlers.get('beat-settings-get')(event) });
      } else { audio = null; report({ enabled: false, ...handlers.get('beat-settings-get')(event) }); }
    }
    if (m.type === 'native-beat') audio?.push(m);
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
      const allowed = w.isControls ? new Set(['controls-get', 'controls-action']) : new Set(['media-source','media-poster','media-tool','library','startup-get','startup-set','app-updates','beat-settings-get','beat-settings-set','beat-enabled-get','beat-enabled-set','library-configure','library-delete','library-rename','library-import-media','library-modal','add-folder','spawn','stage','workshop-search','workshop-item','workshop-open','download-item','workshop-upload']);
      if (!allowed.has(m.channel)) throw new Error('This window cannot perform that action.');
      try {
        if (m.invoke) { const fn = handlers.get(m.channel); if (!fn) throw new Error('Unknown action.'); const value = await fn(event, ...(m.args || [])); send({ type: 'result', window: w.id, id: m.id, value }); }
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
    super(); this.isControls = options.frame === false; this.id = ++next; this.options = options; this.bounds = { x: options.x || 80, y: options.y || 80, width: options.width, height: options.height }; this.visible = options.show !== false; this.focused = this.visible; this.destroyed = false; this.hwnd = '0'; windows.set(this.id, this);
    this.webContents = new EventEmitter();
    Object.assign(this.webContents, { send: (channel, value) => command('event', { window: this.id, channel, value }), isDestroyed: () => this.destroyed });
    this.created = request('create', { window: this.id, options }).then(state => { Object.assign(this, state); });
  }
  async load() { await this.created; const loaded = new Promise(resolve => this.loaded = resolve); await request('navigate', { window: this.id }); return loaded; }
  isDestroyed() { return this.destroyed; } isVisible() { return this.visible; } isMinimized() { return !!this.minimized; } isFocused() { return !!this.focused; }
  getBounds() { return this.bounds; }
  getNativeWindowHandle() { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(this.hwnd)); return b; }
  show() { this.visible = true; command('show', { window: this.id }); } hide() { this.visible = false; command('hide', { window: this.id }); }
  restore() { command('restore', { window: this.id }); } focus() { command('focus', { window: this.id }); }
  close() { if (!this.destroyed) command('close', { window: this.id }); }
  setAlwaysOnTop(value) { command('topmost', { window: this.id, value }); }
  moveTop() { command('raise', { window: this.id }); }
  static fromWebContents(contents) { return [...windows.values()].find(w => w.webContents === contents); }
}
const app = new EventEmitter();
Object.assign(app, {
  isReady: () => initialized, whenReady: () => ready,
  getPath(name) {
    const os = require('node:os');
    const appData = process.env.APPDATA || (process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'));
    return { userData: process.env.DANCEDECK_DATA || path.join(appData, 'Dance Deck'), appData, temp: os.tmpdir() }[name];
  },
  quit() { const event = { prevented: false, preventDefault() { this.prevented = true; } }; app.emit('before-quit', event); if (event.prevented) return; app.emit('will-quit'); command('exit'); setTimeout(() => process.exit(0), 1800).unref(); }
});
function nearest(rect) { return desktop.displays.reduce((best, d) => { const cx = rect.x + (rect.width || 0) / 2, cy = rect.y + (rect.height || 0) / 2; const distance = r => Math.max(r.x - cx, 0, cx - r.x - r.width) ** 2 + Math.max(r.y - cy, 0, cy - r.y - r.height) ** 2; return distance(d.bounds) < distance(best.bounds) ? d : best; }); }
// Host and native overlays both use physical screen coordinates (PerMonitorV2).
const screen = { getCursorScreenPoint: () => desktop.cursor, getAllDisplays: () => desktop.displays, getDisplayNearestPoint: nearest, getDisplayMatching: nearest, dipToScreenRect: (_, b) => b, screenToDipRect: (_, b) => b };
let trayInstance;
class Tray { constructor() { trayInstance = this; } setToolTip() {} on(event, fn) { if (event === 'click') this.open = fn; } setContextMenu(menu) { this.menu = menu; command('tray', { items: menu.map(({ label, type }) => ({ label, type })) }); } destroy() {} }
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
module.exports = { app, BrowserWindow, ipcMain, screen, Tray, Menu: { buildFromTemplate: v => v }, dialog, shell };
