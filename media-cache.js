const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { webmAlphaCodec } = require('./video-background');
class MediaCache {
  constructor(root, { cores = os.availableParallelism(), memory = os.totalmem() } = {}) {
    this.root = root; this.jobs = new Map(); this.queue = []; this.previewControllers = new Set();
    // Two small jobs may overlap; a high-resolution job owns the memory budget.
    this.capacity = cores >= 6 && memory >= 8 * 1024 ** 3 ? 2 : 1;
    this.threads = Math.max(1, Math.min(6, Math.floor(Math.max(1, cores - 2) / this.capacity)));
    this.activeCost = 0;
  }
  enqueue(key, priority, task, cost = 1) {
    if (this.jobs.has(key)) return this.jobs.get(key);
    const job = new Promise((resolve, reject) => {
      this.queue.push({ priority, task, resolve, reject, cost: Math.min(cost, this.capacity) });
      this.queue.sort((a, b) => a.priority - b.priority);
    });
    this.jobs.set(key, job);
    job.finally(() => this.jobs.delete(key)).catch(() => {});
    this.drain(); return job;
  }
  drain() {
    while (this.queue.length && this.activeCost + this.queue[0].cost <= this.capacity) {
      const job = this.queue.shift(); this.activeCost += job.cost;
      Promise.resolve().then(job.task).then(job.resolve, job.reject).finally(() => {
        this.activeCost -= job.cost; this.drain();
      });
    }
  }
  cancelPreviews() {
    const pending = this.queue.filter(job => job.priority === 2);
    this.queue = this.queue.filter(job => job.priority !== 2);
    for (const job of pending) job.reject(new Error('Preview paused.'));
    for (const controller of this.previewControllers) controller.abort();
  }
  async key(file, suffix) { const stat = await fs.stat(file); return crypto.createHash('sha256').update(`${file.toLowerCase()}|${stat.size}|${stat.mtimeMs}|v1|${suffix}`).digest('hex'); }
  async run(args, onProgress, totalFrames = 0, signal) {
    if (signal?.aborted) throw new Error('Preview paused.');
    let exe = require('ffmpeg-static'); if (exe.includes('app.asar')) exe = exe.replace('app.asar', 'app.asar.unpacked');
    return new Promise((resolve, reject) => {
      const child = spawn(exe, ['-hide_banner', '-loglevel', 'info', '-nostdin', '-y', '-threads', '1', '-filter_threads', '1', '-filter_complex_threads', '1', ...args], { windowsHide: true });
      const abort = () => child.kill(); signal?.addEventListener('abort', abort, { once: true });
      let errors = '', progress = '', duration = 0, sourceFPS = 0; const timeout = setTimeout(() => { child.kill(); reject(new Error('Animation preparation timed out.')); }, 300000);
      child.stdout.on('data', chunk => { progress = (progress + chunk).slice(-16000); const times = [...progress.matchAll(/^out_time_us=(\d+)/gm)]; const frames = [...progress.matchAll(/^frame=(\d+)/gm)]; if (totalFrames && frames.length) onProgress?.(Math.min(.98, Number(frames.at(-1)[1]) / totalFrames)); else if (duration && times.length) onProgress?.(Math.min(.98, Number(times.at(-1)[1]) / 1000000 / duration)); });
      child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); sourceFPS ||= Number(errors.match(/, ([\d.]+) fps/)?.[1]) || 0; const match = errors.match(/Duration: (\d+):(\d+):([\d.]+)/); if (match) duration = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]); });
      child.on('error', error => { clearTimeout(timeout); reject(error); });
      child.on('close', code => { clearTimeout(timeout); signal?.removeEventListener('abort', abort); code === 0 ? resolve(progress + `\nsource_duration=${duration}\nsource_fps=${sourceFPS}\n`) : reject(new Error(signal?.aborted ? 'Preview paused.' : `Could not prepare this animation. ${errors.slice(-200)}`)); });
    });
  }
  async poster(file) {
    const key = await this.key(file, path.extname(file).toLowerCase() === '.webm' ? 'poster256-webm-alpha' : 'poster256'), target = path.join(this.root, key + '.png');
    if (await fs.stat(target).catch(() => null)) return target;
    return this.enqueue(key, 1, async () => {
      await fs.mkdir(this.root, { recursive: true }); const temporary = target + '.part';
      try { const codec = await webmAlphaCodec(file); await this.run([...(codec ? ['-c:v', codec] : []), '-i', file, '-frames:v', '1', '-vf', 'scale=256:256:force_original_aspect_ratio=decrease', '-threads', '1', '-c:v', 'png', '-f', 'image2', temporary]); await fs.rename(temporary, target); return target; }
      catch (error) { await fs.unlink(temporary).catch(() => {}); throw error; }
    });
  }
  async playback(file, preview = false, requestedEdge = 4096) {
    const extension = path.extname(file).toLowerCase();
    if (['.mp4', '.webm', '.m4v'].includes(extension)) return { file, format: extension.slice(1), originalFormat: extension.slice(1).toUpperCase(), frameCount: 0, baseFPS: 0 };
    const edge = preview ? 320 : Math.max(384, Math.min(4096, Math.ceil(requestedEdge)));
    const key = await this.key(file, `alpha-v6-fast-${edge}`), target = path.join(this.root, key + '.webm'), metadataPath = path.join(this.root, key + '.json');
    const cached = await fs.readFile(metadataPath, 'utf8').then(JSON.parse).catch(() => null);
    if (cached && await fs.stat(target).catch(() => null)) return { ...cached, file: target };
    // Hovering across cards must not enqueue dozens of expensive conversions.
    if (preview && this.queue.filter(job => job.priority === 2).length >= 8 && !this.jobs.has(key)) return null;
    const controller = preview ? new AbortController() : null;
    if (controller) this.previewControllers.add(controller);
    try { return await this.enqueue(key, preview ? 2 : 0, async () => {
      await fs.mkdir(this.root, { recursive: true }); const temporary = target + '.part';
      try {
        let totalFrames = 0;
        if (['.png', '.apng'].includes(extension)) {
          const handle = await fs.open(file, 'r');
          try {
            const header = Buffer.alloc(65536); const { bytesRead } = await handle.read(header, 0, header.length, 0);
            for (let offset = 8; offset + 12 <= bytesRead;) {
              const length = header.readUInt32BE(offset);
              if (header.toString('ascii', offset + 4, offset + 8) === 'acTL' && length === 8 && offset + 16 <= bytesRead) { totalFrames = header.readUInt32BE(offset + 8); break; }
              offset += length + 12;
            }
          } finally { await handle.close(); }
        }
        if (!preview) this.onProgress?.(file, .03);
        // Desktop keeps full colour resolution and a separate alpha plane.
        // Packing alpha beside RGB avoids the colour subsampling required by WebM alpha.
        const filters = preview
          ? ['-vf', 'scale=320:320:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,format=yuva420p']
          : ['-filter_complex', `[0:v]scale=w='min(${edge},iw)':h='min(${edge},ih)':force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,split[c][a];[c]format=yuv444p[rgb];[a]alphaextract,format=yuv444p[mask];[rgb][mask]hstack=inputs=2,setsar=1[out]`, '-map', '[out]'];
        const output = await this.run(['-i', file, '-an', ...filters, '-c:v', 'libvpx-vp9', '-b:v', '0', '-lossless', '0', '-crf', preview ? '30' : '12', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-tile-columns', edge > 768 && this.threads >= 4 ? '1' : '0', '-threads', String(this.threads), '-lag-in-frames', '0', '-auto-alt-ref', '0', '-fps_mode', 'passthrough', '-progress', 'pipe:1', '-f', 'webm', temporary], value => { if (!preview) this.onProgress?.(file, value); }, totalFrames, controller?.signal);
        const frameCount = Number([...output.matchAll(/^frame=(\d+)/gm)].at(-1)?.[1] || 1);
        const sourceFPS = Number(output.match(/^source_fps=([\d.]+)/m)?.[1]) || 0;
        const duration = Number(output.match(/^source_duration=([\d.]+)/m)?.[1]) || Number([...output.matchAll(/^out_time_us=(\d+)/gm)].at(-1)?.[1] || 0) / 1000000 + (sourceFPS ? 1 / sourceFPS : 0);
        const metadata = { packedAlpha: !preview, format: 'webm', originalFormat: extension === '.png' && frameCount > 1 ? 'APNG' : extension.slice(1).toUpperCase(), frameCount, baseFPS: duration > 0 ? frameCount / duration : 0 };
        await fs.rename(temporary, target); await fs.writeFile(metadataPath, JSON.stringify(metadata)); return { ...metadata, file: target };
      } catch (error) { await fs.unlink(temporary).catch(() => {}); throw error; }
    }, edge > 768 ? 2 : 1); } finally { if (controller) this.previewControllers.delete(controller); }
  }
}
module.exports = { MediaCache };
