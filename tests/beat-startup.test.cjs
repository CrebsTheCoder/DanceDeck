const test = require('node:test');
const assert = require('node:assert/strict');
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
