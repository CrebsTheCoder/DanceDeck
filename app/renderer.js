const $ = id => document.getElementById(id);
let items = [], mode = 'local', page = 1, total = null, hasMore = false, request = 0, timer, signature = '';
const workshopPages = new Map();
let workshopKey = '';
const activeDownloads = new Map(), activePreparations = new Map();
function paintProgress(button, value) {
  const measured = Number.isFinite(value);
  value = measured ? Math.max(0, Math.min(1, value)) : 0;
  button.classList.add('loading-progress'); button.disabled = true;
  button.classList.toggle('progress-pending', !measured);
  button.style.setProperty('--progress', `${Math.round(value * 100)}%`);
  button.style.setProperty('--progress-alpha', String(.12 + .48 * value));
  button.setAttribute('aria-busy', 'true');
  button.textContent = measured ? `${button.dataset.progressLocal === 'true' ? 'PREPARING' : 'DOWNLOADING'} ${Math.round(value * 100)}%` : 'WAITING FOR STEAM...';
  button.setAttribute('aria-label', button.textContent);
}
function clearProgress(button) {
  button.classList.remove('loading-progress', 'progress-pending');
  button.removeAttribute('aria-label'); button.disabled = false;
  button.removeAttribute('aria-busy');
}
function updateProgress(id, value, local) {
  const state = local ? activePreparations : activeDownloads;
  if (!state.has(id)) return;
  value = Math.max(state.get(id) ?? 0, Math.min(1, value)); state.set(id, value);
  for (const button of document.querySelectorAll('[data-progress-id]')) {
    if (button.dataset.progressId === String(id) && button.dataset.progressLocal === String(local)) paintProgress(button, value);
  }
}
let libraryRevision = 0, mutations = 0;
async function mutateLibrary(operation) {
  mutations++; libraryRevision++; cleanup();
  try { return await operation(); }
  finally { mutations--; if (!mutations) { signature = ''; await load(); } }
}
const players = new Map();
let libraryHidden = document.hidden;
let workshopStarted = 0, emptyTimer;
function beginWorkshop() {
  workshopStarted = performance.now(); clearTimeout(emptyTimer);
  emptyTimer = setTimeout(() => { if (mode === 'steam' && !items.length) render(); }, 5010);
}
function notice(text) { $('notice').textContent = text; }
async function run(fn) { try { await fn(); } catch (error) { notice(error.message || 'Please try again.'); } }
function previewColors(pixels) {
  const buckets = new Map();
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b, alpha] = pixels.subarray(i, i + 4);
    if (alpha < 128) continue;
    const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    if (!buckets.has(key)) buckets.set(key, { weight: 0, sum: [0, 0, 0] });
    const bucket = buckets.get(key);
    bucket.weight += alpha;
    bucket.sum[0] += r * alpha;
    bucket.sum[1] += g * alpha;
    bucket.sum[2] += b * alpha;
  }
  const colors = [...buckets.values()].sort((a, b) => b.weight - a.weight)
    .map(({ sum, weight }) => ({ rgb: sum.map(channel => channel / weight), weight }));
  if (!colors.length) return [];
  const primary = (colors.find(({ rgb, weight }) =>
    weight >= colors[0].weight * .25 && Math.max(...rgb) - Math.min(...rgb) >= 36
  ) || colors[0]).rgb;
  const secondary = colors.find(({ rgb }) =>
    Math.hypot(...rgb.map((channel, index) => channel - primary[index])) >= 60
  )?.rgb || (Math.max(...primary) < 100 ? [180, 180, 180] : [0, 0, 0]);
  const average = primary.reduce((sum, channel) => sum + channel, 0) / 3;
  const base = primary.map(channel => Math.max(0, Math.min(255, channel + (channel - average) * .22)));
  const shade = amount => `rgb(${base.map((channel, index) => Math.round(channel * (1 - amount) + secondary[index] * amount)).join(', ')})`;
  return [shade(.08), shade(.20)];
}
function previewScale(pixels, width, height) {
  let horizontal = 0, vertical = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] < 32) continue;
      horizontal = Math.max(horizontal, Math.abs(x + .5 - width / 2) + .5);
      vertical = Math.max(vertical, Math.abs(y + .5 - height / 2) + .5);
    }
  }
  const extent = Math.max(2 * horizontal / width, 2 * vertical / height);
  return extent ? Math.min(1.4, Math.max(1, .85 / extent)) : 1;
}
function stylePreview(host, img) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 32 / Math.max(img.naturalWidth, img.naturalHeight));
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) return;
  context.drawImage(img, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const [primary, secondary] = previewColors(data);
  if (primary) {
    host.style.setProperty('--preview-primary', primary);
    host.style.setProperty('--preview-secondary', secondary);
  }
  host.style.setProperty('--preview-scale', previewScale(data, canvas.width, canvas.height));
}
// Animate every visible card; offscreen players are disposed by the observer.
function stopPreview(record) {
  clearTimeout(record.hoverTimer); record.generation = (record.generation || 0) + 1;
  record.player?.destroy(); record.player = null;
  if (record.poster) record.poster.hidden = false;
}
function refreshPreviews() {
  if (libraryHidden || document.hidden) return;
  const visible = [...players.entries()].filter(([, record]) => record.visible && !record.failed);
  const wanted = new Set(visible.map(([, record]) => record));
  for (const [host, record] of players) {
    record.wanted = wanted.has(record);
    if (record.wanted && !record.player && !record.previewPending) startPreview(record, host);
    else if (!record.wanted && (record.player || record.previewPending)) stopPreview(record);
  }
}
async function startPreview(record, host) {
  if (record.previewPending || libraryHidden) return;
  record.previewPending = true;
  const generation = record.generation || 0;
  try {
    const media = await window.dance.mediaSource(record.item.id, true);
    if (!media || generation !== (record.generation || 0) || !record.wanted || players.get(host) !== record || libraryHidden || document.hidden) return;
    record.player = new AnimationPlayer(host, media.url, media.format, { fps: record.item.fps ?? 0, maxSize: 260, mediaInfo: media });
    await record.player.start();
    if (record.poster && record.player && !record.player.error) record.poster.hidden = true;
  } catch (error) {
    if (generation === (record.generation || 0) && players.get(host) === record && !libraryHidden && error.message !== 'Preview paused.') { host.title = error.message; record.failed = true; }
  } finally {
    record.previewPending = false;
    if (players.get(host) === record && !libraryHidden) {
      clearTimeout(record.retryTimer); record.retryTimer = setTimeout(refreshPreviews, 800);
    }
  }
}
const observerOptions = { rootMargin: '0px', threshold: .1 };
// Geometric intersection is reliable across minimize/restore and occlusion changes.
const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const record = players.get(entry.target); if (!record || libraryHidden) continue;
    record.visible = entry.isIntersecting && entry.intersectionRatio >= .1;
    if (record.visible && !record.poster && !record.pending) {
      record.pending = true;
      window.dance.poster(record.item.id).then(url => {
        if (!url || players.get(entry.target) !== record || libraryHidden || !record.visible) return;
        const img = new Image(); img.alt = record.item.name; record.poster = img;
        if (!record.previewStyled) img.onload = () => {
          if (record.poster !== img || players.get(entry.target) !== record) return;
          stylePreview(entry.target, img);
          record.previewStyled = true;
        };
        img.src = url;
        img.hidden = !!record.player && !record.player.error; entry.target.prepend(img);
      }).catch(error => { entry.target.title = error.message; }).finally(() => record.pending = false);
    } else if (!record.visible) { stopPreview(record); record.poster?.remove(); record.poster = null; }
  }
  refreshPreviews();
}, observerOptions);
function cleanup() { observer.disconnect(); for (const record of players.values()) { clearTimeout(record.retryTimer); stopPreview(record); } players.clear(); }
function setLibraryPaused(paused) {
  paused = paused || document.hidden;
  if (libraryHidden === paused) return;
  libraryHidden = paused;
  if (paused) {
    cleanup();
    // Freeze remote animated thumbnails as well as local video previews.
    for (const img of document.querySelectorAll('.preview img[src^="https:"]')) {
      const canvas = document.createElement('canvas');
      const factor = Math.min(1, 256 / Math.max(img.naturalWidth || 256, img.naturalHeight || 256));
      canvas.width = Math.max(1, Math.round((img.naturalWidth || 256) * factor));
      canvas.height = Math.max(1, Math.round((img.naturalHeight || 256) * factor));
      try { if (img.complete && img.naturalWidth) canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height); } catch {}
      img.removeAttribute('src'); img.replaceWith(canvas);
    }
  } else render();
}
function render() {
  if (libraryHidden || document.hidden) return;
  cleanup(); $('grid').replaceChildren();
  const filtered = mode === 'local' ? items.filter(i => i.name.toLowerCase().includes($('search').value.toLowerCase())) : items;
  if (!filtered.length) {
    const empty = document.createElement('div'); empty.className = 'empty';
    empty.textContent = mode === 'local' ? 'No matching animations. Add a folder to get started.' : performance.now() - workshopStarted < 5000 ? 'Loading\u2026' : "Hey it's empty. Try finding something else!";
    $('grid').append(empty);
  }
  for (const item of filtered) {
    const card = document.createElement('article'); card.className = 'card';
    const preview = document.createElement('div'); preview.className = 'preview';
    if (item.url) {
      const record = { item, player: null }; players.set(preview, record); observer.observe(preview);
    }
    else if (item.preview) {
      const img = document.createElement('img'); img.src = item.preview; img.alt = item.title; img.loading = 'lazy'; img.decoding = 'async';
      img.onerror = () => { img.remove(); preview.append(document.createTextNode('NO PREVIEW')); };
      preview.append(img);
    }
    const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = item.format || item.formats?.join(' / ') || ''; tag.hidden = !tag.textContent; preview.append(tag);
    const fps = document.createElement('span'); fps.className = 'fps'; fps.textContent = item.url ? item.fps === 0 ? 'ORIGINAL TIMING' : `${item.fps ?? 45} FPS` : ''; fps.hidden = !fps.textContent; preview.append(fps);
    preview.addEventListener('animation-info', event => { tag.textContent = event.detail.format; fps.textContent = event.detail.frames > 1 ? event.detail.fps ? `${event.detail.fps} FPS` : 'ORIGINAL TIMING' : 'STILL IMAGE'; });
    const body = document.createElement('div'); body.className = 'card-body';
    const title = document.createElement('h3'); title.textContent = item.name || item.title; title.title = title.textContent;
    const stats = document.createElement('small'); stats.className = 'stats';
    stats.textContent = item.subscribers !== null && item.subscribers !== undefined ? `${item.subscribers.toLocaleString()} subscribers${item.bytes ? ` \u00b7 ${(item.bytes / 1048576).toFixed(1)} MB` : ''}` : item.bytes ? `${(item.bytes / 1048576).toFixed(1)} MB` : '';
    stats.title = 'Steam subscriber count; not a count of file downloads.';
    const button = document.createElement('button'); button.textContent = mode === 'local' ? 'ADD TO DESKTOP' : activeDownloads.has(item.id) ? 'DOWNLOADING\u2026' : 'DOWNLOAD';
    if (mode !== 'local' && activeDownloads.has(item.id)) button.disabled = true;
    const local = mode === 'local';
    button.dataset.progressId = item.id; button.dataset.progressLocal = String(local);
    const pending = local ? activePreparations : activeDownloads;
    if (pending.has(item.id)) { paintProgress(button, pending.get(item.id)); }
    button.onclick = () => run(async () => {
      if (local) { activePreparations.set(item.id, .02); paintProgress(button, .02); try { await window.dance.spawn(item.id); notice(''); } finally { activePreparations.delete(item.id); clearProgress(button); button.textContent = 'ADD TO DESKTOP'; for (const other of document.querySelectorAll('[data-progress-id]')) if (other.dataset.progressId === String(item.id) && other.dataset.progressLocal === 'true') { clearProgress(other); other.textContent = 'ADD TO DESKTOP'; } } }
      else {
        activeDownloads.set(item.id, null); render(); notice(`${activeDownloads.size} pack downloads running`);
        try { const result = await window.dance.download(item.id); item.formats = result.formats; notice(result.count ? `Downloaded \u00b7 ${result.count} animations added to My Library.` : 'Downloaded. No playable images or MP4/WebM videos were found in this pack.'); }
        finally { activeDownloads.delete(item.id); render(); if (activeDownloads.size) notice(`${activeDownloads.size} pack downloads running`); }
      }
    });
    const heading = document.createElement('div'); heading.className = 'card-heading'; heading.append(title);
    if (local) {
      const menu = document.createElement('details'); menu.className = 'item-menu';
      const toggle = document.createElement('summary'); toggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>'; toggle.title = 'Animation options'; toggle.setAttribute('aria-label', `Options for ${item.name}`);
      const options = document.createElement('div'); options.className = 'item-options';
      const configure = document.createElement('button'); configure.textContent = 'Configure'; configure.onclick = () => { menu.open = false; run(() => window.dance.configure(item.id)); };
      const rename = document.createElement('button'); rename.textContent = 'Rename'; rename.onclick = () => { menu.open = false; $('renameDialog').dataset.assetId = item.id; $('renameValue').value = item.name; $('renameError').textContent = ''; $('renameDialog').showModal(); window.dance.libraryModal(true); $('renameValue').focus(); $('renameValue').select(); };
      const remove = document.createElement('button'); remove.className = 'delete-item'; remove.textContent = 'Delete'; remove.title = 'Move this file to the Recycle Bin'; remove.onclick = () => run(async () => { menu.open = false; await mutateLibrary(() => window.dance.deleteFromLibrary(item.id)); notice('Moved to the Recycle Bin.'); });
      options.append(configure, rename, remove); menu.append(toggle, options); heading.append(menu);
    }
    body.append(heading, stats, button); card.append(preview, body); $('grid').append(card);
  }
  $('pager').hidden = mode !== 'steam';
  $('previous').disabled = page <= 1; $('next').disabled = !hasMore;
  $('pageLabel').textContent = `PAGE ${page}${total !== null ? ` / ${Math.max(1, Math.ceil(total / 30))} \u00b7 ${total.toLocaleString()} ITEMS` : ''}`;
}
async function load(silent = false) {
  if (mutations || mode !== 'local') return;
  const revision = ++libraryRevision;
  const data = await window.dance.library(); if (revision !== libraryRevision || mutations || mode !== 'local') return;
  const next = JSON.stringify(data.map(i => [i.id, i.name, i.fps]));
  if (next !== signature) { items = data; signature = next; render(); }
  if (!silent) notice('');
}
function tab(next) {
  if (mode === next) return;
  clearTimeout(timer);
  libraryRevision++;
  request++; mode = next; items = []; signature = ''; page = 1; $('search').value = '';
  $('libraryPane').hidden = mode === 'tools';
  $('toolsPane').hidden = mode !== 'tools';
  for (const [name, id] of [['local', 'localTab'], ['steam', 'steamTab'], ['tools', 'toolsTab']]) {
    $(id).classList.toggle('active', mode === name);
    if (mode === name) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
  if (mode === 'tools') {
    cleanup();
    $('grid').replaceChildren();
    return;
  }
  if (mode === 'steam') beginWorkshop();
  $('workshopUpload').hidden = $('find').hidden = $('sort').hidden = mode === 'local'; notice(''); if (mode === 'local') render();
  run(mode === 'local' ? load : () => searchSteam(1));
}
function searchOptions(nextPage) {
  return { query: $('search').value.trim().slice(0, 120), page: nextPage, sort: $('sort').value === 'popular' ? 'popular' : 'recent' };
}
function showWorkshop(result) {
  const changed = JSON.stringify([items, page, total, hasMore]) !== JSON.stringify([result.items, result.page, result.total, result.hasMore]);
  items = result.items; page = result.page; total = result.total; hasMore = result.hasMore;
  if (changed) render();
}
async function searchSteam(nextPage = 1) {
  const token = ++request, options = searchOptions(nextPage), key = JSON.stringify(options);
  const cached = workshopPages.get(key), samePage = workshopKey === key;
  workshopKey = key;
  if (cached) showWorkshop(cached);
  else if (!samePage || !items.length) { beginWorkshop(); items = []; render(); }
  try {
    const result = await window.dance.search(options);
    workshopPages.set(key, result);
    if (token !== request || mode !== 'steam') return;
    showWorkshop(result); notice('');
  } catch (error) {
    if (token === request && mode === 'steam' && !cached && !items.length) throw error;
  }
}
window.dance.onWorkshopUpdated(({ options, result }) => {
  const key = JSON.stringify(options); workshopPages.set(key, result);
  if (mode === 'steam' && workshopKey === key) showWorkshop(result);
});
setInterval(() => { if (mode === 'steam' && !document.hidden && !libraryHidden) run(() => searchSteam(page)); }, 60000);
$('add').onclick = () => run(async () => { await window.dance.addFolder(); if (mode !== 'local') tab('local'); else { signature = ''; await load(); } });
$('localTab').onclick = () => tab('local'); $('steamTab').onclick = () => tab('steam');
$('toolsTab').onclick = () => tab('tools');
$('search').oninput = () => { clearTimeout(timer); if (mode === 'local') render(); else { request++; timer = setTimeout(() => run(() => searchSteam(1)), 450); } };
$('search').onkeydown = event => { if (event.key === 'Enter' && mode === 'steam') { clearTimeout(timer); run(() => searchSteam(1)); } };
$('find').onclick = () => { clearTimeout(timer); run(() => searchSteam(1)); };
$('sort').onchange = () => run(() => searchSteam(1));
$('previous').onclick = () => run(() => searchSteam(page - 1)); $('next').onclick = () => run(() => searchSteam(page + 1));
for (const action of ['unlock', 'clear']) $(action).onclick = () => run(async () => { $('settings').open = false; await window.dance.stage(action); notice(''); });
window.dance.onStage(data => { $('count').textContent = data.length; });
document.addEventListener('click', event => { if (!$('settings').contains(event.target)) $('settings').open = false; });
document.addEventListener('keydown', event => { if (event.key === 'Escape') $('settings').open = false; });
window.dance.onPrepareProgress(data => updateProgress(data.id, data.progress, true));
window.dance.onDownloadProgress(data => { if (activeDownloads.has(data.id)) { const percent = data.message.match(/(\d+)%/); if (percent) updateProgress(data.id, Number(percent[1]) / 100, false); notice(`${activeDownloads.size} downloading \u00b7 ${data.message}`); } });
window.addEventListener('focus', () => { if (mode === 'local') run(() => load(true)); });
window.dance.onLibraryHidden(hidden => {
  setLibraryPaused(hidden);
  if (!hidden) checkStartupUpdate();
});
window.dance.onNativeError(message => notice(message));
document.addEventListener('visibilitychange', () => setLibraryPaused(document.hidden));
window.addEventListener('focus', () => setLibraryPaused(false));
setInterval(() => { if (mode === 'local' && !document.hidden && !libraryHidden) run(() => load(true)); }, 5000);
run(load);
async function readStartup() { $('startup').checked = await window.dance.startupGet(); }
$('startup').onchange = async () => {
  const input = $('startup'); input.disabled = true;
  try { input.checked = await window.dance.startupSet(input.checked); }
  catch (error) { notice(error.message); await readStartup(); }
  finally { input.disabled = false; }
};
$('settings').addEventListener('toggle', () => { if ($('settings').open) run(readStartup); });
run(readStartup);
const updateDialog = $('updateDialog');
const updateStatus = $('updateStatus');
const updatePreferences = [$('hideUpdatePrompt'), $('hideUpdatePromptDialog')];
const viewRelease = $('viewRelease');
let startupUpdatePending = false, startupUpdate, releaseTag = '';
function renderUpdate(result) {
  releaseTag = result?.available ? result.tag : '';
  viewRelease.hidden = !releaseTag;
  updateStatus.textContent = !result ? 'Checking GitHub for a release…'
    : result.available ? `Dance Deck ${result.tag} is available. You have ${result.currentVersion}.`
      : `You’re up to date. Installed version ${result.currentVersion}. Latest release ${result.tag}.`;
}
function applyUpdatePreference(hidden) {
  for (const input of updatePreferences) {
    input.checked = hidden;
    input.disabled = false;
  }
  if (hidden) startupUpdate = null;
}
async function checkStartupUpdate() {
  if (startupUpdatePending || document.hidden || libraryHidden) return;
  if (startupUpdate?.available) {
    if (document.querySelector('dialog[open]')) return;
    renderUpdate(startupUpdate);
    startupUpdate = null;
    updateDialog.showModal();
    return;
  }
  startupUpdatePending = true;
  try { startupUpdate = await window.dance.updates('startup'); }
  catch { return; }
  finally { startupUpdatePending = false; }
  if (startupUpdate?.available) void checkStartupUpdate();
}
window.addEventListener('focus', checkStartupUpdate);
document.addEventListener('visibilitychange', checkStartupUpdate);
document.addEventListener('close', event => {
  if (event.target instanceof HTMLDialogElement && startupUpdate?.available) void checkStartupUpdate();
}, true);
for (const input of updatePreferences) input.onchange = async () => {
  const hidden = input.checked;
  for (const preference of updatePreferences) preference.disabled = true;
  try { applyUpdatePreference(await window.dance.updates('set-preference', hidden)); }
  catch {
    applyUpdatePreference(!hidden);
    const message = 'Could not save the update preference.';
    if (updateDialog.open) updateStatus.textContent = message;
    else notice(message);
  }
};
$('checkUpdates').onclick = async () => {
  $('settings').open = false;
  renderUpdate(null);
  updateDialog.showModal();
  try {
    const result = await window.dance.updates('check');
    startupUpdate = null;
    renderUpdate(result);
  } catch (error) {
    updateStatus.textContent = `Could not check for updates. ${error.message}`;
    viewRelease.hidden = false;
  }
};
viewRelease.onclick = () => run(() => window.dance.updates('open-release', releaseTag));
window.dance.updates('preference').then(applyUpdatePreference).catch(() => {});
void checkStartupUpdate();
$('renameCancel').onclick = () => $('renameDialog').close();
$('renameDialog').addEventListener('close', () => window.dance.libraryModal(false));
$('renameForm').onsubmit = async event => {
  event.preventDefault(); $('renameSave').disabled = true; $('renameError').textContent = '';
  try { await mutateLibrary(() => window.dance.rename($('renameDialog').dataset.assetId, $('renameValue').value)); $('renameDialog').close(); notice('Renamed.'); }
  catch (error) { $('renameError').textContent = error.message; }
  finally { $('renameSave').disabled = false; }
};

const workshopDialog = $('workshopDialog');
const uploadStatus = $('workshopUploadStatus');
const uploadCall = (...args) => window.dance.workshopUpload(...args);
let uploadBusy = false, uploadComplete = false, suggestedWorkshopTitle = '';
const workshopMode = $('workshopMode');
const workshopId = $('workshopItemId');
const workshopVisibility = $('workshopVisibility');
function syncWorkshopMode() {
  const updating = workshopMode.value === 'update';
  workshopId.labels[0].hidden = workshopId.hidden = $('workshopUpdateHelp').hidden = !updating;
  workshopId.required = updating;
  const title = $('workshopTitle');
  if (updating && title.value === suggestedWorkshopTitle) title.value = '';
  title.required = !updating;
  workshopVisibility.options[0].hidden = !updating;
  workshopVisibility.value = updating ? '' : '2';
  $('workshopPublish').textContent = updating ? 'Update' : 'Upload';
}
workshopMode.onchange = syncWorkshopMode;
function setUploadBusy(busy) {
  uploadBusy = busy;
  $('workshopUploadFields').disabled = busy || uploadComplete;
  $('workshopPublish').disabled = busy;
  $('workshopClose').disabled = busy;
  $('workshopAgreement').disabled = busy;
}
$('workshopUpload').onclick = () => run(async () => {
  await uploadCall('reset');
  uploadComplete = false;
  $('workshopUploadForm').reset();
  suggestedWorkshopTitle = '';
  syncWorkshopMode();
  $('workshopContentName').textContent = 'No animation selected';
  $('workshopPreviewName').textContent = 'No preview selected';
  uploadStatus.textContent = '';
  $('workshopPublish').hidden = false;
  $('workshopView').hidden = true;
  $('workshopClose').textContent = 'Cancel';
  setUploadBusy(false);
  workshopDialog.showModal();
});
workshopDialog.addEventListener('cancel', event => { if (uploadBusy) event.preventDefault(); });
$('workshopClose').onclick = () => { if (!uploadBusy) workshopDialog.close(); };
for (const [action, button, label] of [
  ['content', 'workshopContent', 'workshopContentName'],
  ['preview', 'workshopPreview', 'workshopPreviewName'],
]) {
  $(button).onclick = async () => {
    setUploadBusy(true);
    uploadStatus.textContent = '';
    try {
      const name = await uploadCall(action);
      if (name) $(label).textContent = name;
      if (name && action === 'content' && workshopMode.value === 'new' && !$('workshopTitle').value) {
        suggestedWorkshopTitle = name.replace(/\.[^.]+$/, '').slice(0, 128);
        $('workshopTitle').value = suggestedWorkshopTitle;
      }
    } catch (error) { uploadStatus.textContent = error.message; }
    finally { setUploadBusy(false); $(button).focus(); }
  };
}
for (const [button, action] of [['workshopAgreement', 'agreement'], ['workshopView', 'view']]) {
  $(button).onclick = async () => {
    try { await uploadCall(action); }
    catch (error) { uploadStatus.textContent = error.message; }
  };
}
$('workshopUploadForm').onsubmit = async event => {
  event.preventDefault();
  if (uploadBusy || uploadComplete) return;
  const updating = workshopMode.value === 'update';
  setUploadBusy(true);
  uploadStatus.textContent = updating ? 'Updating with Steam…' : 'Uploading with Steam…';
  try {
    const result = await uploadCall(updating ? 'update' : 'publish', {
      id: workshopId.value,
      title: $('workshopTitle').value,
      description: $('workshopDescription').value,
      visibility: workshopVisibility.value === '' ? null : Number(workshopVisibility.value),
    });
    uploadComplete = true;
    uploadStatus.textContent = result.needsAgreement
      ? 'Uploaded. Accept the Steam Workshop Agreement to make the item available.'
      : updating ? 'Workshop item updated.' : 'Uploaded to AnimaEngine’s Workshop.';
    $('workshopPublish').hidden = true;
    $('workshopView').hidden = false;
    $('workshopClose').textContent = 'Done';
    $('workshopView').focus();
  } catch (error) { uploadStatus.textContent = error.message; }
  finally { setUploadBusy(false); }
};
