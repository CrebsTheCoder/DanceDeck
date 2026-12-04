mod audio;
mod bridge;
mod library;
mod renderer;
mod stage;
mod workshop;

use crate::{cache, media, release, startup, steam};
use anyhow::{Context, Result, anyhow, bail, ensure};
use audio::{Audio, now, number};
use bridge::{Bridge, Incoming};
use library::{Library, add, array, file_url, text};
use serde_json::{Value, json};
use stage::{Controls, Dancer};
use std::{
    collections::HashMap,
    env, fs,
    path::{Path, PathBuf},
    sync::{Arc, mpsc},
    thread,
    time::{Duration, Instant},
};
use unicode_normalization::UnicodeNormalization;

pub struct Desktop {
    ui: Arc<Bridge>,
    events: mpsc::Sender<Incoming>,
    renderer: renderer::Renderer,
    library: Library,
    app: PathBuf,
    media: PathBuf,
    desktop_exe: String,
    screen: Value,
    visible: bool,
    minimized: bool,
    next_window: u64,
    controls: Option<Controls>,
    dancers: Vec<Dancer>,
    next_dancer: u64,
    timeline_fps: f64,
    timeline_epoch: f64,
    restoring: bool,
    restore_pending: bool,
    failed_stage: Vec<Value>,
    slider_save_due: Option<Instant>,
    renderer_idle: Option<Instant>,
    next_raise: Instant,
    audio: Audio,
    tool_files: HashMap<String, String>,
    picking_tool: bool,
    testing: bool,
    startup_checked: bool,
    release_requests: Vec<Value>,
    workshop_queries: HashMap<String, Vec<Value>>,
    downloads: HashMap<String, Vec<Value>>,
    draft: workshop::Draft,
    publishing: bool,
}

pub fn run(args: &[String]) -> Result<()> {
    let app = env::current_exe()?
        .parent()
        .context("The application directory is unavailable.")?
        .to_owned();
    let app_data = env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| {
            env::var_os("USERPROFILE").map(|home| PathBuf::from(home).join("AppData/Roaming"))
        })
        .context("The user profile is unavailable.")?;
    let profile_override = env::var_os("DANCEDECK_DATA").map(PathBuf::from);
    let root = profile_override
        .clone()
        .unwrap_or_else(|| app_data.join("Dance Deck"));
    let media = profile_override
        .or_else(|| env::var_os("LOCALAPPDATA").map(PathBuf::from))
        .unwrap_or_else(|| root.clone())
        .join("DanceDeck/media-tools");
    let library = Library::load(
        root.join("settings.json"),
        &app_data.join("dance-deck/settings.json"),
        env::var("DANCEDECK_TEST_LIBRARY_ONLY").as_deref() == Ok("1"),
    )?;
    let (events, receive) = mpsc::channel();
    let ui = Arc::new(Bridge::default());
    ui.read(events.clone());
    let renderer = renderer::Renderer::new(&app, events.clone());
    let timeline_fps = number(&library.settings["animationClock"]["fps"], 30.0).clamp(1.0, 120.0);
    let desktop_exe = env::var("DANCEDECK_DESKTOP_EXE")
        .unwrap_or_else(|_| app.join("../Dance Deck.exe").to_string_lossy().into_owned());
    let startup = args.iter().any(|arg| arg == "--startup");
    let mut app = Desktop {
        ui,
        events,
        renderer,
        library,
        app,
        media,
        desktop_exe,
        screen: Value::Null,
        visible: false,
        minimized: false,
        next_window: 1,
        controls: None,
        dancers: Vec::new(),
        next_dancer: 0,
        timeline_fps,
        timeline_epoch: now(),
        restoring: false,
        restore_pending: false,
        failed_stage: Vec::new(),
        slider_save_due: None,
        renderer_idle: None,
        next_raise: Instant::now(),
        audio: Audio::new(),
        tool_files: HashMap::new(),
        picking_tool: false,
        testing: args.iter().any(|arg| arg == "--self-test"),
        startup_checked: false,
        release_requests: Vec::new(),
        workshop_queries: HashMap::new(),
        downloads: HashMap::new(),
        draft: workshop::Draft::default(),
        publishing: false,
    };
    loop {
        use mpsc::RecvTimeoutError::{Disconnected, Timeout};
        match receive.recv_timeout(Duration::from_millis(50)) {
            Ok(Incoming::Host(message)) => match text(&message, "type") {
                "init" => app.initialize(&message["desktop"], startup)?,
                "desktop" => {
                    app.set_screen(&message["value"]);
                    if app.restore_pending && !array(&app.screen["displays"]).is_empty() {
                        app.restore_pending = false;
                        app.restore_stage()?;
                    }
                }
                "window" => app.window_event(&message),
                "ipc" => app.dispatch(message),
                "native-audio" if message["window"] == 1 => {
                    let state = app.audio.enable(
                        message["enabled"] == true,
                        &app.library.settings["beatMotion"],
                    );
                    app.beat(state);
                }
                "native-beat" if message["window"] == 1 => {
                    let states = app
                        .audio
                        .push(&message, &app.library.settings["beatMotion"]);
                    for state in states {
                        app.beat(state);
                    }
                }
                "tray" => match message["index"].as_u64() {
                    Some(0) => app.show(),
                    Some(1) => {
                        let _ = app.stage_action("unlock");
                    }
                    Some(2) => {
                        let _ = app.stage_action("clear");
                    }
                    Some(4) => break,
                    _ => {}
                },
                "second-instance" => app.show(),
                "quit" => break,
                _ => {}
            },
            Ok(Incoming::Renderer(generation, data)) => app.renderer_event(generation, &data),
            Ok(Incoming::RendererExit(generation, message)) => {
                app.renderer_exit(generation, message)
            }
            Ok(Incoming::Callback(action)) => action(&mut app),
            Ok(Incoming::Eof) | Err(Disconnected) => break,
            Err(Timeout) => {}
        }
        app.tick();
    }
    if app.slider_save_due.is_some() {
        app.flush_slider_settings();
    }
    media::stop();
    steam::stop();
    steam::shutdown();
    if let Ok(cache) = cache::at(&app.library.preview_root()) {
        cache.cancel_previews(usize::MAX);
    }
    app.renderer.stop();
    app.ui.command("exit", Value::Null);
    Ok(())
}

impl Desktop {
    fn initialize(&mut self, screen: &Value, startup: bool) -> Result<()> {
        self.set_screen(screen);
        self.visible = !startup;
        self.ui.request(
            "create",
            json!({"window":1,"options":{"show":!startup,"width":1220,"height":850}}),
        )?;
        self.ui.command(
            "tray",
            json!({"items":[{"label":"Open Dance Deck"},{"label":"Unlock all characters"},
            {"label":"Clear all characters"},{"type":"separator"},{"label":"Exit Dance Deck"}]}),
        );
        self.ui.command("navigate", json!({"window":1}));
        self.restore_pending = startup;
        Ok(())
    }

    fn set_screen(&mut self, data: &Value) {
        if data["cursor"].is_object() {
            self.screen["cursor"] = data["cursor"].clone();
        }
        if !array(&data["displays"]).is_empty() {
            self.screen["displays"] = data["displays"].clone();
        }
    }

    fn paused(&mut self) {
        let paused = !self.visible || self.minimized;
        if paused && let Ok(cache) = cache::at(&self.library.preview_root()) {
            cache.invalidate_previews();
        }
        self.ui.event(1, "library-hidden", json!(paused));
    }

    fn window_event(&mut self, data: &Value) {
        let id = data["window"].as_u64().unwrap_or(0);
        let event = text(data, "event");
        if id == 1 {
            if matches!(
                event,
                "show" | "hide" | "minimize" | "restore" | "dom-ready"
            ) {
                self.visible = data["state"]["visible"] == true;
                self.minimized = data["state"]["minimized"] == true;
                self.paused();
            }
            if event == "dom-ready" {
                self.update_stage();
            }
        } else if let Some(window) = self.controls.as_mut().filter(|window| window.window == id) {
            if event == "closed" {
                self.controls = None;
            } else if data["state"].is_object() {
                window.hwnd = text(&data["state"], "hwnd").to_owned();
                window.visible = data["state"]["visible"] == true;
            }
            self.protect();
        }
    }

    fn show(&self) {
        for op in ["show", "restore", "focus"] {
            self.ui.command(op, json!({"window":1}));
        }
        self.update_stage();
    }

    fn tick(&mut self) {
        let current = Instant::now();
        if self.slider_save_due.is_some_and(|due| current >= due) {
            self.flush_slider_settings();
        }
        if current >= self.next_raise {
            self.next_raise = current + Duration::from_secs(1);
            self.raise();
        }
        if self
            .renderer_idle
            .is_some_and(|at| at.elapsed() >= Duration::from_secs(5))
        {
            self.renderer_idle = None;
            self.renderer.stop();
        }
        if let Some(state) = self.audio.idle(&self.library.settings["beatMotion"]) {
            self.beat(state);
        }
    }

    fn authorized(&self, window: u64, channel: &str) -> bool {
        match channel {
            "controls-get" | "controls-action" => self
                .controls
                .as_ref()
                .is_some_and(|control| control.window == window),
            _ => window == 1,
        }
    }

    fn dispatch(&mut self, request: Value) {
        let channel = text(&request, "channel");
        if !self.authorized(request["window"].as_u64().unwrap_or(0), channel) {
            self.ui.result(
                &request,
                Err(anyhow!("This window cannot perform that action.")),
            );
            return;
        }
        let args = &request["args"];
        let action = args[0].as_str().unwrap_or("");
        let handled = match channel {
            "media-source" | "media-poster" => {
                self.preview(request.clone(), channel == "media-poster")
            }
            "media-tool" => self.media_action(request.clone()),
            "app-updates" => self.update(request.clone()),
            "workshop-search" => self.browse(request.clone()),
            "workshop-item" => self.workshop_item(request.clone()),
            "workshop-upload" => self.workshop_upload(request.clone()),
            "download-item" => self.workshop_download(request.clone()),
            _ => {
                let outcome = self.immediate(
                    channel,
                    action,
                    args,
                    request["window"].as_u64().unwrap_or(0),
                );
                self.ui.result(&request, outcome);
                return;
            }
        };
        if let Err(error) = handled {
            self.ui.result(&request, Err(error));
        }
    }

    fn immediate(
        &mut self,
        channel: &str,
        action: &str,
        args: &Value,
        window: u64,
    ) -> Result<Value> {
        match channel {
            "library" => self.library.list(),
            "add-folder" => {
                let result = self.ui.request("folder", json!({"window":window}))?;
                if let Some(folder) = array(&result["filePaths"]).first() {
                    add(&mut self.library.settings["folders"], folder.clone());
                    self.library.save()?;
                }
                self.library.list()
            }
            "library-import-media" => self.library.import(&args[0]),
            "library-configure" => {
                self.configure_asset(action)?;
                Ok(Value::Null)
            }
            "library-delete" => self.delete(action),
            "library-rename" => {
                ensure!(
                    self.library.asset(action).is_some(),
                    "This animation is no longer available."
                );
                let name = args[1].as_str().unwrap_or("");
                let trimmed = name.trim();
                ensure!(
                    !trimmed.is_empty()
                        && trimmed.encode_utf16().count() <= 120
                        && !name.chars().any(|c| c < '\u{20}'),
                    "Enter a name between 1 and 120 characters."
                );
                self.library.settings["labels"][action] = json!(trimmed.nfc().collect::<String>());
                self.library.save()?;
                self.update_stage();
                Ok(json!({"id":action,"name":self.library.settings["labels"][action]}))
            }
            "library-modal" => {
                if args[0] == true {
                    self.close_controls();
                }
                self.protect();
                Ok(Value::Null)
            }
            "spawn" => self.spawn(action, None),
            "stage" => self.stage_action(action),
            "controls-get" => Ok(self.control_state()),
            "controls-action" => self.controls_action(action, &args[1]),
            "beat-settings-get" => Ok(audio::settings(&self.library.settings["beatMotion"])),
            "beat-settings-set" => {
                let settings = audio::settings(&args[0]);
                self.library.settings["beatMotion"] = settings.clone();
                self.library.save()?;
                Ok(settings)
            }
            "beat-enabled-get" => Ok(json!(self.library.settings["beatSyncEnabled"] == true)),
            "beat-enabled-set" => {
                let enabled = args[0].as_bool().context("Invalid Beat Sync setting.")?;
                self.library.settings["beatSyncEnabled"] = json!(enabled);
                self.library.save()?;
                Ok(json!(enabled))
            }
            "workshop-nsfw-get" => Ok(json!(self.library.settings["workshopShowNsfw"] == true)),
            "workshop-nsfw-set" => {
                let enabled = args[0]
                    .as_bool()
                    .context("Invalid Workshop content setting.")?;
                let previous = std::mem::replace(
                    &mut self.library.settings["workshopShowNsfw"],
                    json!(enabled),
                );
                if let Err(error) = self.library.save() {
                    self.library.settings["workshopShowNsfw"] = previous;
                    return Err(error);
                }
                Ok(json!(enabled))
            }
            "startup-get" | "startup-set" => {
                let script = self.app.join("startup-task.ps1");
                let value = if channel == "startup-get" {
                    startup::read(&script, &self.desktop_exe)?
                } else {
                    startup::set(
                        &script,
                        &self.desktop_exe,
                        args[0].as_bool().context("Invalid startup setting.")?,
                    )?
                };
                Ok(json!(value))
            }
            "workshop-open" => {
                ensure!(valid_item(action), "Invalid Workshop item.");
                self.ui
                    .request("open-workshop-page", json!({"target":action}))
            }
            _ => bail!("Unknown action."),
        }
    }

    fn delete(&mut self, id: &str) -> Result<Value> {
        let asset = self
            .library
            .assets
            .get(id)
            .cloned()
            .context("This animation is no longer available.")?;
        let imported = self.library.imported(&asset);
        let hash = (!imported).then(|| self.library.hash(&asset)).flatten();
        self.close_asset(id)?;
        if Path::new(&asset.file).try_exists()? {
            self.ui.request("trash",json!({"file":asset.file}))
                .map_err(|_|anyhow!("Windows could not move this file to the Recycle Bin. Close any other app using it and try again."))?;
        }
        if imported && let Some(folder) = Path::new(&asset.file).parent() {
            let _ = fs::remove_dir(folder);
        }
        self.library.settings["deletedPaths"][&asset.key] = json!(true);
        if let Some(hash) = hash {
            add(&mut self.library.settings["deletedContents"], json!(hash));
        }
        add(&mut self.library.settings["hiddenAssets"], json!(id));
        self.library.assets.remove(id);
        self.library.save()?;
        Ok(json!({"deleted":true}))
    }

    fn preview(&mut self, request: Value, poster: bool) -> Result<()> {
        let args = &request["args"];
        let asset = self
            .library
            .asset(args[0].as_str().unwrap_or(""))
            .context("Animation unavailable.")?;
        let kind = if poster {
            cache::JobKind::Poster
        } else if args[1] == true {
            cache::JobKind::Preview
        } else {
            cache::JobKind::Playback
        };
        let fps = number(&self.library.prefs(&asset.id)["fps"], 0.0);
        let edge = number(
            &args[2],
            if kind == cache::JobKind::Preview {
                176.0
            } else {
                4096.0
            },
        )
        .ceil() as usize;
        let cache = cache::at(&self.library.preview_root())?;
        let generation = cache.generation();
        let ui = self.ui.clone();
        thread::spawn(move || {
            let result = cache
                .media(
                    kind,
                    Path::new(&asset.file),
                    fps,
                    edge,
                    generation,
                    &|progress| {
                        ui.event(
                            1,
                            "prepare-progress",
                            json!({"id":asset.id,"progress":progress}),
                        );
                    },
                )
                .and_then(|mut result| {
                    if poster {
                        Ok(json!(file_url(Path::new(
                            result.as_str().context("Invalid poster path.")?
                        ))?))
                    } else {
                        let url = file_url(Path::new(
                            result["file"].as_str().context("Invalid animation path.")?,
                        ))?;
                        result.as_object_mut().unwrap().remove("file");
                        result["url"] = json!(url);
                        Ok(result)
                    }
                });
            ui.result(&request, result);
        });
        Ok(())
    }

    fn media_action(&mut self, request: Value) -> Result<()> {
        let args = &request["args"];
        let action = args[0].as_str().unwrap_or("").to_owned();
        let value = args[1].clone();
        let kind = value.as_str().unwrap_or("");
        let ui = self.ui.clone();
        match action.as_str() {
            "pick" => {
                if !matches!(kind, "source" | "image" | "video") || self.picking_tool {
                    ui.result(&request, Ok(Value::Null));
                    return Ok(());
                }
                self.picking_tool = true;
                let kind = kind.to_owned();
                let events = self.events.clone();
                thread::spawn(move || {
                    let path = ui.request("tool-file", json!({"window":1,"kind":kind}));
                    let _ = events.send(Incoming::Callback(Box::new(move |app| {
                        app.picking_tool = false;
                        let result = path.map(|path| {
                            if let Some(file) = path.as_str() {
                                app.tool_files.insert(kind, file.to_owned());
                                json!(Path::new(file).file_name().and_then(|name| name.to_str()))
                            } else {
                                Value::Null
                            }
                        });
                        ui.result(&request, result);
                    })));
                });
                return Ok(());
            }
            "cancel" => {
                media::cancel(&self.media, kind);
                ui.result(&request, Ok(json!(true)));
                return Ok(());
            }
            _ => {}
        }
        let root = self.media.clone();
        let mut options = value.clone();
        if action == "process" {
            let mode = text(&value, "mode");
            ensure!(
                matches!(mode, "transparent" | "apng" | "color" | "image" | "video"),
                "Choose an output background."
            );
            let file = self
                .tool_files
                .get("source")
                .context("Choose the source and background files first.")?;
            let background = self.tool_files.get(mode);
            ensure!(
                !matches!(mode, "image" | "video") || background.is_some(),
                "Choose the source and background files first."
            );
            options["file"] = json!(file);
            options["background"] = json!(background);
            options["fast"] = json!(value["speed"] == "fast");
            options["preview"] = json!(true);
        }
        let events = self.events.clone();
        thread::spawn(move || {
            let result = (|| {
                let tool = if matches!(action.as_str(), "download" | "update") {
                    "download"
                } else {
                    "background"
                };
                let report = |mut value: Value| {
                    value["tool"] = json!(tool);
                    if !value["preview"].is_null() {
                        let _ = events.send(Incoming::Callback(Box::new(move |app| {
                            if !app.visible || app.minimized {
                                value.as_object_mut().unwrap().remove("preview");
                            }
                            app.ui.event(1, "media-tool-progress", value);
                        })));
                    } else {
                        ui.event(1, "media-tool-progress", value);
                    }
                };
                let downloads = || -> Result<PathBuf> {
                    let path = ui.request("downloads-path", Value::Null)?;
                    Ok(PathBuf::from(
                        path.as_str().context("Downloads is unavailable.")?,
                    ))
                };
                match action.as_str() {
                    "status" => media::status(&root),
                    "setup" => {
                        media::setup_model(&root, value.as_str().unwrap_or(""), &report)?;
                        media::status(&root)
                    }
                    "update" => {
                        media::update(&root, &report)?;
                        media::status(&root)
                    }
                    "download" => Ok(json!(media::download(
                        &root,
                        value.as_str().unwrap_or(""),
                        &downloads()?,
                        &report
                    )?)),
                    "process" => Ok(json!(media::background(
                        &root,
                        &options,
                        &downloads()?,
                        &report
                    )?)),
                    "downloads" => ui.request("open-downloads", Value::Null),
                    _ => bail!("Unknown media tool action."),
                }
            })();
            ui.result(&request, result);
        });
        Ok(())
    }

    fn update(&mut self, request: Value) -> Result<()> {
        let args = &request["args"];
        match args[0].as_str().unwrap_or("") {
            "preference" => self.ui.result(
                &request,
                Ok(json!(self.library.settings["hideUpdatePrompt"] == true)),
            ),
            "set-preference" if args[1].is_boolean() => {
                self.library.settings["hideUpdatePrompt"] = args[1].clone();
                self.library.save()?;
                self.ui.result(&request, Ok(args[1].clone()));
            }
            "open-release" => self.ui.result(
                &request,
                self.ui.request("open-release-page", json!({"tag":args[1]})),
            ),
            action @ ("startup" | "check") => {
                if action == "startup" {
                    if self.startup_checked
                        || self.testing
                        || !self.visible
                        || self.minimized
                        || self.library.settings["hideUpdatePrompt"] == true
                    {
                        self.ui.result(&request, Ok(Value::Null));
                        return Ok(());
                    }
                    self.startup_checked = true;
                }
                let begin = self.release_requests.is_empty();
                self.release_requests.push(request);
                if begin {
                    let events = self.events.clone();
                    let manifest = self.app.join("version.json");
                    thread::spawn(move || {
                        let result = (|| -> Result<Value> {
                            let value: Value = serde_json::from_slice(&fs::read(manifest)?)?;
                            release::check(text(&value, "version"))
                        })()
                        .map_err(|error| error.to_string());
                        let _ = events.send(Incoming::Callback(Box::new(move |app| {
                            for request in app.release_requests.drain(..) {
                                if request["args"][0] == "startup"
                                    && app.library.settings["hideUpdatePrompt"] == true
                                {
                                    app.ui.result(&request, Ok(Value::Null));
                                } else {
                                    app.ui.result(
                                        &request,
                                        result.clone().map_err(anyhow::Error::msg),
                                    );
                                }
                            }
                        })));
                    });
                }
            }
            _ => self.ui.result(&request, Ok(Value::Null)),
        }
        Ok(())
    }
}

fn valid_item(id: &str) -> bool {
    (1..=20).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_digit())
}
