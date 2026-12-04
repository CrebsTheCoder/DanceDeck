use std::collections::VecDeque;

#[repr(u32)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Curve {
    #[default]
    Hero = 0,
    Bullet = 1,
    Jump = 2,
}

pub struct AutoCurve {
    samples: VecDeque<(f64, f64)>,
    hits: VecDeque<f64>,
    last_signal: f64,
    pending: Option<(Curve, f64)>,
    pub active: Curve,
    pub previous: Curve,
    pub changed_at: Option<f64>,
    pub transition_ms: f64,
}

impl Default for AutoCurve {
    fn default() -> Self {
        Self {
            samples: VecDeque::new(),
            hits: VecDeque::new(),
            last_signal: f64::NEG_INFINITY,
            pending: None,
            active: Curve::Hero,
            previous: Curve::Hero,
            changed_at: None,
            transition_ms: 500.0,
        }
    }
}

impl AutoCurve {
    pub fn push(
        &mut self,
        active: bool,
        onset: Option<f64>,
        rms: f64,
        time: f64,
        bpm: f64,
        epoch: Option<f64>,
    ) {
        if rms > 0.0005 {
            self.last_signal = time;
        }
        if time - self.last_signal > 1.25 {
            if self.last_signal.is_finite() {
                *self = Self::default();
            }
            return;
        }
        self.samples.push_back((time, rms));
        while self.samples.front().is_some_and(|(at, _)| time - at > 2.0) {
            self.samples.pop_front();
        }
        if let Some(onset) = onset {
            self.hits.push_back(onset);
        }
        while self.hits.front().is_some_and(|at| time - at > 2.0) {
            self.hits.pop_front();
        }
        if !active || self.samples.len() < 50 {
            self.pending = None;
            return;
        }

        let mean_power =
            self.samples.iter().map(|(_, rms)| rms * rms).sum::<f64>() / self.samples.len() as f64;
        let peak = self.samples.iter().map(|(_, rms)| *rms).fold(0.0, f64::max);
        let crest = peak / (mean_power + 1e-12).sqrt();
        let period = if bpm > 0.0 { 60.0 / bpm } else { 0.5 };
        let window = (time - self.samples[0].0).clamp(0.5, 2.0);
        let hits_per_beat = self.hits.len() as f64 / window * period;
        let candidate = if crest >= 1.6 && hits_per_beat >= 1.45 {
            Curve::Jump
        } else if crest >= 1.8 {
            Curve::Bullet
        } else {
            Curve::Hero
        };
        if candidate == self.active {
            self.pending = None;
            return;
        }
        let (_, since) = *self.pending.insert(
            self.pending
                .filter(|(curve, _)| *curve == candidate)
                .unwrap_or((candidate, time)),
        );
        if time - since >= 0.8
            && self
                .changed_at
                .is_none_or(|at| time - at >= 2.0_f64.max(period * 4.0))
        {
            self.previous = self.active;
            self.active = candidate;
            self.changed_at = Some(epoch.map_or(time, |start| {
                start + ((time - start) / period).ceil() * period
            }));
            self.transition_ms = period * 1000.0;
            self.pending = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(curve: &mut AutoCurve, start: f64, samples: usize, gap: usize, volume: f64) {
        for index in 0..samples {
            let time = start + index as f64 / 100.0;
            let at = index % gap;
            let rms = if at < 4 { volume } else { volume * 0.02 };
            curve.push(true, (at == 0).then_some(time), rms, time, 120.0, Some(0.0));
        }
    }

    #[test]
    fn curve_selection_holds_through_short_fills_and_resets_in_silence() {
        for volume in [0.02, 1.0, 5.0] {
            let mut curve = AutoCurve::default();
            feed(&mut curve, 0.0, 800, 50, volume);
            assert_eq!(curve.active, Curve::Bullet);
            feed(&mut curve, 8.0, 50, 25, volume);
            assert_eq!(curve.active, Curve::Bullet);
            feed(&mut curve, 8.5, 400, 50, volume);
            feed(&mut curve, 12.5, 800, 25, volume);
            assert_eq!(curve.active, Curve::Jump);
            assert_eq!(curve.previous, Curve::Bullet);
            assert_eq!(curve.changed_at.unwrap() % 0.5, 0.0);
            curve.push(false, None, 0.0, 23.0, 0.0, None);
            assert_eq!(curve.active, Curve::Hero);
        }
    }
}
