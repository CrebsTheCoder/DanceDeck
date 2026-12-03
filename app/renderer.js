const $ = id => document.getElementById(id);
let items = [], mode = 'local', timer, signature = '';
let workshopFeed;
const workshopCards = new Map(), workshopFormats = new Map();
const activeDownloads = new Map(), activePreparations = new Map();
const selected = new Set(), pendingEdits = new Map();
const activeNotices = new Set();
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
let libraryHidden = document.hidden, libraryNeedsRender = false;
function notice(text, action, kind = 'info') {
  if (!text || (!action && activeNotices.has(text))) return;
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.dataset.kind = kind;
  toast.dataset.background = 'dotted';
  if (!action) activeNotices.add(text);
  const message = document.createElement('span');
  message.textContent = text;
  toast.append(message);
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = action ? 'Undo' : 'Dismiss';
  button.dataset.button = action ? 'primary' : 'secondary';
  toast.append(button);
  const duration = action ? 5000 : 6500;
  const deadline = performance.now() + duration;
  const remove = () => {
    toast.remove();
    if (!action) activeNotices.delete(text);
  };
  const timeout = setTimeout(() => {
    remove();
    if (action) run(action.commit);
  }, duration);
  button.onclick = () => {
    if (action && performance.now() >= deadline) return;
    clearTimeout(timeout);
    remove();
    if (action) action.undo();
  };
  const stack = $('notice');
  stack.append(toast);
  stack.scrollTop = stack.scrollHeight;
}
async function run(fn) { try { await fn(); } catch (error) { notice(error.message || 'Please try again.', null, 'error'); } }
function updateSelection() {
  $('librarySelection').hidden = mode !== 'local' || !selected.size;
  $('deleteSelected').textContent = `Delete selected (${selected.size})`;
}
function queueEdit(ids, edit, message, commit) {
  for (const id of ids) pendingEdits.set(id, edit);
  const clear = () => { for (const id of ids) pendingEdits.delete(id); };
  notice(message, {
    undo() { clear(); render(); },
    async commit() {
      try { await mutateLibrary(commit); }
      finally { clear(); render(); }
    }
  }, edit.deleted ? 'delete' : 'rename');
  render();
}
function queueDelete(ids) {
  ids = ids.filter(id => !pendingEdits.has(id));
  if (!ids.length) return;
  for (const id of ids) selected.delete(id);
  const label = ids.length === 1 ? '1 animation' : `${ids.length} animations`;
  queueEdit(ids, { deleted: true }, `Deleting ${label} in 5 seconds.`, async () => {
    let deleted = 0, failure;
    for (const id of ids) {
      try { await window.dance.deleteFromLibrary(id); deleted++; }
      catch (error) { failure = error; }
    }
    if (deleted) notice(`Moved ${deleted === ids.length ? label : `${deleted} of ${ids.length} animations`} to the Recycle Bin.`);
    if (failure) throw failure;
  });
}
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
const previewStyles = new Map();
function stylePreview(host, img, key) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 32 / Math.max(img.naturalWidth, img.naturalHeight));
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) return;
  context.drawImage(img, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const [primary, secondary] = previewColors(data);
  const style = [
    ['--preview-primary', primary],
    ['--preview-secondary', secondary],
    ['--preview-scale', previewScale(data, canvas.width, canvas.height)],
  ].filter(([, value]) => value !== undefined);
  if (previewStyles.size >= 512) previewStyles.delete(previewStyles.keys().next().value);
  previewStyles.set(key, style);
  for (const [property, value] of style) host.style.setProperty(property, value);
}
// Limit preparation work while allowing every visible card to animate.
const maxPreviewRequests = 4;
let pendingPreviewRequests = 0;
function stopPreview(record) {
  record.generation = (record.generation || 0) + 1;
  record.animation?.removeAttribute('src');
  record.animation?.remove();
  record.animation = null;
  record.playing = false;
  if (record.poster) record.poster.hidden = false;
}
function refreshPreviews() {
  if (libraryHidden || document.hidden || pendingPreviewRequests >= maxPreviewRequests) return;
  const waiting = [...players].filter(([, record]) => record.visible && !record.failed && !record.animation && !record.previewPending);
  waiting.sort(([, a], [, b]) => Number(!!b.hovered) - Number(!!a.hovered) || b.intersection - a.intersection);
  for (const [host, record] of waiting.slice(0, maxPreviewRequests - pendingPreviewRequests)) {
    void startPreview(record, host);
  }
}
async function startPreview(record, host) {
  pendingPreviewRequests++;
  record.previewPending = true;
  const generation = record.generation || 0;
  const current = () => generation === (record.generation || 0) && record.visible && players.get(host) === record && !libraryHidden && !document.hidden;
  try {
    const media = await window.dance.mediaSource(record.item.id, true);
    if (!current()) return;
    const animation = new Image();
    animation.alt = record.item.name;
    record.animation = animation;
    animation.src = media.url;
    await animation.decode();
    if (!current()) return;
    host.append(animation);
    record.playing = true;
    if (record.poster) record.poster.hidden = true;
    if (!record.previewStyled) {
      stylePreview(host, animation, record.item.url);
      record.previewStyled = true;
    }
    host.dispatchEvent(new CustomEvent('animation-info', { detail: {
      format: media.originalFormat, sourceTiming: media.sourceTiming, frames: media.frameCount,
    } }));
  } catch (error) {
    if (current() && error.message !== 'Preview paused.') {
      host.title = error.message;
      record.failed = true;
      stopPreview(record);
    }
  } finally {
    pendingPreviewRequests--;
    record.previewPending = false;
    refreshPreviews();
  }
}
const observerOptions = { rootMargin: '0px', threshold: [.1, .5, .9] };
// Geometric intersection is reliable across minimize/restore and occlusion changes.
const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const record = players.get(entry.target); if (!record || libraryHidden || document.hidden) continue;
    record.intersection = entry.intersectionRatio;
    record.visible = entry.isIntersecting && entry.intersectionRatio >= .1;
    if (record.visible && !record.poster && !record.pending) {
      record.pending = true;
      window.dance.poster(record.item.id).then(url => {
        if (!url || players.get(entry.target) !== record || libraryHidden || !record.visible) return;
        const img = new Image(); img.alt = record.item.name; record.poster = img;
        if (!record.previewStyled) img.onload = () => {
          if (record.poster !== img || players.get(entry.target) !== record) return;
          stylePreview(entry.target, img, record.item.url);
          record.previewStyled = true;
        };
        img.src = url;
        img.hidden = !!record.playing; entry.target.prepend(img);
      }).catch(error => { entry.target.title = error.message; }).finally(() => record.pending = false);
    } else if (!record.visible) { stopPreview(record); record.poster?.remove(); record.poster = null; }
  }
  refreshPreviews();
}, observerOptions);
function cleanup() { observer.disconnect(); for (const record of players.values()) stopPreview(record); players.clear(); }
function setLibraryPaused(paused) {
  paused = paused || document.hidden;
  if (libraryHidden === paused) return;
  libraryHidden = paused;
  if (paused) {
    observer.disconnect();
    observer.takeRecords();
    for (const record of players.values()) {
      record.visible = record.hovered = false;
      stopPreview(record);
    }
    if (mode === 'steam') {
      workshopObserver.disconnect();
      workshopCards.clear();
    }
    // Freeze remote animated thumbnails as well as local previews.
    for (const img of document.querySelectorAll('.preview img[src^="https:"]')) {
      const canvas = document.createElement('canvas');
      const factor = Math.min(1, 256 / Math.max(img.naturalWidth || 256, img.naturalHeight || 256));
      canvas.width = Math.max(1, Math.round((img.naturalWidth || 256) * factor));
      canvas.height = Math.max(1, Math.round((img.naturalHeight || 256) * factor));
      try { if (img.complete && img.naturalWidth) canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height); } catch {}
      img.removeAttribute('src'); img.replaceWith(canvas);
    }
  } else if (mode === 'local' && players.size && !libraryNeedsRender) {
    for (const host of players.keys()) observer.observe(host);
  } else render();
}
function render() {
  updateSelection();
  if (mode === 'tools') return;
  if (libraryHidden || document.hidden) {
    libraryNeedsRender = true;
    return;
  }
  libraryNeedsRender = false;
  if (mode === 'steam') { renderWorkshop(); return; }
  cleanup(); $('grid').replaceChildren();
  const query = $('search').value.toLowerCase();
  const filtered = items.filter(item => !pendingEdits.get(item.id)?.deleted)
    .map(item => pendingEdits.has(item.id) ? { ...item, name: pendingEdits.get(item.id).name } : item)
    .filter(item => item.name.toLowerCase().includes(query));
  if (!filtered.length && signature) {
    const empty = document.createElement('div'); empty.className = 'empty';
    empty.textContent = 'No matching animations. Drop media here or add a folder.';
    $('grid').append(empty);
  }
  for (const item of filtered) $('grid').append(createCard(item, true));
}
function createCard(item, local) {
  const card = document.createElement('article'); card.className = local ? 'card' : 'card workshop-card';
  const preview = document.createElement('div'); preview.className = 'preview';
  if (item.url) {
    const appearance = previewStyles.get(item.url);
    if (appearance) for (const [property, value] of appearance) preview.style.setProperty(property, value);
    const record = { item, previewStyled: !!appearance };
    players.set(preview, record);
    preview.onpointerenter = () => { record.hovered = true; refreshPreviews(); };
    preview.onpointerleave = () => { record.hovered = false; refreshPreviews(); };
    observer.observe(preview);
  }
  else if (item.preview) {
    const img = document.createElement('img'); img.src = item.preview; img.alt = item.title; img.loading = 'lazy'; img.decoding = 'async';
    img.onerror = () => { img.remove(); preview.append(document.createTextNode('NO PREVIEW')); };
    preview.append(img);
  }
  const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = item.format || item.formats?.join(' / ') || ''; tag.hidden = !tag.textContent;
  const fps = document.createElement('span');
  fps.className = 'fps';
  fps.hidden = true;
  preview.addEventListener('animation-info', ({ detail }) => {
    tag.textContent = detail.format;
    tag.hidden = !tag.textContent;
    const timing = detail.sourceTiming;
    if (timing?.rate) {
      const rate = timing.rate.toLocaleString(undefined, { maximumFractionDigits: 2 });
      fps.textContent = rate + (timing.average ? ' FPS AVG' : ' FPS');
    } else if (timing?.still || detail.frames === 1) fps.textContent = 'STILL IMAGE';
    fps.hidden = !fps.textContent;
  });
  const body = document.createElement('div'); body.className = 'card-body'; body.dataset.background = 'dotted';
  const title = document.createElement('h3'); title.textContent = item.name || item.title; title.title = title.textContent;
  const stats = document.createElement('small'); stats.className = 'stats';
  stats.textContent = item.subscribers !== null && item.subscribers !== undefined ? `${item.subscribers.toLocaleString()} subscribers${item.bytes ? ` \u00b7 ${(item.bytes / 1048576).toFixed(1)} MB` : ''}` : item.bytes ? `${(item.bytes / 1048576).toFixed(1)} MB` : '';
  stats.title = 'Steam subscriber count; not a count of file downloads.';
  const button = document.createElement('button'); button.textContent = local ? 'ADD TO DESKTOP' : activeDownloads.has(item.id) ? 'DOWNLOADING\u2026' : 'DOWNLOAD';
  if (!local && activeDownloads.has(item.id)) button.disabled = true;
  button.dataset.button = 'primary';
  button.dataset.progressId = item.id; button.dataset.progressLocal = String(local);
  const pending = local ? activePreparations : activeDownloads;
  if (pending.has(item.id)) { paintProgress(button, pending.get(item.id)); }
  button.onclick = () => run(async () => {
    if (local) { activePreparations.set(item.id, .02); paintProgress(button, .02); try { await window.dance.spawn(item.id); } finally { activePreparations.delete(item.id); clearProgress(button); button.textContent = 'ADD TO DESKTOP'; for (const other of document.querySelectorAll('[data-progress-id]')) if (other.dataset.progressId === String(item.id) && other.dataset.progressLocal === 'true') { clearProgress(other); other.textContent = 'ADD TO DESKTOP'; } } }
    else {
      activeDownloads.set(item.id, null); render();
      try { const result = await window.dance.download(item.id); workshopFormats.set(item.id, result.formats); notice(result.count ? `Downloaded \u00b7 ${result.count} animations added to My Library.` : 'Downloaded. No playable images or MP4/WebM videos were found in this pack.', null, result.count ? 'success' : 'info'); }
      finally { activeDownloads.delete(item.id); render(); }
    }
  });
  const heading = document.createElement('div'); heading.className = 'card-heading';
  const identity = document.createElement('div'); identity.className = 'card-identity';
  const metadata = document.createElement('div'); metadata.className = 'card-metadata';
  metadata.append(tag, fps); identity.append(title, metadata); heading.append(identity);
  if (local) {
    const label = document.createElement('label');
    label.className = 'select-animation';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.setAttribute('aria-label', `Select ${item.name}`);
    checkbox.checked = selected.has(item.id);
    checkbox.disabled = pendingEdits.has(item.id);
    card.classList.toggle('selected', checkbox.checked);
    checkbox.onchange = () => {
      if (checkbox.checked) selected.add(item.id);
      else selected.delete(item.id);
      card.classList.toggle('selected', checkbox.checked);
      updateSelection();
    };
    label.append(checkbox);
    heading.append(label);
    const menu = document.createElement('details'); menu.className = 'item-menu';
    const toggle = document.createElement('summary'); toggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>'; toggle.title = 'Animation options'; toggle.setAttribute('aria-label', `Options for ${item.name}`);
    const options = document.createElement('div'); options.className = 'item-options'; options.dataset.background = 'dotted';
    const configure = document.createElement('button'); configure.textContent = 'Configure'; configure.onclick = () => { menu.open = false; run(() => window.dance.configure(item.id)); };
    const rename = document.createElement('button'); rename.textContent = 'Rename'; rename.dataset.button = 'primary'; rename.onclick = () => { menu.open = false; $('renameDialog').dataset.assetId = item.id; $('renameValue').value = item.name; $('renameError').textContent = ''; $('renameDialog').showModal(); window.dance.libraryModal(true); $('renameValue').focus(); $('renameValue').select(); };
    const remove = document.createElement('button'); remove.dataset.button = 'danger'; remove.textContent = 'Delete'; remove.title = 'Move this file to the Recycle Bin'; remove.onclick = () => queueDelete([item.id]);
    rename.disabled = remove.disabled = pendingEdits.has(item.id);
    options.append(configure, rename, remove); menu.append(toggle, options); heading.append(menu);
  }
  body.append(heading, stats, button); card.append(preview, body);
  return card;
}
async function load() {
  if (mutations || mode !== 'local') return;
  const revision = ++libraryRevision;
  const data = await window.dance.library(); if (revision !== libraryRevision || mutations || mode !== 'local') return;
  const next = JSON.stringify(data.map(i => [i.id, i.name, i.fps]));
  if (next !== signature) {
    const available = new Set(data.map(item => item.id));
    for (const id of selected) if (!available.has(id)) selected.delete(id);
    items = data; signature = next; render();
  }
}
function tab(next) {
  if (mode === next) return;
  clearTimeout(timer);
  libraryRevision++;
  workshopFeed = null;
  workshopObserver.disconnect();
  workshopCards.clear();
  $('workshopFeed').hidden = true;
  cleanup();
  mode = next; items = []; signature = ''; $('search').value = '';
  $('libraryPane').hidden = mode === 'tools';
  $('toolsPane').hidden = mode !== 'tools';
  updateSelection();
  for (const [name, id] of [['local', 'localTab'], ['steam', 'steamTab'], ['tools', 'toolsTab']]) {
    $(id).classList.toggle('active', mode === name);
    if (mode === name) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
  if (mode === 'tools') {
    $('grid').replaceChildren();
    return;
  }
  $('workshopUpload').hidden = $('find').hidden = $('sort').hidden = mode === 'local';
  if (mode === 'local') {
    $('grid').replaceChildren();
    run(load);
  }
  else startWorkshop();
}
function searchOptions() {
  return { query: $('search').value.trim().slice(0, 120), sort: $('sort').value === 'popular' ? 'popular' : 'recent' };
}

const workshopObserver = new IntersectionObserver(entries => {
  if (!workshopFeed?.error && entries.some(entry => entry.isIntersecting)) void loadWorkshopBatch();
}, { rootMargin: '0px 0px 600px' });

function startWorkshop() {
  const options = searchOptions();
  workshopObserver.disconnect();
  workshopCards.clear();
  $('grid').replaceChildren();
  window.scrollTo({ top: 0, behavior: 'instant' });
  workshopFeed = { options, pages: new Map(), nextPage: 1, more: true, loading: false, error: '' };
  void loadWorkshopBatch();
}

function renderWorkshop() {
  const feed = workshopFeed;
  if (!feed) return;
  const grid = $('grid');
  const seen = new Set();
  let nextNode = grid.firstChild;
  for (const batch of feed.pages.values()) {
    for (const item of batch.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const formats = workshopFormats.get(item.id) ?? item.formats;
      const signature = JSON.stringify([item, formats, activeDownloads.has(item.id)]);
      let card = workshopCards.get(item.id);
      if (card?.signature !== signature) {
        const node = createCard({ ...item, formats }, false);
        if (card) {
          if (nextNode === card.node) nextNode = node;
          card.node.replaceWith(node);
        }
        card = { node, signature };
        workshopCards.set(item.id, card);
      }
      if (card.node !== nextNode) grid.insertBefore(card.node, nextNode);
      nextNode = card.node.nextSibling;
    }
  }
  while (nextNode) {
    const node = nextNode;
    nextNode = node.nextSibling;
    node.remove();
  }
  for (const id of workshopCards.keys()) if (!seen.has(id)) workshopCards.delete(id);

  $('workshopFeed').hidden = false;
  $('workshopStatus').textContent = feed.error || (feed.loading
    ? 'Loading Workshop items…'
    : !seen.size && !feed.more ? 'No Workshop items found.' : '');
  $('workshopRetry').hidden = !feed.error;
  syncWorkshopObserver();
}

function syncWorkshopObserver() {
  workshopObserver.disconnect();
  if (mode === 'steam' && workshopFeed?.more && !workshopFeed.loading && !workshopFeed.error && !libraryHidden && !document.hidden) {
    workshopObserver.observe($('workshopFeed'));
  }
}

async function loadWorkshopBatch() {
  const feed = workshopFeed;
  if (mode !== 'steam' || !feed?.more || feed.loading || libraryHidden || document.hidden) return;
  const page = feed.nextPage;
  feed.loading = true;
  feed.error = '';
  renderWorkshop();
  try {
    const result = await window.dance.search({ ...feed.options, page });
    if (workshopFeed !== feed) return;
    // A background update can arrive before the cached IPC response.
    if (!feed.pages.has(page)) feed.pages.set(page, result);
    feed.nextPage++;
    feed.more = feed.pages.get(page).hasMore && page < 10000;
  } catch (error) {
    if (workshopFeed === feed) feed.error = error.message || 'Could not load Workshop items.';
  } finally {
    feed.loading = false;
    if (workshopFeed === feed && !libraryHidden && !document.hidden) renderWorkshop();
  }
}

window.dance.onWorkshopUpdated(({ options, result }) => {
  const feed = workshopFeed;
  if (mode !== 'steam' || !feed || options.query !== feed.options.query || options.sort !== feed.options.sort) return;
  if (!feed.pages.has(options.page) && !(feed.loading && options.page === feed.nextPage)) return;
  feed.pages.set(options.page, result);
  if (options.page === feed.nextPage - 1) feed.more = result.hasMore && options.page < 10000;
  if (!libraryHidden && !document.hidden) renderWorkshop();
});
$('workshopRetry').onclick = () => void loadWorkshopBatch();
$('add').onclick = () => run(async () => { await window.dance.addFolder(); if (mode !== 'local') tab('local'); else { signature = ''; await load(); } });
$('clearSelection').onclick = () => {
  selected.clear();
  render();
};
$('deleteSelected').onclick = () => queueDelete([...selected]);
const mediaDrop = $('mediaDrop');
document.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  const modalOpen = !!document.querySelector('dialog[open]');
  event.dataTransfer.dropEffect = modalOpen ? 'none' : 'copy';
  mediaDrop.hidden = modalOpen;
});
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget) mediaDrop.hidden = true;
});
document.addEventListener('drop', event => {
  mediaDrop.hidden = true;
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  if (document.querySelector('dialog[open]')) return;
  const files = [...event.dataTransfer.files];
  if (!files.length) return;
  run(async () => {
    const { imported, skipped } = await mutateLibrary(() => window.dance.importMedia(files));
    if (imported && mode !== 'local') tab('local');
    const result = imported ? `Added ${imported} ${imported === 1 ? 'file' : 'files'} to My Library.` : 'No playable files were imported. Try GIF, APNG, WebP, PNG, MP4, WebM, or M4V.';
    notice(imported && skipped ? `${result} Skipped ${skipped} ${skipped === 1 ? 'file' : 'files'}.` : result, null, imported ? 'success' : 'error');
  });
});
$('localTab').onclick = () => tab('local'); $('steamTab').onclick = () => tab('steam');
$('toolsTab').onclick = () => tab('tools');
$('search').oninput = () => {
  clearTimeout(timer);
  if (mode === 'local') { render(); return; }
  workshopFeed = null;
  workshopObserver.disconnect();
  $('workshopFeed').hidden = true;
  timer = setTimeout(startWorkshop, 450);
};
$('search').onkeydown = event => { if (event.key === 'Enter' && mode === 'steam') $('find').click(); };
$('find').onclick = () => { clearTimeout(timer); startWorkshop(); };
$('sort').onchange = () => { clearTimeout(timer); startWorkshop(); };
for (const action of ['unlock', 'clear']) $(action).onclick = () => run(async () => { $('settings').open = false; await window.dance.stage(action); });
window.dance.onStage(data => { $('count').textContent = data.length; });
document.addEventListener('click', event => { if (!$('settings').contains(event.target)) $('settings').open = false; });
document.addEventListener('keydown', event => { if (event.key === 'Escape') $('settings').open = false; });
window.dance.onPrepareProgress(data => updateProgress(data.id, data.progress, true));
window.dance.onDownloadProgress(data => { if (activeDownloads.has(data.id)) { const percent = data.message.match(/(\d+)%/); if (percent) updateProgress(data.id, Number(percent[1]) / 100, false); } });
window.addEventListener('focus', () => { if (mode === 'local') run(load); });
window.dance.onLibraryHidden(hidden => {
  setLibraryPaused(hidden);
  if (!hidden) checkStartupUpdate();
});
window.dance.onNativeError(message => notice(message));
document.addEventListener('visibilitychange', () => setLibraryPaused(document.hidden));
window.addEventListener('focus', () => setLibraryPaused(false));
setInterval(() => { if (mode === 'local' && !document.hidden && !libraryHidden) run(load); }, 5000);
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
$('renameForm').onsubmit = event => {
  event.preventDefault();
  const dialog = $('renameDialog');
  const id = dialog.dataset.assetId;
  const name = $('renameValue').value.trim();
  if (!name || name.length > 120 || /[\u0000-\u001f]/.test(name)) {
    $('renameError').textContent = 'Enter a name between 1 and 120 characters.';
    return;
  }
  dialog.close();
  if (items.find(item => item.id === id)?.name === name) return;
  selected.delete(id);
  queueEdit([id], { name: name.normalize('NFC') }, `Renamed to “${name}”.`, () => window.dance.rename(id, name));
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
