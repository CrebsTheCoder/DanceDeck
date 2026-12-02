const fs = require('node:fs/promises');
const { constants, createWriteStream } = require('node:fs');
const { execFile, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { ffprobe } = require('./video-background');

const ffmpeg = require('ffmpeg-static');
const models = new Map(Object.entries({
  general: {
    name: 'BiRefNet Lite', file: 'birefnet-lite-512.onnx',
    url: 'https://huggingface.co/studioludens/birefnet-lite-512/resolve/962e67969ec6acec9c19fab76acee4f5e22e990c/onnx/model.onnx?download=true',
    sha256: '1cb0fb360dadd15af77c639085d77a9df67db0c64315560c3de005f676345ac2',
    size: 191877254,
  },
  ben2: {
    name: 'BEN2', file: 'ben2-base.onnx',
    url: 'https://huggingface.co/PramaLLC/BEN2/resolve/e48a20765fb421d19dcdb0bf3cc61e802ca5ec8f/BEN2_Base.onnx?download=true',
    sha256: '22cea62108ff53b7ccc20f7a008bf30494228d84b1687f29ecbe76936a998101',
    size: 222932053,
  },
  anime: {
    name: 'IS-Net Anime', file: 'isnet-anime-1024.onnx',
    url: 'https://huggingface.co/skytnt/anime-seg/resolve/976cbb9ba61600e0993d1ee2a8a247ae05d183ee/isnetis.onnx?download=true',
    sha256: 'f15622d853e8260172812b657053460e20806f04b9e05147d49af7bed31a6e99',
    size: 176069933,
  },
}));

function getModel(id) {
  const model = models.get(id);
  if (!model) throw new Error('Choose a background removal model.');
  return model;
}
const releaseApi = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';
const youtubeHosts = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const instagramHosts = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com']);

function videoUrl(input) {
  let url;
  try { url = new URL(typeof input === 'string' && input.length < 2048 ? input.trim() : ''); } catch {}
  if (url?.protocol === 'https:' && !url.username && !url.password && !url.port) {
    let youtubeId;
    if (url.hostname === 'youtu.be') youtubeId = url.pathname.match(/^\/([\w-]+)\/?$/)?.[1];
    if (youtubeHosts.has(url.hostname)) {
      youtubeId = /^\/watch\/?$/.test(url.pathname) ? url.searchParams.get('v') : url.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]+)\/?$/)?.[1];
    }
    if (/^[\w-]{11}$/.test(youtubeId || '')) return `https://www.youtube.com/watch?v=${youtubeId}`;
    if (instagramHosts.has(url.hostname)) {
      const post = url.pathname.match(/^\/(?:[\w.]+\/)?(p|reel|reels|tv)\/([\w-]+)\/?$/);
      if (post) return `https://www.instagram.com/${post[1] === 'reels' ? 'reel' : post[1]}/${post[2]}/`;
    }
  }
  throw new Error('Paste a link to a YouTube video, Short, or public Instagram video or reel.');
}

async function downloadAsset({ url, sha256, size }, target, message, report, signal) {
  const temporary = target + '.part';
  try {
    const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(900000)]), headers: { 'User-Agent': 'Dance-Deck' } });
    if (!response.ok || !response.body) throw new Error(`Download server returned HTTP ${response.status}.`);
    const hash = createHash('sha256');
    let bytes = 0, lastReport = 0;
    await pipeline(Readable.fromWeb(response.body), new Transform({
      transform(chunk, _, callback) {
        bytes += chunk.length;
        if (bytes > size) return callback(new Error('The setup download exceeded its expected size.'));
        hash.update(chunk);
        if (Date.now() - lastReport >= 250) {
          lastReport = Date.now();
          report({ message, fraction: bytes / size });
        }
        callback(null, chunk);
      },
    }), createWriteStream(temporary), { signal });
    if (bytes !== size || hash.digest('hex') !== sha256) throw new Error('The setup download failed verification. Please try again.');
    signal.throwIfAborted();
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

function runTool(executable, args, { signal, onLine, cwd }) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ORT_DISABLE_TELEMETRY: '1' },
    });
    const terminate = () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
      execFile(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, error => { if (error) child.kill(); });
    };
    signal.addEventListener('abort', terminate, { once: true });
    const lines = createInterface({ input: child.stdout });
    lines.on('line', onLine);
    let errors = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4096); });
    let spawnError;
    child.on('error', error => { spawnError = error; });
    child.on('close', code => {
      signal.removeEventListener('abort', terminate);
      if (signal.aborted) reject(signal.reason);
      else if (spawnError) reject(spawnError);
      else if (code === 0) resolve();
      else reject(new Error(errors.trim().split(/\r?\n/).at(-1) || 'The media tool stopped unexpectedly.'));
    });
  });
}

async function fileWithSize(file, expected) {
  const stat = await fs.stat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
  return !!(stat?.isFile() && (expected ? stat.size === expected : stat.size > 0));
}

async function saveToDownloads(source, downloads, preferredName) {
  const { name, ext } = path.parse(preferredName);
  for (let suffix = 1; ; suffix++) {
    const target = suffix === 1 ? preferredName : `${name} (${suffix})${ext}`;
    try {
      await fs.copyFile(source, path.join(downloads, target), constants.COPYFILE_EXCL);
      return target;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

class MediaTools {
  constructor(root, onActivity) {
    this.root = root;
    this.onActivity = onActivity;
    this.downloader = path.join(root, 'yt-dlp.exe');
    this.jobs = new Map();
  }
  async status() {
    const [modelReadiness, downloaderReady] = await Promise.all([
      Promise.all([...models].map(async ([id, model]) => [
        id, await fileWithSize(path.join(this.root, model.file), model.size),
      ])),
      fileWithSize(this.downloader),
    ]);
    return { modelReady: Object.fromEntries(modelReadiness), downloaderReady };
  }
  run(tool, task) {
    if (this.jobs.has(tool)) throw new Error('This tool is already running.');
    const controller = new AbortController();
    const done = Promise.resolve().then(() => task(controller.signal)).finally(() => {
      this.jobs.delete(tool);
      if (!this.jobs.size) this.onActivity?.(false);
    });
    this.jobs.set(tool, { controller, done });
    if (this.jobs.size === 1) this.onActivity?.(true);
    return done;
  }
  cancel(tool) {
    this.jobs.get(tool)?.controller.abort(new Error('Canceled.'));
  }
  async stop() {
    const jobs = [...this.jobs.values()];
    for (const job of jobs) job.controller.abort(new Error('Canceled.'));
    await Promise.allSettled(jobs.map(job => job.done));
  }
  setupModel(id, report) {
    return this.run('background', async signal => {
      const model = getModel(id);
      const modelFile = path.join(this.root, model.file);
      if (await fileWithSize(modelFile, model.size)) return;
      await fs.mkdir(this.root, { recursive: true });
      const message = `Downloading ${model.name}…`;
      report({ message });
      await downloadAsset(model, modelFile, message, report, signal);
    });
  }
  async setupDownloader(report, signal, update = false) {
    if (!update && await fileWithSize(this.downloader)) return;
    await fs.mkdir(this.root, { recursive: true });
    report({ message: 'Checking for the latest yt-dlp…' });
    const response = await fetch(releaseApi, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      headers: { 'User-Agent': 'Dance-Deck', Accept: 'application/vnd.github+json' },
    });
    if (!response.ok) throw new Error(`Could not check for yt-dlp (HTTP ${response.status}).`);
    const release = await response.json();
    const asset = release.assets?.find(item => item.name === 'yt-dlp.exe');
    const sha256 = asset?.digest?.match(/^sha256:([a-f0-9]{64})$/)?.[1];
    const url = asset?.browser_download_url;
    if (!sha256 || !Number.isSafeInteger(asset.size) || asset.size <= 0 ||
        !/^https:\/\/github\.com\/yt-dlp\/yt-dlp\/releases\/download\/[\w.-]+\/yt-dlp\.exe$/.test(url)) {
      throw new Error('Could not verify the latest yt-dlp release.');
    }
    if (await fileWithSize(this.downloader, asset.size)) {
      const installedHash = createHash('sha256').update(await fs.readFile(this.downloader)).digest('hex');
      if (installedHash === sha256) return;
    }
    await downloadAsset({ url, sha256, size: asset.size }, this.downloader, 'Downloading yt-dlp…', report, signal);
  }
  updateDownloader(report) {
    return this.run('download', signal => this.setupDownloader(report, signal, true));
  }
  async inWorkspace(work) {
    await fs.mkdir(this.root, { recursive: true });
    const directory = await fs.mkdtemp(path.join(this.root, 'job-'));
    try { return await work(directory); }
    finally { await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}); }
  }
  removeBackground(input, downloadsPath, report) {
    return this.run('background', async signal => {
      const model = getModel(input.modelId);
      const modelFile = path.join(this.root, model.file);
      if (!await fileWithSize(modelFile, model.size)) throw new Error(`Set up ${model.name} first.`);
      const downloads = await downloadsPath();
      signal.throwIfAborted();
      return this.inWorkspace(async directory => {
        const extension = input.mode === 'apng' ? 'apng' : input.mode === 'transparent' ? 'webm' : 'mp4';
        const output = path.join(directory, `processed.${extension}`);
        report({ message: `Loading ${model.name}…` });
        await runTool(process.execPath, [path.join(__dirname, 'video-background.js'),
          JSON.stringify({ ...input, model: modelFile, output })], {
          cwd: directory, signal, onLine: line => { let state; try { state = JSON.parse(line); } catch { return; } report(state); },
        });
        const base = path.parse(input.file).name.slice(0, 140);
        signal.throwIfAborted();
        return saveToDownloads(output, downloads, `${base} - background removed.${extension}`);
      });
    });
  }
  download(input, downloadsPath, report) {
    const url = videoUrl(input);
    return this.run('download', async signal => {
      const downloads = await downloadsPath();
      signal.throwIfAborted();
      await this.setupDownloader(report, signal);
      return this.inWorkspace(async directory => {
        // yt-dlp locates FFmpeg and FFprobe together. Reuse the installer binaries.
        const binaries = path.join(directory, 'bin');
        await fs.mkdir(binaries);
        for (const executable of [ffmpeg, ffprobe]) {
          const target = path.join(binaries, path.basename(executable));
          await fs.link(executable, target).catch(() => fs.copyFile(executable, target));
        }
        report({ message: 'Reading video link…' });
        const files = [];
        await runTool(this.downloader, [
          '--ignore-config', '--no-plugin-dirs', '--no-playlist', '--no-overwrites', '--no-simulate',
          '--encoding', 'utf-8', '--windows-filenames', '--no-colors', '--newline', '--progress', '--progress-delta', '0.4',
          '--socket-timeout', '20', '--js-runtimes', `node:${process.execPath}`, '--ffmpeg-location', binaries,
          '-f', 'bv[ext=mp4][vcodec^=avc1]+ba[ext=m4a]/b[ext=mp4][vcodec^=avc1]/bv*+ba/b',
          '--merge-output-format', 'mp4', '--recode-video', 'mp4',
          '--print', 'after_move:DD_FILE:%(filepath)j', '--progress-template', 'download:DD_PROGRESS:%(progress._percent_str)s',
          '--output', '%(title).100B [%(id).32B].%(ext)s', '--', url,
        ], {
          signal, cwd: directory, onLine: line => {
            if (line.startsWith('DD_FILE:')) {
              try { files.push(JSON.parse(line.slice('DD_FILE:'.length))); } catch {}
              return;
            }
            const progress = line.match(/^DD_PROGRESS:\s*([\d.]+)%/);
            if (progress) {
              const fraction = Math.min(1, Number(progress[1]) / 100);
              report(fraction < 1 ? { message: 'Downloading video…', fraction } : { message: 'Finishing video stream…' });
            }
          },
        });
        const paths = [...new Set(files)].map(file => path.resolve(directory, file));
        if (!paths.length || paths.some(file => path.dirname(file) !== directory || path.extname(file).toLowerCase() !== '.mp4')) {
          throw new Error('No MP4 video was downloaded from this link.');
        }
        signal.throwIfAborted();
        const saved = [];
        try {
          for (const file of paths) saved.push(await saveToDownloads(file, downloads, path.basename(file)));
        } catch (error) {
          await Promise.allSettled(saved.map(name => fs.unlink(path.join(downloads, name))));
          throw error;
        }
        return saved;
      });
    });
  }
}

module.exports = { MediaTools, videoUrl };
