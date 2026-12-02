const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path');

class NativeRenderer extends EventEmitter {
  constructor({ executable, ffmpeg, toPixels, toDips }) {
    super(); Object.assign(this, { executable, ffmpeg, toPixels, toDips });
    this.windows = new Map(); this.child = null; this.starting = null; this.protected = []; this.snapEnabled = true;
  }
  start() {
    clearTimeout(this.idleTimer);
    if (this.stopping) return this.stopping.then(() => this.start());
    if (this.starting) return this.starting;
    this.starting = new Promise((resolve, reject) => {
      const child = this.child = spawn(this.executable, [this.ffmpeg], { cwd: path.dirname(this.executable), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let errors = ''; const timeout = setTimeout(() => { child.kill(); reject(new Error('The native renderer did not start.')); }, 15000);
      child.stderr.on('data', data => { errors = (errors + data).slice(-2000); });
      child.stdin.on('error', () => {});
      readline.createInterface({ input: child.stdout }).on('line', line => {
        let message; try { message = JSON.parse(line); } catch { return; }
        if (message.type === 'host-ready') { clearTimeout(timeout); this.send({ op: 'snap-settings', enabled: this.snapEnabled }); resolve(); this.send({ op: 'protect', handles: this.protected }); }
        if (message.type === 'fatal') { clearTimeout(timeout); reject(new Error(message.message)); this.emit('failure', message.message); }
        const window = this.windows.get(message.id);
        if (window) window.receive(message);
      });
      child.on('error', error => { clearTimeout(timeout); this.child = null; this.starting = null; reject(error); this.resolveStopped?.(); this.stopping = null; });
      child.on('exit', () => {
        clearTimeout(timeout); reject(new Error(errors || 'The native renderer stopped.'));
        this.child = null; this.starting = null; this.resolveStopped?.(); this.stopping = null;
        for (const window of [...this.windows.values()].filter(window => window.hostChild === child)) window.fail(new Error(errors || 'The native renderer stopped.'));
      });
    });
    return this.starting;
  }
  send(command) { if (this.child?.stdin.writable) this.child.stdin.write(JSON.stringify(command) + '\n'); }
  create(id, file, bounds) { clearTimeout(this.idleTimer); const window = new NativeDancer(this, id, file, bounds); this.windows.set(id, window); return window; }
  protect(windows) {
    this.protected = windows.filter(w => w && !w.isDestroyed() && w.isVisible()).map(w => w.getNativeWindowHandle().readBigUInt64LE().toString());
    this.send({ op: 'protect', handles: this.protected });
  }
  close() {
    clearTimeout(this.idleTimer);
    if (this.stopping) return this.stopping;
    const child = this.child; if (!child) return Promise.resolve();
    this.stopping = new Promise(resolve => { this.resolveStopped = resolve; });
    this.send({ op: 'quit' }); const timer = setTimeout(() => child.kill(), 1500); timer.unref();
    return this.stopping;
  }
  idle() { clearTimeout(this.idleTimer); this.idleTimer = setTimeout(() => { if (!this.windows.size) this.close(); }, 5000); this.idleTimer.unref(); }
}

class NativeDancer extends EventEmitter {
  constructor(host, id, file, bounds) {
    super(); Object.assign(this, { host, id, file, bounds: { ...bounds }, isNative: true, destroyed: false, visible: false, hwnd: '0' });
    this.webContents = { send: (channel, value) => {
      const base = { id: this.id };
      if (channel === 'fps') this.host.send({ ...base, op: 'fps', value });
      else if (channel === 'locked') this.host.send({ ...base, op: 'locked', value });
      else if (channel === 'flip') this.host.send({ ...base, op: 'flip', ...value });
      else if (channel === 'beat-state') this.host.send({ ...base, op: 'beat', ...value });
      else if (channel === 'restart') this.host.send({ ...base, op: 'restart' });
      else if (channel === 'timeline') this.host.send({ ...base, op: 'timeline', ...value });
    } };
  }
  async open() {
    await this.host.start(); this.hostChild = this.host.child;
    return new Promise((resolve, reject) => {
      this.resolveReady = resolve; this.rejectReady = reject;
      this.readyTimer = setTimeout(() => { this.host.send({ op: 'close', id: this.id }); this.fail(new Error('The animation decoder did not produce a frame.')); }, 20000);
      this.host.send({ op: 'add', id: this.id, file: this.file, timingFile: this.timingFile, inputCodec: this.inputCodec, hidden: process.env.DANCEDECK_NATIVE_TEST_HIDDEN === '1', ...this.host.toPixels(this.bounds) });
    });
  }
  receive(message) {
    if (message.type === 'ready') { clearTimeout(this.readyTimer); this.hwnd = message.hwnd; this.backend = message.backend; this.originalSize = Math.max(message.originalWidth || message.width, message.originalHeight || message.height); this.nativeFPS = message.fps; this.nativeFrameCount = message.frameCount; this.resolveReady?.(message); }
    else if (message.type === 'bounds') { this.bounds = this.host.toDips(message); this.targetSize = this.bounds.width; this.emit('move'); this.emit('moved', message.final === true); }
    else if (message.type === 'aligned') this.emit('aligned', message);
    else if (message.type === 'menu') this.emit('menu');
    else if (message.type === 'stats' || message.type === 'capture') this.emit(message.type, message);
    else if (message.type === 'closed') this.finish();
    else if (message.type === 'error') this.fail(new Error(message.message));
  }
  fail(error) { clearTimeout(this.readyTimer); this.rejectReady?.(error); this.emit('render-error', error); this.finish(); }
  finish() { if (this.destroyed) return; this.destroyed = true; this.visible = false; this.host.windows.delete(this.id); this.host.idle?.(); this.emit('closed'); }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible && !this.destroyed; }
  getBounds() { return { ...this.bounds }; }
  align(target, mode) {
    return new Promise((resolve, reject) => {
      const done = message => { clearTimeout(timer); message.error ? reject(new Error(message.error)) : resolve(); };
      const timer = setTimeout(() => { this.removeListener('aligned', done); reject(new Error('Alignment timed out. Try again.')); }, 5000);
      this.once('aligned', done); this.host.send({ op: 'align', id: this.id, target, mode });
    });
  }
  getSize() { return [this.bounds.width, this.bounds.height]; }
  getPosition() { return [this.bounds.x, this.bounds.y]; }
  setBounds(bounds) { this.bounds = { ...bounds }; this.host.send({ op: 'bounds', id: this.id, ...this.host.toPixels(bounds) }); this.emit('resize'); }
  setOpacity(value) { this.host.send({ op: 'opacity', id: this.id, value }); }
  setAlwaysOnTop() {} // Native windows are topmost; raising is ordered with protected UI windows.
  moveTop() { this.host.send({ op: 'raise', id: this.id }); }
  setIgnoreMouseEvents() {} // Native hit testing checks source alpha on demand.
  showInactive() { this.visible = true; this.host.send({ op: 'show', id: this.id }); }
  getNativeWindowHandle() { const handle = Buffer.alloc(8); handle.writeBigUInt64LE(BigInt(this.hwnd)); return handle; }
  close() { if (!this.destroyed) this.host.send({ op: 'close', id: this.id }); }
  destroy() { this.close(); }
}
module.exports = { NativeRenderer, NativeDancer };
