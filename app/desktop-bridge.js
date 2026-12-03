(() => {
  const pending = new Map(), listeners = new Map(); let next = 0;
  function invoke(channel, ...args) { return new Promise((resolve, reject) => { const id = ++next; const timer = channel.startsWith('beat-') ? setTimeout(() => { pending.delete(id); reject(new Error(`Request timed out: ${channel}`)); }, 15000) : null; pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } }); chrome.webview.postMessage({ id, channel, args, invoke: true }); }); }
  function send(channel, ...args) { chrome.webview.postMessage({ channel, args }); }
  function on(channel, callback) { if (!listeners.has(channel)) listeners.set(channel, []); listeners.get(channel).push(callback); }
  chrome.webview.addEventListener('message', ({ data }) => {
    if (data.type === 'result') { const p = pending.get(data.id); if (!p) return; pending.delete(data.id); data.error ? p.reject(new Error(data.error)) : p.resolve(data.value); }
    if (data.type === 'event') for (const fn of listeners.get(data.channel) || []) fn(data.value);
  });
  const dance = {};
  const calls = { poster:'media-poster',mediaSource:'media-source',library:'library',startupGet:'startup-get',startupSet:'startup-set',updates:'app-updates',beatArm:'beat-arm',configure:'library-configure',deleteFromLibrary:'library-delete',rename:'library-rename',addFolder:'add-folder',spawn:'spawn',stage:'stage',controlsGet:'controls-get',controlsAction:'controls-action',search:'workshop-search',item:'workshop-item',download:'download-item',workshopUpload:'workshop-upload' };
  for (const [name, channel] of Object.entries(calls)) dance[name] = (...args) => invoke(channel, ...args);
  dance.importMedia = files => new Promise((resolve, reject) => {
    const id = ++next;
    pending.set(id, { resolve, reject });
    try { chrome.webview.postMessageWithAdditionalObjects({ id, native: 'import-media' }, files); }
    catch (error) { pending.delete(id); reject(error); }
  });
  dance.mediaTool = (action, ...args) => invoke('media-tool', action, ...args);
  dance.onMediaToolProgress = callback => on('media-tool-progress', callback);
  dance.beatSettingsGet = () => invoke('beat-settings-get');
  dance.beatSettingsSet = value => invoke('beat-settings-set', value);
  dance.beatEnabledGet = () => invoke('beat-enabled-get');
  dance.beatEnabledSet = value => invoke('beat-enabled-set', value);
  for (const [name, channel] of Object.entries({ beatUpdate:'beat-update',libraryModal:'library-modal' })) dance[name] = (...args) => send(channel, ...args);
  for (const [name, channel] of Object.entries({ onWorkshopUpdated:'workshop-updated',onBeat:'beat-state',onLibraryHidden:'library-hidden',onControls:'controls-state',onNativeError:'native-error',onPrepareProgress:'prepare-progress',onDownloadProgress:'download-progress',onStage:'dancers-changed' })) dance[name] = callback => on(channel, callback);
  // WASAPI loopback supplies float PCM; a silent MediaStream feeds the unchanged BPM/worklet pipeline.
  dance.captureAudio = async () => {
    const context = new AudioContext({ sampleRate: 48000 });
    const destination = context.createMediaStreamDestination(); let cursor = 0, stopped = false;
    const receive = packet => {
      if (stopped) return;
      const bytes = Uint8Array.from(atob(packet.pcm), c => c.charCodeAt(0)), samples = new Float32Array(bytes.buffer);
      const count = samples.length / packet.channels, buffer = context.createBuffer(1, count, packet.rate), output = buffer.getChannelData(0);
      for (let i = 0; i < count; i++) { let sum = 0; for (let ch = 0; ch < packet.channels; ch++) sum += samples[i * packet.channels + ch]; output[i] = sum / packet.channels; }
      if (cursor > context.currentTime + .4) cursor = context.currentTime;
      cursor = Math.max(context.currentTime + .02, cursor);
      // First captured sample is already one packet old before it is scheduled.
      destination.stream.captureLatency = cursor - context.currentTime + buffer.duration;
      const source = context.createBufferSource(); source.buffer = buffer; source.connect(destination); source.start(cursor); cursor += buffer.duration;
    };
    on('audio-pcm', receive);
    const stream = destination.stream, track = stream.getAudioTracks()[0], originalStop = track.stop.bind(track);
    track.stop = () => { if (stopped) return; stopped = true; listeners.set('audio-pcm', (listeners.get('audio-pcm') || []).filter(fn => fn !== receive)); chrome.webview.postMessage({ native: 'audio-stop' }); originalStop(); context.close(); };
    let timer;
    try {
      await Promise.race([context.resume(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Audio engine did not start. Toggle Beat Sync to retry.')), 8000); })]);
      clearTimeout(timer);
      await new Promise((resolve, reject) => { const id = ++next; timer = setTimeout(() => { pending.delete(id); reject(new Error('System audio capture did not start. Toggle Beat Sync to retry.')); }, 8000); pending.set(id, { resolve, reject }); chrome.webview.postMessage({ id, native: 'audio-start' }); }); return stream;
    }
    catch (error) { track.stop(); throw error; }
    finally { clearTimeout(timer); }
  };
  window.dance = Object.freeze(dance);
})();
