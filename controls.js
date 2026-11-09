const $ = id => document.getElementById(id);
let alignmentBusy = false, lastControlState;
const alignModes = { alignHeight: 'height', alignFeet: 'feet', alignTop: 'top', alignMiddle: 'middle', alignLeft: 'left', alignRight: 'right' };
function paint(state) {
  if (!state) return;
  lastControlState = state;
  $('snapAlignment').checked = state.snapAlignment !== false;
  const select = $('alignTarget'), selected = select.value;
  select.replaceChildren();
  for (const target of state.alignmentTargets || []) { const option = document.createElement('option'); option.value = target.id; option.textContent = target.name; select.append(option); }
  if ([...select.options].some(option => option.value === selected)) select.value = selected;
  const canAlign = state.active && !state.locked && select.options.length > 0;
  select.disabled = !canAlign || alignmentBusy;
  for (const id of Object.keys(alignModes)) $(id).disabled = !canAlign || alignmentBusy;
  $('alignHint').textContent = !state.active ? 'Add this character to the desktop first.' : state.locked ? 'Turn off Click Through to align this character.' : !select.options.length ? 'Add another character to align with.' : 'Matches the visible sprite, ignoring transparent padding.';
  $('name').textContent = state.name; $('name').title = state.name;
  $('format').textContent = `${state.format} / ${state.synced ? 'SYNCED' : 'INDEPENDENT'}`;
  const original = state.originalSize || 260;
  const percent = state.size / original * 100;
  for (const id of ['size', 'sizeValue']) { $(id).min = 80 / original * 100; $(id).max = 5000 / original * 100; $(id).step = 'any'; }
  $('size').value = percent; if (document.activeElement !== $('sizeValue')) $('sizeValue').value = Math.round(percent * 100) / 100;
  $('fps').value = state.fps || 30; $('fps').disabled = state.fps === 0;
  if (document.activeElement !== $('fpsValue')) $('fpsValue').value = state.fps || 30;
  $('opacity').value = Math.round(state.opacity * 100);
  if (document.activeElement !== $('opacityValue')) $('opacityValue').value = Math.round(state.opacity * 100);
  $('fpsValue').disabled = state.fps === 0;
  $('original').checked = state.fps === 0; $('original').disabled = state.synced;
  $('clickthrough').checked = state.locked; $('sync').checked = state.synced;
  $('flipX').checked = state.flipX; $('flipY').checked = state.flipY;
  $('remove').disabled = !state.active; $('clickthrough').disabled = !state.active; $('sync').disabled = !state.active; $('restart').disabled = !state.active;
  $('restart').textContent = state.synced ? 'RESTART SYNCED GROUP' : 'RESTART ANIMATION';
}
async function action(name, value) {
  try { const state = await window.dance.controlsAction(name, value); paint(state); $('error').textContent = ''; }
  catch (error) { $('error').textContent = error.message; }
}
$('size').oninput = () => { $('sizeValue').value = $('size').value; action('size', Number($('size').value)); };
$('snapAlignment').onchange = () => action('snap', $('snapAlignment').checked);
for (const [id, mode] of Object.entries(alignModes)) $(id).onclick = async () => {
  const target = $('alignTarget').value;
  if (!target || alignmentBusy) return;
  alignmentBusy = true; paint(lastControlState);
  await action('align', { target, mode });
  alignmentBusy = false; paint(lastControlState);
};
$('fps').oninput = () => { $('fpsValue').value = $('fps').value; action('fps', Number($('fps').value)); };
for (const name of ['size', 'fps', 'opacity']) {
  const input = $(name + 'Value');
  const commit = () => {
    let value = input.valueAsNumber;
    if (!Number.isFinite(value)) value = Number($(name).value);
    value = Math.max(Number(input.min), Math.min(Number(input.max), name === 'size' ? value : Math.round(value)));
    input.value = value; $(name).value = value; action(name, name === 'opacity' ? value / 100 : value);
  };
  input.onchange = commit;
  input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); input.blur(); } };
  input.onblur = commit;
}
$('opacity').oninput = () => { $('opacityValue').value = $('opacity').value; action('opacity', Number($('opacity').value) / 100); };
$('original').onchange = () => action('fps', $('original').checked ? 0 : Number($('fps').value));
$('clickthrough').onchange = () => action('lock', $('clickthrough').checked);
$('sync').onchange = () => action('sync', $('sync').checked);
for (const axis of ['flipX', 'flipY']) $(axis).onchange = () => action(axis, $(axis).checked);
$('restart').onclick = () => action('restart');
$('remove').onclick = () => action('remove'); $('close').onclick = () => action('dismiss');
window.addEventListener('keydown', event => { if (event.key === 'Escape') action('dismiss'); });
window.dance.onControls(paint);
window.dance.controlsGet().then(paint).catch(error => { $('error').textContent = error.message; });
