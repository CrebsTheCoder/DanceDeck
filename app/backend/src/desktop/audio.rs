use serde_json::{Value, json};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as f64
}

pub fn number(value: &Value, default: f64) -> f64 {
    value
        .as_f64()
        .filter(|value| value.is_finite())
        .unwrap_or(default)
}

pub fn settings(value: &Value) -> Value {
    let curve = value["curve"]
        .as_str()
        .filter(|name| ["auto", "hero", "bullet", "jump"].contains(name))
        .unwrap_or("auto");
    json!({"curve":curve,"intensity":number(&value["intensity"],0.85).clamp(0.0,1.0),
        "offset":number(&value["offset"],0.0).clamp(-250.0,250.0)})
}

pub struct Audio {
    enabled: bool,
    anchor: Option<f64>,
    previous_report: f64,
    idle: Option<Instant>,
    pub state: Value,
}

impl Audio {
    pub fn new() -> Self {
        Self {
            enabled: false,
            anchor: None,
            previous_report: f64::NEG_INFINITY,
            idle: None,
            state: json!({"enabled":false,"bpm":0,"drive":1,"epoch":now()}),
        }
    }

    pub fn enable(&mut self, value: bool, config: &Value) -> Value {
        self.enabled = value;
        self.anchor = None;
        self.previous_report = f64::NEG_INFINITY;
        self.idle = None;
        let mut state = settings(config);
        state.as_object_mut().unwrap().extend(json!({
            "enabled":value,"bpm":0,"drive":1,"epoch":now(),"updatedAt":now(),"rhythmActive":false,
            "activeCurve":"hero","previousCurve":"hero","curveChangedAt":0,"curveTransitionMs":500
        }).as_object().unwrap().clone());
        self.state = state.clone();
        state
    }

    pub fn idle(&mut self, config: &Value) -> Option<Value> {
        (self.enabled
            && self
                .idle
                .is_some_and(|at| at.elapsed() >= Duration::from_millis(1250)))
        .then(|| self.enable(true, config))
    }

    pub fn push(&mut self, packet: &Value, config: &Value) -> Vec<Value> {
        let frames = super::library::array(&packet["frames"]);
        if !self.enabled || frames.is_empty() {
            return Vec::new();
        }
        if packet["reset"] == true {
            self.anchor = None;
            self.previous_report = f64::NEG_INFINITY;
        }
        let anchor =
            number(&packet["at"], now()) - number(&frames[frames.len() - 1]["Time"], 0.0) * 1000.0;
        let anchor = self
            .anchor
            .filter(|old| (old - anchor).abs() <= 100.0)
            .map_or(anchor, |old| old + (anchor - old) * 0.15);
        self.anchor = Some(anchor);
        self.idle = Some(Instant::now());
        let mut events = Vec::new();
        for frame in frames {
            let time = number(&frame["Time"], 0.0);
            if time - self.previous_report < 0.05 && number(&frame["Onset"], -1.0) < 0.0 {
                continue;
            }
            self.previous_report = time;
            let bpm = number(&frame["Bpm"], 0.0);
            let flags = frame["Flags"].as_u64().unwrap_or(0);
            let curve = |key| {
                ["hero", "bullet", "jump"]
                    .get(frame[key].as_u64().unwrap_or(0) as usize)
                    .unwrap_or(&"hero")
            };
            let changed = number(&frame["CurveChangedAt"], -1.0);
            let mut state = settings(config);
            state.as_object_mut().unwrap().extend(json!({
                "enabled":true,"bpm": if (65.0..=180.0).contains(&bpm) {bpm} else {0.0},
                "epoch":anchor + number(&frame["Epoch"],0.0) * 1000.0,
                "drive":number(&frame["Drive"],1.0).clamp(0.9,2.0),"rhythmActive":flags&1!=0,
                "learningBaseline":flags&2!=0,"updatedAt":now(),
                "activeCurve":curve("ActiveCurve"),"previousCurve":curve("PreviousCurve"),
                "curveChangedAt":if changed >= 0.0 {anchor+changed*1000.0} else {0.0},
                "curveTransitionMs":number(&frame["CurveTransitionMs"],500.0).clamp(100.0,2000.0)
            }).as_object().unwrap().clone());
            self.state = state.clone();
            events.push(state);
        }
        events
    }
}
