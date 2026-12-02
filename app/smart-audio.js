class SmartAudio {
  constructor() { this.generation = 0; this.error = null; this.config = BeatMotion.settings(); }
  report() {
    if (!this.context) return;
    const tracker = this.tracker, reaction = this.reaction;
    // Convert sample-clock phase to wall time and compensate loopback buffering.
    const epoch = tracker?.epoch === null || tracker?.epoch === undefined ? Date.now() : Date.now() - (this.context.currentTime - tracker.epoch + (this.stream?.captureLatency || 0)) * 1000;
    const auto = this.autoCurve;
    const curveChangedAt = auto?.changedAt === null || auto?.changedAt === undefined ? 0 : Date.now() - (this.context.currentTime - auto.changedAt + (this.stream?.captureLatency || 0)) * 1000;
    window.dance.beatUpdate({ enabled: true, bpm: tracker?.bpm || 0, epoch, drive: reaction?.drive ?? 1,
      rhythmActive: !!reaction?.active, learningBaseline: !!reaction?.learning, ...this.config,
      activeCurve: auto?.curve || 'hero', previousCurve: auto?.previousCurve || 'hero', curveChangedAt, curveTransitionMs: auto?.transitionMs || 500 });
  }
  async start() {
    await this.configReady;
    const generation = ++this.generation; this.error = null;
    const deadline = Date.now() + 12000;
    const step = async (promise, label, dispose) => {
      let timer;
      const work = Promise.resolve(promise).then(value => {
        if (generation !== this.generation) { dispose?.(value); throw new Error('Audio startup cancelled'); }
        return value;
      });
      try { return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out. Toggle Beat Sync to retry.`)), Math.max(1, deadline - Date.now())); })]); }
      finally { clearTimeout(timer); }
    };
    try {
      await step(window.dance.beatArm(), 'Audio initialization');
      const stream = await step(window.dance.captureAudio ? window.dance.captureAudio() : navigator.mediaDevices.getDisplayMedia({ video: { width: 1, height: 1, frameRate: 1 }, audio: true }), 'System audio capture', value => value.getTracks().forEach(t => t.stop()));
      if (generation !== this.generation) { stream.getTracks().forEach(t => t.stop()); return; }
      this.stream = stream; stream.getVideoTracks().forEach(t => t.stop());
      const track = stream.getAudioTracks().find(t => t.readyState === 'live');
      if (!track) throw new Error('System audio capture is unavailable.');
      this.context = new AudioContext({ latencyHint: 'interactive' }); await step(this.context.resume(), 'Audio engine');
      const { createRealtimeBpmAnalyzer } = await step(import('./assets/bpm/index.esm.js'), 'Tempo analyzer');
      this.analyzer = await step(createRealtimeBpmAnalyzer(this.context, { detector: 'tempogram', processorUrl: new URL('./assets/bpm/realtime-bpm-processor.js', location.href).href, liveInput: track }), 'Tempo analyzer', value => { value.stop(); value.disconnect(); });
      this.engine = 'realtime-bpm-analyzer'; this.estimates = []; this.bpm = 0; this.lastAccepted = 0; this.tracker = new BeatTracker();
      const accept = (data, stable = false) => {
        if (generation !== this.generation) return;
        const candidate = data.bpm[0];
        if (!candidate || candidate.confidence < .35 || candidate.tempo < 65 || candidate.tempo > 180) return;
        this.estimates.push(candidate.tempo); this.estimates = this.estimates.slice(-5);
        const sorted = this.estimates.slice().sort((a, b) => a - b), median = sorted[Math.floor(sorted.length / 2)];
        if (!stable && (sorted.length < 3 || Math.abs(sorted.at(-1) - sorted[0]) / median > .06)) return;
        const elapsed = Math.max(.05, Math.min(2, this.context.currentTime - this.lastAccepted));
        const blend = 1 - Math.exp(-elapsed / 2);
        const next = this.bpm ? this.bpm + (median - this.bpm) * blend : median;
        this.bpm = next; this.lastAccepted = this.context.currentTime;
      };
      this.analyzer.on('bpm', data => accept(data)); this.analyzer.on('bpmStable', data => accept(data, true));
      this.analyzer.on('analyzerReset', () => { this.estimates = []; });
      await step(this.context.audioWorklet.addModule('beat-worklet.js'), 'Rhythm analyzer');
      if (generation !== this.generation) return;
      this.messages = 0; this.rhythm = new RhythmDrive(); this.reaction = null; this.autoCurve = new AutoCurveSelector();
      let lastReport = 0, lastSignal = 0, silenceReset = false;
      this.node = new AudioWorkletNode(this.context, 'beat-envelope');
      this.source = this.context.createMediaStreamSource(new MediaStream([track]));
      this.node.port.onmessage = event => {
        if (generation !== this.generation) return;
        this.messages++; const { energy, rms, time } = event.data;
        const reaction = this.rhythm.push(event.data.bands || [energy, 0, 0], rms, time, this.bpm || this.tracker.bpm); this.reaction = reaction;
        if (rms > .0005) { lastSignal = time; silenceReset = false; }
        if (time - lastSignal > 1.25) {
          this.bpm = 0; this.estimates = []; this.tracker.reset();
          if (!silenceReset) { this.analyzer.reset(); this.lastAccepted = 0; silenceReset = true; }
        }
        if (this.lastAccepted && time - this.lastAccepted > 8) { this.bpm = 0; this.estimates = []; }
        const beat = this.tracker.push(reaction.onset, time, this.bpm);
        this.autoCurve.push(reaction, rms, time, beat);
        // Phase is extrapolated per rendered frame; IPC only carries new analysis.
        if (time - lastReport < .05 && !reaction.onset) return; lastReport = time;
        this.report();
      };
      // Neither analysis branch replays captured sound.
      this.mute = this.context.createGain(); this.mute.gain.value = 0;
      this.source.connect(this.analyzer.input); this.analyzer.node.connect(this.mute); this.mute.connect(this.context.destination);
      this.source.connect(this.node); this.node.connect(this.context.destination);
      track.addEventListener('ended', () => { if (generation === this.generation) { this.error = 'Audio capture ended'; this.stop(); document.getElementById('beatSync').checked = false; } });
      this.report();
    } catch (error) { if (generation === this.generation) { await this.stop(); this.error = error.message; throw error; } }
  }
  async stop() {
    this.generation++; this.analyzer?.stop(); this.analyzer?.disconnect(); this.node?.disconnect(); this.source?.disconnect(); this.mute?.disconnect();
    this.stream?.getTracks().forEach(t => t.stop()); await this.context?.close().catch(() => {});
    this.stream = null; this.context = null; this.node = null; this.source = null; this.analyzer = null;
    window.dance.beatUpdate({ enabled: false, bpm: 0, epoch: Date.now() });
  }
}
globalThis.smartAudio = new SmartAudio();
const curveSelect = document.getElementById('beatCurve'), intensityInput = document.getElementById('beatIntensity'), offsetInput = document.getElementById('beatOffset');
const curveDescriptions = { hero: 'Smooth speed-up into each beat, slow motion between hits.', bullet: 'A sharp burst on the beat, then a long slow-motion tail.', jump: 'Fast on the hit, almost frozen between beats.' };
function renderCurve() {
  const config = smartAudio.config;
  curveSelect.value = config.curve; intensityInput.value = Math.round(config.intensity * 100); offsetInput.value = config.offset;
  document.getElementById('beatIntensityValue').textContent = `${intensityInput.value}%`;
  document.getElementById('beatOffsetValue').textContent = `${config.offset > 0 ? '+' : ''}${config.offset} ms`;
  renderCurveDescription();
}
function renderCurveDescription(state) {
  const auto = smartAudio.config.curve === 'auto';
  document.getElementById('beatCurveDescription').textContent = auto
    ? state?.enabled && state.rhythmActive ? `Auto picked ${state.activeCurve === 'jump' ? 'Jump Cut' : state.activeCurve === 'bullet' ? 'Bullet' : 'Hero'}. ${curveDescriptions[state.activeCurve] || curveDescriptions.hero}` : 'Automatically follows the music. Manual curves are optional.'
    : curveDescriptions[smartAudio.config.curve];
}
smartAudio.configReady = window.dance.beatSettingsGet().then(value => { smartAudio.config = BeatMotion.settings(value); renderCurve(); }).catch(() => renderCurve());
function updateCurve() {
  smartAudio.config = BeatMotion.settings({ curve: curveSelect.value, intensity: Number(intensityInput.value) / 100, offset: Number(offsetInput.value) });
  renderCurve(); smartAudio.report();
}
curveSelect.onchange = () => { updateCurve(); saveCurve(); };
intensityInput.oninput = offsetInput.oninput = updateCurve;
function saveCurve() { window.dance.beatSettingsSet(smartAudio.config).catch(error => { document.getElementById('beatStatus').textContent = error.message; }); }
intensityInput.onchange = offsetInput.onchange = saveCurve;
renderCurve();
const smartToggle = document.getElementById('beatSync');
async function setBeatEnabled(enabled, persist = true) {
  smartToggle.checked = enabled;
  smartToggle.disabled = true;
  try {
    if (persist) await window.dance.beatEnabledSet(enabled);
    if (enabled) { document.getElementById('beatStatus').textContent = 'Starting system audio…'; await smartAudio.start(); }
    else { smartAudio.error = null; await smartAudio.stop(); }
  }
  catch (error) { smartToggle.checked = false; document.getElementById('beatStatus').textContent = error.message; }
  finally { smartToggle.disabled = false; }
}
smartToggle.disabled = true;
smartToggle.onchange = () => setBeatEnabled(smartToggle.checked);
smartAudio.ready = Promise.all([smartAudio.configReady, window.dance.beatEnabledGet()]).then(([, enabled]) => setBeatEnabled(enabled, false)).catch(error => {
  smartToggle.disabled = false; document.getElementById('beatStatus').textContent = error.message;
});
window.dance.onBeat(state => {
  if (!smartToggle.disabled) smartToggle.checked = state.enabled;
  document.getElementById('beatStatus').textContent = !state.enabled ? smartAudio.error || 'Match movement to system audio' : state.learningBaseline ? `Learning rhythm · ${(state.drive ?? 1).toFixed(1)}×` : state.rhythmActive ? `${(state.drive ?? 1).toFixed(1)}× rhythm speed${state.bpm ? ` · ${Math.round(state.bpm)} BPM` : ''}` : state.bpm ? `${Math.round(state.bpm)} BPM · waiting for rhythm` : 'Listening for rhythm · 1.0×';
  renderCurveDescription(state);
});
