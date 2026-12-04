const { callRust, callRustWithProgress } = require('./rust-services');

class MediaTools {
  constructor(root) {
    this.root = root;
    this.jobs = new Set();
  }

  status() {
    return callRust('media-status', this.root);
  }

  request(channel, report, ...args) {
    const job = callRustWithProgress(channel, report, this.root, ...args);
    this.jobs.add(job);
    job.finally(() => this.jobs.delete(job)).catch(() => {});
    return job;
  }

  setupModel(id, report) {
    return this.request('media-setup', report, id);
  }

  updateDownloader(report) {
    return this.request('media-update', report);
  }

  async download(link, downloadsPath, report) {
    return this.request('media-download', report, link, await downloadsPath());
  }

  async removeBackground(input, downloadsPath, report) {
    return this.request('media-background', report, input, await downloadsPath());
  }

  cancel(tool) {
    return callRust('media-cancel', this.root, tool).catch(console.error);
  }

  async stop() {
    await Promise.allSettled([this.cancel('background'), this.cancel('download'), ...this.jobs]);
  }
}

module.exports = { MediaTools };
