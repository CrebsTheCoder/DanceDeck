const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { BeatMotion } = require('../app/beat-motion');
const source = fs.readFileSync(require('node:path').join(__dirname, '../app/smart-audio.js'), 'utf8');

function page(saved = false) {
  const elements = new Map(), writes = [];
  const context = vm.createContext({ BeatMotion, setTimeout, clearTimeout, Date,
    document: { getElementById(id) { if (!elements.has(id)) elements.set(id, {}); return elements.get(id); } },
    window: { dance: { beatSettingsGet: async () => ({}), beatEnabledGet: async () => saved,
      beatEnabledSet: async value => { writes.push(value); }, beatUpdate() {}, onBeat() {} } }
  });
  // Keep the UI lifecycle real while replacing hardware acquisition in these tests.
  vm.runInContext(source.replace('globalThis.smartAudio = new SmartAudio();', `
    SmartAudio.prototype.start = async function() { this.started = true; };
    SmartAudio.prototype.stop = async function() { this.started = false; };
    globalThis.smartAudio = new SmartAudio();`), context);
  return { context, writes, elements };
}

test('saved on/off choice restores on a fresh page without rewriting the preference', async () => {
  for (const enabled of [true, false]) {
    const p = page(enabled); await p.context.smartAudio.ready;
    assert.equal(p.context.smartAudio.started, enabled);
    assert.equal(p.elements.get('beatSync').checked, enabled);
    assert.equal(p.elements.get('beatSync').disabled, false);
    assert.deepEqual(p.writes, []);
    await vm.runInContext(`setBeatEnabled(${!enabled})`, p.context);
    assert.deepEqual(p.writes, [!enabled]);
    const restarted = page(p.writes[0]); await restarted.context.smartAudio.ready;
    assert.equal(restarted.context.smartAudio.started, !enabled);
  }
});

test('audio engine startup timeout releases capture and leaves the toggle usable', async () => {
  const p = page(true); await p.context.smartAudio.ready;
  let stopped = 0, closed = 0;
  p.context.AudioContext = class { resume() { return new Promise(() => {}); } async close() { closed++; } };
  p.context.window.dance.beatArm = async () => {};
  const track = { readyState: 'live', stop() { stopped++; } };
  p.context.window.dance.captureAudio = async () => ({ getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] });
  p.context.setTimeout = fn => setTimeout(fn, 10);
  // Restore the actual startup method for the stalled-engine regression.
  vm.runInContext(source.slice(0, source.indexOf('globalThis.smartAudio')).replace('class SmartAudio', 'class ActualAudio') + '\nsmartAudio.start = ActualAudio.prototype.start; smartAudio.stop = ActualAudio.prototype.stop;', p.context);
  await vm.runInContext('setBeatEnabled(true)', p.context);
  assert.match(p.elements.get('beatStatus').textContent, /Audio engine timed out/);
  assert.equal(p.elements.get('beatSync').disabled, false);
  assert.equal(p.elements.get('beatSync').checked, false);
  assert.equal(stopped, 1); assert.equal(closed, 1);
});
test('the native PCM path tracks a synthetic 120 BPM beat', () => {
  const { NativeBeatInput } = require('../app/native-beat-input');
  const reports = [];
  const audio = new NativeBeatInput(value => reports.push(value), () => ({ curve: 'auto', intensity: .9, offset: 0 }));
  const rate = 8000, chunk = 800;
  for (let position = 0; position < rate * 6; position += chunk) {
    const pcm = Buffer.alloc(chunk * 4);
    for (let i = 0; i < chunk; i++) {
      const time = (position + i) / rate, phase = time % .5;
      const sample = phase < .035 ? .7 * Math.sin(2 * Math.PI * 90 * time) * Math.exp(-phase * 95) : 0;
      pcm.writeFloatLE(sample, i * 4);
    }
    audio.push({ pcm: pcm.toString('base64'), rate, channels: 1 });
  }
  const last = reports.at(-1);
  assert.ok(last.rhythmActive);
  assert.ok(Math.abs(last.bpm - 120) < 1);
  assert.ok(Number.isFinite(last.epoch));
});
