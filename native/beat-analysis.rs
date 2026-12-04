use std::{collections::VecDeque, slice};
#[path = "beat-curve.rs"]
mod curve;
#[path = "beat-rhythm.rs"]
mod rhythm;
use curve::AutoCurve;
use rhythm::{Phase, Rhythm};

const HISTORY: usize = 600;
const MIN_PERIOD: usize = 33;
const MAX_PERIOD: usize = 92;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Envelope {
    time: f64,
    rms: f64,
    bpm: f64,
    epoch: f64,
    drive: f64,
    onset: f64,
    curve_changed_at: f64,
    curve_transition_ms: f64,
    flags: u32,
    active_curve: u32,
    previous_curve: u32,
}

pub struct Analyzer {
    rate: u32,
    channels: usize,
    hop: usize,
    low_alpha: f64,
    mid_alpha: f64,
    low: f64,
    mid: f64,
    energy: [f64; 3],
    previous: [f64; 3],
    power: f64,
    samples: usize,
    total: u64,
    history: VecDeque<f64>,
    tempo: f64,
    since_estimate: usize,
    silent: usize,
    rhythm: Rhythm,
    phase: Phase,
    curve: AutoCurve,
}

impl Analyzer {
    fn new(rate: u32, channels: usize) -> Self {
        let alpha = |hz: f64| 1.0 - (-std::f64::consts::TAU * hz / f64::from(rate)).exp();
        Self {
            rate,
            channels,
            hop: rate.div_ceil(100) as usize,
            low_alpha: alpha(180.0),
            mid_alpha: alpha(2500.0),
            low: 0.0,
            mid: 0.0,
            energy: [0.0; 3],
            previous: [0.0; 3],
            power: 0.0,
            samples: 0,
            total: 0,
            history: VecDeque::with_capacity(HISTORY),
            tempo: 0.0,
            since_estimate: 0,
            silent: 0,
            rhythm: Rhythm::default(),
            phase: Phase::default(),
            curve: AutoCurve::default(),
        }
    }

    fn push(&mut self, input: &[f32], output: &mut [Envelope]) -> usize {
        let mut written = 0;
        for frame in input.chunks_exact(self.channels) {
            let sample = frame
                .iter()
                .map(|&v| if v.is_finite() { f64::from(v) } else { 0.0 })
                .sum::<f64>()
                / self.channels as f64;
            self.low += self.low_alpha * (sample - self.low);
            self.mid += self.mid_alpha * (sample - self.mid);
            self.energy[0] += self.low * self.low;
            self.energy[1] += (self.mid - self.low).powi(2);
            self.energy[2] += (sample - self.mid).powi(2);
            self.power += sample * sample;
            self.total += 1;
            self.samples += 1;
            if self.samples == self.hop {
                output[written] = self.finish_hop();
                written += 1;
            }
        }
        written
    }

    fn finish_hop(&mut self) -> Envelope {
        let bands = self.energy.map(|v| v / self.hop as f64);
        let rms = (self.power / self.hop as f64).sqrt();
        let flux = bands
            .iter()
            .zip(self.previous)
            .map(|(current, previous)| (current - previous).max(0.0).sqrt())
            .sum();
        self.previous = bands;
        self.energy = [0.0; 3];
        self.power = 0.0;
        self.samples = 0;

        self.silent = if rms > 0.0005 { 0 } else { self.silent + 1 };
        if self.silent >= 125 {
            self.history.clear();
            self.tempo = 0.0;
            self.phase.reset();
        } else {
            if self.history.len() == HISTORY {
                self.history.pop_front();
            }
            self.history.push_back(flux);
            self.since_estimate += 1;
            if self.history.len() >= 320 && self.since_estimate >= 40 {
                self.since_estimate = 0;
                let estimate = estimate_tempo(
                    self.history.make_contiguous(),
                    f64::from(self.rate) / self.hop as f64,
                );
                self.tempo = match (self.tempo, estimate) {
                    (_, 0.0) => 0.0,
                    (old, new) if (old - new).abs() < old * 0.06 => old * 0.7 + new * 0.3,
                    (_, new) => new,
                };
            }
        }
        let time = self.total as f64 / f64::from(self.rate);
        let bpm = if self.tempo > 0.0 {
            self.tempo
        } else {
            self.phase.bpm
        };
        let reaction = self.rhythm.push(bands, rms, time, bpm);
        self.phase.push(reaction.onset, time, self.tempo);
        self.curve.push(
            reaction.active,
            reaction.onset.map(|hit| hit.time),
            rms,
            time,
            self.phase.bpm,
            self.phase.epoch.filter(|_| self.phase.bpm > 0.0),
        );
        Envelope {
            time,
            rms,
            bpm: self.phase.bpm,
            epoch: self.phase.epoch.unwrap_or(time),
            drive: reaction.drive,
            onset: reaction.onset.map_or(-1.0, |hit| hit.time),
            curve_changed_at: self.curve.changed_at.unwrap_or(-1.0),
            curve_transition_ms: self.curve.transition_ms,
            flags: u32::from(reaction.active) | (u32::from(reaction.learning) << 1),
            active_curve: self.curve.active as u32,
            previous_curve: self.curve.previous as u32,
        }
    }
}

fn estimate_tempo(flux: &[f64], hops_per_second: f64) -> f64 {
    // Smooth over adjacent hops so small timing variations retain correlation.
    let mut envelope = [0.0; HISTORY];
    let signal = &mut envelope[..flux.len() - 2];
    for (out, points) in signal.iter_mut().zip(flux.windows(3)) {
        *out = (points[0] + 2.0 * points[1] + points[2]) * 0.25;
    }
    let mean = signal.iter().sum::<f64>() / signal.len() as f64;
    signal.iter_mut().for_each(|v| *v -= mean);

    let mut scores = [0.0_f64; MAX_PERIOD + 2];
    for (lag, score) in scores.iter_mut().enumerate().skip(MIN_PERIOD - 1) {
        let (mut product, mut early, mut late) = (0.0, 0.0, 0.0);
        for (&a, &b) in signal.iter().zip(&signal[lag..]) {
            product += a * b;
            early += a * a;
            late += b * b;
        }
        *score = product / ((early * late).sqrt() + 1e-12);
    }
    let best = scores[MIN_PERIOD..=MAX_PERIOD]
        .iter()
        .copied()
        .fold(0.0_f64, f64::max);
    // If a period and its double score nearly equally, use the shorter period.
    let Some(lag) = (MIN_PERIOD..=MAX_PERIOD).find(|&i| {
        scores[i] >= 0.32_f64.max(best * 0.92)
            && scores[i] >= scores[i - 1]
            && scores[i] >= scores[i + 1]
    }) else {
        return 0.0;
    };
    let (left, peak, right) = (scores[lag - 1], scores[lag], scores[lag + 1]);
    let curvature = 2.0 * peak - left - right;
    let adjustment = if curvature > 0.0 {
        0.5 * (right - left) / curvature
    } else {
        0.0
    };
    (60.0 * hops_per_second / (lag as f64 + adjustment)).clamp(65.0, 180.0)
}

#[unsafe(no_mangle)]
pub extern "C" fn beat_create(rate: u32, channels: u32) -> *mut Analyzer {
    if !(8000..=384000).contains(&rate) || !(1..=32).contains(&channels) {
        return std::ptr::null_mut();
    }
    Box::into_raw(Box::new(Analyzer::new(rate, channels as usize)))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn beat_destroy(analyzer: *mut Analyzer) {
    if !analyzer.is_null() {
        drop(unsafe { Box::from_raw(analyzer) });
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn beat_push(
    analyzer: *mut Analyzer,
    input: *const f32,
    sample_count: usize,
    output: *mut Envelope,
    capacity: usize,
) -> usize {
    let Some(analyzer) = (unsafe { analyzer.as_mut() }) else {
        return 0;
    };
    let count = (analyzer.samples + sample_count / analyzer.channels) / analyzer.hop;
    if input.is_null() || output.is_null() || count > capacity {
        return 0;
    }
    analyzer.push(
        unsafe { slice::from_raw_parts(input, sample_count) },
        unsafe { slice::from_raw_parts_mut(output, capacity) },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_tempo_with_interleaved_audio_and_uneven_packets() {
        let rate = 8000;
        for bpm in [65.0, 90.0, 120.0, 150.0, 180.0] {
            let mut analyzer = Analyzer::new(rate, 2);
            let mut output = [Envelope::default(); 4];
            for start in (0..rate * 7).step_by(113) {
                let samples: Vec<_> = (start..(start + 113).min(rate * 7))
                    .flat_map(|index| {
                        let time = f64::from(index) / f64::from(rate);
                        let period = 60.0 / bpm;
                        let phase = time % period;
                        let burst = |age: f64| {
                            if (0.0..0.04).contains(&age) {
                                (-age * 90.0).exp()
                            } else {
                                0.0
                            }
                        };
                        let volume = burst(phase) + 0.35 * burst(phase - period * 0.62);
                        let signal = (volume * (std::f64::consts::TAU * 90.0 * time).sin()) as f32;
                        [signal, signal * 0.8]
                    })
                    .collect();
                analyzer.push(&samples, &mut output);
            }
            assert!(
                (analyzer.tempo - bpm).abs() < 2.0,
                "{bpm} BPM measured as {}",
                analyzer.tempo
            );
            for _ in 0..126 {
                analyzer.push(&[0.0; 160], &mut output);
            }
            assert_eq!(analyzer.tempo, 0.0);
            assert_eq!(analyzer.phase.bpm, 0.0);
        }
    }
}
