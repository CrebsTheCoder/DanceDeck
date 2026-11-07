// src/core/consts.ts
var realtimeBpmProcessorName = "realtime-bpm-processor";
var startThreshold = 0.95;
var minValidThreshold = 0.2;
var minPeaks = 15;
var requiredPeaks = minPeaks + 1;
var thresholdStep = 0.05;
var maxKeptPeaks = 256;
var minBpmRange = 90;
var maxBpmRange = 180;
var peakSkipDuration = 0.25;
var maxIntervalComparisons = 10;
var defaultBufferSize = 4096;
var defaultStabilizationTime = 2e4;
var stableWarmUpSeconds = 10;
var defaultMuteTimeInIndexes = 1e4;

// src/core/utils.ts
var thresholdDecimals = 1e9;
function thresholdLadder(minValidThreshold2, startThreshold2, thresholdStep2) {
  const rungs = [];
  const maxRungs = Math.max(1, Math.ceil(startThreshold2 / thresholdStep2));
  for (let n = 1; n <= maxRungs; n++) {
    const threshold = Math.round((startThreshold2 - n * thresholdStep2) * thresholdDecimals) / thresholdDecimals;
    rungs.push(threshold);
    if (threshold <= minValidThreshold2) {
      break;
    }
  }
  return rungs;
}
async function descendingOverThresholds(onThreshold, minValidThreshold2 = minValidThreshold, startThreshold2 = startThreshold, thresholdStep2 = thresholdStep) {
  for (const threshold of thresholdLadder(minValidThreshold2, startThreshold2, thresholdStep2)) {
    const shouldExit = await onThreshold(threshold);
    if (shouldExit) {
      break;
    }
  }
}
function generateThresholdMap(initialValueFactory, minValidThreshold2 = minValidThreshold, startThreshold2 = startThreshold, thresholdStep2 = thresholdStep) {
  const object = {};
  for (const threshold of thresholdLadder(minValidThreshold2, startThreshold2, thresholdStep2)) {
    object[threshold.toString()] = initialValueFactory();
  }
  return object;
}
function generateValidPeaksModel(minValidThreshold2 = minValidThreshold, startThreshold2 = startThreshold, thresholdStep2 = thresholdStep) {
  return generateThresholdMap(
    () => [],
    minValidThreshold2,
    startThreshold2,
    thresholdStep2
  );
}
function generateNextIndexPeaksModel(minValidThreshold2 = minValidThreshold, startThreshold2 = startThreshold, thresholdStep2 = thresholdStep) {
  return generateThresholdMap(
    () => 0,
    minValidThreshold2,
    startThreshold2,
    thresholdStep2
  );
}
function chunkAggregator(bufferSize = defaultBufferSize) {
  const buffer = new Float32Array(bufferSize);
  let bytesWritten = 0;
  return function(pcmData) {
    if (bytesWritten >= bufferSize) {
      bytesWritten = 0;
    }
    const writable = Math.min(pcmData.length, bufferSize - bytesWritten);
    buffer.set(pcmData.subarray(0, writable), bytesWritten);
    bytesWritten += writable;
    const full = bytesWritten >= bufferSize;
    return {
      isBufferFull: full,
      // Full case: return the shared buffer (safe because RealTimeBpmProcessor's
      // analysisInProgress guard prevents a second analyzeChunk from reading
      // the buffer while a new chunk is being written).
      // Partial case: zero-copy view matching the written length.
      buffer: full ? buffer : buffer.subarray(0, bytesWritten),
      bufferSize
    };
  };
}
function computeIndexesToSkip(durationSeconds, sampleRate2) {
  return Math.round(durationSeconds * sampleRate2);
}

// src/core/peak-detection.ts
function findPeaksAtThreshold({
  audioSampleRate,
  data,
  threshold,
  offset = 0
}) {
  if (threshold < 0 || threshold > 1) {
    throw new Error(
      "Invalid threshold: " + threshold + ". Threshold must be between 0 and 1."
    );
  }
  if (audioSampleRate <= 0) {
    throw new Error(
      "Invalid sample rate: " + audioSampleRate + ". Sample rate must be positive."
    );
  }
  const peaks = [];
  const skipForwardIndexes = computeIndexesToSkip(
    peakSkipDuration,
    audioSampleRate
  );
  const { length } = data;
  for (let i = offset; i < length; i += 1) {
    if (data[i] > threshold) {
      peaks.push(i);
      i += skipForwardIndexes - 1;
    }
  }
  return {
    peaks,
    threshold
  };
}

// src/core/tempo.ts
async function computeBpm({
  audioSampleRate,
  data,
  tempoRange
}) {
  let hasPeaks = false;
  let foundThreshold = minValidThreshold;
  await descendingOverThresholds(async (threshold) => {
    if (hasPeaks) {
      return true;
    }
    if (data[threshold] && data[threshold].length >= requiredPeaks) {
      hasPeaks = true;
      foundThreshold = threshold;
    }
    return false;
  });
  if (hasPeaks && foundThreshold) {
    const intervals = identifyIntervals(data[foundThreshold]);
    const tempos = groupByTempo({ audioSampleRate, intervalCounts: intervals, tempoRange });
    const candidates = getTopCandidates(tempos);
    const bpmCandidates = {
      bpm: candidates,
      threshold: foundThreshold
    };
    return bpmCandidates;
  }
  return {
    bpm: [],
    threshold: foundThreshold
  };
}
function computeProgress(data) {
  const mostPeaks = Math.max(0, ...Object.values(data).map((peaks) => peaks.length));
  return {
    peaks: Math.min(mostPeaks, requiredPeaks),
    requiredPeaks
  };
}
function getTopCandidates(candidates, length = 5) {
  return candidates.sort((a, b) => b.count - a.count).slice(0, length);
}
function identifyIntervals(peaks) {
  const intervals = [];
  for (let n = 0; n < peaks.length; n++) {
    for (let i = 1; i < maxIntervalComparisons; i++) {
      const peakIndex = n + i;
      if (peakIndex >= peaks.length) {
        break;
      }
      const interval = peaks[peakIndex] - peaks[n];
      const foundInterval = intervals.find(
        (intervalCount) => intervalCount.interval === interval
      );
      if (foundInterval) {
        const index = intervals.indexOf(foundInterval);
        intervals[index] = {
          interval: foundInterval.interval,
          count: foundInterval.count + 1
        };
      } else {
        intervals.push({
          interval,
          count: 1
        });
      }
    }
  }
  return intervals;
}
function resolveTempoRange(tempoRange) {
  if (tempoRange === void 0) {
    return { min: minBpmRange, max: maxBpmRange };
  }
  const min = tempoRange?.min;
  const max = tempoRange?.max;
  const isPositiveFinite = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
  if (!isPositiveFinite(min) || !isPositiveFinite(max)) {
    throw new RangeError(
      `Invalid tempoRange: min and max must be positive finite numbers (got min=${String(min)}, max=${String(max)}).`
    );
  }
  if (max < min * 2) {
    throw new RangeError(
      `Invalid tempoRange: max (${max}) must be at least twice min (${min}) so that every tempo has an octave inside the range.`
    );
  }
  return { min, max };
}
function resolveDetector(detector) {
  if (detector === void 0 || detector === "peaks" || detector === "tempogram") {
    return detector ?? "peaks";
  }
  throw new RangeError(`Invalid detector: ${String(detector)}. Use 'peaks' or 'tempogram'.`);
}
function groupByTempo({
  audioSampleRate,
  intervalCounts,
  tempoRange
}) {
  const { min, max } = resolveTempoRange(tempoRange);
  const tempoCounts = [];
  for (const intervalCount of intervalCounts) {
    if (intervalCount.interval === 0) {
      continue;
    }
    const absoluteInterval = Math.abs(intervalCount.interval);
    let theoreticalTempo = 60 / (absoluteInterval / audioSampleRate);
    while (theoreticalTempo < min) {
      theoreticalTempo *= 2;
    }
    while (theoreticalTempo > max) {
      theoreticalTempo /= 2;
    }
    theoreticalTempo = Math.round(theoreticalTempo);
    let foundTempo = tempoCounts.find(
      (tempoCount) => tempoCount.tempo === theoreticalTempo
    );
    if (foundTempo) {
      const index = tempoCounts.indexOf(foundTempo);
      tempoCounts[index] = {
        tempo: foundTempo.tempo,
        count: foundTempo.count + intervalCount.count,
        confidence: foundTempo.confidence
      };
      foundTempo = tempoCounts[index];
    }
    if (!foundTempo) {
      const tempo = {
        tempo: theoreticalTempo,
        count: intervalCount.count,
        confidence: 0
      };
      tempoCounts.push(tempo);
    }
  }
  return withConfidence(tempoCounts);
}
function withConfidence(tempos) {
  const countByTempo = new Map(tempos.map((t) => [t.tempo, t.count]));
  const totalVotes = tempos.reduce((sum, t) => sum + t.count, 0);
  return tempos.map((t) => {
    const support = (countByTempo.get(t.tempo - 1) ?? 0) + t.count + (countByTempo.get(t.tempo + 1) ?? 0);
    return {
      tempo: t.tempo,
      count: t.count,
      confidence: totalVotes > 0 ? support / totalVotes : 0
    };
  });
}

// src/core/tempogram.ts
var defaultTempogramTuning = {
  frameRate: 100,
  bands: [30, 200, 500, 1500, 4e3, 1e4],
  compression: 1e3,
  localMeanSeconds: 0.5,
  windowSeconds: 8,
  warmupSeconds: 4,
  updateSeconds: 0.5,
  combBeats: 4,
  halfLifeSeconds: 16,
  halfBeatPenalty: 0,
  thirdBeatPenalty: 0.3,
  priorBpm: 80,
  priorOctaves: 1.7,
  stableSeconds: 8,
  stableAgreement: 0.8,
  stableTolerance: 0.02,
  stableSalience: 0.15,
  stableMargin: 1.25,
  readingSalience: 0.02
};
var defaultTempogramRange = { min: 90, max: 180 };
function assertTempogramMode({ tempogramMode, detector, tempoRange, continuousAnalysis }) {
  if (tempogramMode === void 0) {
    return;
  }
  if (tempogramMode !== "extension") {
    throw new RangeError(`Invalid tempogramMode: ${String(tempogramMode)}. Use 'extension'.`);
  }
  const { min, max } = defaultTempogramRange;
  if (detector !== "tempogram") {
    throw new RangeError("tempogramMode needs detector: 'tempogram'.");
  }
  if (tempoRange !== void 0 && (tempoRange.min !== min || tempoRange.max !== max)) {
    throw new RangeError(`tempogramMode 'extension' searches ${min} to ${max} BPM, and tempoRange asks for another range.`);
  }
  if (continuousAnalysis) {
    throw new RangeError("tempogramMode 'extension' was measured without continuousAnalysis, whose reset can keep the tempogram from ever reaching stable.");
  }
}
var gridRatio = 1.01;
var loudnessDecay = 0.9995;
var minimumLoudness = 0.05;
var smoothingWeights = [1 / 9, 2 / 9, 3 / 9, 2 / 9, 1 / 9];
var maxCandidates = 5;
function createFft(size) {
  const cosines = new Float64Array(size / 2);
  const sines = new Float64Array(size / 2);
  const reversed = new Uint32Array(size);
  const bits = Math.log2(size);
  for (let i = 0; i < size / 2; i += 1) {
    cosines[i] = Math.cos(2 * Math.PI * i / size);
    sines[i] = -Math.sin(2 * Math.PI * i / size);
  }
  for (let i = 0; i < size; i += 1) {
    let value = 0;
    for (let bit = 0; bit < bits; bit += 1) {
      value = value << 1 | i >> bit & 1;
    }
    reversed[i] = value;
  }
  return function fft(re, im) {
    for (let i = 0; i < size; i += 1) {
      const j = reversed[i];
      if (j > i) {
        const swapped = re[i];
        re[i] = re[j];
        re[j] = swapped;
        const swappedIm = im[i];
        im[i] = im[j];
        im[j] = swappedIm;
      }
    }
    for (let half = 1; half < size; half *= 2) {
      const step = size / (2 * half);
      for (let start = 0; start < size; start += 2 * half) {
        for (let k = 0; k < half; k += 1) {
          const a = start + k;
          const b = a + half;
          const wr = cosines[k * step];
          const wi = sines[k * step];
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  };
}
function createOnsetStage(sampleRate2, frameRate, tuning) {
  const fftSize = 2 ** Math.round(Math.log2(0.023 * sampleRate2));
  const bins = fftSize / 2;
  const fft = createFft(fftSize);
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const previousLog = new Float64Array(bins);
  const nyquist = sampleRate2 / 2;
  const edges = tuning.bands.map((hz) => Math.min(bins, Math.max(1, Math.round(hz / nyquist * bins))));
  const bandCount = edges.length - 1;
  const localMeans = new Float64Array(bandCount);
  const meanStep = 1 / (tuning.localMeanSeconds * frameRate);
  let loudness = minimumLoudness;
  let hasPrevious = false;
  function frame() {
    im.fill(0);
    fft(re, im);
    let peak = 0;
    for (let bin = 1; bin < bins; bin += 1) {
      const power = re[bin] * re[bin] + im[bin] * im[bin];
      re[bin] = power;
      peak = power > peak ? power : peak;
    }
    loudness = Math.max(Math.sqrt(peak), loudness * loudnessDecay, minimumLoudness);
    const scale = tuning.compression / loudness;
    let strength = 0;
    for (let band = 0; band < bandCount; band += 1) {
      const first = edges[band];
      const end = edges[band + 1];
      let flux = 0;
      for (let bin = first; bin < end; bin += 1) {
        const logarithm = Math.log(1 + scale * Math.sqrt(re[bin]));
        const rise = logarithm - previousLog[bin];
        previousLog[bin] = logarithm;
        flux += rise > 0 ? rise : 0;
      }
      flux /= Math.max(1, end - first);
      localMeans[band] += meanStep * (flux - localMeans[band]);
      const novelty = flux - localMeans[band];
      strength += novelty > 0 ? novelty : 0;
    }
    if (!hasPrevious) {
      hasPrevious = true;
      return 0;
    }
    return strength;
  }
  function reset() {
    previousLog.fill(0);
    localMeans.fill(0);
    loudness = minimumLoudness;
    hasPrevious = false;
  }
  return { frame, re, fftSize, reset };
}
function createTempoGrid(range, frameRate, tuning) {
  const size = Math.floor(Math.log(range.max / range.min) / Math.log(gridRatio)) + 1;
  const harmonics = tuning.combBeats;
  const tempos = new Float64Array(size);
  const prior = new Float64Array(size);
  const lags = new Float64Array(size * harmonics);
  const windowFrames = Math.round(tuning.windowSeconds * frameRate);
  let maxLag = 0;
  for (let i = 0; i < size; i += 1) {
    const tempo = range.min * gridRatio ** i;
    tempos[i] = tempo;
    prior[i] = Math.exp(-0.5 * (Math.log2(tempo / tuning.priorBpm) / tuning.priorOctaves) ** 2);
    for (let k = 0; k < harmonics; k += 1) {
      const lag = (k + 1) * 60 * frameRate / tempo;
      lags[i * harmonics + k] = lag;
      maxLag = lag < windowFrames - 1 && lag > maxLag ? lag : maxLag;
    }
  }
  return { tempos, prior, lags, harmonics, maxLag: Math.ceil(maxLag) + 1 };
}
function isLocalPeak(values, i) {
  const left = i > 0 ? values[i - 1] : Number.NEGATIVE_INFINITY;
  const right = i < values.length - 1 ? values[i + 1] : Number.NEGATIVE_INFINITY;
  return values[i] > 0 && values[i] >= left && values[i] >= right;
}
function createTempogramDetector({
  sampleRate: sampleRate2,
  tempoRange,
  tuning: overrides
}) {
  const tuning = { ...defaultTempogramTuning, ...overrides };
  const hop = Math.round(sampleRate2 / tuning.frameRate);
  const frameRate = sampleRate2 / hop;
  const onset = createOnsetStage(sampleRate2, frameRate, tuning);
  const grid = createTempoGrid(tempoRange ?? defaultTempogramRange, frameRate, tuning);
  const { fftSize } = onset;
  const hann = Float64Array.from({ length: fftSize }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / fftSize));
  const samplesRing = new Float32Array(fftSize);
  const windowFrames = Math.round(tuning.windowSeconds * frameRate);
  const ossRing = new Float32Array(2 * windowFrames);
  const recent = new Float64Array(smoothingWeights.length);
  const centred = new Float64Array(windowFrames);
  const autocorrelation = new Float64Array(grid.maxLag + 1);
  const salience = new Float64Array(grid.tempos.length);
  const accumulated = new Float64Array(grid.tempos.length);
  const ranking = new Float64Array(grid.tempos.length);
  const updateFrames = Math.max(1, Math.round(tuning.updateSeconds * frameRate));
  const warmupFrames = Math.round(tuning.warmupSeconds * frameRate);
  const memory = 0.5 ** (tuning.updateSeconds / tuning.halfLifeSeconds);
  const agreementFrames = Math.max(1, Math.round(tuning.stableSeconds / tuning.updateSeconds));
  const frameTempos = new Float64Array(agreementFrames);
  let samplesWritten = 0;
  let sinceHop = 0;
  let frames = 0;
  let accumulatedWeight = 0;
  let tempogramFrames = 0;
  let stableTempo = 0;
  function computeOnsetStrength() {
    const { re } = onset;
    const position = samplesWritten % fftSize;
    for (let i = 0; i < fftSize; i += 1) {
      re[i] = samplesRing[(position + i) % fftSize] * hann[i];
    }
    return onset.frame();
  }
  function ingest(onsetStrength) {
    recent[frames % recent.length] = onsetStrength;
    let strength = 0;
    for (let i = 0; i < recent.length; i += 1) {
      strength += recent[(frames + recent.length - i) % recent.length] * smoothingWeights[i];
    }
    const slot = frames % windowFrames;
    ossRing[slot] = strength;
    ossRing[slot + windowFrames] = strength;
    frames += 1;
    return frames >= warmupFrames && (frames - warmupFrames) % updateFrames === 0 ? tempogramFrame() : null;
  }
  function correlationAt(lag) {
    const low = Math.floor(lag);
    return autocorrelation[low] + (lag - low) * (autocorrelation[low + 1] - autocorrelation[low]);
  }
  function computeSalience() {
    const length = Math.min(frames, windowFrames);
    const first = frames <= windowFrames ? 0 : frames % windowFrames;
    let mean = 0;
    for (let i = 0; i < length; i += 1) {
      mean += ossRing[first + i];
    }
    mean /= length;
    for (let i = 0; i < length; i += 1) {
      centred[i] = ossRing[first + i] - mean;
    }
    const lagEnd = Math.min(grid.maxLag, length - 1);
    for (let lag = 0; lag <= lagEnd; lag += 1) {
      let sum = 0;
      for (let i = lag; i < length; i += 1) {
        sum += centred[i] * centred[i - lag];
      }
      autocorrelation[lag] = sum * length / (length - lag);
    }
    const energy = autocorrelation[0];
    if (energy < 1e-12) {
      return false;
    }
    const { lags, harmonics } = grid;
    for (let i = 0; i < salience.length; i += 1) {
      let sum = 0;
      let weight = 0;
      for (let k = 0; k < harmonics; k += 1) {
        const lag = lags[i * harmonics + k];
        if (lag >= lagEnd) {
          break;
        }
        sum += correlationAt(lag);
        weight += 1;
      }
      const comb = weight > 0 ? sum / (weight * energy) : 0;
      const beat = lags[i * harmonics];
      const between = tuning.halfBeatPenalty * correlationAt(beat / 2) + tuning.thirdBeatPenalty * correlationAt(beat / 3);
      salience[i] = comb - (between > 0 ? between : 0) / energy;
    }
    return true;
  }
  function bestOf(values) {
    let best = -1;
    let bestValue = 0;
    for (let i = 0; i < values.length; i += 1) {
      const value = values[i] * grid.prior[i];
      if (value > bestValue) {
        bestValue = value;
        best = i;
      }
    }
    return best;
  }
  function accumulate() {
    accumulatedWeight = accumulatedWeight * memory + 1;
    for (let i = 0; i < accumulated.length; i += 1) {
      const positive = salience[i] > 0 ? salience[i] : 0;
      accumulated[i] = accumulated[i] * memory + positive;
      ranking[i] = accumulated[i] / accumulatedWeight * grid.prior[i];
    }
  }
  function refinedTempo(i) {
    if (i === 0 || i === ranking.length - 1) {
      return grid.tempos[i];
    }
    const denominator = ranking[i - 1] - 2 * ranking[i] + ranking[i + 1];
    const offset = denominator === 0 ? 0 : 0.5 * (ranking[i - 1] - ranking[i + 1]) / denominator;
    return grid.tempos[i] * gridRatio ** offset;
  }
  function collectCandidates() {
    const peaks = [];
    for (let i = 0; i < ranking.length; i += 1) {
      if (isLocalPeak(ranking, i)) {
        peaks.push(i);
      }
    }
    return peaks.sort((a, b) => ranking[b] - ranking[a]).slice(0, maxCandidates).map((i) => ({
      tempo: Math.round(refinedTempo(i)),
      count: Math.round(ranking[i] * 1e3),
      confidence: Math.min(1, accumulated[i] / accumulatedWeight)
    })).filter((candidate) => candidate.confidence >= tuning.readingSalience);
  }
  function agreesOverTime(tempo) {
    if (tempogramFrames < agreementFrames) {
      return false;
    }
    let agreeing = 0;
    for (let i = 0; i < agreementFrames; i += 1) {
      agreeing += Math.abs(frameTempos[i] - tempo) <= tuning.stableTolerance * tempo ? 1 : 0;
    }
    return agreeing >= tuning.stableAgreement * agreementFrames;
  }
  function tempogramFrame() {
    if (!computeSalience()) {
      frameTempos[tempogramFrames % agreementFrames] = 0;
      tempogramFrames += 1;
      stableTempo = 0;
      return { candidates: [], isNewlyStable: false };
    }
    const frameBest = bestOf(salience);
    frameTempos[tempogramFrames % agreementFrames] = frameBest < 0 ? 0 : grid.tempos[frameBest];
    tempogramFrames += 1;
    accumulate();
    const candidates = collectCandidates();
    const top = candidates[0];
    const rival = candidates[1];
    const isStable = top !== void 0 && top.confidence >= tuning.stableSalience && (rival === void 0 || top.count >= tuning.stableMargin * rival.count) && agreesOverTime(top.tempo);
    const isSameTempo = isStable && Math.abs(top.tempo - stableTempo) <= tuning.stableTolerance * top.tempo;
    const isNewlyStable = isStable && !isSameTempo;
    if (isNewlyStable) {
      stableTempo = top.tempo;
    }
    return { candidates, isNewlyStable };
  }
  function process(samples) {
    let reading = null;
    for (let i = 0; i < samples.length; i += 1) {
      samplesRing[samplesWritten % fftSize] = samples[i];
      samplesWritten += 1;
      sinceHop += 1;
      if (sinceHop === hop) {
        sinceHop = 0;
        const next = ingest(computeOnsetStrength());
        if (next) {
          reading = reading?.isNewlyStable ? { ...next, isNewlyStable: true } : next;
        }
      }
    }
    return reading;
  }
  function onsetCurve(samples) {
    const curve = new Float32Array(Math.floor(samples.length / hop));
    for (let i = 0; i < samples.length; i += 1) {
      samplesRing[samplesWritten % fftSize] = samples[i];
      samplesWritten += 1;
      if (samplesWritten % hop === 0) {
        curve[samplesWritten / hop - 1] = computeOnsetStrength();
      }
    }
    return curve;
  }
  function reset() {
    onset.reset();
    samplesRing.fill(0);
    ossRing.fill(0);
    recent.fill(0);
    accumulated.fill(0);
    frameTempos.fill(0);
    samplesWritten = 0;
    sinceHop = 0;
    frames = 0;
    accumulatedWeight = 0;
    tempogramFrames = 0;
    stableTempo = 0;
  }
  return {
    candidates: collectCandidates,
    process,
    ingest,
    onsetCurve,
    progress: () => Math.min(1, frames / warmupFrames),
    reset
  };
}

// src/core/realtime-bpm-analyzer.ts
var initialValue = {
  minValidThreshold: () => minValidThreshold,
  validPeaks: () => generateValidPeaksModel(),
  nextIndexPeaks: () => generateNextIndexPeaksModel(),
  skipIndexes: () => 1,
  effectiveBufferTime: () => 0
};
function currentProgress(analyzer) {
  if (analyzer.options.detector === "tempogram") {
    return {
      peaks: Math.floor((analyzer.tempogram?.progress() ?? 0) * requiredPeaks),
      requiredPeaks
    };
  }
  return computeProgress(analyzer.validPeaks);
}
async function readPeaks(analyzer, {
  audioSampleRate,
  channelData,
  bufferSize,
  postMessage
}) {
  const currentMaxIndex = bufferSize * analyzer.skipIndexes;
  const currentMinIndex = currentMaxIndex - bufferSize;
  await analyzer.findPeaks({
    audioSampleRate,
    channelData,
    bufferSize,
    currentMinIndex,
    currentMaxIndex,
    postMessage
  });
  analyzer.skipIndexes++;
  postMessage({ type: "progress", data: computeProgress(analyzer.validPeaks) });
  const data = await computeBpm({
    audioSampleRate,
    data: analyzer.validPeaks,
    tempoRange: analyzer.options.tempoRange
  });
  const { threshold } = data;
  postMessage({ type: "bpm", data });
  if (analyzer.minValidThreshold < threshold && analyzer.effectiveBufferTime / audioSampleRate >= stableWarmUpSeconds2(analyzer)) {
    postMessage({ type: "bpmStable", data });
    await analyzer.clearValidPeaks(threshold);
  }
}
function stableWarmUpSeconds2(analyzer) {
  return analyzer.options.continuousAnalysis ? Math.min(stableWarmUpSeconds, analyzer.computedStabilizationTimeInSeconds) : stableWarmUpSeconds;
}
function readTempogram(analyzer, audioSampleRate, channelData, postMessage) {
  analyzer.tempogram ?? (analyzer.tempogram = createTempogramDetector({ sampleRate: audioSampleRate, tempoRange: analyzer.options.tempoRange }));
  const reading = analyzer.tempogram.process(channelData);
  postMessage({ type: "progress", data: currentProgress(analyzer) });
  if (reading === null) {
    return;
  }
  const data = { bpm: reading.candidates, threshold: 0 };
  postMessage({ type: "bpm", data });
  if (reading.isNewlyStable) {
    postMessage({ type: "bpmStable", data });
  }
}
var RealTimeBpmAnalyzer = class {
  constructor(options = {}) {
    /**
     * Default configuration
     */
    this.options = {
      continuousAnalysis: false,
      stabilizationTime: defaultStabilizationTime,
      muteTimeInIndexes: defaultMuteTimeInIndexes,
      debug: false,
      tempoRange: resolveTempoRange(),
      detector: "peaks"
    };
    /**
     * Minimum valid threshold, below this level result would be irrelevant.
     */
    this.minValidThreshold = initialValue.minValidThreshold();
    /**
     * Contain all valid peaks
     */
    this.validPeaks = initialValue.validPeaks();
    /**
     * Next index (+muteTimeInIndexes samples, see consts.defaultMuteTimeInIndexes) to take care about peaks
     */
    this.nextIndexPeaks = initialValue.nextIndexPeaks();
    /**
     * Number / Position of chunks
     */
    this.skipIndexes = initialValue.skipIndexes();
    this.effectiveBufferTime = initialValue.effectiveBufferTime();
    /**
     * Computed values
     */
    this.computedStabilizationTimeInSeconds = 0;
    Object.assign(this.options, options);
    this.options.tempoRange = resolveTempoRange(options.tempoRange);
    this.options.detector = resolveDetector(options.detector);
    assertTempogramMode(options);
    this.updateComputedValues();
  }
  /**
   * Update the computed values
   */
  updateComputedValues() {
    this.computedStabilizationTimeInSeconds = this.options.stabilizationTime / 1e3;
  }
  /**
   * Reset BPM computation properties to get a fresh start
   */
  reset() {
    this.minValidThreshold = initialValue.minValidThreshold();
    this.validPeaks = initialValue.validPeaks();
    this.nextIndexPeaks = initialValue.nextIndexPeaks();
    this.skipIndexes = initialValue.skipIndexes();
    this.effectiveBufferTime = initialValue.effectiveBufferTime();
    this.tempogram?.reset();
  }
  /**
   * Remve all validPeaks between the minThreshold pass in param to optimize the weight of datas
   * @param minThreshold - Value between 0.9 and 0.2
   */
  async clearValidPeaks(minThreshold) {
    this.minValidThreshold = minThreshold;
    await descendingOverThresholds(async (threshold) => {
      if (threshold < minThreshold && this.validPeaks[threshold] !== void 0) {
        delete this.validPeaks[threshold];
        delete this.nextIndexPeaks[threshold];
      }
      return false;
    });
  }
  /**
   * Attach this function to an audioprocess event on a audio/video node to compute BPM / Tempo in realtime
   * @param options - RealtimeAnalyzeChunkOptions
   * @param options.audioSampleRate - Audio sample rate (44100)
   * @param options.channelData - Channel data
   * @param options.bufferSize - Buffer size (4096)
   * @param options.postMessage - Function to post a message to the processor node
   */
  async analyzeChunk({
    audioSampleRate,
    channelData,
    bufferSize,
    postMessage
  }) {
    if (this.options.debug) {
      postMessage({ type: "analyzeChunk", data: channelData });
    }
    this.effectiveBufferTime += bufferSize;
    if (this.options.detector === "tempogram") {
      readTempogram(this, audioSampleRate, channelData, postMessage);
    } else {
      await readPeaks(this, { audioSampleRate, channelData, bufferSize, postMessage });
    }
    if (this.options.continuousAnalysis && this.effectiveBufferTime / audioSampleRate > this.computedStabilizationTimeInSeconds) {
      this.startOver(postMessage);
    }
  }
  /**
   * Reset, and say so: progress falls back with it, and a consumer shouldn't have to guess why
   * @param postMessage - Function to post a message to the processor node
   */
  startOver(postMessage) {
    this.reset();
    postMessage({ type: "analyzerReset" });
    postMessage({ type: "progress", data: currentProgress(this) });
  }
  /**
   * Find the best threshold with enought peaks
   * @param options - Options for finding peaks
   * @param options.audioSampleRate - Sample rate
   * @param options.channelData - Channel data
   * @param options.bufferSize - Buffer size
   * @param options.currentMinIndex - Current minimum index
   * @param options.currentMaxIndex - Current maximum index
   * @param options.postMessage - Function to post a message to the processor node
   */
  async findPeaks({
    audioSampleRate,
    channelData,
    bufferSize,
    currentMinIndex,
    currentMaxIndex,
    postMessage
  }) {
    await descendingOverThresholds(async (threshold) => {
      if (this.nextIndexPeaks[threshold] >= currentMaxIndex) {
        return false;
      }
      const offsetForNextPeak = Math.max(
        0,
        this.nextIndexPeaks[threshold] - currentMinIndex
      );
      const { peaks, threshold: atThreshold } = findPeaksAtThreshold({
        audioSampleRate,
        data: channelData,
        threshold,
        offset: offsetForNextPeak
      });
      if (peaks.length === 0) {
        return false;
      }
      for (const relativeChunkPeak of peaks) {
        const index = currentMinIndex + relativeChunkPeak;
        this.nextIndexPeaks[atThreshold] = index + this.options.muteTimeInIndexes;
        this.validPeaks[atThreshold].push(index);
        if (this.options.debug) {
          postMessage({
            type: "validPeak",
            data: {
              threshold: atThreshold,
              index
            }
          });
        }
      }
      const kept = this.validPeaks[atThreshold];
      if (kept.length > maxKeptPeaks) {
        kept.splice(0, kept.length - maxKeptPeaks);
      }
      return false;
    }, this.minValidThreshold);
  }
};

// src/core/sample-clock.ts
var windowSeconds = 1;
var toleranceSeconds = 0.02;
var longestOwedSeconds = 2;
var pauseSeconds = 0.5;
var behindShare = 0.05;
var windowsToRecover = 3;
var windowsToGoBlind = 3;
var lostToStartOverSeconds = 0.3;
var windowsToNotice = 3;
function createSampleClock(sampleRate2) {
  const windowFrames = windowSeconds * sampleRate2;
  const tolerance = toleranceSeconds * sampleRate2;
  const longestOwed = longestOwedSeconds * sampleRate2;
  const pause = pauseSeconds * sampleRate2;
  const blindAfter = windowsToGoBlind * windowFrames;
  const lostToStartOver = lostToStartOverSeconds * sampleRate2;
  const notice = windowsToNotice * windowFrames;
  let offset = null;
  let rendered = 0;
  let smallest = Number.POSITIVE_INFINITY;
  let credited = 0;
  let owed = 0;
  let pace = 0;
  let accrued = 0;
  let renderedInWindow = 0;
  let lastDelivered = Number.NEGATIVE_INFINITY;
  let renderedAtLastDelivered = 0;
  let paused = false;
  let behind = false;
  let cleanWindows = 0;
  let renderedAtLastReport = null;
  let renderedAtLock = null;
  let lockPrecedesLoss = false;
  let lostSinceForgotten = 0;
  let mustStartOver = false;
  function startOver() {
    offset = null;
    lastDelivered = Number.NEGATIVE_INFINITY;
    paused = false;
    credited = 0;
    owed = 0;
    smallest = Number.POSITIVE_INFINITY;
  }
  function settle() {
    const gained = smallest - credited;
    if (gained > longestOwed) {
      startOver();
      return gained;
    }
    if (gained >= tolerance) {
      owed = Math.min(longestOwed, owed + gained);
      credited += gained;
      return gained;
    }
    return 0;
  }
  function judge(lost) {
    lostSinceForgotten += lost;
    if (lost >= behindShare * renderedInWindow) {
      if (!behind) {
        lockPrecedesLoss = renderedAtLock !== null && rendered - renderedAtLock >= notice;
      }
      behind = true;
      cleanWindows = 0;
    } else if (behind) {
      cleanWindows += 1;
      behind = cleanWindows < windowsToRecover;
    }
    if (behind && !lockPrecedesLoss && lostSinceForgotten >= lostToStartOver) {
      mustStartOver = true;
    }
  }
  function closeWindow() {
    if (smallest !== Number.POSITIVE_INFINITY) {
      judge(settle());
    }
    pace = owed / renderedInWindow;
    smallest = Number.POSITIVE_INFINITY;
    renderedInWindow = 0;
  }
  function isBlind() {
    return renderedAtLastReport !== null && rendered - renderedAtLastReport > blindAfter;
  }
  function forget() {
    renderedAtLock = null;
    lockPrecedesLoss = false;
    lostSinceForgotten = 0;
    mustStartOver = false;
  }
  return {
    observe(deliveredSeconds) {
      const delivered = deliveredSeconds * sampleRate2;
      if (!Number.isFinite(delivered) || delivered < 0) {
        return;
      }
      renderedAtLastReport = rendered;
      if (delivered < lastDelivered) {
        startOver();
      }
      offset ?? (offset = delivered - rendered);
      if (delivered > lastDelivered) {
        if (paused) {
          offset = delivered - rendered - credited;
          smallest = Number.POSITIVE_INFINITY;
          paused = false;
        }
        lastDelivered = delivered;
        renderedAtLastDelivered = rendered;
      } else if (rendered - renderedAtLastDelivered > pause) {
        paused = true;
      }
      if (paused) {
        return;
      }
      const deficit = delivered - offset - rendered;
      smallest = Math.min(smallest, deficit);
    },
    advance(frames) {
      rendered += frames;
      renderedInWindow += frames;
      if (renderedInWindow >= windowFrames) {
        closeWindow();
      }
      accrued = Math.min(accrued + pace * frames, Math.max(owed, frames));
      if (accrued >= frames && owed >= frames) {
        accrued -= frames;
        owed -= frames;
        return true;
      }
      return false;
    },
    isBehind: () => behind,
    offerLock() {
      if (behind || isBlind()) {
        mustStartOver = true;
        return false;
      }
      renderedAtLock = rendered;
      return true;
    },
    takeStartOver() {
      if (!mustStartOver || behind || isBlind()) {
        return false;
      }
      forget();
      return true;
    },
    forget
  };
}

// src/processor/realtime-bpm-processor.ts
var renderQuantumFrames = 128;
var RealTimeBpmProcessor = class extends AudioWorkletProcessor {
  constructor(options) {
    super(options);
    this.stopped = false;
    // Guards against re-entrant analyzeChunk calls. process() is invoked every
    // render quantum; without this flag, a slow analysis could have multiple
    // concurrent invocations mutating the analyzer's shared state.
    this.analysisInProgress = false;
    // Made by the first report of a live input's clock: a source the audio thread pulls waits for it and loses nothing.
    this.sampleClock = null;
    this.silentQuantum = new Float32Array(renderQuantumFrames);
    this.aggregate = chunkAggregator();
    this.realTimeBpmAnalyzer = new RealTimeBpmAnalyzer(
      options.processorOptions
    );
    this.port.addEventListener("message", this.onMessage.bind(this));
    this.port.start();
  }
  /**
   * Handle message event
   * @param event Contain event data from main process
   */
  onMessage(event) {
    if (!event?.data) {
      return;
    }
    switch (event.data.type) {
      case "reset": {
        this.realTimeBpmAnalyzer.reset();
        this.sampleClock?.forget();
        break;
      }
      case "stop": {
        this.stopped = true;
        break;
      }
      case "delivered": {
        this.sampleClock ?? (this.sampleClock = createSampleClock(sampleRate));
        this.sampleClock.observe(event.data.seconds);
        break;
      }
      default:
    }
  }
  /**
   * Process function to handle chunks of data
   * @param inputs Inputs (the data we need to process)
   * @param _outputs Outputs (not useful for now)
   * @param _parameters Parameters
   * @returns Process ended successfully
   */
  process(inputs, _outputs, _parameters) {
    const currentChunk = inputs[0][0];
    if (this.stopped) {
      return true;
    }
    const owesSilence = this.sampleClock?.advance(renderQuantumFrames) ?? false;
    if (this.sampleClock?.takeStartOver()) {
      this.realTimeBpmAnalyzer.startOver((event) => {
        this.port.postMessage(event);
      });
    }
    if (!currentChunk) {
      return true;
    }
    if (owesSilence) {
      this.analyze(this.silentQuantum, true);
    }
    this.analyze(currentChunk);
    return true;
  }
  /**
   * Aggregates a quantum, and analyzes the buffer when it is full
   * @param currentChunk The quantum
   * @param anotherFollows Whether another quantum is aggregated at once, over the buffer an analysis may still be reading
   */
  analyze(currentChunk, anotherFollows = false) {
    const { isBufferFull, buffer, bufferSize } = this.aggregate(currentChunk);
    if (isBufferFull && !this.analysisInProgress) {
      this.analysisInProgress = true;
      this.realTimeBpmAnalyzer.analyzeChunk({
        audioSampleRate: sampleRate,
        channelData: anotherFollows ? buffer.slice() : buffer,
        bufferSize,
        postMessage: (event) => {
          if (event.type === "bpmStable" && this.sampleClock?.offerLock() === false) {
            return;
          }
          if (event.type === "analyzerReset") {
            this.sampleClock?.forget();
          }
          this.port.postMessage(event);
        }
      }).catch((error) => {
        this.port.postMessage({
          type: "error",
          data: {
            message: error instanceof Error ? error.message : "Unknown error during BPM analysis",
            error: error instanceof Error ? error : new Error(String(error))
          }
        });
      }).finally(() => {
        this.analysisInProgress = false;
      });
    }
  }
};
registerProcessor(realtimeBpmProcessorName, RealTimeBpmProcessor);
var realtime_bpm_processor_default = {};
export {
  RealTimeBpmProcessor,
  realtime_bpm_processor_default as default
};
//# sourceMappingURL=realtime-bpm-processor.js.map
