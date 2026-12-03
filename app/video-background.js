const { execFile, spawn } = require('node:child_process');
const path = require('node:path');
const { availableParallelism, constants: { priority }, setPriority } = require('node:os');
const { once } = require('node:events');
const { promisify } = require('node:util');
const { setTimeout: wait } = require('node:timers/promises');

const ffmpeg = require('ffmpeg-static');
const { stripeCleanup } = require('./stripe-cleanup');
const ffprobe = process.platform === 'win32' ? require.resolve('@ffprobe-installer/win32-x64/ffprobe.exe') : 'ffprobe';
const localInput = ['-protocol_whitelist', 'file,pipe'];

const mean = [0.485, 0.456, 0.406];
const deviation = [0.229, 0.224, 0.225];
const normalization = mean.map((value, channel) => Float32Array.from(
  { length: 256 }, (_, sample) => (sample / 255 - value) / deviation[channel]
));

async function probeVideo(file) {
  const { stdout } = await promisify(execFile)(ffprobe, [
    '-v', 'error', ...localInput, '-select_streams', 'V:0',
    '-show_entries', 'stream=codec_name,width,height,avg_frame_rate,r_frame_rate,duration,sample_aspect_ratio:stream_tags=alpha_mode,rotate:stream_side_data=rotation:format=duration',
    '-of', 'json', file,
  ], { windowsHide: true, timeout: 15000 });
  const { streams, format } = JSON.parse(stdout);
  if (!streams?.[0]?.width || !streams[0].height) throw new Error('Choose a file with a video track.');
  return { ...streams[0], duration: Number(streams[0].duration) || Number(format?.duration) };
}

function alphaCodec(video) {
  if (video.tags?.alpha_mode !== '1') return '';
  if (video.codec_name === 'vp9') return 'libvpx-vp9';
  if (video.codec_name === 'vp8') return 'libvpx';
  return '';
}

async function webmAlphaCodec(file) {
  if (path.extname(file).toLowerCase() !== '.webm') return '';
  return probeVideo(file).then(alphaCodec).catch(() => '');
}

function startFfmpeg(args, stdio) {
  const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin',
    '-filter_threads', '1', '-filter_complex_threads', '1', ...args], { stdio, windowsHide: true });
  if (child.pid) {
    try { setPriority(child.pid, priority.PRIORITY_BELOW_NORMAL); } catch {}
  }
  let errors = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4096); });
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(errors.trim() || 'FFmpeg stopped unexpectedly.')));
  });
  done.catch(() => {});
  return { child, done };
}

async function* frames(stream, frame) {
  let offset = 0;
  for await (const chunk of stream) {
    let position = 0;
    while (position < chunk.length) {
      const count = Math.min(frame.length - offset, chunk.length - position);
      chunk.copy(frame, offset, position, position + count);
      position += count;
      offset += count;
      if (offset === frame.length) {
        yield frame;
        offset = 0;
      }
    }
  }
  if (offset) throw new Error('FFmpeg returned an incomplete video frame.');
}

function sampleAxis(source, target, offset = 0) {
  return Array.from({ length: target }, (_, index) => {
    const position = Math.max(0, (index + 0.5) * source / target - 0.5);
    const start = Math.floor(position);
    return [start + offset, Math.min(start + 1, source - 1) + offset, position - start];
  });
}

function modelInput(frame, width, columns, rows, tensor, config, stripes) {
  const { size, pixels, paddingX, paddingY, normalize } = config;
  for (let y = 0; y < rows.length; y++) {
    const [top, bottom, dy] = rows[y];
    for (let x = 0; x < columns.length; x++) {
      const [left, right, dx] = columns[x];
      const nearestX = dx < 0.5 ? left : right;
      const nearestY = dy < 0.5 ? top : bottom;
      const stripe = stripes?.matches(nearestX, nearestY, (nearestY * width + nearestX) * 4);
      // A neutral fill gives the segmentation model a consistent backdrop.
      for (let c = 0; c < 3; c++) {
        const output = c * pixels + (y + paddingY) * size + x + paddingX;
        if (stripe) {
          tensor[output] = normalize[c][112];
          continue;
        }
        const a = frame[(top * width + left) * 4 + c], b = frame[(top * width + right) * 4 + c];
        const d = frame[(bottom * width + left) * 4 + c], e = frame[(bottom * width + right) * 4 + c];
        const upper = a + (b - a) * dx, lower = d + (e - d) * dx;
        tensor[output] = normalize[c][Math.round(upper + (lower - upper) * dy)];
      }
    }
  }
}

// Samples the colours along the frame border and flood-fills inwards through
// pixels close to them. Whatever it reaches is background the model kept by
// mistake (leftover scenery around a moving subject), so it can be cleared.
// Worked out on a small grid because this runs for every frame.
function borderBackground(frame, width, height) {
  const columns = 240, rows = Math.max(2, Math.round(columns * height / width));
  const counts = new Map();
  const sample = (x, y) => {
    const i = (y * width + x) * 4;
    const key = `${frame[i] >> 4},${frame[i + 1] >> 4},${frame[i + 2] >> 4}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  };
  for (let x = 0; x < width; x += Math.max(1, Math.floor(width / columns))) {
    sample(x, 0); sample(x, height - 1);
  }
  for (let y = 0; y < height; y += Math.max(1, Math.floor(height / rows))) {
    sample(0, y); sample(width - 1, y);
  }
  const palette = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 6)
    .map(([key]) => key.split(',').map(value => value * 16 + 8));
  const tolerance = 46 * 46;
  const matches = i => palette.some(rgb => {
    const dr = frame[i] - rgb[0], dg = frame[i + 1] - rgb[1], db = frame[i + 2] - rgb[2];
    return dr * dr + dg * dg + db * db < tolerance;
  });
  const grid = new Uint8Array(columns * rows);
  const stack = [];
  for (let x = 0; x < columns; x++) stack.push(x, 0, x, rows - 1);
  for (let y = 0; y < rows; y++) stack.push(0, y, columns - 1, y);
  while (stack.length) {
    const y = stack.pop(), x = stack.pop();
    if (x < 0 || y < 0 || x >= columns || y >= rows) continue;
    const cell = y * columns + x;
    if (grid[cell]) continue;
    const px = Math.min(width - 1, Math.floor((x + 0.5) * width / columns));
    const py = Math.min(height - 1, Math.floor((y + 0.5) * height / rows));
    if (!matches((py * width + px) * 4)) continue;
    grid[cell] = 1;
    stack.push(x + 1, y, x - 1, y, x, y + 1, x, y - 1);
  }
  return { grid, columns, rows };
}

// Reuse the resized alpha mask on frames that share a model prediction.
function resizeMask(mask, columns, rows, probabilities, size) {
  const width = columns.length;
  for (let y = 0; y < rows.length; y++) {
    const [top, bottom, dy] = rows[y];
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const [left, right, dx] = columns[x];
      const a = probabilities[top * size + left], b = probabilities[top * size + right];
      const d = probabilities[bottom * size + left], e = probabilities[bottom * size + right];
      const upper = a + (b - a) * dx, lower = d + (e - d) * dx;
      mask[row + x] = Math.min(1, Math.max(0, (upper + (lower - upper) * dy - 0.15) / 0.7));
    }
  }
}

function loadEdgeMatte() {
  const { existsSync } = require('node:fs');
  const installed = path.join(__dirname, 'edge-matte.dll');
  const library = require('koffi').load(existsSync(installed)
    ? installed : path.join(__dirname, '..', 'build-webview2', 'app', 'edge-matte.dll'));
  return library.func('void dance_deck_matte(const uint8_t *source, uint8_t *output, const float *mask, const uint8_t *exclusion, uint8_t *scratch, uint32_t width, uint32_t height, int32_t fill)');
}

function markBackground(excluded, frame, width, height, mask, background, stripes) {
  if (!background && !stripes) return;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const gridRow = background ? Math.floor(y * background.rows / height) * background.columns : 0;
    for (let x = 0; x < width; x++) {
      const position = row + x;
      const alpha = mask[position];
      excluded[position] = alpha > 0 && (
        (background && alpha < 0.995 && background.grid[gridRow + Math.floor(x * background.columns / width)]) ||
        (stripes && stripes.matches(x, y, position * 4))
      ) ? 1 : 0;
    }
  }
}

function halfFloatValues() {
  return Float32Array.from({ length: 65536 }, (_, bits) => {
    const exponent = (bits >> 10) & 31, fraction = bits & 1023;
    const sign = bits & 32768 ? -1 : 1;
    if (exponent === 31) return fraction ? NaN : sign * Infinity;
    return sign * (exponent ? (1 + fraction / 1024) * 2 ** (exponent - 15) : fraction * 2 ** -24);
  });
}

function inferenceCandidates() {
  const candidates = [];
  if (process.platform === 'win32') {
    // DirectML is the fastest path. On hybrid laptops adapter 0 is usually the
    // integrated GPU and adapter 1 is the discrete GPU, so try 1 first.
    candidates.push(
      { provider: 'GPU (DirectML)', options: { executionProviders: [{ name: 'dml', deviceId: 1 }] } },
      { provider: 'GPU (DirectML)', options: { executionProviders: [{ name: 'dml', deviceId: 0 }] } },
      // WebGPU is slower than DirectML here, but it can still use a GPU when
      // DirectML is unavailable. Graph capture keeps the native cost down.
      {
        provider: 'GPU (WebGPU)',
        options: {
          executionProviders: [{ name: 'webgpu' }],
          extra: {
            ep: {
              webgpuexecutionprovider: {
                powerPreference: 'high-performance',
                enableGraphCapture: '1',
                storageBufferCacheMode: 'simple',
              },
            },
          },
        },
      },
    );
  }
  candidates.push({ provider: 'CPU', options: { executionProviders: ['cpu'] } });
  return candidates;
}

async function createInferenceSession(ort, model, threads, probe, start = 0) {
  const failures = [];
  const candidates = inferenceCandidates();
  for (let index = start; index < candidates.length; index++) {
    const candidate = candidates[index];
    let session;
    try {
      session = await ort.InferenceSession.create(model, {
        ...candidate.options,
        ...(candidate.provider === 'CPU' ? { intraOpNumThreads: threads } : {}),
        logSeverityLevel: 3,
      });
      // Run one frame before starting FFmpeg so a broken GPU path can still
      // fall back without corrupting a partially processed export.
      const outputs = await session.run({ [session.inputNames[0]]: probe });
      return { session, provider: candidate.provider, index, outputs };
    } catch (error) {
      failures.push(`${candidate.provider}: ${error.message}`);
      if (session) await session.release().catch(() => {});
    }
  }
  throw new Error(`Could not start the AI processor. ${failures.join(' ')}`);
}

function foregroundChanged(frame, width, height, stripes, reference, samples) {
  let changes = 0, comparable = 0;
  for (let row = 0; row < 24; row++) {
    const y = Math.floor((row + 0.5) * height / 24);
    for (let column = 0; column < 32; column++) {
      const x = Math.floor((column + 0.5) * width / 32);
      const pixel = (y * width + x) * 4, sample = (row * 32 + column) * 4;
      samples[sample] = frame[pixel];
      samples[sample + 1] = frame[pixel + 1];
      samples[sample + 2] = frame[pixel + 2];
      samples[sample + 3] = stripes?.likelyBackground(x, y, pixel) ? 1 : 0;
      if (samples[sample + 3] && reference[sample + 3]) continue;
      comparable++;
      if (Math.max(
        Math.abs(samples[sample] - reference[sample]),
        Math.abs(samples[sample + 1] - reference[sample + 1]),
        Math.abs(samples[sample + 2] - reference[sample + 2]),
      ) >= 38) changes++;
    }
  }
  // Ignore slight antialiasing changes and refresh for moving props or cuts.
  return changes >= Math.max(10, comparable * 0.065);
}

function previewFrame(frame, width, height, number) {
  const scale = Math.min(1, 192 / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  const rgba = Buffer.allocUnsafe(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sourceRow = Math.floor((y + 0.5) * height / h) * width;
    for (let x = 0; x < w; x++) {
      const source = (sourceRow + Math.floor((x + 0.5) * width / w)) * 4;
      rgba.writeUInt32LE(frame.readUInt32LE(source), (y * w + x) * 4);
    }
  }
  return { width: w, height: h, rgba: rgba.toString('base64'), number };
}

async function removeBackground({ file, model, output, mode, color, background, cleanStripes, modelId, fast, preview }, report) {
  const video = await probeVideo(file);
  const rotation = Math.abs(Number(video.side_data_list?.[0]?.rotation ?? video.tags?.rotate) || 0);
  const turned = rotation % 180 === 90;
  const [width, height] = turned ? [video.height, video.width] : [video.width, video.height];
  const rate = [video.avg_frame_rate, video.r_frame_rate].find(value => {
    const [n, d] = (value || '').split('/').map(Number);
    return n > 0 && d > 0;
  }) || '30/1';
  const [numerator, denominator] = rate.split('/').map(Number);
  const fps = numerator / denominator;
  const transparent = mode === 'transparent' || mode === 'apng';
  const apng = mode === 'apng';
  const rgb = mode === 'color' ? color.match(/[0-9a-f]{2}/gi).map(hex => parseInt(hex, 16)) : null;
  const [sarN, sarD] = (video.sample_aspect_ratio || '').split(':').map(Number);
  const sar = sarN > 0 && sarD > 0 ? (turned ? `${sarD}/${sarN}` : `${sarN}/${sarD}`) : '1';
  const edgeMatte = loadEdgeMatte();
  const ort = require('onnxruntime-node');
  const threads = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
  const anime = modelId === 'anime';
  const ben2 = modelId === 'ben2';
  const size = anime || ben2 ? 1024 : 512;
  const pixels = size ** 2;
  const fittedWidth = anime ? Math.max(1, Math.floor(size * width / Math.max(width, height))) : size;
  const fittedHeight = anime ? Math.max(1, Math.floor(size * height / Math.max(width, height))) : size;
  const paddingX = Math.floor((size - fittedWidth) / 2), paddingY = Math.floor((size - fittedHeight) / 2);
  const unitScale = Float32Array.from({ length: 256 }, (_, value) => value / 255);
  const config = { size, pixels, paddingX, paddingY, normalize: anime || ben2 ? [unitScale, unitScale, unitScale] : normalization };
  const tensorData = new Float32Array(pixels * 3);
  const tensor = new ort.Tensor('float32', tensorData, [1, 3, size, size]);
  let { session, provider, index } = await createInferenceSession(ort, model, threads, tensor);
  const codec = alphaCodec(video);
  const decoder = startFfmpeg([
    ...localInput, '-threads', '2', ...(codec ? ['-c:v', codec] : []), '-i', file,
    '-map', '0:V:0', '-vf', `fps=${rate}`, '-c:v', 'rawvideo', '-pix_fmt', 'rgba', '-threads', '1', '-f', 'rawvideo', 'pipe:1',
  ], ['ignore', 'pipe', 'pipe']);
  const backgroundInput = background ? [...localInput, ...(mode === 'image' ? ['-f', 'image2', '-loop', '1'] : ['-stream_loop', '-1']), '-i', background] : [];
  const outputFilter = `setsar=${sar}${transparent ? '' : ',pad=ceil(iw/2)*2:ceil(ih/2)*2'}`;
  const picture = background
    ? ['-filter_complex', `[1:V:0]fps=${rate},scale=${width}:${height},setsar=1[back];[back][0:v]overlay=shortest=1:format=auto,${outputFilter}[out]`, '-map', '[out]']
    : ['-map', '0:v', '-vf', outputFilter];
  // APNG keeps an alpha channel and loops forever in image viewers; the other
  // modes mux the source audio and finish when the video ends.
  const encoding = apng
    ? ['-c:v', 'apng', '-pix_fmt', 'rgba', '-plays', '0', '-f', 'apng']
    : transparent
      ? ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '36', '-deadline', fast ? 'realtime' : 'good', '-cpu-used', fast ? '6' : '4', '-row-mt', '1', '-lag-in-frames', '0', '-auto-alt-ref', '0', '-c:a', 'libopus']
      : ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', fast ? 'ultrafast' : 'fast', '-crf', '19', '-c:a', 'aac', '-movflags', '+faststart'];
  const audio = apng ? ['-an'] : ['-map', `${background ? 2 : 1}:a:0?`, '-af', 'apad', '-shortest'];
  const encoder = startFfmpeg([
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-video_size', `${width}x${height}`, '-framerate', rate, '-i', 'pipe:0',
    ...backgroundInput, ...localInput, '-i', file, ...picture, ...audio,
    ...encoding, ...(apng ? [] : ['-threads', String(threads)]), output,
  ], ['pipe', 'ignore', 'pipe']);
  encoder.child.stdin.on('error', () => decoder.child.kill());

  try {
    const inputColumns = sampleAxis(width, fittedWidth), inputRows = sampleAxis(height, fittedHeight);
    const maskColumns = sampleAxis(fittedWidth, width, paddingX), maskRows = sampleAxis(fittedHeight, height, paddingY);
    const totalFrames = video.duration > 0 ? Math.max(1, Math.round(video.duration * fps)) : null;
    // A mask barely changes between frames of a 60 fps clip, so run the model
    // on every other frame and reuse its mask for the frame in between.
    const maskEvery = fast ? Math.ceil(fps / 4) : fps > 40 ? 2 : 1;
    const maskValues = anime ? null : new Float32Array(pixels);
    const halfFloats = ben2 ? halfFloatValues() : null;
    // Only cut-outs need leftover-background cleanup; a replacement background
    // is drawn behind the subject, so clearing colour there would punch holes.
    const cleanup = !anime && !ben2 && transparent;
    let rawMask = null, sinceModel = 0, stripeHistory;
    let hadBackground = false;
    const motionSamples = cleanStripes && fast ? new Uint8Array(32 * 24 * 4) : null;
    const motionReference = motionSamples && new Uint8Array(motionSamples.length);
    let processed = 0, startedAt = 0, reportedAt = -Infinity, reportedFrame = 0;
    const frameBuffer = Buffer.alloc(width * height * 4);
    const alphaMask = new Float32Array(width * height);
    const excluded = Buffer.alloc(width * height);
    const scratch = Buffer.allocUnsafe(width * height);
    const outputFrame = Buffer.allocUnsafe(frameBuffer.length);
    const fill = rgb ? (rgb[0] << 16) | (rgb[1] << 8) | rgb[2] : -1;
    report({ message: `Removing the background on ${provider}â€¦` });
    for await (const frame of frames(decoder.child.stdout, frameBuffer)) {
      // Use detected stripes to simplify the model input. The encoder still
      // receives the original artwork with the computed alpha applied.
      const stripes = cleanStripes ? stripeCleanup(Buffer.from(frame), width, height, stripeHistory) : null;
      stripeHistory = stripes?.history;
      const motion = motionSamples && foregroundChanged(frame, width, height, stripes, motionReference, motionSamples);
      if (!sinceModel || motion || (stripes && !fast)) {
        if (motionSamples) motionReference.set(motionSamples);
        modelInput(frame, width, inputColumns, inputRows, tensorData, config, stripes);
        let outputs;
        try {
          outputs = await session.run({ [session.inputNames[0]]: tensor });
        } catch (error) {
          if (provider === 'CPU') throw error;
          report({ message: 'GPU unavailable. Switching processor…' });
          await session.release().catch(() => {});
          session = null;
          ({ session, provider, index, outputs } = await createInferenceSession(ort, model, threads, tensor, index + 1));
        }
        if (provider !== 'CPU') await wait(12);
        rawMask = outputs[session.outputNames[0]].data;
        if (ben2) {
          // BEN2 uses FP16 probabilities. Match the upstream range normalization.
          const half = rawMask instanceof Uint16Array;
          let min = Infinity, max = -Infinity;
          for (let i = 0; i < pixels; i++) {
            const value = half ? halfFloats[rawMask[i]] : rawMask[i];
            if (value < min) min = value;
            if (value > max) max = value;
            maskValues[i] = value;
          }
          const range = max - min;
          if (Number.isFinite(range) && range > 0) {
            for (let i = 0; i < pixels; i++) maskValues[i] = (maskValues[i] - min) / range;
          } else if (!Number.isFinite(range)) {
            throw new Error('BEN2 returned an invalid mask.');
          }
        } else if (maskValues) {
          for (let i = 0; i < pixels; i++) maskValues[i] = 1 / (1 + Math.exp(-rawMask[i]));
        }
        resizeMask(alphaMask, maskColumns, maskRows, maskValues || rawMask, size);
        // Quality mode refreshes the mask on every guided frame.
        sinceModel = stripes && !fast ? 1 : maskEvery;
      }
      sinceModel--;
      if (cleanup || stripes) {
        markBackground(excluded, frame, width, height, alphaMask,
          cleanup ? borderBackground(frame, width, height) : null, stripes);
      } else if (hadBackground) {
        excluded.fill(0);
      }
      hadBackground = cleanup || !!stripes;
      edgeMatte(frame, outputFrame, alphaMask, excluded, scratch, width, height, fill);
      // Await each write before reusing the frame buffer.
      await new Promise((resolve, reject) => encoder.child.stdin.write(outputFrame, error => error ? reject(error) : resolve()));
      processed++;
      const now = performance.now();
      // Start the clock after the first frame so decoder warm-up does not drag
      // the rate down. Frames per second then gives the time left directly.
      if (processed === 1) startedAt = now;
      const seconds = (now - startedAt) / 1000;
      const rate = processed > 1 && seconds > 0 ? (processed - 1) / seconds : 0;
      if (now - reportedAt < 750 && processed !== totalFrames) continue;
      reportedAt = now;
      reportedFrame = processed;
      report({
        preview: preview ? previewFrame(outputFrame, width, height, processed) : undefined,
        message: `Processed ${processed} frame${processed === 1 ? '' : 's'} (${provider})${rate ? ` Â· ${rate.toFixed(1)} fps` : ''}`,
        fraction: totalFrames ? Math.min(.98, processed / totalFrames) : null,
        remaining: totalFrames && rate > 0 ? Math.max(0, (totalFrames - processed) / rate) : undefined,
      });
    }
    if (preview && reportedFrame !== processed) {
      report({ message: 'Finishing export…', fraction: 0.99, preview: previewFrame(outputFrame, width, height, processed) });
    }
    encoder.child.stdin.end();
    await Promise.all([encoder.done, decoder.done]);
    if (!processed) throw new Error('There are no video frames to process.');
  } catch (error) {
    decoder.child.kill();
    if (error.code === 'EPIPE' || error.code === 'ERR_STREAM_DESTROYED') {
      await encoder.done;
    }
    encoder.child.kill();
    await Promise.allSettled([decoder.done, encoder.done]);
    throw error;
  } finally {
    if (session) await session.release();
  }
}

if (require.main === module) {
  try { setPriority(priority.PRIORITY_BELOW_NORMAL); } catch {}
  removeBackground(JSON.parse(process.argv[2]), state => process.stdout.write(JSON.stringify(state) + '\n')).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = { ffprobe, webmAlphaCodec, removeBackground };
