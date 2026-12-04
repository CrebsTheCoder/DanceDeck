use std::{f64::consts::TAU, sync::Arc};

const BINS: usize = 64;

#[derive(Clone, Copy, Default)]
struct Pattern {
    horizontal: f64,
    vertical: f64,
    offset: f64,
    strength: f64,
}

struct Observation {
    pattern: Pattern,
    direction: [f64; 3],
    colors: Vec<u8>,
}

pub struct Stripes {
    observation: Arc<Observation>,
    anchor: Option<Arc<Observation>>,
    age: u32,
    x_phases: Vec<f32>,
    y_phases: Vec<f32>,
    white_phase: [bool; BINS],
    cells: Vec<u8>,
    columns: usize,
    rows: usize,
}

fn bin(cycle: f64) -> usize {
    ((cycle - cycle.floor()) * BINS as f64) as usize
}

fn center(index: usize, count: usize) -> f64 {
    (index as f64 + 0.5) / count as f64
}

fn frequency(points: &[(f64, f64)], horizontal: f64, vertical: f64) -> Pattern {
    let (mut real, mut imaginary) = (0.0, 0.0);
    for &(x, y) in points {
        let (sin, cos) = (TAU * (x * horizontal + y * vertical)).sin_cos();
        real += cos;
        imaginary += sin;
    }
    Pattern {
        horizontal,
        vertical,
        offset: imaginary.atan2(real) / TAU,
        strength: real.hypot(imaginary) / points.len() as f64,
    }
}

fn strongest(points: &[(f64, f64)], ratio: f64, previous: Option<&Stripes>) -> Option<Pattern> {
    if let Some(previous) = previous {
        let old = previous.observation.pattern;
        let candidate = frequency(points, old.horizontal, old.vertical);
        if candidate.strength >= 0.35 {
            return Some(candidate);
        }
    }
    let mut best = Pattern::default();
    for step in 12..=64 {
        let horizontal = f64::from(step) / 4.0;
        let diagonal = horizontal * ratio;
        let mut vertical = diagonal * 0.75;
        while vertical <= diagonal * 1.3 {
            let candidate = frequency(points, horizontal, vertical);
            if candidate.strength > best.strength {
                best = candidate;
            }
            vertical += 0.25;
        }
    }
    if best.strength < 0.35 {
        return None;
    }
    let coarse = best;
    for x in -5..=5 {
        for y in -5..=5 {
            let candidate = frequency(
                points,
                coarse.horizontal + f64::from(x) * 0.04,
                coarse.vertical + f64::from(y) * 0.04,
            );
            if candidate.strength > best.strength {
                best = candidate;
            }
        }
    }
    Some(best)
}

fn color(pixel: &[u8]) -> [f64; 3] {
    [pixel[0], pixel[1], pixel[2]].map(|value| 254.0 - f64::from(value))
}

fn candidate(pixel: &[u8], cycle: f64, direction: [f64; 3], white_phase: &[bool; BINS]) -> u8 {
    let white = white_phase[bin(cycle)];
    let rgb = color(pixel);
    let intensity = rgb.into_iter().fold(f64::NEG_INFINITY, f64::max);
    if intensity <= 7.0 {
        return if white { 1 } else { 3 };
    }
    if intensity > 133.0 {
        return 0;
    }
    let tolerance = if intensity < 25.0 {
        3.0
    } else {
        7.0 + intensity * 0.12
    };
    if rgb
        .into_iter()
        .zip(direction)
        .any(|(value, component)| (value - intensity * component).abs() > tolerance)
    {
        0
    } else if !white || intensity <= 25.0 {
        2
    } else {
        4
    }
}

pub fn detect(
    frame: &[u8],
    width: usize,
    height: usize,
    previous: Option<&Stripes>,
) -> Option<Stripes> {
    let mut samples = Vec::with_capacity(48 * 32);
    let mut points = Vec::new();
    for row in 0..32 {
        for column in 0..48 {
            let (x, y) = (center(column, 48), center(row, 32));
            let index = ((y * height as f64) as usize * width + (x * width as f64) as usize) * 4;
            let pixel = &frame[index..index + 3];
            let white = pixel.iter().all(|value| *value >= 247);
            samples.push((x, y, pixel, white));
            if white {
                points.push((x, y));
            }
        }
    }
    if (points.len() as f64) < samples.len() as f64 * 0.12 {
        return None;
    }
    let pattern = strongest(&points, height as f64 / width as f64, previous)?;
    let mut whites = [0; BINS];
    let mut counts = [0; BINS];
    let mut rgb = [0.0; 3];
    for (x, y, pixel, white) in samples {
        let phase = bin(x * pattern.horizontal + y * pattern.vertical - pattern.offset);
        counts[phase] += 1;
        whites[phase] += u32::from(white);
        if !(BINS as f64 * 0.4..=BINS as f64 * 0.6).contains(&(phase as f64)) {
            continue;
        }
        let point = color(pixel);
        let peak = point.into_iter().fold(f64::NEG_INFINITY, f64::max);
        if (25.0..=135.0).contains(&peak) && point.into_iter().any(|v| v <= 44.0) {
            for (sum, value) in rgb.iter_mut().zip(point) {
                *sum += value;
            }
        }
    }
    let peak = rgb.into_iter().fold(f64::NEG_INFINITY, f64::max);
    if peak == 0.0 {
        return None;
    }
    let direction = rgb.map(|value| value / peak);
    let white_phase = std::array::from_fn(|phase| {
        let nearby = (phase + BINS - 2..=phase + BINS + 2).map(|i| i % BINS);
        let total: u32 = nearby.clone().map(|i| counts[i]).sum();
        let white: u32 = nearby.map(|i| whites[i]).sum();
        f64::from(white) > f64::from(total) * 0.24
    });
    let x_phases: Vec<_> = (0..width)
        .map(|x| (x as f64 / width as f64 * pattern.horizontal) as f32)
        .collect();
    let y_phases: Vec<_> = (0..height)
        .map(|y| (y as f64 / height as f64 * pattern.vertical - pattern.offset) as f32)
        .collect();
    let columns = width.min(480);
    let rows = ((height as f64 * columns as f64 / width as f64).round() as usize).clamp(1, height);
    let mut colors = Vec::with_capacity(columns * rows);
    for row in 0..rows {
        let y = (center(row, rows) * height as f64) as usize;
        for column in 0..columns {
            let x = (center(column, columns) * width as f64) as usize;
            let i = (y * width + x) * 4;
            let phase = f64::from(x_phases[x]) + f64::from(y_phases[y]);
            colors.push(candidate(&frame[i..i + 3], phase, direction, &white_phase));
        }
    }
    let anchor = previous.map(|old| {
        if old.age < 8 {
            old.anchor.as_ref().unwrap_or(&old.observation).clone()
        } else {
            old.observation.clone()
        }
    });
    let age = previous
        .and_then(|old| Some((old, Arc::ptr_eq(old.anchor.as_ref()?, anchor.as_ref()?))))
        .filter(|(_, same)| *same)
        .map_or(1, |(old, _)| old.age + 1);
    let comparable = anchor.as_deref().filter(|old| {
        let shift = pattern.offset - old.pattern.offset;
        old.colors.len() == colors.len()
            && (shift - shift.round()).abs() >= 0.035
            && (pattern.horizontal - old.pattern.horizontal).abs() < 0.16
            && (pattern.vertical - old.pattern.vertical).abs() < 0.16
            && direction
                .iter()
                .zip(old.direction)
                .all(|(a, b)| (a - b).abs() < 0.21)
    });
    let cells = connected_cells(
        &colors,
        columns,
        comparable.map(|old| old.colors.as_slice()),
    );
    Some(Stripes {
        observation: Arc::new(Observation {
            pattern,
            direction,
            colors,
        }),
        anchor,
        age,
        x_phases,
        y_phases,
        white_phase,
        cells,
        columns,
        rows,
    })
}

fn connected_cells(colors: &[u8], columns: usize, previous: Option<&[u8]>) -> Vec<u8> {
    let mut cells = colors.to_vec();
    let mut queue = Vec::new();
    for start in 0..cells.len() {
        if !(1..=4).contains(&cells[start]) {
            continue;
        }
        queue.clear();
        queue.push(start);
        cells[start] = 5;
        let (mut whites, mut aligned, mut tracked) = (0, 0, 0);
        let mut border = false;
        let mut head = 0;
        while head < queue.len() {
            let cell = queue[head];
            head += 1;
            let column = cell % columns;
            let value = colors[cell];
            whites += usize::from(value % 2 != 0);
            aligned += usize::from(value <= 2);
            tracked +=
                usize::from(value <= 2 && previous.is_some_and(|old| old[cell] == 3 - value));
            let below = (cell + columns < cells.len()).then(|| cell + columns);
            let mut visit = |neighbor: Option<usize>| {
                if let Some(neighbor) = neighbor {
                    if (1..=4).contains(&cells[neighbor]) {
                        cells[neighbor] = 5;
                        queue.push(neighbor);
                    }
                } else {
                    border = true;
                }
            };
            visit((column > 0).then(|| cell - 1));
            visit((column + 1 < columns).then(|| cell + 1));
            visit(cell.checked_sub(columns));
            visit(below);
        }
        let total = queue.len() as f64;
        let enough_colors = whites.min(queue.len() - whites) as f64 >= (total * 0.12).max(10.0);
        if (tracked as f64 >= (total * 0.12).max(5.0) && aligned as f64 >= total * 0.82)
            || (border && total >= 16.0 && aligned as f64 >= total * 0.5)
            || (enough_colors && total >= 40.0 && aligned as f64 >= total * 0.63)
        {
            for &cell in &queue {
                cells[cell] = 6;
            }
        }
    }
    cells
}

impl Stripes {
    fn candidate(&self, pixel: &[u8], x: usize, y: usize) -> u8 {
        candidate(
            pixel,
            f64::from(self.x_phases[x]) + f64::from(self.y_phases[y]),
            self.observation.direction,
            &self.white_phase,
        )
    }

    pub fn likely_background(&self, pixel: &[u8], x: usize, y: usize) -> bool {
        (1..=2).contains(&self.candidate(pixel, x, y))
    }

    pub fn matches(&self, pixel: &[u8], x: usize, y: usize) -> bool {
        let cell = y * self.rows / self.y_phases.len() * self.columns
            + x * self.columns / self.x_phases.len();
        let value = self.candidate(pixel, x, y);
        if self.cells[cell] == 6 && value != 0 {
            return true;
        }
        let low = pixel[0].min(pixel[1]).min(pixel[2]);
        let high = pixel[0].max(pixel[1]).max(pixel[2]);
        if low < 190 || (value == 0 && high - low > 12) {
            return false;
        }
        let column = cell % self.columns;
        let diagonal = 2 * (self.columns + 1);
        column >= 2
            && column + 2 < self.columns
            && cell
                .checked_sub(diagonal)
                .is_some_and(|i| self.cells.get(i) == Some(&6))
            && self.cells.get(cell + diagonal) == Some(&6)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracks_enclosed_moving_stripes_while_preserving_art() {
        let (width, height) = (480, 360);
        let mut history = None;
        for number in 0..=3 {
            let mut frame = Vec::new();
            let (left, top) = (75 + number * 16, 130 - number * 4);
            for y in 0..height {
                for x in 0..width {
                    let moving = (left..left + 130).contains(&x) && (top..top + 46).contains(&y);
                    let enclosed = (230..=270).contains(&x) && (135..=165).contains(&y);
                    let gap = (247..=253).contains(&x) && (147..=153).contains(&y);
                    frame.extend(if (moving || enclosed) && !gap {
                        [237, 175, 111, 255]
                    } else if (x + y + number * 7) % 58 < 29 {
                        [254, 173, 194, 255]
                    } else {
                        [253, 253, 253, 255]
                    });
                }
            }
            let result = detect(&frame, width, height, history.as_ref()).unwrap();
            let pixel = |x, y| &frame[(y * width + x) * 4..(y * width + x) * 4 + 3];
            assert!(!result.matches(pixel(241, 145), 241, 145));
            if number == 3 {
                let still = detect(&frame, width, height, None).unwrap();
                assert!(!still.matches(pixel(250, 150), 250, 150));
                assert!(result.matches(pixel(250, 150), 250, 150));
            }
            history = Some(result);
        }
    }
}
