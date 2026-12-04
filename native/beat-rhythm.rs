use std::collections::VecDeque;

#[derive(Clone, Copy)]
pub struct Hit {
    pub time: f64,
    weight: f64,
}

pub struct Reaction {
    pub onset: Option<Hit>,
    pub active: bool,
    pub learning: bool,
    pub drive: f64,
}

pub struct Rhythm {
    fluxes: VecDeque<f64>,
    hits: VecDeque<Hit>,
    previous_bands: [f64; 3],
    mean_energy: Option<f64>,
    previous_flux: f64,
    before_flux: f64,
    started: Option<f64>,
    last_time: Option<f64>,
    last_hit: f64,
    last_signal: f64,
    measured_rate: f64,
    reference: Vec<f64>,
    learning_started: Option<f64>,
    baseline: Option<f64>,
    recent_density: VecDeque<(f64, f64)>,
    drive: f64,
}

impl Default for Rhythm {
    fn default() -> Self {
        Self {
            fluxes: VecDeque::with_capacity(80),
            hits: VecDeque::with_capacity(20),
            previous_bands: [0.0; 3],
            mean_energy: None,
            previous_flux: 0.0,
            before_flux: 0.0,
            started: None,
            last_time: None,
            last_hit: f64::NEG_INFINITY,
            last_signal: f64::NEG_INFINITY,
            measured_rate: 0.0,
            reference: Vec::with_capacity(320),
            learning_started: None,
            baseline: None,
            recent_density: VecDeque::with_capacity(64),
            drive: 1.0,
        }
    }
}

impl Rhythm {
    pub fn push(&mut self, bands: [f64; 3], rms: f64, time: f64, bpm: f64) -> Reaction {
        let started = *self.started.get_or_insert(time);
        let previous_time = self.last_time.replace(time).unwrap_or(time - 0.01);
        let dt = (time - previous_time).clamp(0.001, 0.1);
        let energy = bands.iter().sum();
        let mean_energy = blend(self.mean_energy.unwrap_or(energy), energy, dt, 1.5);
        self.mean_energy = Some(mean_energy);
        let flux = bands
            .iter()
            .zip(self.previous_bands)
            .zip([1.0, 0.9, 0.7])
            .map(|((&current, previous), weight)| weight * (current - previous).max(0.0).sqrt())
            .sum::<f64>()
            / (mean_energy + 1e-8).sqrt();
        self.previous_bands = bands;

        let count = self.fluxes.len().max(1) as f64;
        let mean = self.fluxes.iter().sum::<f64>() / count;
        let deviation = (self
            .fluxes
            .iter()
            .map(|sample| (sample - mean).powi(2))
            .sum::<f64>()
            / count)
            .sqrt();
        if rms > 0.0005 {
            self.last_signal = time;
        }
        let onset = if rms > 0.0005
            && self.fluxes.len() > 15
            && self.previous_flux > self.before_flux
            && self.previous_flux >= flux
            && self.previous_flux > 0.06_f64.max(mean * 1.1 + deviation * 0.35)
            && time - self.last_hit > 0.055
        {
            let hit = Hit {
                time: previous_time,
                weight: self.previous_flux.clamp(0.2, 1.0),
            };
            self.hits.push_back(hit);
            self.last_hit = time;
            Some(hit)
        } else {
            None
        };
        self.before_flux = self.previous_flux;
        self.previous_flux = flux;
        if self.fluxes.len() == 80 {
            self.fluxes.pop_front();
        }
        self.fluxes.push_back(flux);
        while self.hits.front().is_some_and(|hit| time - hit.time > 1.0) {
            self.hits.pop_front();
        }

        let rate = self.hits.iter().map(|hit| hit.weight).sum();
        self.measured_rate = blend(self.measured_rate, rate, dt, 0.22);
        let active =
            time - started >= 0.7 && time - self.last_signal < 1.25 && time - self.last_hit < 1.5;
        self.update_density(active, time);
        let base = if bpm > 0.0 {
            (bpm / 120.0).clamp(0.9, 1.6)
        } else {
            1.0
        };
        let ratio = self
            .baseline
            .map_or(1.0, |baseline| self.measured_rate / baseline);
        let density = if (ratio - 1.0).abs() <= 0.15 {
            1.0
        } else if ratio > 1.0 {
            ratio.sqrt()
        } else {
            ratio.powf(0.75)
        };
        let target = if active {
            (base * density).clamp(0.9, 2.0)
        } else {
            1.0
        };
        let response = if target > self.drive { 0.4 } else { 0.65 };
        self.drive = blend(self.drive, target, dt, response);
        Reaction {
            onset,
            active,
            learning: active && self.baseline.is_none(),
            drive: if active { self.drive } else { 1.0 },
        }
    }

    fn update_density(&mut self, active: bool, time: f64) {
        if time - self.last_signal > 3.0 {
            self.baseline = None;
            self.reference.clear();
            self.learning_started = None;
            self.recent_density.clear();
        }
        if !active {
            return;
        }
        if self.baseline.is_none() {
            let started = *self.learning_started.get_or_insert(time);
            self.reference.push(self.measured_rate);
            if time - started >= 3.0 && self.reference.len() >= 100 {
                self.baseline = Some(median(&mut self.reference).max(0.25));
                self.reference.clear();
            }
        }
        if let Some(baseline) = self.baseline {
            let elapsed = self.recent_density.back().map_or(0.0, |&(t, _)| time - t);
            if elapsed >= 0.1 || self.recent_density.is_empty() {
                self.recent_density.push_back((time, self.measured_rate));
                while self
                    .recent_density
                    .front()
                    .is_some_and(|&(t, _)| time - t > 6.0)
                {
                    self.recent_density.pop_front();
                }
                if self.recent_density.len() >= 30 {
                    let mut values = [0.0; 64];
                    let recent = &mut values[..self.recent_density.len()];
                    for (out, &(_, value)) in recent.iter_mut().zip(&self.recent_density) {
                        *out = value;
                    }
                    self.baseline = Some(blend(
                        baseline,
                        median(recent).max(0.25),
                        elapsed.min(0.5),
                        4.0,
                    ));
                }
            }
        }
    }
}

fn median(values: &mut [f64]) -> f64 {
    let index = values.len() / 2;
    *values.select_nth_unstable_by(index, f64::total_cmp).1
}

fn blend(old: f64, new: f64, elapsed: f64, time_constant: f64) -> f64 {
    old + (new - old) * (1.0 - (-elapsed / time_constant).exp())
}

pub struct Phase {
    pub bpm: f64,
    pub epoch: Option<f64>,
    hits: VecDeque<f64>,
}

impl Default for Phase {
    fn default() -> Self {
        Self {
            bpm: 0.0,
            epoch: None,
            hits: VecDeque::with_capacity(9),
        }
    }
}

impl Phase {
    pub fn reset(&mut self) {
        self.bpm = 0.0;
        self.epoch = None;
        self.hits.clear();
    }

    pub fn push(&mut self, onset: Option<Hit>, time: f64, tempo: f64) {
        if let Some(hit) = onset {
            if self.hits.back().is_none_or(|last| hit.time - last >= 0.25) {
                if self.hits.len() == 9 {
                    self.hits.pop_front();
                }
                self.hits.push_back(hit.time);
                while self.hits.front().is_some_and(|first| time - first >= 4.0) {
                    self.hits.pop_front();
                }
            }
        }
        let next = if tempo > 0.0 { tempo } else { self.estimate() };
        if (65.0..=180.0).contains(&next) {
            // Keep the playback phase continuous as the tempo estimate settles.
            self.epoch = self
                .epoch
                .map(|epoch| time - (time - epoch) * self.bpm / next)
                .or_else(|| self.hits.back().copied());
            self.bpm = next;
        }
        if let (Some(hit), Some(epoch)) = (onset, self.epoch) {
            let period = 60.0 / self.bpm;
            let offset = hit.time - epoch;
            let error = offset - (offset / period).round() * period;
            if error.abs() < period * 0.22 {
                self.epoch = Some(epoch + (error * 0.3).clamp(-period * 0.06, period * 0.06));
            }
        }
    }

    fn estimate(&self) -> f64 {
        let mut intervals = [0.0; 8];
        let mut count = 0;
        for (first, second) in self.hits.iter().zip(self.hits.iter().skip(1)) {
            let period = second - first;
            if (0.32..=60.0 / 65.0 + 0.01).contains(&period) {
                intervals[count] = period;
                count += 1;
            }
        }
        if count < 3 {
            return 0.0;
        }
        let intervals = &mut intervals[..count];
        let middle = median(intervals);
        let (inliers, total) = intervals
            .iter()
            .filter(|&&value| (value - middle).abs() < middle * 0.12)
            .fold((0, 0.0), |(n, sum), value| (n + 1, sum + value));
        if f64::from(inliers) < count as f64 * 0.7 {
            return 0.0;
        }
        (60.0 * f64::from(inliers) / total).clamp(65.0, 180.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pulse(time: f64, period: f64) -> [f64; 3] {
        let level = if time.rem_euclid(period) < 0.02 {
            1.0
        } else {
            0.01
        };
        [level, level * 0.4, level * 0.2]
    }

    #[test]
    fn onsets_lock_phase_before_the_spectral_estimate() {
        for bpm in [90.0, 120.0, 150.0, 180.0] {
            let mut rhythm = Rhythm::default();
            let mut phase = Phase::default();
            let period = 60.0 / bpm;
            for i in 0..600 {
                let time = f64::from(i) / 100.0;
                let reaction = rhythm.push(pulse(time - 0.23, period), 0.01, time, phase.bpm);
                phase.push(reaction.onset, time, 0.0);
            }
            assert!((phase.bpm - bpm).abs() < 3.0);
            let error =
                (phase.epoch.unwrap() - 0.23 + period / 2.0).rem_euclid(period) - period / 2.0;
            assert!(error.abs() < 0.035, "{bpm} BPM phase error {error}");
        }
    }

    #[test]
    fn tempo_changes_keep_phase_and_off_grid_fills_do_not_move_it() {
        let mut phase = Phase::default();
        let hit = |time| Some(Hit { time, weight: 1.0 });
        for i in 0..6 {
            let time = 0.2 + f64::from(i) * 0.5;
            phase.push(hit(time), time + 0.01, 120.0);
        }
        let before = phase.epoch.unwrap();
        phase.push(hit(3.45), 3.46, 120.0);
        assert!((phase.epoch.unwrap() - before).abs() < 1e-10);
        let position = (4.0 - before) * 120.0 / 60.0;
        phase.push(None, 4.0, 150.0);
        assert!(((4.0 - phase.epoch.unwrap()) * 150.0 / 60.0 - position).abs() < 1e-10);
        phase.reset();
        assert_eq!(phase.bpm, 0.0);
        assert_eq!(phase.epoch, None);
        phase.push(hit(10.38), 10.39, 90.0);
        assert_eq!(phase.epoch, Some(10.38));
    }

    #[test]
    fn density_response_is_smooth_and_bounded() {
        let run = |bpm, period| {
            let mut rhythm = Rhythm::default();
            assert_eq!(rhythm.push([0.0; 3], 0.0, 0.0, bpm).drive, 1.0);
            let (mut initial, mut max, mut largest_step, mut previous) =
                (1.0, 1.0_f64, 0.0_f64, 1.0);
            for i in 1..1800 {
                let time = f64::from(i) / 100.0;
                let gap = if i < 800 { 0.5 } else { period };
                let state = rhythm.push(pulse(time, gap), 0.01, time, bpm);
                if i == 799 {
                    initial = state.drive;
                    assert!(!state.learning);
                }
                if i >= 800 {
                    max = max.max(state.drive);
                    largest_step = largest_step.max(state.drive - previous);
                }
                previous = state.drive;
            }
            (initial, max, largest_step)
        };
        let slow = run(90.0, 0.5).0;
        assert!((0.9..1.0).contains(&slow));
        assert!(run(150.0, 0.5).0 > slow + 0.2);
        let (initial, max, _) = run(120.0, 0.25);
        assert!(max > initial + 0.1 && max < 1.75);
        let (_, max, step) = run(180.0, 0.06);
        assert!(max <= 2.0 && max > 1.5 && step < 0.05);
    }

    #[test]
    fn sustained_density_changes_relearn_the_baseline() {
        let simulate = |brief: bool| {
            let mut rhythm = Rhythm::default();
            let (mut initial, mut early, mut drive) = (0.0, 0.0, 1.0);
            for i in 0..4500 {
                let time = f64::from(i) / 100.0;
                let changed = i >= 1000 && (!brief || i < 1100);
                let (gap, bpm) = if changed { (0.25, 150.0) } else { (0.5, 120.0) };
                drive = rhythm.push(pulse(time, gap), 0.01, time, bpm).drive;
                if i == 999 {
                    initial = rhythm.baseline.unwrap();
                }
                if i == 1150 {
                    early = rhythm.baseline.unwrap();
                }
            }
            (initial, early, rhythm.baseline.unwrap(), drive)
        };
        let (initial, _, final_baseline, drive) = simulate(false);
        assert!(final_baseline > initial * 1.6 && (drive - 1.25).abs() < 0.12);
        let (initial, early, _, drive) = simulate(true);
        assert!((early - initial).abs() < initial * 0.1 && (drive - 1.0).abs() < 0.1);
    }
}
