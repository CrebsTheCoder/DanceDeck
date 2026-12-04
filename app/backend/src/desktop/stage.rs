use super::{
    Desktop,
    audio::{now, number},
    library::{array, text},
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    fn center(self) -> (f64, f64) {
        (
            f64::from(self.x) + f64::from(self.width) / 2.0,
            f64::from(self.y) + f64::from(self.height) / 2.0,
        )
    }
    fn distance(self, point: (f64, f64)) -> f64 {
        (f64::from(self.x) - point.0)
            .max(point.0 - f64::from(self.x + self.width))
            .max(0.0)
            .powi(2)
            + (f64::from(self.y) - point.1)
                .max(point.1 - f64::from(self.y + self.height))
                .max(0.0)
                .powi(2)
    }
}

const FALLBACK: Rect = Rect {
    x: 0,
    y: 0,
    width: 1920,
    height: 1040,
};

#[derive(Clone)]
pub struct Dancer {
    id: String,
    asset: String,
    file: String,
    bounds: Rect,
    original: i32,
    source_fps: f64,
    fps: f64,
    opacity: f64,
    flip_x: bool,
    flip_y: bool,
    locked: bool,
    synced: bool,
}

#[derive(Clone)]
pub struct Controls {
    pub window: u64,
    asset: String,
    target: Option<String>,
    pub hwnd: String,
    pub visible: bool,
}

impl Desktop {
    pub fn stage_state(&self) -> Value {
        json!(
            self.dancers
                .iter()
                .map(|item| json!({"id":item.id,"locked":item.locked}))
                .collect::<Vec<_>>()
        )
    }

    pub fn update_stage(&self) {
        self.ui.event(1, "dancers-changed", self.stage_state());
        if let Some(window) = &self.controls {
            self.ui
                .event(window.window, "controls-state", self.control_state());
        }
    }

    pub fn save_stage(&mut self) -> Result<()> {
        if self.restoring {
            return Ok(());
        }
        self.snapshot_stage();
        self.library.save()?;
        self.slider_save_due = None;
        Ok(())
    }

    fn snapshot_stage(&mut self) {
        let stage = self
            .dancers
            .iter()
            .map(|item| {
                json!({
                    "id":item.asset,"file":item.file,"bounds":item.bounds,"size":item.bounds.width,
                    "fps":item.fps,"opacity":item.opacity,"flipX":item.flip_x,"flipY":item.flip_y,
                    "locked":item.locked,"animationSync":item.synced
                })
            })
            .chain(self.failed_stage.iter().cloned())
            .collect::<Vec<_>>();
        self.library.settings["stage"] = json!(stage);
        self.library.settings["animationClock"] = json!({"fps":self.timeline_fps});
    }

    pub(super) fn flush_slider_settings(&mut self) {
        if let Err(error) = self.save_stage() {
            eprintln!("Could not save character settings: {error}");
            self.slider_save_due = Some(Instant::now() + Duration::from_secs(1));
        }
    }

    pub fn restore_stage(&mut self) -> Result<()> {
        let mut records: Vec<_> = array(&self.library.settings["stage"])
            .iter()
            .take(16)
            .cloned()
            .collect();
        if records.iter().any(|entry| entry["file"].as_str().is_none()) {
            self.library.list()?;
        }
        self.restoring = true;
        for record in &mut records {
            if let Some(file) = record["file"].as_str().map(Path::new)
                && crate::library::supported(file)
                && let Some(asset) =
                    crate::library::inspect(file).and_then(|asset| self.library.index(asset))
            {
                record["id"] = json!(asset.id);
            }
            if let Some(id) = record["id"].as_str()
                && self.library.asset(id).is_some()
                && let Err(error) = self.spawn(id, Some(record))
            {
                eprintln!("Character restore failed: {error}");
                self.failed_stage.push(record.clone());
            }
        }
        self.restoring = false;
        self.save_stage()
    }

    fn displays(&self) -> Value {
        if array(&self.screen["displays"]).is_empty() {
            json!([{"bounds":FALLBACK,"workArea":FALLBACK}])
        } else {
            self.screen["displays"].clone()
        }
    }

    fn cursor(&self) -> (f64, f64) {
        (
            number(&self.screen["cursor"]["x"], 0.0),
            number(&self.screen["cursor"]["y"], 0.0),
        )
    }

    fn nearest(&self, point: (f64, f64), key: &str) -> Rect {
        let displays = self.displays();
        array(&displays)
            .iter()
            .filter_map(|display| {
                let bounds: Rect = serde_json::from_value(display["bounds"].clone()).ok()?;
                let area = serde_json::from_value(display[key].clone()).unwrap_or(bounds);
                Some((bounds.distance(point), area))
            })
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .map_or(FALLBACK, |(_, area)| area)
    }

    pub fn protect(&mut self) {
        let handle = self
            .controls
            .as_ref()
            .filter(|window| window.visible && window.hwnd != "0")
            .map(|window| &window.hwnd);
        self.renderer
            .notify(json!({"op":"protect","handles": handle.into_iter().collect::<Vec<_>>()}));
    }

    pub fn raise(&mut self) {
        for dancer in &self.dancers {
            self.renderer.notify(json!({"op":"raise","id":dancer.id}));
        }
        if let Some(window) = self.controls.as_ref().filter(|window| window.visible) {
            self.ui.command("raise", json!({"window":window.window}));
        }
    }

    pub fn spawn(&mut self, id: &str, restored: Option<&Value>) -> Result<Value> {
        let asset = self
            .library
            .asset(id)
            .context("Refresh the library and try again.")?;
        ensure!(
            self.dancers.len() < 16,
            "The stage is full! Remove a dancer first."
        );
        let mut pref = self.library.prefs(id);
        if let Some(old) = restored.and_then(Value::as_object) {
            pref.as_object_mut().unwrap().extend(old.clone());
        }
        let area = self.nearest(self.cursor(), "workArea");
        let size = number(&pref["size"], 260.0).round().clamp(80.0, 5000.0) as i32;
        let mut bounds = Rect {
            x: area.x + (area.width - size - 24 - (self.dancers.len() % 4) as i32 * 40).max(12),
            y: area.y + (area.height - size - 24).max(12),
            width: size,
            height: size,
        };
        if let Some(old) = restored.filter(|old| old["bounds"].is_object()) {
            let place = crate::stage::restore(&json!([old["bounds"], size, self.displays()]))?;
            if place.is_object() {
                bounds.x = number(&place["x"], f64::from(bounds.x)) as i32;
                bounds.y = number(&place["y"], f64::from(bounds.y)) as i32;
            }
        }
        self.ui
            .event(1, "prepare-progress", json!({"id":id,"progress":0.1}));
        if self.renderer.start()? {
            self.renderer.send(json!({"op":"snap-settings","enabled":self.library.settings["snapAlignment"]!=false}))?;
            self.protect();
        }
        self.renderer_idle = None;
        self.next_dancer += 1;
        let token = self.next_dancer.to_string();
        let codec = crate::cache::at(&self.library.preview_root())?
            .webm_codec(Path::new(&asset.file), &AtomicBool::new(false));
        let mut request = json!({"op":"add","id":token,"file":asset.file,
            "x":bounds.x,"y":bounds.y,"width":size,"height":size,
            "hidden":std::env::var("DANCEDECK_NATIVE_TEST_HIDDEN").as_deref()==Ok("1")});
        if let Some(codec) = codec {
            request["inputCodec"] = json!(codec);
        }
        let ready = match self.renderer.request(request, "ready", 20) {
            Ok(value) => value,
            Err(error) => {
                self.renderer.notify(json!({"op":"close","id":token}));
                if self.dancers.is_empty() {
                    self.renderer_idle = Some(Instant::now());
                }
                return Err(error);
            }
        };
        let original = number(&ready["originalWidth"], number(&ready["width"], 260.0)).max(number(
            &ready["originalHeight"],
            number(&ready["height"], 260.0),
        )) as i32;
        let dancer = Dancer {
            id: token.clone(),
            asset: id.to_owned(),
            file: asset.file,
            bounds,
            original,
            source_fps: number(&ready["fps"], 30.0),
            fps: number(&pref["fps"], 0.0),
            opacity: number(&pref["opacity"], 1.0).clamp(0.0, 1.0),
            flip_x: pref["flipX"] == true,
            flip_y: pref["flipY"] == true,
            locked: pref["locked"] == true,
            synced: false,
        };
        self.renderer
            .notify(json!({"op":"opacity","id":token,"value":dancer.opacity}));
        self.renderer
            .notify(json!({"op":"fps","id":token,"value":dancer.fps}));
        self.renderer
            .notify(json!({"op":"flip","id":token,"x":dancer.flip_x,"y":dancer.flip_y}));
        if dancer.locked {
            self.renderer
                .notify(json!({"op":"locked","id":token,"value":true}));
        }
        self.dancers.push(dancer);
        if pref["animationSync"] == true {
            self.sync(&token, true, true);
        }
        self.send_beat(&token, self.audio.state.clone());
        self.protect();
        self.renderer.send(json!({"op":"show","id":token}))?;
        self.save_stage()?;
        self.update_stage();
        Ok(self.stage_state())
    }

    fn send_beat(&mut self, id: &str, mut state: Value) {
        state["op"] = json!("beat");
        state["id"] = json!(id);
        self.renderer.notify(state);
    }

    pub fn beat(&mut self, value: Value) {
        let ids: Vec<_> = self.dancers.iter().map(|item| item.id.clone()).collect();
        for id in ids {
            self.send_beat(&id, value.clone());
        }
        self.ui.event(1, "beat-state", value);
    }

    fn timeline(&mut self, id: &str, enabled: bool) {
        self.renderer.notify(json!({"op":"timeline","id":id,"enabled":enabled,"epoch":self.timeline_epoch,"fps":self.timeline_fps}));
    }

    fn sync(&mut self, id: &str, enabled: bool, preserve: bool) {
        let Some(index) = self.dancers.iter().position(|dancer| dancer.id == id) else {
            return;
        };
        if self.dancers[index].synced == enabled {
            return;
        }
        if enabled && !self.dancers.iter().any(|item| item.synced) {
            self.timeline_epoch = now().max(self.timeline_epoch + 1.0);
            if !preserve {
                let dancer = &self.dancers[index];
                self.timeline_fps = (if dancer.fps > 0.0 {
                    dancer.fps
                } else {
                    dancer.source_fps
                })
                .round()
                .clamp(1.0, 120.0);
            }
        }
        self.dancers[index].synced = enabled;
        self.timeline(id, enabled);
    }

    pub fn open_controls(&mut self, asset: &str, target: Option<String>) -> Result<()> {
        ensure!(
            self.library.asset(asset).is_some(),
            "This animation is no longer available."
        );
        self.close_controls();
        let point = self.cursor();
        let area = self.nearest(point, "workArea");
        let height = 690.min(area.height - 16).max(1);
        let x = area.x.max((point.0 as i32).min(area.x + area.width - 360));
        let y = area
            .y
            .max((point.1 as i32).min(area.y + area.height - height));
        self.next_window += 1;
        let window = self.next_window;
        let creation = self.ui.request(
            "create",
            json!({"window":window,
            "options":{"frame":false,"show":false,"x":x,"y":y,"width":360,"height":height}}),
        )?;
        self.controls = Some(Controls {
            window,
            asset: asset.to_owned(),
            target,
            hwnd: text(&creation, "hwnd").to_owned(),
            visible: true,
        });
        self.ui.command("navigate", json!({"window":window}));
        for op in ["show", "focus"] {
            self.ui.command(op, json!({"window":window}));
        }
        self.protect();
        Ok(())
    }

    pub fn close_controls(&mut self) {
        if let Some(window) = self.controls.take() {
            self.ui.command("close", json!({"window":window.window}));
            self.protect();
        }
    }

    pub fn configure_asset(&mut self, id: &str) -> Result<()> {
        let target = self
            .dancers
            .iter()
            .find(|item| item.asset == id)
            .map(|item| item.id.clone());
        self.open_controls(id, target)
    }

    pub fn control_state(&self) -> Value {
        let Some(controls) = &self.controls else {
            return Value::Null;
        };
        let Some(asset) = self.library.assets.get(&controls.asset) else {
            return Value::Null;
        };
        let live = controls
            .target
            .as_ref()
            .and_then(|id| self.dancers.iter().find(|item| &item.id == id));
        let pref = self.library.prefs(&asset.id);
        let mut targets: Vec<_> = self
            .dancers
            .iter()
            .filter(|item| live.is_none_or(|live| live.id != item.id))
            .enumerate()
            .map(|(index, item)| {
                let name = self
                    .library
                    .assets
                    .get(&item.asset)
                    .map_or_else(|| "Animation".into(), |asset| self.library.name(asset));
                let distance = live.map_or(0.0, |live| {
                    let (x, y) = item.bounds.center();
                    let (a, b) = live.bounds.center();
                    (x - a).hypot(y - b)
                });
                (
                    distance,
                    json!({"id":item.id,"name":format!("{name} ({})",index+1)}),
                )
            })
            .collect();
        targets.sort_by(|a, b| a.0.total_cmp(&b.0));
        json!({"snapAlignment":self.library.settings["snapAlignment"]!=false,
            "alignmentTargets":targets.into_iter().map(|(_,data)| data).collect::<Vec<_>>(),"name":self.library.name(asset),"format":asset.format,
            "size":live.map_or(number(&pref["size"],260.0) as i32,|item|item.bounds.width),
            "originalSize":live.map_or(260,|item|item.original),
            "fps":live.map_or(number(&pref["fps"],0.0),|item|if item.synced {self.timeline_fps} else {item.fps}),
            "opacity":live.map_or(number(&pref["opacity"],1.0),|item|item.opacity),
            "locked":live.is_some_and(|item|item.locked),"synced":live.is_some_and(|item|item.synced),
            "flipX":live.map_or(pref["flipX"]==true,|item|item.flip_x),"flipY":live.map_or(pref["flipY"]==true,|item|item.flip_y),
            "active":live.is_some()
        })
    }

    pub fn controls_action(&mut self, action: &str, value: &Value) -> Result<Value> {
        let controls = self
            .controls
            .clone()
            .context("Character controls are closed.")?;
        let index = controls
            .target
            .as_ref()
            .and_then(|id| self.dancers.iter().position(|item| &item.id == id));
        let id = controls.target.as_deref().unwrap_or("");
        let mut pref = self.library.prefs(&controls.asset);
        match action {
            "dismiss" => {
                self.close_controls();
                return Ok(Value::Null);
            }
            "remove" => {
                if let Some(i) = index {
                    self.close_dancer(i)?;
                } else {
                    self.close_controls();
                }
                return Ok(Value::Null);
            }
            "snap" => {
                self.library.settings["snapAlignment"] = json!(value == true);
                self.renderer
                    .notify(json!({"op":"snap-settings","enabled":value==true}));
            }
            "align" => {
                let live = index
                    .and_then(|i| self.dancers.get(i))
                    .filter(|item| !item.locked)
                    .context("Choose an unlocked character on the desktop first.")?;
                let (target, mode) = (text(value, "target"), text(value, "mode"));
                ensure!(
                    target != live.id
                        && self.dancers.iter().any(|item| item.id == target)
                        && ["height", "feet", "top", "middle", "left", "right"].contains(&mode),
                    "Choose another character to align with."
                );
                self.renderer.request(
                    json!({"op":"align","id":id,"target":target,"mode":mode}),
                    "aligned",
                    5,
                )?;
                pref["size"] = json!(live.bounds.width);
            }
            "opacity" if value.is_number() => {
                let opacity = number(value, 1.0).clamp(0.0, 1.0);
                pref["opacity"] = json!(opacity);
                if let Some(index) = index {
                    self.dancers[index].opacity = opacity;
                    self.renderer
                        .notify(json!({"op":"opacity","id":id,"value":opacity}));
                }
            }
            "size" if value.is_number() => {
                let original = index.map_or(260, |i| self.dancers[i].original);
                let size = (number(value, 100.0) / 100.0 * f64::from(original))
                    .round()
                    .clamp(80.0, 5000.0) as i32;
                pref["size"] = json!(size);
                if let Some(index) = index {
                    let old = self.dancers[index].bounds;
                    let area = self.nearest(old.center(), "bounds");
                    let x = area
                        .x
                        .max((old.x + (old.width - size) / 2).min(area.x + area.width - size));
                    let y = area
                        .y
                        .max((old.y + old.height - size).min(area.y + area.height - size));
                    self.dancers[index].bounds = Rect {
                        x,
                        y,
                        width: size,
                        height: size,
                    };
                    self.renderer.notify(
                        json!({"op":"bounds","id":id,"x":x,"y":y,"width":size,"height":size}),
                    );
                }
            }
            "fps" if value.is_number() => {
                let synced = index.is_some_and(|i| self.dancers[i].synced);
                let fps = number(value, 0.0);
                let fps = if fps == 0.0 && !synced {
                    0.0
                } else {
                    fps.round().clamp(1.0, 120.0)
                };
                pref["fps"] = json!(fps as i32);
                if let Some(index) = index {
                    self.dancers[index].fps = fps;
                    self.renderer
                        .notify(json!({"op":"fps","id":id,"value":fps}));
                    if synced {
                        self.timeline_fps = fps;
                        self.sync_members();
                    }
                }
            }
            "flipX" | "flipY" => {
                pref[action] = json!(value == true);
                if let Some(index) = index {
                    let item = &mut self.dancers[index];
                    if action == "flipX" {
                        item.flip_x = value == true;
                    } else {
                        item.flip_y = value == true;
                    }
                    self.renderer
                        .notify(json!({"op":"flip","id":id,"x":item.flip_x,"y":item.flip_y}));
                }
            }
            "lock" => {
                if let Some(index) = index {
                    self.lock(index, value == true);
                }
            }
            "sync" => {
                self.sync(id, value == true, false);
            }
            "restart" => {
                if index.is_some_and(|i| self.dancers[i].synced) {
                    self.timeline_epoch = now().max(self.timeline_epoch + 1.0);
                    self.sync_members();
                } else if index.is_some() {
                    self.renderer.notify(json!({"op":"restart","id":id}));
                }
            }
            _ => {}
        }
        self.library.settings["animations"][&controls.asset] = pref;
        if matches!(action, "size" | "fps" | "opacity") && value.is_number() {
            self.snapshot_stage();
            self.slider_save_due = Some(Instant::now() + Duration::from_millis(200));
        } else {
            self.save_stage()?;
        }
        Ok(self.control_state())
    }

    fn sync_members(&mut self) {
        let members: Vec<_> = self
            .dancers
            .iter()
            .filter(|item| item.synced)
            .map(|item| item.id.clone())
            .collect();
        for id in members {
            self.timeline(&id, true);
        }
    }

    fn lock(&mut self, index: usize, value: bool) {
        self.dancers[index].locked = value;
        self.renderer
            .notify(json!({"op":"locked","id":self.dancers[index].id,"value":value}));
    }

    pub fn close_dancer(&mut self, index: usize) -> Result<()> {
        let id = self.dancers[index].id.clone();
        self.renderer
            .request(json!({"op":"close","id":id}), "closed", 10)?;
        self.closed_dancer(index, true);
        Ok(())
    }

    fn closed_dancer(&mut self, index: usize, save: bool) {
        let item = self.dancers.remove(index);
        if self
            .controls
            .as_ref()
            .is_some_and(|controls| controls.target.as_ref() == Some(&item.id))
        {
            self.close_controls();
        }
        if self.dancers.is_empty() {
            self.renderer_idle = Some(Instant::now());
        }
        if save {
            if let Err(error) = self.save_stage() {
                eprintln!("Could not save stage: {error}");
            }
        }
        self.update_stage();
    }

    pub fn close_asset(&mut self, id: &str) -> Result<()> {
        while let Some(index) = self.dancers.iter().position(|item| item.asset == id) {
            self.close_dancer(index)?;
        }
        if self
            .controls
            .as_ref()
            .is_some_and(|controls| controls.asset == id)
        {
            self.close_controls();
        }
        Ok(())
    }

    pub fn stage_action(&mut self, action: &str) -> Result<Value> {
        match action {
            "clear" => {
                while !self.dancers.is_empty() {
                    self.close_dancer(0)?;
                }
                self.failed_stage.clear();
            }
            "lock" | "unlock" => {
                for index in 0..self.dancers.len() {
                    self.lock(index, action == "lock");
                }
            }
            "sync" => {
                if let Some(id) = self
                    .controls
                    .as_ref()
                    .and_then(|control| control.target.clone())
                    && let Some(item) = self.dancers.iter().find(|item| item.id == id)
                {
                    self.sync(&id, !item.synced, false);
                }
            }
            "read" => return Ok(self.stage_state()),
            _ => bail!("Unknown stage action."),
        }
        self.save_stage()?;
        self.update_stage();
        Ok(self.stage_state())
    }

    pub fn renderer_event(&mut self, generation: u64, data: &Value) {
        if generation != self.renderer.generation() {
            return;
        }
        let Some(index) = self
            .dancers
            .iter()
            .position(|item| item.id == text(data, "id"))
        else {
            return;
        };
        match text(data, "type") {
            "bounds" => {
                if let Ok(bounds) = serde_json::from_value::<Rect>(data.clone()) {
                    self.dancers[index].bounds = bounds;
                    if data["final"] == true {
                        if let Err(error) = self.save_stage() {
                            eprintln!("Could not save stage: {error}");
                        }
                        self.update_stage();
                    }
                }
            }
            "menu" => {
                let (asset, target) = (
                    self.dancers[index].asset.clone(),
                    self.dancers[index].id.clone(),
                );
                if let Err(error) = self.open_controls(&asset, Some(target)) {
                    self.ui.event(1, "native-error", json!(error.to_string()));
                }
            }
            "closed" => self.closed_dancer(index, true),
            "error" => {
                self.ui
                    .event(1, "native-error", json!(text(data, "message")));
                self.closed_dancer(index, false);
            }
            _ => {}
        }
    }

    pub fn renderer_exit(&mut self, generation: u64, message: String) {
        if generation != self.renderer.generation() || self.dancers.is_empty() {
            return;
        }
        self.dancers.clear();
        self.close_controls();
        self.update_stage();
        self.ui.event(
            1,
            "native-error",
            json!(if message.is_empty() {
                "The native renderer stopped.".into()
            } else {
                message
            }),
        );
    }
}
