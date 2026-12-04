const { callRust, callRustWithProgress } = require('./rust-services');

class MediaCache {
  constructor(root) {
    this.root = root;
    this.generation = 0;
  }

  cancelPreviews() {
    callRust('cache-cancel', this.root, ++this.generation).catch(console.error);
  }

  poster(file) {
    return callRust('cache-poster', this.root, file, 0, 256, this.generation);
  }

  preview(file, fps, edge = 176) {
    return callRust('cache-preview', this.root, file, fps, edge, this.generation);
  }

  playback(file, edge = 4096) {
    return callRustWithProgress('cache-playback', progress => this.onProgress?.(file, progress),
      this.root, file, 0, Math.ceil(edge), this.generation);
  }

  codec(file) {
    return callRust('cache-codec', this.root, file);
  }
}

module.exports = { MediaCache };
