const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { ffprobe, webmAlphaCodec } = require('./video-background');
const probe = promisify(execFile);
const videoExtensions = new Set(['.mp4', '.webm', '.m4v']);

async function probeFrameRate(file, signal) {
  const video = videoExtensions.has(path.extname(file).toLowerCase());
  const entries = video ? ['-show_entries', 'stream=avg_frame_rate'] : ['-show_packets', '-show_entries', 'packet=duration_time'];
  const { stdout } = await probe(ffprobe, [
    '-v', 'error', '-protocol_whitelist', 'file,pipe', '-select_streams', 'V:0',
    ...entries, '-of', 'json', '-i', file,
  ], { windowsHide: true, timeout: 8000, maxBuffer: 2 * 1024 * 1024, signal });
  const data = JSON.parse(stdout);
  if (video) {
    const [frames, seconds] = (data.streams?.[0]?.avg_frame_rate || '').split('/').map(Number);
    const rate = frames / seconds;
    return Number.isFinite(rate) && rate > 0 ? { rate, average: true } : null;
  }
  const durations = data.packets?.map(packet => Number(packet.duration_time)) || [];
  if (durations.length === 1) return { still: true };
  if (durations.length < 2 || durations.some(duration => !Number.isFinite(duration) || duration <= 0)) return null;
  const seconds = durations.reduce((sum, duration) => sum + duration, 0);
  return { rate: durations.length / seconds, average: durations.some(duration => Math.abs(duration - durations[0]) > .00001) };
}

async function webpFrameCount(file) {
  const bytes = await fs.readFile(file);
  let count = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4);
    if (bytes.toString('ascii', offset, offset + 4) === 'ANMF') count++;
    offset += 8 + size + (size % 2);
  }
  return count || 1;
}

class MediaCache {
  constructor(root, { cores = os.availableParallelism(), memory = os.totalmem() } = {}) {
    this.root = root; this.jobs = new Map(); this.queue = []; this.previewControllers = new Set();
    // Two small jobs may overlap; a high-resolution job owns the memory budget.
    this.capacity = cores >= 6 && memory >= 8 * 1024 ** 3 ? 2 : 1;
    this.threads = Math.max(1, Math.min(6, Math.floor(Math.max(1, cores - 2) / this.capacity)));
    this.activeCost = 0; this.previewGeneration = 0;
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
    this.previewGeneration++;
    const pending = this.queue.filter(job => job.priority > 0);
    this.queue = this.queue.filter(job => job.priority === 0);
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
    const generation = this.previewGeneration;
    const key = await this.key(file, path.extname(file).toLowerCase() === '.webm' ? 'poster256-webm-alpha' : 'poster256'), target = path.join(this.root, key + '.png');
    if (await fs.stat(target).catch(() => null)) return target;
    if (generation !== this.previewGeneration) throw new Error('Preview paused.');
    const controller = new AbortController();
    this.previewControllers.add(controller);
    try {
      return await this.enqueue(key, 1, async () => {
        await fs.mkdir(this.root, { recursive: true }); const temporary = target + '.part';
        try {
          const codec = await webmAlphaCodec(file);
          await this.run([...(codec ? ['-c:v', codec] : []), '-i', file, '-frames:v', '1', '-vf',
            'scale=256:256:force_original_aspect_ratio=decrease', '-threads', '1', '-c:v', 'png', '-f', 'image2', temporary],
          null, 0, controller.signal);
          await fs.rename(temporary, target);
          return target;
        } catch (error) { await fs.unlink(temporary).catch(() => {}); throw error; }
      });
    } finally { this.previewControllers.delete(controller); }
  }
  async preview(file, fps, edge = 176) {
    const generation = this.previewGeneration;
    const extension = path.extname(file).toLowerCase();
    // The bundled FFmpeg can only decode still WebP. The image element can also
    // play animated WebP originals.
    if (extension === '.webp') return { file, originalFormat: 'WEBP' };
    const speed = !videoExtensions.has(extension) && fps > 0 ? fps : 0;
    const sharper = edge === 256;
    const key = await this.key(file, sharper ? `library-webp-v3-256-${speed}` : `library-webp-v2-${speed}`);
    const target = path.join(this.root, key + '.webp');
    const metadataPath = path.join(this.root, key + '.json');
    const cached = await fs.readFile(metadataPath, 'utf8').then(JSON.parse).catch(() => null);
    if (cached && await fs.stat(target).catch(() => null)) return { ...cached, file: target };
    if (generation !== this.previewGeneration) throw new Error('Preview paused.');
    const controller = new AbortController();
    this.previewControllers.add(controller);
    try {
      return await this.enqueue(key, 2, async () => {
        const { signal } = controller;
        const sourceTiming = await probeFrameRate(file, signal).catch(() => null);
        if (signal.aborted) throw new Error('Preview paused.');
        const codec = await webmAlphaCodec(file);
        const filters = [
          `scale=w='min(${edge},iw)':h='min(${edge},ih)':force_original_aspect_ratio=decrease${sharper ? ':flags=lanczos' : ''}`,
          'setsar=1',
        ];
        if (speed && sourceTiming?.rate) filters.push(`setpts=PTS*${Math.max(.0625, Math.min(10, sourceTiming.rate / speed))}`);
        filters.push('fps=12:eof_action=pass', 'format=bgra');
        const temporary = target + '.part';
        await fs.mkdir(this.root, { recursive: true });
        try {
          // Bound decoded pixels per card, even for very long sources.
          await this.run([
            '-protocol_whitelist', 'file,pipe', ...(codec ? ['-c:v', codec] : []), '-i', file,
            '-map', '0:V:0', '-an', '-vf', filters.join(','), '-frames:v', '72',
            '-c:v', 'libwebp_anim', '-quality', sharper ? '82' : '68', '-compression_level', '3', '-threads', '1',
            '-loop', '0', '-f', 'webp', temporary,
          ], null, 0, signal);
          const frameCount = await webpFrameCount(temporary);
          const originalFormat = extension === '.png' && (sourceTiming?.rate || frameCount > 1) ? 'APNG' : extension.slice(1).toUpperCase();
          const metadata = { sourceTiming, originalFormat, frameCount };
          await fs.rename(temporary, target);
          await fs.writeFile(metadataPath, JSON.stringify(metadata));
          return { ...metadata, file: target };
        } catch (error) { await fs.unlink(temporary).catch(() => {}); throw error; }
      });
    } finally { this.previewControllers.delete(controller); }
  }
  async playback(file, requestedEdge = 4096) {
    const extension = path.extname(file).toLowerCase();
    if (videoExtensions.has(extension)) return { file, format: extension.slice(1), originalFormat: extension.slice(1).toUpperCase(), frameCount: 0, baseFPS: 0 };
    const edge = Math.max(384, Math.min(4096, Math.ceil(requestedEdge)));
    const key = await this.key(file, `alpha-v6-fast-${edge}`), target = path.join(this.root, key + '.webm'), metadataPath = path.join(this.root, key + '.json');
    const cached = await fs.readFile(metadataPath, 'utf8').then(JSON.parse).catch(() => null);
    if (cached && await fs.stat(target).catch(() => null)) return { ...cached, file: target };
    return this.enqueue(key, 0, async () => {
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
        this.onProgress?.(file, .03);
        // Desktop keeps full colour resolution and a separate alpha plane.
        // Packing alpha beside RGB avoids the colour subsampling required by WebM alpha.
        const filters = ['-filter_complex', `[0:v]scale=w='min(${edge},iw)':h='min(${edge},ih)':force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,split[c][a];[c]format=yuv444p[rgb];[a]alphaextract,format=yuv444p[mask];[rgb][mask]hstack=inputs=2,setsar=1[out]`, '-map', '[out]'];
        const output = await this.run(['-i', file, '-an', ...filters, '-c:v', 'libvpx-vp9', '-b:v', '0', '-lossless', '0', '-crf', '12', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-tile-columns', edge > 768 && this.threads >= 4 ? '1' : '0', '-threads', String(this.threads), '-lag-in-frames', '0', '-auto-alt-ref', '0', '-fps_mode', 'passthrough', '-progress', 'pipe:1', '-f', 'webm', temporary], value => this.onProgress?.(file, value), totalFrames);
        const frameCount = Number([...output.matchAll(/^frame=(\d+)/gm)].at(-1)?.[1] || 1);
        const sourceFPS = Number(output.match(/^source_fps=([\d.]+)/m)?.[1]) || 0;
        const duration = Number(output.match(/^source_duration=([\d.]+)/m)?.[1]) || Number([...output.matchAll(/^out_time_us=(\d+)/gm)].at(-1)?.[1] || 0) / 1000000 + (sourceFPS ? 1 / sourceFPS : 0);
        const metadata = { packedAlpha: true, format: 'webm', originalFormat: extension === '.png' && frameCount > 1 ? 'APNG' : extension.slice(1).toUpperCase(), frameCount, baseFPS: duration > 0 ? frameCount / duration : 0 };
        await fs.rename(temporary, target); await fs.writeFile(metadataPath, JSON.stringify(metadata)); return { ...metadata, file: target };
      } catch (error) { await fs.unlink(temporary).catch(() => {}); throw error; }
    }, edge > 768 ? 2 : 1);
  }
}
module.exports = { MediaCache };
