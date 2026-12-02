const assert = require('node:assert/strict');
const test = require('node:test');
const { stripeCleanup } = require('../app/stripe-cleanup');

test('moving stripe evidence clears an enclosed fragment without clearing moving bread', () => {
  const width = 480, height = 360;
  const offset = (x, y) => (y * width + x) * 4;
  let history;
  for (let number = 0; number <= 3; number++) {
    const frame = Buffer.alloc(width * height * 4);
    const left = 75 + number * 16, top = 130 - number * 4;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const movingBread = x >= left && x < left + 130 && y >= top && y < top + 46;
        const enclosed = x >= 230 && x <= 270 && y >= 135 && y <= 165;
        const gap = x >= 247 && x <= 253 && y >= 147 && y <= 153;
        const bread = (movingBread || enclosed) && !gap;
        const pink = (x + y + number * 7) % 58 < 29;
        frame.set(bread ? [237, 175, 111, 255] : pink ? [254, 173, 194, 255] : [253, 253, 253, 255], offset(x, y));
      }
    }

    const result = stripeCleanup(frame, width, height, history);
    assert.ok(result);
    assert.equal(result.matches(241, 145, offset(241, 145)), false);
    if (number === 3) {
      const stillFrame = stripeCleanup(frame, width, height);
      assert.equal(stillFrame.matches(250, 150, offset(250, 150)), false);
      assert.equal(result.matches(250, 150, offset(250, 150)), true);
    }
    history = result.history;
  }
});
