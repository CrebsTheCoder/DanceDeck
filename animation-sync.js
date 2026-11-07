class AnimationSync {
  constructor(now = Date.now) { this.now = now; this.epoch = now(); this.fps = 30; this.members = new Set(); }
  has(actor) { return !!actor && this.members.has(actor); }
  stateFor(actor) { return { enabled: this.has(actor), epoch: this.epoch, fps: this.fps }; }
  send(actor) { actor.webContents.send('timeline', this.stateFor(actor)); }
  set(actor, enabled, { preserveFPS = false } = {}) {
    if (!actor || actor.isDestroyed()) return;
    if (enabled === this.has(actor)) return;
    if (enabled) {
      if (!this.members.size) {
        this.epoch = Math.max(this.now(), this.epoch + 1);
        if (!preserveFPS) this.fps = Math.max(1, Math.min(120, Math.round(actor.fps || actor.nativeFPS || this.fps)));
      }
      this.members.add(actor);
    } else this.members.delete(actor);
    actor.animationSync = enabled; this.send(actor);
  }
  remove(actor) { this.members.delete(actor); }
  setFPS(actor, fps) {
    actor.fps = fps;
    if (this.has(actor)) { actor.webContents.send('fps', fps); this.fps = fps; for (const member of this.members) this.send(member); }
    else actor.webContents.send('fps', fps);
  }
  restart(actor) {
    if (!actor || actor.isDestroyed()) return;
    if (this.has(actor)) { this.epoch = Math.max(this.now(), this.epoch + 1); for (const member of this.members) this.send(member); }
    else actor.webContents.send('restart');
  }
}
module.exports = { AnimationSync };
