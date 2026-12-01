const bins = 64;

function stripeCleanup(frame, width, height, previous) {
  const previousPattern = previous?.pattern;
  const samples = [];
  for (let row = 0; row < 32; row++) {
    for (let column = 0; column < 48; column++) {
      const x = (column + 0.5) / 48, y = (row + 0.5) / 32;
      const i = (Math.floor(y * height) * width + Math.floor(x * width)) * 4;
      const white = Math.min(frame[i], frame[i + 1], frame[i + 2]) >= 247;
      samples.push({ x, y, i, white });
    }
  }
  const whitePoints = samples.filter(sample => sample.white);
  if (whitePoints.length < samples.length * 0.12) return null;
  function frequency(horizontal, vertical) {
    let real = 0, imaginary = 0;
    for (const { x, y } of whitePoints) {
      const angle = 2 * Math.PI * (x * horizontal + y * vertical);
      real += Math.cos(angle);
      imaginary += Math.sin(angle);
    }
    return { horizontal, vertical, offset: Math.atan2(imaginary, real) / (2 * Math.PI),
      strength: Math.hypot(real, imaginary) / whitePoints.length };
  }
  let pattern = previousPattern && frequency(previousPattern.horizontal, previousPattern.vertical);
  if (!pattern || pattern.strength < 0.35) {
    pattern = { strength: 0 };
    for (let horizontal = 3; horizontal <= 16; horizontal += 0.25) {
      const diagonal = horizontal * height / width;
      for (let vertical = diagonal * 0.75; vertical <= diagonal * 1.3; vertical += 0.25) {
        const candidate = frequency(horizontal, vertical);
        if (candidate.strength > pattern.strength) pattern = candidate;
      }
    }
    const coarse = pattern;
    if (coarse.strength < 0.35) return null;
    for (let dx = -0.2; dx <= 0.21; dx += 0.04) {
      for (let dy = -0.2; dy <= 0.21; dy += 0.04) {
        const candidate = frequency(coarse.horizontal + dx, coarse.vertical + dy);
        if (candidate.strength > pattern.strength) pattern = candidate;
      }
    }
  }
  function phase(x, y) {
    const cycle = x * pattern.horizontal + y * pattern.vertical - pattern.offset;
    return Math.floor((cycle - Math.floor(cycle)) * bins);
  }
  const whites = new Uint16Array(bins), counts = new Uint16Array(bins);
  let red = 0, green = 0, blue = 0;
  for (const { x, y, i, white } of samples) {
    const bin = phase(x, y);
    counts[bin]++;
    if (white) whites[bin]++;
    if (bin < bins * 0.4 || bin > bins * 0.6) continue;
    const r = 254 - frame[i], g = 254 - frame[i + 1], b = 254 - frame[i + 2];
    if (Math.max(r, g, b) < 25 || Math.max(r, g, b) > 135 || Math.min(r, g, b) > 44) continue;
    red += r; green += g; blue += b;
  }
  const peak = Math.max(red, green, blue);
  if (!peak) return null;
  const direction = [red / peak, green / peak, blue / peak];
  const whitePhase = Array.from(counts, (_, bin) => {
    let total = 0, white = 0;
    for (let delta = -2; delta <= 2; delta++) {
      const near = (bin + delta + bins) % bins;
      total += counts[near];
      white += whites[near];
    }
    return white > total * 0.24;
  });
  const xPhases = Float32Array.from({ length: width }, (_, x) => x / width * pattern.horizontal);
  const yPhases = Float32Array.from({ length: height }, (_, y) => y / height * pattern.vertical - pattern.offset);
  function candidate(x, y, i) {
    const cycle = xPhases[x] + yPhases[y];
    const bin = Math.floor((cycle - Math.floor(cycle)) * bins);
    const r = 254 - frame[i], g = 254 - frame[i + 1], b = 254 - frame[i + 2];
    const intensity = Math.max(r, g, b);
    if (intensity <= 7) return whitePhase[bin] ? 1 : 3;
    if (intensity > 133) return 0;
    const tolerance = intensity < 25 ? 3 : 7 + intensity * 0.12;
    if (Math.abs(r - intensity * direction[0]) > tolerance ||
        Math.abs(g - intensity * direction[1]) > tolerance ||
        Math.abs(b - intensity * direction[2]) > tolerance) return 0;
    return !whitePhase[bin] || intensity <= 25 ? 2 : 4;
  }

  // Follow connected patches of the striped backdrop. Requiring both stripe
  // colors in an enclosed patch protects similarly colored areas of the artwork.
  const columns = Math.min(width, 480);
  const rows = Math.min(height, Math.max(1, Math.round(height * columns / width)));
  const cells = new Uint8Array(columns * rows);
  const colorsByCell = new Uint8Array(cells.length);
  // Keep a short baseline so slow stripes can travel far enough between
  // observations to separate their movement from color noise.
  const observation = { pattern, direction, colors: colorsByCell };
  const anchor = previous && previous.age < 8 ? (previous.anchor || previous.observation) : previous?.observation;
  const previousColors = anchor?.colors;
  const phaseShift = anchor ? pattern.offset - anchor.pattern.offset : 0;
  const travel = Math.abs(phaseShift - Math.round(phaseShift));
  const comparable = previousColors?.length === cells.length && travel >= 0.035 &&
    Math.abs(pattern.horizontal - anchor.pattern.horizontal) < 0.16 &&
    Math.abs(pattern.vertical - anchor.pattern.vertical) < 0.16 &&
    direction.every((value, channel) => Math.abs(value - anchor.direction[channel]) < 0.21);
  const followsStripes = (cell, value) => comparable && value <= 2 && previousColors[cell] === 3 - value;
  const queue = new Int32Array(cells.length);
  for (let row = 0; row < rows; row++) {
    const y = Math.floor((row + 0.5) * height / rows);
    for (let column = 0; column < columns; column++) {
      const x = Math.floor((column + 0.5) * width / columns);
      const cell = row * columns + column;
      cells[cell] = colorsByCell[cell] = candidate(x, y, (y * width + x) * 4);
    }
  }
  for (let start = 0; start < cells.length; start++) {
    if (!cells[start] || cells[start] >= 5) continue;
    let length = 0, whites = 0, colors = 0, aligned = 0, tracked = 0, border = false;
    function enqueue(cell) {
      const value = cells[cell];
      if (!value || value >= 5) return;
      if (value % 2) whites++;
      else colors++;
      if (value <= 2) aligned++;
      if (followsStripes(cell, value)) tracked++;
      cells[cell] = 5;
      queue[length++] = cell;
    }
    enqueue(start);
    for (let head = 0; head < length; head++) {
      const cell = queue[head], column = cell % columns;
      if (!column || column === columns - 1 || cell < columns || cell >= cells.length - columns) border = true;
      if (column > 0) enqueue(cell - 1);
      if (column + 1 < columns) enqueue(cell + 1);
      if (cell >= columns) enqueue(cell - columns);
      if (cell + columns < cells.length) enqueue(cell + columns);
    }
    // A stripe fragment can be surrounded by animated props. Confirm that
    // part of the fragment changes color in step with the moving pattern.
    if ((tracked >= Math.max(5, length * 0.12) && aligned >= length * 0.82) ||
        (border && length >= 16 && aligned >= length * 0.5) ||
        (whites >= Math.max(10, length * 0.12) && colors >= Math.max(10, length * 0.12) &&
          length >= 40 && aligned >= length * 0.63)) {
      for (let i = 0; i < length; i++) cells[queue[i]] = 6;
    }
  }

  return {
    history: { pattern, observation, anchor, age: anchor && anchor === previous?.anchor ? previous.age + 1 : 1 },
    likelyBackground(x, y, i) {
      const value = candidate(x, y, i);
      return value === 1 || value === 2;
    },
    matches(x, y, i) {
      const cell = Math.floor(y * rows / height) * columns + Math.floor(x * columns / width);
      if (cells[cell] === 6 && candidate(x, y, i) !== 0) return true;
      // Bridge narrow antialiased seams with confirmed background on both sides.
      if (Math.min(frame[i], frame[i + 1], frame[i + 2]) < 190) return false;
      // Bridge only subdued colors consistent with the stripe itself.
      if (!candidate(x, y, i) && Math.max(frame[i], frame[i + 1], frame[i + 2]) -
          Math.min(frame[i], frame[i + 1], frame[i + 2]) > 12) return false;
      const column = cell % columns;
      const diagonal = columns + 1;
      return column >= 2 && column < columns - 2 &&
        cells[cell - 2 * diagonal] === 6 && cells[cell + 2 * diagonal] === 6;
    },
  };
}

module.exports = { stripeCleanup };
