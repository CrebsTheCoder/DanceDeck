(() => {
  const $ = id => document.getElementById(id);
  const invoke = (action, ...args) => window.dance.mediaTool(action, ...args);
  const selections = new Map();
  const panels = {
    background: { status: $('backgroundStatus'), progress: $('backgroundProgress'), cancel: $('cancelBackground'), fields: $('backgroundFields') },
    download: { status: $('downloadStatus'), progress: $('downloadProgress'), cancel: $('cancelDownload'), fields: $('downloadFields') },
  };
  const setup = $('setupBackground');
  const model = $('backgroundModel');
  let modelReadiness = {};
  const preview = $('backgroundPreview');
  const canvas = $('backgroundFrame');
  const frameNumber = $('backgroundFrameNumber');

  function showFrame(frame) {
    if (!frame || $('toolsPane').hidden || document.hidden) return;
    const { width, height, rgba, number } = frame;
    const pixels = Uint8ClampedArray.from(atob(rgba), byte => byte.charCodeAt(0));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
    frameNumber.textContent = `Frame ${number}`;
    preview.hidden = false;
  }

  function message(element, value, error = false) {
    if (element.textContent !== value) element.textContent = value;
    element.classList.toggle('tool-error', error);
  }

  function timeLeft(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '';
    if (seconds < 10) return 'almost done';
    if (seconds < 60) return `about ${Math.max(5, Math.round(seconds / 5) * 5)} sec left`;
    const minutes = Math.round(seconds / 30) / 2;
    if (minutes < 60) {
      const whole = Math.floor(minutes);
      return whole === minutes ? `about ${whole} min left` : `about ${whole} min 30 sec left`;
    }
    const hours = Math.floor(minutes / 60), rest = Math.round(minutes % 60);
    return rest ? `about ${hours} hr ${rest} min left` : `about ${hours} hr left`;
  }

  function progress(panel, { message: value, fraction, remaining, preview: frame }) {
    const left = timeLeft(remaining);
    message(panel.status, left ? `${value} · ${left}` : value);
    if (panel === panels.background) {
      const measured = Number.isFinite(fraction);
      panel.progress.classList.toggle('indeterminate', !measured);
      panel.progress.firstElementChild.style.width = measured ? `${fraction * 100}%` : '';
      if (measured) panel.progress.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
      else panel.progress.removeAttribute('aria-valuenow');
      showFrame(frame);
      return;
    }
    if (Number.isFinite(fraction)) panel.progress.value = fraction;
    else panel.progress.removeAttribute('value');
  }

  window.dance.onMediaToolProgress(({ tool, ...state }) => {
    const panel = panels[tool];
    if (panel?.busy && !panel.cancel.disabled) progress(panel, state);
  });

  function showModelStatus() {
    const ready = modelReadiness[model.value];
    $('backgroundSetup').hidden = !!ready;
    $('backgroundForm').hidden = !ready;
    const size = model.selectedOptions[0].dataset.downloadSize;
    $('backgroundModelDownload').textContent = `Download the ${size} MB model once to use it offline.`;
  }

  function showStatus({ modelReady, downloaderReady }) {
    modelReadiness = modelReady;
    showModelStatus();
    $('updateDownloader').hidden = !downloaderReady;
  }

  async function refresh() {
    try {
      showStatus(await invoke('status'));
      if (!panels.background.busy) setup.disabled = false;
    } catch (error) {
      message(panels.background.status, error.message, true);
    }
  }

  async function run(tool, initial, work) {
    const panel = panels[tool];
    if (panel.busy) return;
    panel.busy = true;
    panel.fields.disabled = true;
    if (tool === 'background') {
      model.disabled = setup.disabled = true;
      preview.hidden = true;
    }
    panel.cancel.disabled = false;
    panel.cancel.hidden = false;
    panel.progress.hidden = false;
    progress(panel, { message: initial });
    try {
      const result = await work();
      message(panel.status, '');
      notice(result, null, 'success');
    } catch (error) {
      message(panel.status, error.message, error.message !== 'Canceled.');
    } finally {
      panel.progress.hidden = true;
      panel.cancel.hidden = true;
      panel.fields.disabled = false;
      panel.busy = false;
      if (tool === 'background') model.disabled = setup.disabled = false;
    }
  }

  for (const [tool, panel] of Object.entries(panels)) {
    panel.cancel.onclick = async () => {
      panel.cancel.disabled = true;
      progress(panel, { message: 'Canceling…' });
      try { await invoke('cancel', tool); }
      catch (error) { message(panel.status, error.message, true); panel.cancel.disabled = false; }
    };
  }
  $('toolsTab').addEventListener('click', () => { if (!panels.background.busy && !panels.download.busy) void refresh(); });
  model.onchange = () => {
    showModelStatus();
    message(panels.background.status, '');
  };
  showModelStatus();
  setup.onclick = () => run('background', 'Preparing setup…', async () => {
    showStatus(await invoke('setup', model.value));
    return 'Ready. Choose a video to get started.';
  });

  function syncBackground() {
    const mode = $('backgroundMode').value;
    const needsFile = mode === 'image' || mode === 'video';
    $('backgroundColor').hidden = mode !== 'color';
    $('replacementPicker').hidden = !needsFile;
    $('replacementName').textContent = selections.get(mode) || `No background ${mode} selected`;
    $('sourceName').textContent = selections.get('source') || 'No video selected';
    $('processBackground').disabled = !selections.has('source') || (needsFile && !selections.has(mode));
  }

  async function pick(kind) {
    const panel = panels.background;
    panel.fields.disabled = true;
    try {
      const file = await invoke('pick', kind);
      if (file) { selections.set(kind, file); message(panel.status, ''); }
    } catch (error) {
      message(panel.status, error.message, true);
    } finally {
      syncBackground();
      panel.fields.disabled = false;
    }
  }
  $('pickSource').onclick = () => pick('source');
  $('pickReplacement').onclick = () => pick($('backgroundMode').value);
  $('backgroundMode').onchange = syncBackground;
  $('backgroundForm').onsubmit = event => {
    event.preventDefault();
    return run('background', 'Preparing video…', async () => {
      const mode = $('backgroundMode').value;
      const file = await invoke('process', { mode, modelId: model.value, speed: $('backgroundSpeed').value, color: $('backgroundColor').value, cleanStripes: $('cleanStripes').checked });
      return `Saved to Downloads: ${file}`;
    });
  };

  $('videoDownloadForm').onsubmit = event => {
    event.preventDefault();
    return run('download', 'Preparing download…', async () => {
      try {
        const files = await invoke('download', $('videoLink').value);
        return `Saved to Downloads: ${files.join(', ')}`;
      } finally { await refresh(); }
    });
  };
  $('updateDownloader').onclick = () => run('download', 'Checking for updates…', async () => {
    showStatus(await invoke('update'));
    return 'The downloader is up to date.';
  });
  $('openDownloads').onclick = async () => {
    try { await invoke('downloads'); message($('downloadsStatus'), ''); }
    catch (error) { message($('downloadsStatus'), error.message, true); }
  };
})();
