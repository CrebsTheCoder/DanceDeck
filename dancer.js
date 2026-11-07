const params = new URLSearchParams(location.search);
const player = new AnimationPlayer(document.getElementById('character'), `dance-asset://media/${encodeURIComponent(params.get('asset'))}`, params.get('format'), { fps: 0, maxSize: 768, mediaInfo: { packedAlpha: params.get('packedAlpha') === 'true', originalFormat: params.get('originalFormat'), baseFPS: Number(params.get('baseFPS')), frameCount: Number(params.get('frameCount')) } });
const maskCanvas = new OffscreenCanvas(128, 128), maskContext = maskCanvas.getContext('2d', { willReadFrequently: true });
let visibleBounds = null, flipped = { x: false, y: false }, lastMask = -Infinity, hitTestActive = false, locked = false;
const hitMask = new Uint8Array(2048), previousMask = new Uint8Array(2048);
function paintBoundary() {
  if (!visibleBounds) return;
  const box = document.getElementById('drag-frame'), b = visibleBounds;
  const left = flipped.x ? 128 - b.right : b.left, top = flipped.y ? 128 - b.bottom : b.top;
  box.style.left = `${left / 128 * 100}%`; box.style.top = `${top / 128 * 100}%`;
  box.style.width = `${(b.right - b.left) / 128 * 100}%`; box.style.height = `${(b.bottom - b.top) / 128 * 100}%`;
}
function updateMask(bitmap) {
  if (!bitmap || locked || (!hitTestActive && !dragging) || (bitmap.readyState !== undefined && bitmap.readyState < 2) || !(bitmap.videoWidth || bitmap.width) || !(bitmap.videoHeight || bitmap.height)) return;
  if (performance.now() - lastMask < (dragging ? 120 : 50)) return; lastMask = performance.now();
  maskContext.clearRect(0, 0, 128, 128);
  const scale = 128 / Math.max(bitmap.videoWidth || bitmap.width, bitmap.videoHeight || bitmap.height), width = (bitmap.videoWidth || bitmap.width) * scale, height = (bitmap.videoHeight || bitmap.height) * scale;
  maskContext.drawImage(bitmap, (128 - width) / 2, (128 - height) / 2, width, height);
  const pixels = maskContext.getImageData(0, 0, 128, 128).data, mask = hitMask;
  mask.fill(0);
  let left = 128, top = 128, right = 0, bottom = 0;
  for (let i = 0; i < 16384; i++) if (pixels[i * 4 + 3] > 16) {
    mask[i >> 3] |= 1 << (i & 7);
    const x = i % 128, y = Math.floor(i / 128);
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
  }
  if (right > left && (!visibleBounds || left !== visibleBounds.left || top !== visibleBounds.top || right !== visibleBounds.right || bottom !== visibleBounds.bottom)) {
    visibleBounds = { left, top, right, bottom }; if (dragging) paintBoundary();
  }
  if (!dragging) {
    let changed = false;
    for (let i = 0; i < mask.length; i++) if (mask[i] !== previousMask[i]) { changed = true; break; }
    if (changed || !updateMask.sent) { previousMask.set(mask); updateMask.sent = true; window.dance.hitMask(mask); }
  }
}
player.onFrame = null;
window.dance.onHitTestActive(active => {
  hitTestActive = active; player.onFrame = !locked && (active || dragging) ? updateMask : null;
  if (active) {
    lastMask = -Infinity;
    player.presenter?.draw(); updateMask(player.presenter?.canvas || player.video || player.canvas);
  }
});
player.start();
window.dance.onFPS(fps => player.setFPS(fps));
window.dance.onBeat(state => player.setBeat(state));
window.dance.onDragState(state => {
  document.getElementById('drag-frame').hidden = !state.active;
  if (state.active) document.getElementById('position').textContent = `X ${state.x} · Y ${state.y}`;
});
window.dance.onFlip(axes => {
  flipped = axes; paintBoundary();
  const character = document.getElementById('character');
  character.classList.toggle('flip-x', axes.x); character.classList.toggle('flip-y', axes.y);
});
window.dance.onTimeline(data => { if (data.enabled) player.setFPS(data.fps); player.setTimeline(data.enabled ? data.epoch : null); });
window.dance.onLock(value => { locked = value; player.onFrame = !locked && hitTestActive ? updateMask : null; document.body.classList.toggle('locked', locked); if (locked) endDrag(); });
window.addEventListener('contextmenu', event => { event.preventDefault(); });
let dragging = false;
window.addEventListener('pointerdown', event => {
  if (event.button === 2) { window.dance.interaction(true); document.body.setPointerCapture(event.pointerId); return; }
  if (event.button !== 0) return;
  dragging = true; player.onFrame = updateMask; paintBoundary(); document.getElementById('drag-frame').hidden = false; window.dance.drag('start');
  document.body.setPointerCapture(event.pointerId);
});
window.addEventListener('pointermove', event => {
  if (dragging) window.dance.drag('move');
});
function endDrag() { dragging = false; player.onFrame = !locked && hitTestActive ? updateMask : null; lastMask = -Infinity; document.getElementById('drag-frame').hidden = true; window.dance.drag('end'); }
window.addEventListener('pointerup', event => { if (event.button === 2) window.dance.dancerMenu(); window.dance.interaction(false); endDrag(); });
window.addEventListener('pointercancel', () => { window.dance.interaction(false); endDrag(); });
window.addEventListener('blur', () => { window.dance.interaction(false); endDrag(); });
window.addEventListener('unload', () => player.destroy());


// Decode only the resolution needed by this window, including display scaling.
let sourceEdge = Number(params.get('edge')) || 4096, lodTimer, lodBusy = false;
async function updateDetail() {
  if (lodBusy || !params.get('sourceId') || !player.setSource) return;
  const pixels = Math.max(innerWidth, innerHeight) * devicePixelRatio;
  const edge = pixels <= 384 ? 384 : pixels <= 768 ? 768 : pixels <= 1536 ? 1536 : 4096;
  if (edge === sourceEdge) return;
  lodBusy = true; let prepared = false;
  try {
    const media = await window.dance.mediaSource(params.get('sourceId'), false, edge);
    if (media) { await player.setSource(media); sourceEdge = edge; prepared = true; }
  } catch (error) { document.getElementById('character').title = error.message; }
  finally { lodBusy = false; clearTimeout(lodTimer); if (prepared) lodTimer = setTimeout(updateDetail, 600); }
}
window.addEventListener('resize', () => { clearTimeout(lodTimer); lodTimer = setTimeout(updateDetail, 450); });
