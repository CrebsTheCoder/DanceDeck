/* Chromium composites disposal/blending correctly. Cache scaled frames within a
   4 MB budget per player; dispose inactive previews to release decoder memory. */
class AnimationPlayer {
  constructor(host, url, format, { fps = 0, maxSize = 300, mediaInfo = {}, libraryPreview = false } = {}) {
    if (['mp4', 'webm', 'm4v'].includes((format || '').toLowerCase())) return new VideoAnimationPlayer(host, url, format, { fps, maxSize, mediaInfo, libraryPreview });
    this.host = host; this.url = url; this.format = (format || '').toLowerCase();
    this.fps = fps; this.maxSize = maxSize; this.cache = new Map(); this.bytes = 0;
    this.active = false; this.disposed = false; this.index = 0;
    this.timelineEpoch = null; this.generation = 0; this.lastFrameIndex = -1;
    this.smartBeats = null;
    this.canvas = document.createElement('canvas'); this.canvas.setAttribute('aria-label', 'Animation');
    this.host.append(this.canvas); this.ctx = this.canvas.getContext('2d');
  }
  async init() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      try {
        if (!globalThis.ImageDecoder) throw new Error('Decoder unavailable');
        const type = { gif: 'image/gif', apng: 'image/png', png: 'image/png', webp: 'image/webp' }[this.format];
        if (!type || !await ImageDecoder.isTypeSupported(type)) throw new Error('Unsupported decoder');
        const response = await fetch(this.url);
        if (!response.ok) throw new Error('Asset unavailable');
        const data = await response.arrayBuffer();
        if (this.disposed) return;
        this.decoder = new ImageDecoder({ data, type, preferAnimation: true });
        await this.decoder.completed; await this.decoder.tracks.ready;
        if (this.disposed) return;
        this.frames = this.decoder.tracks.selectedTrack.frameCount;
        this.host.dispatchEvent(new CustomEvent('animation-info', { detail: { frames: this.frames, fps: this.frames > 1 ? this.fps : 0, format: this.frames > 1 && ['png', 'apng'].includes(this.format) ? 'APNG' : this.format.toUpperCase() } }));
        const frame = await this.frame(0);
        this.nativeFrameDuration = frame?.duration || 33.333;
        if (!this.disposed) this.draw(frame);
      } catch (error) {
        this.error = error.message;
        if (this.disposed) return;
        this.decoder?.close(); this.decoder = null;
        const img = new Image(); img.src = this.url; img.alt = 'Animation';
        this.canvas.replaceWith(img); this.fallback = img;
        this.host.title = 'Native playback (custom FPS unavailable for this format)';
      }
    })();
    return this.ready;
  }
  async frame(index) {
    if (this.cache.has(index)) return this.cache.get(index);
    const result = await this.decoder.decode({ frameIndex: index, completeFramesOnly: true });
    const image = result.image;
    try {
      const scale = Math.min(1, this.maxSize / Math.max(image.displayWidth, image.displayHeight));
      const width = Math.max(1, Math.round(image.displayWidth * scale)), height = Math.max(1, Math.round(image.displayHeight * scale));
      const bitmap = await createImageBitmap(image, { resizeWidth: width, resizeHeight: height });
      if (this.disposed) { bitmap.close(); return null; }
      const frame = { bitmap, duration: Math.max(10, (image.duration || 100000) / 1000), bytes: width * height * 4 };
      while (this.bytes + frame.bytes > 4 * 1024 * 1024 && this.cache.size) {
        const key = this.cache.keys().next().value, old = this.cache.get(key);
        old.bitmap.close(); this.bytes -= old.bytes; this.cache.delete(key);
      }
      this.cache.set(index, frame); this.bytes += frame.bytes; return frame;
    } finally { image.close(); }
  }
  draw(frame) {
    if (!frame || this.disposed) return;
    if (this.canvas.width !== frame.bitmap.width || this.canvas.height !== frame.bitmap.height) {
      this.canvas.width = frame.bitmap.width; this.canvas.height = frame.bitmap.height;
    }
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.drawImage(frame.bitmap, 0, 0);
    if (this.onFrame) this.onFrame(frame.bitmap);
  }
  async start() {
    if (this.disposed || this.active) return;
    this.active = true; await this.init();
    if (!this.active || this.disposed || !this.decoder || this.frames <= 1) return;
    this.deadline = performance.now(); this.schedule();
  }
  schedule() {
    if (this.raf || this.inFlight || !this.active || this.disposed) return;
    this.raf = requestAnimationFrame(now => {
      this.raf = null;
      if (!this.active || this.disposed) return;
      if (now < this.deadline) { this.schedule(); return; }
      const smart = this.beatState?.enabled && (this.beatState.bpm > 0 || this.beatState.rhythmActive);
      let smartPosition;
      if (smart) {
        this.beatClock ||= new BeatPlaybackClock();
        const frameDuration = this.fps > 0 ? 1000 / this.fps : this.nativeFrameDuration || 33.333;
        const clock = this.beatClock.update(now, frameDuration * this.frames, this.beatState, this.index / this.frames);
        this.smartBeats = clock.beats; smartPosition = clock.position;
      }
      const shared = !this.beatState?.enabled && this.timelineEpoch !== null && this.fps > 0;
      const frameIndex = smart ? Math.floor(smartPosition * this.frames) % this.frames : shared ? Math.floor(Math.max(0, Date.now() - this.timelineEpoch) * this.fps / 1000) % this.frames : this.index;
      if ((shared || smart) && frameIndex === this.lastFrameIndex) { this.schedule(); return; }
      this.inFlight = true;
      const generation = this.generation;
      this.frame(frameIndex).then(frame => {
        if (!this.active || this.disposed || generation !== this.generation) return;
        this.draw(frame);
        this.lastFrameIndex = frameIndex;
        const interval = smart ? 1000 / 60 : this.fps ? 1000 / this.fps : frame.duration;
        this.deadline = Math.max(this.deadline + interval, performance.now() - interval);
        this.index = (frameIndex + 1) % this.frames;
      }).catch(() => { this.active = false; }).finally(() => { this.inFlight = false; this.schedule(); });
    });
  }
  setFPS(fps) { this.fps = fps; this.generation++; this.lastFrameIndex = -1; this.deadline = performance.now(); }
  setBeat(state) { const wasActive = !!(this.beatState?.enabled && (this.beatState.bpm || this.beatState.rhythmActive)), active = !!(state.enabled && (state.bpm || state.rhythmActive)); if (!active) { this.smartBeats = null; this.beatClock = null; } this.beatState = state; if (wasActive !== active) this.deadline = performance.now(); }
  setTimeline(epoch) { this.timelineEpoch = epoch; this.generation++; this.lastFrameIndex = -1; this.deadline = performance.now(); if (epoch !== null) this.index = 0; }
  pause() { this.active = false; cancelAnimationFrame(this.raf); this.raf = null; }
  destroy() {
    this.disposed = true; this.pause();
    for (const frame of this.cache.values()) frame.bitmap.close();
    this.cache.clear(); this.bytes = 0; this.decoder?.close(); this.decoder = null; this.fallback?.remove(); this.canvas.width = this.canvas.height = 1; this.canvas.remove();
  }
}
class VideoAnimationPlayer {
  constructor(host, url, format, { fps = 0, maxSize = 300, mediaInfo = {}, libraryPreview = false } = {}) {
    this.mediaInfo = mediaInfo; this.baseFPS = mediaInfo.baseFPS || 0;
    this.host = host; this.fps = fps; this.maxSize = maxSize; this.format = format.toUpperCase();
    this.timelineEpoch = null; this.active = false; this.disposed = false; this.index = 0;
    this.video = document.createElement('video'); this.video.crossOrigin = 'anonymous'; this.video.muted = true; this.video.loop = true; this.video.playsInline = true; this.video.preload = libraryPreview ? 'auto' : 'metadata'; this.video.src = url;
    // Display decoded frames directly through Chromium's compositor. No full-size
    // canvas copies or JavaScript frame cache are needed for video playback.
    this.video.setAttribute('aria-label', 'Video animation');
    if (mediaInfo.packedAlpha) this.presenter = new GPUVideoPresenter(host, this.video);
    else host.append(this.video);
    if (libraryPreview) this.video.hidden = true;
  }
  async init() {
    if (!this.ready) this.ready = new Promise((resolve, reject) => {
      const finish = () => {
        this.video.removeEventListener('loadeddata', loaded);
        this.video.removeEventListener('error', failed);
        this.finishLoading = null;
      };
      const failed = () => { finish(); reject(new Error('This video codec could not be played.')); };
      const loaded = () => {
        finish();
        if (this.disposed) { resolve(); return; }
        this.frames = this.mediaInfo.frameCount || Infinity;
        this.host.dispatchEvent(new CustomEvent('animation-info', { detail: { format: this.mediaInfo.originalFormat || this.format, sourceTiming: this.mediaInfo.sourceTiming, frames: this.frames } })); resolve();
      };
      this.video.addEventListener('loadeddata', loaded, { once: true });
      this.video.addEventListener('error', failed, { once: true });
      this.finishLoading = () => { finish(); resolve(); };
      if (this.video.error) failed();
      else if (this.video.readyState >= 2) loaded();
    });
    return this.ready;
  }
  async start() {
    if (this.active || this.disposed) return; this.active = true;
    try { await this.init(); if (!this.active || this.disposed) return; this.deadline = performance.now(); this.video.playbackRate = this.normalRate(); this.schedule(); this.scheduleFrame(); await this.video.play(); if (!this.disposed) this.video.hidden = false; }
    catch (error) { if (this.disposed) return; this.error = error.message; this.host.title = error.message; this.active = false; }
  }
  scheduleFrame() {
    if (!this.active || this.disposed || this.frameCallback != null) return;
    this.frameCallback = this.video.requestVideoFrameCallback(() => {
      this.frameCallback = null;
      if (!this.active || this.disposed) return;
      this.presenter?.draw(); this.onFrame?.(this.presenter?.canvas || this.video); this.index++; this.lastFrameIndex = this.index;
      if (this.frames === 1) { this.pause(); return; }
      this.scheduleFrame();
    });
  }
  schedule() {
    if (!this.active || this.disposed || this.raf || (!(this.beatState?.enabled && (this.beatState.bpm || this.beatState.rhythmActive)) && this.timelineEpoch === null)) return;
    this.raf = requestAnimationFrame(now => {
      this.raf = null; if (!this.active || this.disposed) return;
      if (now >= this.deadline && this.video.readyState >= 2) {
        if (this.beatState?.enabled && (this.beatState.bpm || this.beatState.rhythmActive) && Number.isFinite(this.video.duration) && this.video.duration > 0) {
          this.beatClock ||= new BeatPlaybackClock();
          const loopDuration = this.video.duration * 1000 / this.normalRate();
          const clock = this.beatClock.update(now, loopDuration, this.beatState, this.video.currentTime / this.video.duration);
          this.smartBeats = clock.beats;
          this.video.playbackRate = Math.max(.1, Math.min(16, clock.rate * this.video.duration));
        } else if (!this.beatState?.enabled && this.timelineEpoch !== null && Number.isFinite(this.video.duration) && this.video.duration > 0) {
          const desired = Math.max(0, Date.now() - this.timelineEpoch) / 1000 * this.normalRate() % this.video.duration;
          const delta = Math.abs(this.video.currentTime - desired);
          const error = ((desired - this.video.currentTime + this.video.duration * 1.5) % this.video.duration) - this.video.duration / 2;
          // Small clock drift is corrected with rate, avoiding repeated decoder seeks.
          if ((this.alignTimeline || Math.min(delta, this.video.duration - delta) > .75) && !this.video.seeking) {
            this.video.currentTime = desired; this.alignTimeline = false;
          } else this.video.playbackRate = this.normalRate() * Math.max(.97, Math.min(1.03, 1 + error * .1));
        }
        const interval = 1000 / 60; this.deadline = Math.max(this.deadline + interval, now);
      }
      this.schedule();
    });
  }
  async setSource(media) {
    if (this.disposed) return;
    const wasActive = this.active, phase = this.video.duration > 0 ? this.video.currentTime / this.video.duration : 0;
    this.pause(); this.finishLoading?.(); this.error = null; this.ready = null; this.mediaInfo = media; this.baseFPS = media.baseFPS || 0;
    this.video.src = media.url; this.video.load(); await this.init();
    if (this.disposed) return;
    if (Number.isFinite(this.video.duration)) this.video.currentTime = phase * this.video.duration;
    if (wasActive) await this.start();
  }
  normalRate() { return this.baseFPS && this.fps ? Math.max(.1, Math.min(16, this.fps / this.baseFPS)) : 1; }
  setFPS(fps) { this.fps = fps; if (!(this.beatState?.enabled && (this.beatState.bpm || this.beatState.rhythmActive))) this.video.playbackRate = this.normalRate(); this.deadline = performance.now(); }
  setBeat(state) { this.beatState = state; if (!state.enabled || (!state.bpm && !state.rhythmActive)) { this.video.playbackRate = this.normalRate(); this.smartBeats = null; this.beatClock = null; } this.schedule(); }
  setTimeline(epoch) { this.alignTimeline = epoch !== this.timelineEpoch; this.timelineEpoch = epoch; if (epoch === null) this.video.playbackRate = this.normalRate(); this.schedule(); }
  pause() { this.active = false; cancelAnimationFrame(this.raf); this.raf = null; if (this.frameCallback != null) this.video.cancelVideoFrameCallback(this.frameCallback); this.frameCallback = null; this.video.pause(); }
  destroy() { this.disposed = true; this.pause(); this.finishLoading?.(); this.video.removeAttribute('src'); this.video.load(); this.presenter?.destroy(); this.video.remove(); }
}
globalThis.AnimationPlayer = AnimationPlayer;

