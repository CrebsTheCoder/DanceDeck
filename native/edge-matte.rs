use std::slice;

const DIRECTIONS: [(isize, isize); 8] = [
    (-1, 0),
    (1, 0),
    (0, -1),
    (0, 1),
    (-1, -1),
    (1, 1),
    (-1, 1),
    (1, -1),
];

#[derive(Clone, Copy)]
struct Seed {
    rgb: [f32; 3],
    distance: f32,
}

fn color(source: &[u8], position: usize) -> [f32; 3] {
    let p = position * 4;
    [source[p] as f32, source[p + 1] as f32, source[p + 2] as f32]
}

fn close_to_other_alpha(
    alpha: &[u8],
    width: usize,
    height: usize,
    x: usize,
    y: usize,
    prior: u8,
) -> bool {
    let row = y * width;
    let delta = |p: usize| alpha[p].abs_diff(prior) > 42;
    delta(row + x.saturating_sub(2))
        || delta(row + (x + 2).min(width - 1))
        || delta(y.saturating_sub(2) * width + x)
        || delta((y + 2).min(height - 1) * width + x)
}

// Fit the observed color to C = alpha * F + (1 - alpha) * B, using nearby
// definite foreground and background samples as the endpoints of the line.
fn refine(
    source: &[u8],
    alpha: &[u8],
    width: usize,
    height: usize,
    x: usize,
    y: usize,
    observed: [f32; 3],
    prior: f32,
) -> (f32, [f32; 3]) {
    let mut seeds = [None; DIRECTIONS.len()];
    for (ray, (dx, dy)) in DIRECTIONS.iter().enumerate() {
        for distance in 1..=7 {
            let sx = x as isize + dx * distance;
            let sy = y as isize + dy * distance;
            if sx < 0 || sy < 0 || sx >= width as isize || sy >= height as isize {
                break;
            }
            let p = sy as usize * width + sx as usize;
            let a = alpha[p];
            if a <= 4 || a >= 250 {
                seeds[ray] = Some((
                    a >= 250,
                    Seed {
                        rgb: color(source, p),
                        distance: distance as f32 * if *dx != 0 && *dy != 0 { 1.4 } else { 1.0 },
                    },
                ));
                break;
            }
        }
    }

    let mut best = 175.0;
    let mut result = (prior, observed);
    for (foreground, fg) in seeds.iter().flatten().filter(|(fg, _)| *fg) {
        debug_assert!(*foreground);
        for (_, bg) in seeds.iter().flatten().filter(|(fg, _)| !*fg) {
            let axis = [
                fg.rgb[0] - bg.rgb[0],
                fg.rgb[1] - bg.rgb[1],
                fg.rgb[2] - bg.rgb[2],
            ];
            let contrast = axis.iter().map(|value| value * value).sum::<f32>();
            if contrast < 900.0 {
                continue;
            }
            let alpha = (0..3)
                .map(|c| (observed[c] - bg.rgb[c]) * axis[c])
                .sum::<f32>()
                / contrast;
            let alpha = alpha.clamp(0.0, 1.0);
            let residual = (0..3)
                .map(|c| {
                    let error = observed[c] - bg.rgb[c] - alpha * axis[c];
                    error * error
                })
                .sum::<f32>();
            let score =
                residual + 62.0 * (alpha - prior).powi(2) + 4.0 * (fg.distance + bg.distance);
            if score >= best {
                continue;
            }
            best = score;
            let mut rgb = observed;
            if alpha > 0.03 && alpha < 0.97 {
                // Remove the sampled background contribution, regularizing
                // toward the nearby foreground where a low alpha amplifies noise.
                for c in 0..3 {
                    let recovered = (observed[c] - (1.0 - alpha) * bg.rgb[c]) / alpha.max(0.2);
                    let trust = alpha.min(0.7);
                    rgb[c] = recovered.clamp(0.0, 255.0) * trust + fg.rgb[c] * (1.0 - trust);
                }
            }
            result = (alpha, rgb);
        }
    }
    result
}

fn byte(value: f32) -> u8 {
    value.round().clamp(0.0, 255.0) as u8
}

/// All buffers must describe the same dimensions and may not overlap.
/// Source and output are RGBA8; opacity is a unit float per pixel.
/// A nonzero exclusion explicitly classifies a source pixel as background.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dance_deck_matte(
    source: *const u8,
    output: *mut u8,
    mask: *const f32,
    exclusion: *const u8,
    scratch: *mut u8,
    width: u32,
    height: u32,
    fill: i32,
) {
    let (width, height) = (width as usize, height as usize);
    let len = width * height;
    if len == 0 {
        return;
    }
    let (source, output, mask, exclusion, alpha) = unsafe {
        (
            slice::from_raw_parts(source, len * 4),
            slice::from_raw_parts_mut(output, len * 4),
            slice::from_raw_parts(mask, len),
            slice::from_raw_parts(exclusion, len),
            slice::from_raw_parts_mut(scratch, len),
        )
    };
    let fill_rgb = [
        ((fill >> 16) & 255) as f32,
        ((fill >> 8) & 255) as f32,
        (fill & 255) as f32,
    ];
    for p in 0..len {
        alpha[p] = if exclusion[p] == 0 {
            byte(mask[p] * source[p * 4 + 3] as f32)
        } else {
            0
        };
    }
    for y in 0..height {
        for x in 0..width {
            let p = y * width + x;
            let start = p * 4;
            let target = &mut output[start..start + 4];
            let prior = alpha[p];
            let observed = color(source, p);
            let (a, rgb) = if exclusion[p] == 0
                && source[start + 3] == 255
                && ((prior > 4 && prior < 250)
                    || close_to_other_alpha(alpha, width, height, x, y, prior))
            {
                refine(
                    source,
                    alpha,
                    width,
                    height,
                    x,
                    y,
                    observed,
                    prior as f32 / 255.0,
                )
            } else {
                (prior as f32 / 255.0, observed)
            };
            let a = if a < 0.025 {
                0.0
            } else if a > 0.98 {
                1.0
            } else {
                a
            };
            if fill >= 0 {
                for c in 0..3 {
                    target[c] = byte(fill_rgb[c] + a * (rgb[c] - fill_rgb[c]));
                }
                target[3] = 255;
            } else {
                for c in 0..3 {
                    target[c] = if a == 0.0 { 0 } else { byte(rgb[c]) };
                }
                target[3] = byte(a * 255.0);
            }
        }
    }
}
