const test = require('node:test');
const assert = require('node:assert/strict');
const { NativeBeatInput } = require('../app/native-beat-input');

test('native beat timing uses capture timestamps and resets on a new stream', () => {
  const reports = [];
  const audio = new NativeBeatInput(value => reports.push(value), () => ({ curve: 'auto', intensity: .9, offset: 0 }));
  const capturedAt = 100_000;
  try {
    for (let block = 0; block < 300; block++) {
      const frames = [1, 2].map(i => {
        const hop = block * 2 + i;
        return { Time: hop / 100, Rms: .01, Bpm: 120, Epoch: .01, Drive: 1, Onset: hop % 50 === 1 ? hop / 100 : -1, Flags: 1 };
      });
      audio.push({ at: capturedAt + frames.at(-1).Time * 1000, reset: block === 0, frames });
    }
    const last = reports.at(-1);
    assert.ok(last.rhythmActive);
    assert.equal(last.bpm, 120);
    assert.ok(last.epoch >= capturedAt && last.epoch < capturedAt + 6000);
    assert.ok(Math.abs(((last.epoch - capturedAt + 250) % 500) - 250) <= 20);
    audio.push({ at: capturedAt + 8010, reset: true, frames: [{ Time: .01, Rms: 0, Bpm: 0, Epoch: .01, Drive: 1, Onset: -1, Flags: 0 }] });
    assert.equal(reports.at(-1).bpm, 0);
  } finally { audio.dispose(); }
});
