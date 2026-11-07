// src/core/consts.ts
var realtimeBpmProcessorName = "realtime-bpm-processor";
var startThreshold = 0.95;
var minValidThreshold = 0.2;
var minPeaks = 15;
var requiredPeaks = minPeaks + 1;
var thresholdStep = 0.05;
var maxKeptPeaks = 256;
var frequencyValue = 200;
var qualityValue = 1;
var minBpmRange = 90;
var maxBpmRange = 180;
var peakSkipDuration = 0.25;
var maxIntervalComparisons = 10;
var defaultStabilizationTime = 2e4;
var stableWarmUpSeconds = 10;
var defaultMuteTimeInIndexes = 1e4;

// src/generated-processor.ts
var realtimeBpmProcessor = '// src/core/consts.ts\nvar realtimeBpmProcessorName = "realtime-bpm-processor";\nvar startThreshold = 0.95;\nvar minValidThreshold = 0.2;\nvar minPeaks = 15;\nvar requiredPeaks = minPeaks + 1;\nvar thresholdStep = 0.05;\nvar maxKeptPeaks = 256;\nvar minBpmRange = 90;\nvar maxBpmRange = 180;\nvar peakSkipDuration = 0.25;\nvar maxIntervalComparisons = 10;\nvar defaultBufferSize = 4096;\nvar defaultStabilizationTime = 2e4;\nvar stableWarmUpSeconds = 10;\nvar defaultMuteTimeInIndexes = 1e4;\n\n// src/core/utils.ts\nvar thresholdDecimals = 1e9;\nfunction thresholdLadder(minValidThreshold2, startThreshold2, thresholdStep2) {\n  const rungs = [];\n  const maxRungs = Math.max(1, Math.ceil(startThreshold2 / thresholdStep2));\n  for (let n = 1; n <= maxRungs; n++) {\n    const threshold = Math.round((startThreshold2 - n * thresholdStep2) * thresholdDecimals) / thresholdDecimals;\n    rungs.push(threshold);\n    if (threshold <= minValidThreshold2) {\n      break;\n    }\n  }\n  return rungs;\n}\nasync function descendingOverThresholds(onThreshold, minValidThreshold2 = minValidThreshold, startThreshold2 = startThreshold, thresholdStep2 = thresholdStep) {\n  for (const threshold of thresholdLadder(minValidThreshold2, startThreshold2, thresholdStep2)) {\n    const shouldExit = await onThreshold(threshold);\n    if (shouldExit) {\n      break;\n    }\n  }\n}\nfunction generateThresholdMap(initialValueFactory, minValidThreshold2 = minValidThreshold, startThreshold2 = startThreshold, thresholdStep2 = thresholdStep) {\n  const object = {};\n  for (const threshold of thresholdLadder(minValidThreshold2, startThreshold2, thresholdStep2)) {\n    object[threshold.toString()] = initialValueFactory();\n  }\n  return object;\n}\nfunction generateValidPeaksModel(minValidThreshold2 = minValidThreshold, startThreshold2 = startThreshold, thresholdStep2 = thresholdStep) {\n  return generateThresholdMap(\n    () => [],\n    minValidThreshold2,\n    startThreshold2,\n    thresholdStep2\n  );\n}\nfunction generateNextIndexPeaksModel(minValidThreshold2 = minValidThreshold, startThreshold2 = startThreshold, thresholdStep2 = thresholdStep) {\n  return generateThresholdMap(\n    () => 0,\n    minValidThreshold2,\n    startThreshold2,\n    thresholdStep2\n  );\n}\nfunction chunkAggregator(bufferSize = defaultBufferSize) {\n  const buffer = new Float32Array(bufferSize);\n  let bytesWritten = 0;\n  return function(pcmData) {\n    if (bytesWritten >= bufferSize) {\n      bytesWritten = 0;\n    }\n    const writable = Math.min(pcmData.length, bufferSize - bytesWritten);\n    buffer.set(pcmData.subarray(0, writable), bytesWritten);\n    bytesWritten += writable;\n    const full = bytesWritten >= bufferSize;\n    return {\n      isBufferFull: full,\n      // Full case: return the shared buffer (safe because RealTimeBpmProcessor\'s\n      // analysisInProgress guard prevents a second analyzeChunk from reading\n      // the buffer while a new chunk is being written).\n      // Partial case: zero-copy view matching the written length.\n      buffer: full ? buffer : buffer.subarray(0, bytesWritten),\n      bufferSize\n    };\n  };\n}\nfunction computeIndexesToSkip(durationSeconds, sampleRate2) {\n  return Math.round(durationSeconds * sampleRate2);\n}\n\n// src/core/peak-detection.ts\nfunction findPeaksAtThreshold({\n  audioSampleRate,\n  data,\n  threshold,\n  offset = 0\n}) {\n  if (threshold < 0 || threshold > 1) {\n    throw new Error(\n      "Invalid threshold: " + threshold + ". Threshold must be between 0 and 1."\n    );\n  }\n  if (audioSampleRate <= 0) {\n    throw new Error(\n      "Invalid sample rate: " + audioSampleRate + ". Sample rate must be positive."\n    );\n  }\n  const peaks = [];\n  const skipForwardIndexes = computeIndexesToSkip(\n    peakSkipDuration,\n    audioSampleRate\n  );\n  const { length } = data;\n  for (let i = offset; i < length; i += 1) {\n    if (data[i] > threshold) {\n      peaks.push(i);\n      i += skipForwardIndexes - 1;\n    }\n  }\n  return {\n    peaks,\n    threshold\n  };\n}\n\n// src/core/tempo.ts\nasync function computeBpm({\n  audioSampleRate,\n  data,\n  tempoRange\n}) {\n  let hasPeaks = false;\n  let foundThreshold = minValidThreshold;\n  await descendingOverThresholds(async (threshold) => {\n    if (hasPeaks) {\n      return true;\n    }\n    if (data[threshold] && data[threshold].length >= requiredPeaks) {\n      hasPeaks = true;\n      foundThreshold = threshold;\n    }\n    return false;\n  });\n  if (hasPeaks && foundThreshold) {\n    const intervals = identifyIntervals(data[foundThreshold]);\n    const tempos = groupByTempo({ audioSampleRate, intervalCounts: intervals, tempoRange });\n    const candidates = getTopCandidates(tempos);\n    const bpmCandidates = {\n      bpm: candidates,\n      threshold: foundThreshold\n    };\n    return bpmCandidates;\n  }\n  return {\n    bpm: [],\n    threshold: foundThreshold\n  };\n}\nfunction computeProgress(data) {\n  const mostPeaks = Math.max(0, ...Object.values(data).map((peaks) => peaks.length));\n  return {\n    peaks: Math.min(mostPeaks, requiredPeaks),\n    requiredPeaks\n  };\n}\nfunction getTopCandidates(candidates, length = 5) {\n  return candidates.sort((a, b) => b.count - a.count).slice(0, length);\n}\nfunction identifyIntervals(peaks) {\n  const intervals = [];\n  for (let n = 0; n < peaks.length; n++) {\n    for (let i = 1; i < maxIntervalComparisons; i++) {\n      const peakIndex = n + i;\n      if (peakIndex >= peaks.length) {\n        break;\n      }\n      const interval = peaks[peakIndex] - peaks[n];\n      const foundInterval = intervals.find(\n        (intervalCount) => intervalCount.interval === interval\n      );\n      if (foundInterval) {\n        const index = intervals.indexOf(foundInterval);\n        intervals[index] = {\n          interval: foundInterval.interval,\n          count: foundInterval.count + 1\n        };\n      } else {\n        intervals.push({\n          interval,\n          count: 1\n        });\n      }\n    }\n  }\n  return intervals;\n}\nfunction resolveTempoRange(tempoRange) {\n  if (tempoRange === void 0) {\n    return { min: minBpmRange, max: maxBpmRange };\n  }\n  const min = tempoRange?.min;\n  const max = tempoRange?.max;\n  const isPositiveFinite = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;\n  if (!isPositiveFinite(min) || !isPositiveFinite(max)) {\n    throw new RangeError(\n      `Invalid tempoRange: min and max must be positive finite numbers (got min=${String(min)}, max=${String(max)}).`\n    );\n  }\n  if (max < min * 2) {\n    throw new RangeError(\n      `Invalid tempoRange: max (${max}) must be at least twice min (${min}) so that every tempo has an octave inside the range.`\n    );\n  }\n  return { min, max };\n}\nfunction resolveDetector(detector) {\n  if (detector === void 0 || detector === "peaks" || detector === "tempogram") {\n    return detector ?? "peaks";\n  }\n  throw new RangeError(`Invalid detector: ${String(detector)}. Use \'peaks\' or \'tempogram\'.`);\n}\nfunction groupByTempo({\n  audioSampleRate,\n  intervalCounts,\n  tempoRange\n}) {\n  const { min, max } = resolveTempoRange(tempoRange);\n  const tempoCounts = [];\n  for (const intervalCount of intervalCounts) {\n    if (intervalCount.interval === 0) {\n      continue;\n    }\n    const absoluteInterval = Math.abs(intervalCount.interval);\n    let theoreticalTempo = 60 / (absoluteInterval / audioSampleRate);\n    while (theoreticalTempo < min) {\n      theoreticalTempo *= 2;\n    }\n    while (theoreticalTempo > max) {\n      theoreticalTempo /= 2;\n    }\n    theoreticalTempo = Math.round(theoreticalTempo);\n    let foundTempo = tempoCounts.find(\n      (tempoCount) => tempoCount.tempo === theoreticalTempo\n    );\n    if (foundTempo) {\n      const index = tempoCounts.indexOf(foundTempo);\n      tempoCounts[index] = {\n        tempo: foundTempo.tempo,\n        count: foundTempo.count + intervalCount.count,\n        confidence: foundTempo.confidence\n      };\n      foundTempo = tempoCounts[index];\n    }\n    if (!foundTempo) {\n      const tempo = {\n        tempo: theoreticalTempo,\n        count: intervalCount.count,\n        confidence: 0\n      };\n      tempoCounts.push(tempo);\n    }\n  }\n  return withConfidence(tempoCounts);\n}\nfunction withConfidence(tempos) {\n  const countByTempo = new Map(tempos.map((t) => [t.tempo, t.count]));\n  const totalVotes = tempos.reduce((sum, t) => sum + t.count, 0);\n  return tempos.map((t) => {\n    const support = (countByTempo.get(t.tempo - 1) ?? 0) + t.count + (countByTempo.get(t.tempo + 1) ?? 0);\n    return {\n      tempo: t.tempo,\n      count: t.count,\n      confidence: totalVotes > 0 ? support / totalVotes : 0\n    };\n  });\n}\n\n// src/core/tempogram.ts\nvar defaultTempogramTuning = {\n  frameRate: 100,\n  bands: [30, 200, 500, 1500, 4e3, 1e4],\n  compression: 1e3,\n  localMeanSeconds: 0.5,\n  windowSeconds: 8,\n  warmupSeconds: 4,\n  updateSeconds: 0.5,\n  combBeats: 4,\n  halfLifeSeconds: 16,\n  halfBeatPenalty: 0,\n  thirdBeatPenalty: 0.3,\n  priorBpm: 80,\n  priorOctaves: 1.7,\n  stableSeconds: 8,\n  stableAgreement: 0.8,\n  stableTolerance: 0.02,\n  stableSalience: 0.15,\n  stableMargin: 1.25,\n  readingSalience: 0.02\n};\nvar defaultTempogramRange = { min: 90, max: 180 };\nfunction assertTempogramMode({ tempogramMode, detector, tempoRange, continuousAnalysis }) {\n  if (tempogramMode === void 0) {\n    return;\n  }\n  if (tempogramMode !== "extension") {\n    throw new RangeError(`Invalid tempogramMode: ${String(tempogramMode)}. Use \'extension\'.`);\n  }\n  const { min, max } = defaultTempogramRange;\n  if (detector !== "tempogram") {\n    throw new RangeError("tempogramMode needs detector: \'tempogram\'.");\n  }\n  if (tempoRange !== void 0 && (tempoRange.min !== min || tempoRange.max !== max)) {\n    throw new RangeError(`tempogramMode \'extension\' searches ${min} to ${max} BPM, and tempoRange asks for another range.`);\n  }\n  if (continuousAnalysis) {\n    throw new RangeError("tempogramMode \'extension\' was measured without continuousAnalysis, whose reset can keep the tempogram from ever reaching stable.");\n  }\n}\nvar gridRatio = 1.01;\nvar loudnessDecay = 0.9995;\nvar minimumLoudness = 0.05;\nvar smoothingWeights = [1 / 9, 2 / 9, 3 / 9, 2 / 9, 1 / 9];\nvar maxCandidates = 5;\nfunction createFft(size) {\n  const cosines = new Float64Array(size / 2);\n  const sines = new Float64Array(size / 2);\n  const reversed = new Uint32Array(size);\n  const bits = Math.log2(size);\n  for (let i = 0; i < size / 2; i += 1) {\n    cosines[i] = Math.cos(2 * Math.PI * i / size);\n    sines[i] = -Math.sin(2 * Math.PI * i / size);\n  }\n  for (let i = 0; i < size; i += 1) {\n    let value = 0;\n    for (let bit = 0; bit < bits; bit += 1) {\n      value = value << 1 | i >> bit & 1;\n    }\n    reversed[i] = value;\n  }\n  return function fft(re, im) {\n    for (let i = 0; i < size; i += 1) {\n      const j = reversed[i];\n      if (j > i) {\n        const swapped = re[i];\n        re[i] = re[j];\n        re[j] = swapped;\n        const swappedIm = im[i];\n        im[i] = im[j];\n        im[j] = swappedIm;\n      }\n    }\n    for (let half = 1; half < size; half *= 2) {\n      const step = size / (2 * half);\n      for (let start = 0; start < size; start += 2 * half) {\n        for (let k = 0; k < half; k += 1) {\n          const a = start + k;\n          const b = a + half;\n          const wr = cosines[k * step];\n          const wi = sines[k * step];\n          const tr = re[b] * wr - im[b] * wi;\n          const ti = re[b] * wi + im[b] * wr;\n          re[b] = re[a] - tr;\n          im[b] = im[a] - ti;\n          re[a] += tr;\n          im[a] += ti;\n        }\n      }\n    }\n  };\n}\nfunction createOnsetStage(sampleRate2, frameRate, tuning) {\n  const fftSize = 2 ** Math.round(Math.log2(0.023 * sampleRate2));\n  const bins = fftSize / 2;\n  const fft = createFft(fftSize);\n  const re = new Float64Array(fftSize);\n  const im = new Float64Array(fftSize);\n  const previousLog = new Float64Array(bins);\n  const nyquist = sampleRate2 / 2;\n  const edges = tuning.bands.map((hz) => Math.min(bins, Math.max(1, Math.round(hz / nyquist * bins))));\n  const bandCount = edges.length - 1;\n  const localMeans = new Float64Array(bandCount);\n  const meanStep = 1 / (tuning.localMeanSeconds * frameRate);\n  let loudness = minimumLoudness;\n  let hasPrevious = false;\n  function frame() {\n    im.fill(0);\n    fft(re, im);\n    let peak = 0;\n    for (let bin = 1; bin < bins; bin += 1) {\n      const power = re[bin] * re[bin] + im[bin] * im[bin];\n      re[bin] = power;\n      peak = power > peak ? power : peak;\n    }\n    loudness = Math.max(Math.sqrt(peak), loudness * loudnessDecay, minimumLoudness);\n    const scale = tuning.compression / loudness;\n    let strength = 0;\n    for (let band = 0; band < bandCount; band += 1) {\n      const first = edges[band];\n      const end = edges[band + 1];\n      let flux = 0;\n      for (let bin = first; bin < end; bin += 1) {\n        const logarithm = Math.log(1 + scale * Math.sqrt(re[bin]));\n        const rise = logarithm - previousLog[bin];\n        previousLog[bin] = logarithm;\n        flux += rise > 0 ? rise : 0;\n      }\n      flux /= Math.max(1, end - first);\n      localMeans[band] += meanStep * (flux - localMeans[band]);\n      const novelty = flux - localMeans[band];\n      strength += novelty > 0 ? novelty : 0;\n    }\n    if (!hasPrevious) {\n      hasPrevious = true;\n      return 0;\n    }\n    return strength;\n  }\n  function reset() {\n    previousLog.fill(0);\n    localMeans.fill(0);\n    loudness = minimumLoudness;\n    hasPrevious = false;\n  }\n  return { frame, re, fftSize, reset };\n}\nfunction createTempoGrid(range, frameRate, tuning) {\n  const size = Math.floor(Math.log(range.max / range.min) / Math.log(gridRatio)) + 1;\n  const harmonics = tuning.combBeats;\n  const tempos = new Float64Array(size);\n  const prior = new Float64Array(size);\n  const lags = new Float64Array(size * harmonics);\n  const windowFrames = Math.round(tuning.windowSeconds * frameRate);\n  let maxLag = 0;\n  for (let i = 0; i < size; i += 1) {\n    const tempo = range.min * gridRatio ** i;\n    tempos[i] = tempo;\n    prior[i] = Math.exp(-0.5 * (Math.log2(tempo / tuning.priorBpm) / tuning.priorOctaves) ** 2);\n    for (let k = 0; k < harmonics; k += 1) {\n      const lag = (k + 1) * 60 * frameRate / tempo;\n      lags[i * harmonics + k] = lag;\n      maxLag = lag < windowFrames - 1 && lag > maxLag ? lag : maxLag;\n    }\n  }\n  return { tempos, prior, lags, harmonics, maxLag: Math.ceil(maxLag) + 1 };\n}\nfunction isLocalPeak(values, i) {\n  const left = i > 0 ? values[i - 1] : Number.NEGATIVE_INFINITY;\n  const right = i < values.length - 1 ? values[i + 1] : Number.NEGATIVE_INFINITY;\n  return values[i] > 0 && values[i] >= left && values[i] >= right;\n}\nfunction createTempogramDetector({\n  sampleRate: sampleRate2,\n  tempoRange,\n  tuning: overrides\n}) {\n  const tuning = { ...defaultTempogramTuning, ...overrides };\n  const hop = Math.round(sampleRate2 / tuning.frameRate);\n  const frameRate = sampleRate2 / hop;\n  const onset = createOnsetStage(sampleRate2, frameRate, tuning);\n  const grid = createTempoGrid(tempoRange ?? defaultTempogramRange, frameRate, tuning);\n  const { fftSize } = onset;\n  const hann = Float64Array.from({ length: fftSize }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / fftSize));\n  const samplesRing = new Float32Array(fftSize);\n  const windowFrames = Math.round(tuning.windowSeconds * frameRate);\n  const ossRing = new Float32Array(2 * windowFrames);\n  const recent = new Float64Array(smoothingWeights.length);\n  const centred = new Float64Array(windowFrames);\n  const autocorrelation = new Float64Array(grid.maxLag + 1);\n  const salience = new Float64Array(grid.tempos.length);\n  const accumulated = new Float64Array(grid.tempos.length);\n  const ranking = new Float64Array(grid.tempos.length);\n  const updateFrames = Math.max(1, Math.round(tuning.updateSeconds * frameRate));\n  const warmupFrames = Math.round(tuning.warmupSeconds * frameRate);\n  const memory = 0.5 ** (tuning.updateSeconds / tuning.halfLifeSeconds);\n  const agreementFrames = Math.max(1, Math.round(tuning.stableSeconds / tuning.updateSeconds));\n  const frameTempos = new Float64Array(agreementFrames);\n  let samplesWritten = 0;\n  let sinceHop = 0;\n  let frames = 0;\n  let accumulatedWeight = 0;\n  let tempogramFrames = 0;\n  let stableTempo = 0;\n  function computeOnsetStrength() {\n    const { re } = onset;\n    const position = samplesWritten % fftSize;\n    for (let i = 0; i < fftSize; i += 1) {\n      re[i] = samplesRing[(position + i) % fftSize] * hann[i];\n    }\n    return onset.frame();\n  }\n  function ingest(onsetStrength) {\n    recent[frames % recent.length] = onsetStrength;\n    let strength = 0;\n    for (let i = 0; i < recent.length; i += 1) {\n      strength += recent[(frames + recent.length - i) % recent.length] * smoothingWeights[i];\n    }\n    const slot = frames % windowFrames;\n    ossRing[slot] = strength;\n    ossRing[slot + windowFrames] = strength;\n    frames += 1;\n    return frames >= warmupFrames && (frames - warmupFrames) % updateFrames === 0 ? tempogramFrame() : null;\n  }\n  function correlationAt(lag) {\n    const low = Math.floor(lag);\n    return autocorrelation[low] + (lag - low) * (autocorrelation[low + 1] - autocorrelation[low]);\n  }\n  function computeSalience() {\n    const length = Math.min(frames, windowFrames);\n    const first = frames <= windowFrames ? 0 : frames % windowFrames;\n    let mean = 0;\n    for (let i = 0; i < length; i += 1) {\n      mean += ossRing[first + i];\n    }\n    mean /= length;\n    for (let i = 0; i < length; i += 1) {\n      centred[i] = ossRing[first + i] - mean;\n    }\n    const lagEnd = Math.min(grid.maxLag, length - 1);\n    for (let lag = 0; lag <= lagEnd; lag += 1) {\n      let sum = 0;\n      for (let i = lag; i < length; i += 1) {\n        sum += centred[i] * centred[i - lag];\n      }\n      autocorrelation[lag] = sum * length / (length - lag);\n    }\n    const energy = autocorrelation[0];\n    if (energy < 1e-12) {\n      return false;\n    }\n    const { lags, harmonics } = grid;\n    for (let i = 0; i < salience.length; i += 1) {\n      let sum = 0;\n      let weight = 0;\n      for (let k = 0; k < harmonics; k += 1) {\n        const lag = lags[i * harmonics + k];\n        if (lag >= lagEnd) {\n          break;\n        }\n        sum += correlationAt(lag);\n        weight += 1;\n      }\n      const comb = weight > 0 ? sum / (weight * energy) : 0;\n      const beat = lags[i * harmonics];\n      const between = tuning.halfBeatPenalty * correlationAt(beat / 2) + tuning.thirdBeatPenalty * correlationAt(beat / 3);\n      salience[i] = comb - (between > 0 ? between : 0) / energy;\n    }\n    return true;\n  }\n  function bestOf(values) {\n    let best = -1;\n    let bestValue = 0;\n    for (let i = 0; i < values.length; i += 1) {\n      const value = values[i] * grid.prior[i];\n      if (value > bestValue) {\n        bestValue = value;\n        best = i;\n      }\n    }\n    return best;\n  }\n  function accumulate() {\n    accumulatedWeight = accumulatedWeight * memory + 1;\n    for (let i = 0; i < accumulated.length; i += 1) {\n      const positive = salience[i] > 0 ? salience[i] : 0;\n      accumulated[i] = accumulated[i] * memory + positive;\n      ranking[i] = accumulated[i] / accumulatedWeight * grid.prior[i];\n    }\n  }\n  function refinedTempo(i) {\n    if (i === 0 || i === ranking.length - 1) {\n      return grid.tempos[i];\n    }\n    const denominator = ranking[i - 1] - 2 * ranking[i] + ranking[i + 1];\n    const offset = denominator === 0 ? 0 : 0.5 * (ranking[i - 1] - ranking[i + 1]) / denominator;\n    return grid.tempos[i] * gridRatio ** offset;\n  }\n  function collectCandidates() {\n    const peaks = [];\n    for (let i = 0; i < ranking.length; i += 1) {\n      if (isLocalPeak(ranking, i)) {\n        peaks.push(i);\n      }\n    }\n    return peaks.sort((a, b) => ranking[b] - ranking[a]).slice(0, maxCandidates).map((i) => ({\n      tempo: Math.round(refinedTempo(i)),\n      count: Math.round(ranking[i] * 1e3),\n      confidence: Math.min(1, accumulated[i] / accumulatedWeight)\n    })).filter((candidate) => candidate.confidence >= tuning.readingSalience);\n  }\n  function agreesOverTime(tempo) {\n    if (tempogramFrames < agreementFrames) {\n      return false;\n    }\n    let agreeing = 0;\n    for (let i = 0; i < agreementFrames; i += 1) {\n      agreeing += Math.abs(frameTempos[i] - tempo) <= tuning.stableTolerance * tempo ? 1 : 0;\n    }\n    return agreeing >= tuning.stableAgreement * agreementFrames;\n  }\n  function tempogramFrame() {\n    if (!computeSalience()) {\n      frameTempos[tempogramFrames % agreementFrames] = 0;\n      tempogramFrames += 1;\n      stableTempo = 0;\n      return { candidates: [], isNewlyStable: false };\n    }\n    const frameBest = bestOf(salience);\n    frameTempos[tempogramFrames % agreementFrames] = frameBest < 0 ? 0 : grid.tempos[frameBest];\n    tempogramFrames += 1;\n    accumulate();\n    const candidates = collectCandidates();\n    const top = candidates[0];\n    const rival = candidates[1];\n    const isStable = top !== void 0 && top.confidence >= tuning.stableSalience && (rival === void 0 || top.count >= tuning.stableMargin * rival.count) && agreesOverTime(top.tempo);\n    const isSameTempo = isStable && Math.abs(top.tempo - stableTempo) <= tuning.stableTolerance * top.tempo;\n    const isNewlyStable = isStable && !isSameTempo;\n    if (isNewlyStable) {\n      stableTempo = top.tempo;\n    }\n    return { candidates, isNewlyStable };\n  }\n  function process(samples) {\n    let reading = null;\n    for (let i = 0; i < samples.length; i += 1) {\n      samplesRing[samplesWritten % fftSize] = samples[i];\n      samplesWritten += 1;\n      sinceHop += 1;\n      if (sinceHop === hop) {\n        sinceHop = 0;\n        const next = ingest(computeOnsetStrength());\n        if (next) {\n          reading = reading?.isNewlyStable ? { ...next, isNewlyStable: true } : next;\n        }\n      }\n    }\n    return reading;\n  }\n  function onsetCurve(samples) {\n    const curve = new Float32Array(Math.floor(samples.length / hop));\n    for (let i = 0; i < samples.length; i += 1) {\n      samplesRing[samplesWritten % fftSize] = samples[i];\n      samplesWritten += 1;\n      if (samplesWritten % hop === 0) {\n        curve[samplesWritten / hop - 1] = computeOnsetStrength();\n      }\n    }\n    return curve;\n  }\n  function reset() {\n    onset.reset();\n    samplesRing.fill(0);\n    ossRing.fill(0);\n    recent.fill(0);\n    accumulated.fill(0);\n    frameTempos.fill(0);\n    samplesWritten = 0;\n    sinceHop = 0;\n    frames = 0;\n    accumulatedWeight = 0;\n    tempogramFrames = 0;\n    stableTempo = 0;\n  }\n  return {\n    candidates: collectCandidates,\n    process,\n    ingest,\n    onsetCurve,\n    progress: () => Math.min(1, frames / warmupFrames),\n    reset\n  };\n}\n\n// src/core/realtime-bpm-analyzer.ts\nvar initialValue = {\n  minValidThreshold: () => minValidThreshold,\n  validPeaks: () => generateValidPeaksModel(),\n  nextIndexPeaks: () => generateNextIndexPeaksModel(),\n  skipIndexes: () => 1,\n  effectiveBufferTime: () => 0\n};\nfunction currentProgress(analyzer) {\n  if (analyzer.options.detector === "tempogram") {\n    return {\n      peaks: Math.floor((analyzer.tempogram?.progress() ?? 0) * requiredPeaks),\n      requiredPeaks\n    };\n  }\n  return computeProgress(analyzer.validPeaks);\n}\nasync function readPeaks(analyzer, {\n  audioSampleRate,\n  channelData,\n  bufferSize,\n  postMessage\n}) {\n  const currentMaxIndex = bufferSize * analyzer.skipIndexes;\n  const currentMinIndex = currentMaxIndex - bufferSize;\n  await analyzer.findPeaks({\n    audioSampleRate,\n    channelData,\n    bufferSize,\n    currentMinIndex,\n    currentMaxIndex,\n    postMessage\n  });\n  analyzer.skipIndexes++;\n  postMessage({ type: "progress", data: computeProgress(analyzer.validPeaks) });\n  const data = await computeBpm({\n    audioSampleRate,\n    data: analyzer.validPeaks,\n    tempoRange: analyzer.options.tempoRange\n  });\n  const { threshold } = data;\n  postMessage({ type: "bpm", data });\n  if (analyzer.minValidThreshold < threshold && analyzer.effectiveBufferTime / audioSampleRate >= stableWarmUpSeconds2(analyzer)) {\n    postMessage({ type: "bpmStable", data });\n    await analyzer.clearValidPeaks(threshold);\n  }\n}\nfunction stableWarmUpSeconds2(analyzer) {\n  return analyzer.options.continuousAnalysis ? Math.min(stableWarmUpSeconds, analyzer.computedStabilizationTimeInSeconds) : stableWarmUpSeconds;\n}\nfunction readTempogram(analyzer, audioSampleRate, channelData, postMessage) {\n  analyzer.tempogram ?? (analyzer.tempogram = createTempogramDetector({ sampleRate: audioSampleRate, tempoRange: analyzer.options.tempoRange }));\n  const reading = analyzer.tempogram.process(channelData);\n  postMessage({ type: "progress", data: currentProgress(analyzer) });\n  if (reading === null) {\n    return;\n  }\n  const data = { bpm: reading.candidates, threshold: 0 };\n  postMessage({ type: "bpm", data });\n  if (reading.isNewlyStable) {\n    postMessage({ type: "bpmStable", data });\n  }\n}\nvar RealTimeBpmAnalyzer = class {\n  constructor(options = {}) {\n    /**\n     * Default configuration\n     */\n    this.options = {\n      continuousAnalysis: false,\n      stabilizationTime: defaultStabilizationTime,\n      muteTimeInIndexes: defaultMuteTimeInIndexes,\n      debug: false,\n      tempoRange: resolveTempoRange(),\n      detector: "peaks"\n    };\n    /**\n     * Minimum valid threshold, below this level result would be irrelevant.\n     */\n    this.minValidThreshold = initialValue.minValidThreshold();\n    /**\n     * Contain all valid peaks\n     */\n    this.validPeaks = initialValue.validPeaks();\n    /**\n     * Next index (+muteTimeInIndexes samples, see consts.defaultMuteTimeInIndexes) to take care about peaks\n     */\n    this.nextIndexPeaks = initialValue.nextIndexPeaks();\n    /**\n     * Number / Position of chunks\n     */\n    this.skipIndexes = initialValue.skipIndexes();\n    this.effectiveBufferTime = initialValue.effectiveBufferTime();\n    /**\n     * Computed values\n     */\n    this.computedStabilizationTimeInSeconds = 0;\n    Object.assign(this.options, options);\n    this.options.tempoRange = resolveTempoRange(options.tempoRange);\n    this.options.detector = resolveDetector(options.detector);\n    assertTempogramMode(options);\n    this.updateComputedValues();\n  }\n  /**\n   * Update the computed values\n   */\n  updateComputedValues() {\n    this.computedStabilizationTimeInSeconds = this.options.stabilizationTime / 1e3;\n  }\n  /**\n   * Reset BPM computation properties to get a fresh start\n   */\n  reset() {\n    this.minValidThreshold = initialValue.minValidThreshold();\n    this.validPeaks = initialValue.validPeaks();\n    this.nextIndexPeaks = initialValue.nextIndexPeaks();\n    this.skipIndexes = initialValue.skipIndexes();\n    this.effectiveBufferTime = initialValue.effectiveBufferTime();\n    this.tempogram?.reset();\n  }\n  /**\n   * Remve all validPeaks between the minThreshold pass in param to optimize the weight of datas\n   * @param minThreshold - Value between 0.9 and 0.2\n   */\n  async clearValidPeaks(minThreshold) {\n    this.minValidThreshold = minThreshold;\n    await descendingOverThresholds(async (threshold) => {\n      if (threshold < minThreshold && this.validPeaks[threshold] !== void 0) {\n        delete this.validPeaks[threshold];\n        delete this.nextIndexPeaks[threshold];\n      }\n      return false;\n    });\n  }\n  /**\n   * Attach this function to an audioprocess event on a audio/video node to compute BPM / Tempo in realtime\n   * @param options - RealtimeAnalyzeChunkOptions\n   * @param options.audioSampleRate - Audio sample rate (44100)\n   * @param options.channelData - Channel data\n   * @param options.bufferSize - Buffer size (4096)\n   * @param options.postMessage - Function to post a message to the processor node\n   */\n  async analyzeChunk({\n    audioSampleRate,\n    channelData,\n    bufferSize,\n    postMessage\n  }) {\n    if (this.options.debug) {\n      postMessage({ type: "analyzeChunk", data: channelData });\n    }\n    this.effectiveBufferTime += bufferSize;\n    if (this.options.detector === "tempogram") {\n      readTempogram(this, audioSampleRate, channelData, postMessage);\n    } else {\n      await readPeaks(this, { audioSampleRate, channelData, bufferSize, postMessage });\n    }\n    if (this.options.continuousAnalysis && this.effectiveBufferTime / audioSampleRate > this.computedStabilizationTimeInSeconds) {\n      this.startOver(postMessage);\n    }\n  }\n  /**\n   * Reset, and say so: progress falls back with it, and a consumer shouldn\'t have to guess why\n   * @param postMessage - Function to post a message to the processor node\n   */\n  startOver(postMessage) {\n    this.reset();\n    postMessage({ type: "analyzerReset" });\n    postMessage({ type: "progress", data: currentProgress(this) });\n  }\n  /**\n   * Find the best threshold with enought peaks\n   * @param options - Options for finding peaks\n   * @param options.audioSampleRate - Sample rate\n   * @param options.channelData - Channel data\n   * @param options.bufferSize - Buffer size\n   * @param options.currentMinIndex - Current minimum index\n   * @param options.currentMaxIndex - Current maximum index\n   * @param options.postMessage - Function to post a message to the processor node\n   */\n  async findPeaks({\n    audioSampleRate,\n    channelData,\n    bufferSize,\n    currentMinIndex,\n    currentMaxIndex,\n    postMessage\n  }) {\n    await descendingOverThresholds(async (threshold) => {\n      if (this.nextIndexPeaks[threshold] >= currentMaxIndex) {\n        return false;\n      }\n      const offsetForNextPeak = Math.max(\n        0,\n        this.nextIndexPeaks[threshold] - currentMinIndex\n      );\n      const { peaks, threshold: atThreshold } = findPeaksAtThreshold({\n        audioSampleRate,\n        data: channelData,\n        threshold,\n        offset: offsetForNextPeak\n      });\n      if (peaks.length === 0) {\n        return false;\n      }\n      for (const relativeChunkPeak of peaks) {\n        const index = currentMinIndex + relativeChunkPeak;\n        this.nextIndexPeaks[atThreshold] = index + this.options.muteTimeInIndexes;\n        this.validPeaks[atThreshold].push(index);\n        if (this.options.debug) {\n          postMessage({\n            type: "validPeak",\n            data: {\n              threshold: atThreshold,\n              index\n            }\n          });\n        }\n      }\n      const kept = this.validPeaks[atThreshold];\n      if (kept.length > maxKeptPeaks) {\n        kept.splice(0, kept.length - maxKeptPeaks);\n      }\n      return false;\n    }, this.minValidThreshold);\n  }\n};\n\n// src/core/sample-clock.ts\nvar windowSeconds = 1;\nvar toleranceSeconds = 0.02;\nvar longestOwedSeconds = 2;\nvar pauseSeconds = 0.5;\nvar behindShare = 0.05;\nvar windowsToRecover = 3;\nvar windowsToGoBlind = 3;\nvar lostToStartOverSeconds = 0.3;\nvar windowsToNotice = 3;\nfunction createSampleClock(sampleRate2) {\n  const windowFrames = windowSeconds * sampleRate2;\n  const tolerance = toleranceSeconds * sampleRate2;\n  const longestOwed = longestOwedSeconds * sampleRate2;\n  const pause = pauseSeconds * sampleRate2;\n  const blindAfter = windowsToGoBlind * windowFrames;\n  const lostToStartOver = lostToStartOverSeconds * sampleRate2;\n  const notice = windowsToNotice * windowFrames;\n  let offset = null;\n  let rendered = 0;\n  let smallest = Number.POSITIVE_INFINITY;\n  let credited = 0;\n  let owed = 0;\n  let pace = 0;\n  let accrued = 0;\n  let renderedInWindow = 0;\n  let lastDelivered = Number.NEGATIVE_INFINITY;\n  let renderedAtLastDelivered = 0;\n  let paused = false;\n  let behind = false;\n  let cleanWindows = 0;\n  let renderedAtLastReport = null;\n  let renderedAtLock = null;\n  let lockPrecedesLoss = false;\n  let lostSinceForgotten = 0;\n  let mustStartOver = false;\n  function startOver() {\n    offset = null;\n    lastDelivered = Number.NEGATIVE_INFINITY;\n    paused = false;\n    credited = 0;\n    owed = 0;\n    smallest = Number.POSITIVE_INFINITY;\n  }\n  function settle() {\n    const gained = smallest - credited;\n    if (gained > longestOwed) {\n      startOver();\n      return gained;\n    }\n    if (gained >= tolerance) {\n      owed = Math.min(longestOwed, owed + gained);\n      credited += gained;\n      return gained;\n    }\n    return 0;\n  }\n  function judge(lost) {\n    lostSinceForgotten += lost;\n    if (lost >= behindShare * renderedInWindow) {\n      if (!behind) {\n        lockPrecedesLoss = renderedAtLock !== null && rendered - renderedAtLock >= notice;\n      }\n      behind = true;\n      cleanWindows = 0;\n    } else if (behind) {\n      cleanWindows += 1;\n      behind = cleanWindows < windowsToRecover;\n    }\n    if (behind && !lockPrecedesLoss && lostSinceForgotten >= lostToStartOver) {\n      mustStartOver = true;\n    }\n  }\n  function closeWindow() {\n    if (smallest !== Number.POSITIVE_INFINITY) {\n      judge(settle());\n    }\n    pace = owed / renderedInWindow;\n    smallest = Number.POSITIVE_INFINITY;\n    renderedInWindow = 0;\n  }\n  function isBlind() {\n    return renderedAtLastReport !== null && rendered - renderedAtLastReport > blindAfter;\n  }\n  function forget() {\n    renderedAtLock = null;\n    lockPrecedesLoss = false;\n    lostSinceForgotten = 0;\n    mustStartOver = false;\n  }\n  return {\n    observe(deliveredSeconds) {\n      const delivered = deliveredSeconds * sampleRate2;\n      if (!Number.isFinite(delivered) || delivered < 0) {\n        return;\n      }\n      renderedAtLastReport = rendered;\n      if (delivered < lastDelivered) {\n        startOver();\n      }\n      offset ?? (offset = delivered - rendered);\n      if (delivered > lastDelivered) {\n        if (paused) {\n          offset = delivered - rendered - credited;\n          smallest = Number.POSITIVE_INFINITY;\n          paused = false;\n        }\n        lastDelivered = delivered;\n        renderedAtLastDelivered = rendered;\n      } else if (rendered - renderedAtLastDelivered > pause) {\n        paused = true;\n      }\n      if (paused) {\n        return;\n      }\n      const deficit = delivered - offset - rendered;\n      smallest = Math.min(smallest, deficit);\n    },\n    advance(frames) {\n      rendered += frames;\n      renderedInWindow += frames;\n      if (renderedInWindow >= windowFrames) {\n        closeWindow();\n      }\n      accrued = Math.min(accrued + pace * frames, Math.max(owed, frames));\n      if (accrued >= frames && owed >= frames) {\n        accrued -= frames;\n        owed -= frames;\n        return true;\n      }\n      return false;\n    },\n    isBehind: () => behind,\n    offerLock() {\n      if (behind || isBlind()) {\n        mustStartOver = true;\n        return false;\n      }\n      renderedAtLock = rendered;\n      return true;\n    },\n    takeStartOver() {\n      if (!mustStartOver || behind || isBlind()) {\n        return false;\n      }\n      forget();\n      return true;\n    },\n    forget\n  };\n}\n\n// src/processor/realtime-bpm-processor.ts\nvar renderQuantumFrames = 128;\nvar RealTimeBpmProcessor = class extends AudioWorkletProcessor {\n  constructor(options) {\n    super(options);\n    this.stopped = false;\n    // Guards against re-entrant analyzeChunk calls. process() is invoked every\n    // render quantum; without this flag, a slow analysis could have multiple\n    // concurrent invocations mutating the analyzer\'s shared state.\n    this.analysisInProgress = false;\n    // Made by the first report of a live input\'s clock: a source the audio thread pulls waits for it and loses nothing.\n    this.sampleClock = null;\n    this.silentQuantum = new Float32Array(renderQuantumFrames);\n    this.aggregate = chunkAggregator();\n    this.realTimeBpmAnalyzer = new RealTimeBpmAnalyzer(\n      options.processorOptions\n    );\n    this.port.addEventListener("message", this.onMessage.bind(this));\n    this.port.start();\n  }\n  /**\n   * Handle message event\n   * @param event Contain event data from main process\n   */\n  onMessage(event) {\n    if (!event?.data) {\n      return;\n    }\n    switch (event.data.type) {\n      case "reset": {\n        this.realTimeBpmAnalyzer.reset();\n        this.sampleClock?.forget();\n        break;\n      }\n      case "stop": {\n        this.stopped = true;\n        break;\n      }\n      case "delivered": {\n        this.sampleClock ?? (this.sampleClock = createSampleClock(sampleRate));\n        this.sampleClock.observe(event.data.seconds);\n        break;\n      }\n      default:\n    }\n  }\n  /**\n   * Process function to handle chunks of data\n   * @param inputs Inputs (the data we need to process)\n   * @param _outputs Outputs (not useful for now)\n   * @param _parameters Parameters\n   * @returns Process ended successfully\n   */\n  process(inputs, _outputs, _parameters) {\n    const currentChunk = inputs[0][0];\n    if (this.stopped) {\n      return true;\n    }\n    const owesSilence = this.sampleClock?.advance(renderQuantumFrames) ?? false;\n    if (this.sampleClock?.takeStartOver()) {\n      this.realTimeBpmAnalyzer.startOver((event) => {\n        this.port.postMessage(event);\n      });\n    }\n    if (!currentChunk) {\n      return true;\n    }\n    if (owesSilence) {\n      this.analyze(this.silentQuantum, true);\n    }\n    this.analyze(currentChunk);\n    return true;\n  }\n  /**\n   * Aggregates a quantum, and analyzes the buffer when it is full\n   * @param currentChunk The quantum\n   * @param anotherFollows Whether another quantum is aggregated at once, over the buffer an analysis may still be reading\n   */\n  analyze(currentChunk, anotherFollows = false) {\n    const { isBufferFull, buffer, bufferSize } = this.aggregate(currentChunk);\n    if (isBufferFull && !this.analysisInProgress) {\n      this.analysisInProgress = true;\n      this.realTimeBpmAnalyzer.analyzeChunk({\n        audioSampleRate: sampleRate,\n        channelData: anotherFollows ? buffer.slice() : buffer,\n        bufferSize,\n        postMessage: (event) => {\n          if (event.type === "bpmStable" && this.sampleClock?.offerLock() === false) {\n            return;\n          }\n          if (event.type === "analyzerReset") {\n            this.sampleClock?.forget();\n          }\n          this.port.postMessage(event);\n        }\n      }).catch((error) => {\n        this.port.postMessage({\n          type: "error",\n          data: {\n            message: error instanceof Error ? error.message : "Unknown error during BPM analysis",\n            error: error instanceof Error ? error : new Error(String(error))\n          }\n        });\n      }).finally(() => {\n        this.analysisInProgress = false;\n      });\n    }\n  }\n};\nregisterProcessor(realtimeBpmProcessorName, RealTimeBpmProcessor);\nvar realtime_bpm_processor_default = {};\nexport {\n  RealTimeBpmProcessor,\n  realtime_bpm_processor_default as default\n};\n//# sourceMappingURL=realtime-bpm-processor.js.map\n';
var generated_processor_default = realtimeBpmProcessor;

// src/core/sample-clock.ts
var reportEveryMs = 250;
function followTrackClock(track, report) {
  if (!("stats" in track)) {
    return () => void 0;
  }
  const timer = setInterval(() => {
    if (track.readyState === "ended") {
      clearInterval(timer);
      return;
    }
    const duration = track.stats?.totalFramesDuration;
    if (typeof duration === "number") {
      report(duration / 1e3);
    }
  }, reportEveryMs);
  return () => {
    clearInterval(timer);
  };
}

// src/core/bpm-analyzer.ts
var BpmAnalyzerEvent = class extends CustomEvent {
  constructor(type, data) {
    super(type, { detail: data });
  }
};
var BpmAnalyzer = class extends EventTarget {
  /**
   * Where to connect the audio source: `source.connect(analyzer.input)`
   * @remarks
   * Holds what the detector needs in front of it, the lowpass for `peaks` and nothing for
   * `tempogram`, so changing detector never changes the graph. Built on first use: a caller wiring `.node`
   * keeps the graph 5.4 gave it, with no idle node feeding the worklet.
   */
  get input() {
    this.inputNode ?? (this.inputNode = this.createInput());
    return this.inputNode;
  }
  /**
   * Creates a new BpmAnalyzer instance
   * @param workletNode - The AudioWorkletNode to wrap
   * @param createInput - Builds the node sources connect to, when it is not the worklet itself
   * @param liveInput - The track of a MediaStream source, whose clock keeps the analyzer's time true
   */
  constructor(workletNode, createInput = () => workletNode, liveInput) {
    super();
    this.node = workletNode;
    this.createInput = createInput;
    this.stopFollowing = liveInput ? followTrackClock(liveInput, (seconds) => {
      this.sendControlMessage({ type: "delivered", seconds });
    }) : () => void 0;
    this.setupMessageHandler();
  }
  /**
   * Reset the analyzer state to start fresh analysis
   *
   * @remarks
   * This clears all internal state including detected peaks and intervals,
   * allowing the analyzer to start analyzing as if it were newly created.
   *
   * @example
   * ```typescript
   * // When switching to a different audio source
   * audioElement.src = 'new-song.mp3';
   * analyzer.reset();
   * ```
   */
  reset() {
    this.sendControlMessage({ type: "reset" });
  }
  /**
   * Stop the analyzer
   *
   * @remarks
   * This stops the analysis and resets the internal state. The analyzer
   * will no longer emit events until analysis is restarted.
   *
   * @example
   * ```typescript
   * analyzer.stop();
   * ```
   */
  stop() {
    this.stopFollowing();
    this.sendControlMessage({ type: "stop" });
  }
  /**
   * Add an event listener for a specific event type
   *
   * @param event - The event name to listen for
   * @param listener - The callback function to invoke when the event is emitted
   *
   * @example
   * ```typescript
   * analyzer.on('bpm', (data) => {
   *   console.log('Current BPM:', data.bpm[0].tempo);
   * });
   * ```
   */
  on(event, listener) {
    this.addEventListener(event, ((event_) => {
      listener(event_.detail);
    }));
  }
  /**
   * Add a one-time event listener that will be removed after being called once
   *
   * @param event - The event name to listen for
   * @param listener - The callback function to invoke when the event is emitted
   *
   * @example
   * ```typescript
   * analyzer.once('bpmStable', (data) => {
   *   console.log('First stable BPM detected:', data.bpm[0].tempo);
   * });
   * ```
   */
  once(event, listener) {
    const onceWrapper = (event_) => {
      listener(event_.detail);
      this.removeEventListener(event, onceWrapper);
    };
    this.addEventListener(event, onceWrapper);
  }
  connect(destination, outputIndex = 0, inputIndex = 0) {
    if (destination instanceof AudioNode) {
      return this.node.connect(destination, outputIndex, inputIndex);
    }
    this.node.connect(destination, outputIndex);
  }
  disconnect(destination, output, input) {
    if (destination === void 0) {
      this.node.disconnect();
    } else if (typeof destination === "number") {
      this.node.disconnect(destination);
    } else if (destination instanceof AudioNode) {
      if (output !== void 0 && input !== void 0) {
        this.node.disconnect(destination, output, input);
      } else if (output === void 0) {
        this.node.disconnect(destination);
      } else {
        this.node.disconnect(destination, output);
      }
    } else if (destination instanceof AudioParam) {
      if (output === void 0) {
        this.node.disconnect(destination);
      } else {
        this.node.disconnect(destination, output);
      }
    }
  }
  /**
   * Emit an event to all registered listeners
   */
  emit(event, data) {
    this.dispatchEvent(new BpmAnalyzerEvent(event, data));
  }
  /**
   * Set up the message handler to convert MessagePort events to typed events
   */
  setupMessageHandler() {
    this.node.port.onmessage = (event) => {
      const eventData = event.data;
      switch (eventData.type) {
        case "bpm": {
          this.emit("bpm", eventData.data);
          break;
        }
        case "bpmStable": {
          this.emit("bpmStable", eventData.data);
          break;
        }
        case "analyzerReset": {
          this.emit("analyzerReset", void 0);
          break;
        }
        case "progress": {
          this.emit("progress", eventData.data);
          break;
        }
        case "analyzeChunk": {
          this.emit("analyzeChunk", eventData.data);
          break;
        }
        case "validPeak": {
          this.emit("validPeak", eventData.data);
          break;
        }
        case "error": {
          this.emit("error", eventData.data);
          break;
        }
      }
    };
  }
  /**
   * Send a control message to the processor
   */
  sendControlMessage(message) {
    this.node.port.postMessage(message);
  }
  /**
   * Get the audio context associated with this analyzer
   */
  get context() {
    return this.node.context;
  }
  /**
   * Get the number of inputs
   */
  get numberOfInputs() {
    return this.node.numberOfInputs;
  }
  /**
   * Get the number of outputs
   */
  get numberOfOutputs() {
    return this.node.numberOfOutputs;
  }
  /**
   * Get the channel count
   */
  get channelCount() {
    return this.node.channelCount;
  }
  set channelCount(value) {
    this.node.channelCount = value;
  }
  /**
   * Get the channel count mode
   */
  get channelCountMode() {
    return this.node.channelCountMode;
  }
  set channelCountMode(value) {
    this.node.channelCountMode = value;
  }
  /**
   * Get the channel interpretation
   */
  get channelInterpretation() {
    return this.node.channelInterpretation;
  }
  set channelInterpretation(value) {
    this.node.channelInterpretation = value;
  }
};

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
function computeIndexesToSkip(durationSeconds, sampleRate) {
  return Math.round(durationSeconds * sampleRate);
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
async function findPeaks({
  audioSampleRate,
  channelData
}) {
  if (audioSampleRate <= 0) {
    throw new Error(
      `Invalid sample rate: ${audioSampleRate}. Sample rate must be positive.`
    );
  }
  if (!channelData || channelData.length === 0) {
    throw new Error("Invalid channel data: buffer is empty or undefined.");
  }
  let validPeaks = [];
  let validThreshold = 0;
  await descendingOverThresholds(async (threshold) => {
    const { peaks } = findPeaksAtThreshold({
      audioSampleRate,
      data: channelData,
      threshold
    });
    if (peaks.length < minPeaks) {
      return false;
    }
    validPeaks = peaks;
    validThreshold = threshold;
    return true;
  });
  return {
    peaks: validPeaks,
    threshold: validThreshold
  };
}

// src/core/detect-tempo.ts
async function detectTempo(channelData, sampleRate, tempoRange) {
  const { peaks } = await findPeaks({
    audioSampleRate: sampleRate,
    channelData
  });
  const intervals = identifyIntervals(peaks);
  const tempos = groupByTempo({
    audioSampleRate: sampleRate,
    intervalCounts: intervals,
    tempoRange
  });
  return getTopCandidates(tempos);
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
function createOnsetStage(sampleRate, frameRate, tuning) {
  const fftSize = 2 ** Math.round(Math.log2(0.023 * sampleRate));
  const bins = fftSize / 2;
  const fft = createFft(fftSize);
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const previousLog = new Float64Array(bins);
  const nyquist = sampleRate / 2;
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
  sampleRate,
  tempoRange,
  tuning: overrides
}) {
  const tuning = { ...defaultTempogramTuning, ...overrides };
  const hop = Math.round(sampleRate / tuning.frameRate);
  const frameRate = sampleRate / hop;
  const onset = createOnsetStage(sampleRate, frameRate, tuning);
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
var shortestRecordingSeconds = 1.5;
function detectTempogram(channelData, sampleRate, tempoRange) {
  const range = resolveTempoRange(tempoRange);
  const { frameRate, warmupSeconds } = defaultTempogramTuning;
  if (!Number.isFinite(sampleRate) || sampleRate < frameRate) {
    throw new RangeError(`Invalid sample rate: ${sampleRate}. The tempogram needs at least ${frameRate} Hz.`);
  }
  const seconds = channelData.length / sampleRate;
  if (seconds < shortestRecordingSeconds) {
    return [];
  }
  const detector = createTempogramDetector({
    sampleRate,
    tempoRange: range,
    tuning: {
      halfLifeSeconds: Number.POSITIVE_INFINITY,
      // A frame short of the end: rounding must not ask for more frames than the file holds
      warmupSeconds: Math.min(warmupSeconds, seconds - 1 / frameRate)
    }
  });
  detector.process(channelData);
  return detector.candidates();
}

// src/core/offline-pipeline.ts
function getBiquadFilter(context, options) {
  const lowpass = context.createBiquadFilter();
  lowpass.type = "lowpass";
  lowpass.frequency.value = options?.frequencyValue ?? frequencyValue;
  lowpass.Q.value = options?.qualityValue ?? qualityValue;
  return lowpass;
}
async function getOfflineLowPassSource(buffer, options) {
  const { length, numberOfChannels, sampleRate } = buffer;
  const offlineAudioContext = new OfflineAudioContext(
    numberOfChannels,
    length,
    sampleRate
  );
  const source = offlineAudioContext.createBufferSource();
  source.buffer = buffer;
  const lowpass = getBiquadFilter(offlineAudioContext, options);
  source.connect(lowpass);
  lowpass.connect(offlineAudioContext.destination);
  source.start(0);
  const audioBuffer = await offlineAudioContext.startRendering();
  return audioBuffer;
}
async function analyzeFullBuffer(originalBuffer, options) {
  if (!originalBuffer || originalBuffer.length === 0) {
    throw new Error("Invalid audio buffer: buffer is empty or undefined.");
  }
  if (originalBuffer.sampleRate <= 0) {
    throw new Error(
      `Invalid sample rate: ${originalBuffer.sampleRate}. Sample rate must be positive.`
    );
  }
  if (resolveDetector(options?.detector) === "tempogram") {
    return detectTempogram(originalBuffer.getChannelData(0), originalBuffer.sampleRate, options?.tempoRange);
  }
  const tempoRange = resolveTempoRange(options?.tempoRange);
  const buffer = await getOfflineLowPassSource(originalBuffer, options);
  return detectTempo(buffer.getChannelData(0), buffer.sampleRate, tempoRange);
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

// src/index.ts
async function createRealtimeBpmAnalyzer(audioContext, processorOptions) {
  const { processorUrl, liveInput, ...analyzerOptions } = processorOptions ?? {};
  assertProcessorUrl(processorUrl);
  assertLiveInput(liveInput);
  assertTempogramMode(analyzerOptions);
  const options = {
    ...analyzerOptions,
    tempoRange: resolveTempoRange(analyzerOptions.tempoRange),
    detector: resolveDetector(analyzerOptions.detector)
  };
  const processorNode = await setupAudioWorkletNode(
    audioContext,
    realtimeBpmProcessorName,
    options,
    processorUrl
  );
  await audioContext.resume();
  if (options.detector === "tempogram") {
    return new BpmAnalyzer(processorNode, void 0, liveInput);
  }
  return new BpmAnalyzer(processorNode, () => {
    const lowpass = getBiquadFilter(audioContext);
    lowpass.connect(processorNode);
    return lowpass;
  }, liveInput);
}
var createRealTimeBpmProcessor = createRealtimeBpmAnalyzer;
function assertProcessorUrl(processorUrl) {
  if (processorUrl === void 0 || processorUrl instanceof URL) {
    return;
  }
  if (typeof processorUrl !== "string" || processorUrl.trim() === "") {
    throw new TypeError("processorUrl must be a non-empty string or a URL");
  }
}
function assertLiveInput(liveInput) {
  if (liveInput === void 0) {
    return;
  }
  if (typeof liveInput !== "object" || liveInput === null || !("kind" in liveInput) || liveInput.kind !== "audio") {
    throw new TypeError("liveInput must be an audio MediaStreamTrack");
  }
}
async function setupAudioWorkletNode(audioContext, processorName, processorOptions, processorUrl) {
  const objectUrl = processorUrl === void 0 ? URL.createObjectURL(new Blob([generated_processor_default], { type: "application/javascript" })) : void 0;
  const moduleUrl = objectUrl ?? String(processorUrl);
  try {
    await audioContext.audioWorklet.addModule(moduleUrl);
    return new AudioWorkletNode(audioContext, processorName, {
      processorOptions
    });
  } catch (err) {
    throw new Error(
      `Failed to load realtime-bpm-analyzer worklet: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err }
    );
  } finally {
    if (objectUrl !== void 0) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
export {
  BpmAnalyzer,
  RealTimeBpmAnalyzer,
  analyzeFullBuffer,
  createRealTimeBpmProcessor,
  createRealtimeBpmAnalyzer,
  getBiquadFilter
};
//# sourceMappingURL=index.esm.js.map
