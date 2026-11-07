class SmartAudio {
  constructor() { this.generation = 0; this.error = null; }
  async start() {
    const generation = ++this.generation; this.error = null;
    try {
      await window.dance.beatArm();
      const stream = window.dance.captureAudio ? await window.dance.captureAudio() : await navigator.mediaDevices.getDisplayMedia({ video: { width: 1, height: 1, frameRate: 1 }, audio: true });
      if (generation !== this.generation) { stream.getTracks().forEach(t => t.stop()); return; }
      this.stream = stream; stream.getVideoTracks().forEach(t => t.stop());
      const track = stream.getAudioTracks().find(t => t.readyState === 'live');
      if (!track) throw new Error('System audio capture is unavailable.');
      this.context = new AudioContext({ latencyHint: 'interactive' }); await this.context.resume();
      const { createRealtimeBpmAnalyzer } = await import('./assets/bpm/index.esm.js');
      this.analyzer = await createRealtimeBpmAnalyzer(this.context, { detector: 'tempogram', processorUrl: new URL('./assets/bpm/realtime-bpm-processor.js', location.href).href, liveInput: track });
      this.engine = 'realtime-bpm-analyzer'; this.estimates = []; this.bpm = 0; this.phaseEpoch = null; this.lastAccepted = 0;
      const accept = (data, stable = false) => {
        if (generation !== this.generation) return;
        const candidate = data.bpm[0];
        if (!candidate || candidate.confidence < .35 || candidate.tempo < 65 || candidate.tempo > 180) return;
        this.estimates.push(candidate.tempo); this.estimates = this.estimates.slice(-5);
        const sorted = this.estimates.slice().sort((a, b) => a - b), median = sorted[Math.floor(sorted.length / 2)];
        if (!stable && (sorted.length < 3 || Math.abs(sorted.at(-1) - sorted[0]) / median > .06)) return;
        const now = Date.now(), elapsed = Math.max(.05, Math.min(2, this.context.currentTime - this.lastAccepted));
        const blend = 1 - Math.exp(-elapsed / 2);
        const next = this.bpm ? this.bpm + (median - this.bpm) * blend : median;
        if (this.bpm && this.phaseEpoch !== null) this.phaseEpoch = now - (now - this.phaseEpoch) * this.bpm / next;
        this.bpm = next; this.phaseEpoch ??= now; this.lastAccepted = this.context.currentTime;
      };
      this.analyzer.on('bpm', data => accept(data)); this.analyzer.on('bpmStable', data => accept(data, true));
      this.analyzer.on('analyzerReset', () => { this.estimates = []; });
      await this.context.audioWorklet.addModule('beat-worklet.js');
      if (generation !== this.generation) return;
      this.messages = 0; this.rhythm = new RhythmDrive(); let lastReport = 0, lastSignal = 0, previous = 0, before = 0, lastPeak = -Infinity, silenceReset = false; const energies = [];
      this.node = new AudioWorkletNode(this.context, 'beat-envelope');
      this.source = this.context.createMediaStreamSource(new MediaStream([track]));
      this.node.port.onmessage = event => {
        if (generation !== this.generation) return;
        this.messages++; const { energy, rms, time } = event.data;
        const reaction = this.rhythm.push(event.data.bands || [energy, 0, 0], rms, time, this.bpm); this.reaction = reaction;
        if (rms > .0005) { lastSignal = time; silenceReset = false; }
        const mean = energies.reduce((sum, value) => sum + value, 0) / Math.max(1, energies.length);
        // Onsets only align the phase; BPM comes exclusively from the library.
        if (this.bpm && previous > before && previous >= energy && previous > mean * 1.8 && time - lastPeak > 30 / this.bpm) {
          const observed = Date.now() - 10, period = 60000 / this.bpm;
          const number = Math.round((observed - this.phaseEpoch) / period), error = observed - this.phaseEpoch - number * period;
          this.phaseEpoch += Math.max(-period * .05, Math.min(period * .05, error * .08)); lastPeak = time;
        }
        before = previous; previous = energy; energies.push(energy); if (energies.length > 100) energies.shift();
        if (time - lastSignal > 2 || (this.lastAccepted && time - this.lastAccepted > 8)) {
          this.bpm = 0; this.phaseEpoch = null; this.estimates = [];
          if (!silenceReset) { this.analyzer.reset(); this.lastAccepted = 0; silenceReset = true; }
        }
        if (time - lastReport < .1) return; lastReport = time;
        window.dance.beatUpdate({ enabled: true, bpm: this.bpm, epoch: this.phaseEpoch ?? Date.now(), drive: reaction.drive, rhythmActive: reaction.active, learningBaseline: reaction.learning });
      };
      // Neither analysis branch replays captured sound.
      this.mute = this.context.createGain(); this.mute.gain.value = 0;
      this.source.connect(this.analyzer.input); this.analyzer.node.connect(this.mute); this.mute.connect(this.context.destination);
      this.source.connect(this.node); this.node.connect(this.context.destination);
      track.addEventListener('ended', () => { if (generation === this.generation) { this.error = 'Audio capture ended'; this.stop(); document.getElementById('beatSync').checked = false; } });
      window.dance.beatUpdate({ enabled: true, bpm: 0, drive: .8, epoch: Date.now() });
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
const smartToggle = document.getElementById('beatSync');
smartToggle.onchange = async () => {
  smartToggle.disabled = true;
  try { if (smartToggle.checked) { document.getElementById('beatStatus').textContent = 'Learning the song tempo…'; await smartAudio.start(); } else { smartAudio.error = null; await smartAudio.stop(); } }
  catch (error) { smartToggle.checked = false; document.getElementById('beatStatus').textContent = error.message; }
  finally { smartToggle.disabled = false; }
};
window.dance.onBeat(state => {
  if (!smartToggle.disabled) smartToggle.checked = state.enabled;
  document.getElementById('beatStatus').textContent = !state.enabled ? smartAudio.error || 'Match movement to system audio' : state.learningBaseline ? `Learning rhythm · ${(state.drive ?? .8).toFixed(1)}×` : state.rhythmActive ? `${(state.drive ?? .8).toFixed(1)}× rhythm speed${state.bpm ? ` · ${Math.round(state.bpm)} BPM` : ''}` : state.bpm ? `${Math.round(state.bpm)} BPM · waiting for rhythm` : 'Listening for rhythm · 0.8×';
});
