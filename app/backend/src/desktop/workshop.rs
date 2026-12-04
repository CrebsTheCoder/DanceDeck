use super::{
    Desktop,
    audio::{now, number},
    bridge::Incoming,
    library::{array, text},
    valid_item,
};
use crate::{library, steam, workshop};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    env, fs,
    path::{Path, PathBuf},
    thread,
};

#[derive(Default, Clone)]
pub struct Draft {
    content: Option<PathBuf>,
    preview: Option<PathBuf>,
    id: Option<u64>,
    agreement: bool,
    published: bool,
}

impl Desktop {
    fn remember(&mut self, items: &[Value]) {
        for item in items {
            if let Some(id) = item["id"].as_str() {
                self.library.metadata.insert(id.to_owned(), item.clone());
            }
        }
    }

    pub fn browse(&mut self, request: Value) -> Result<()> {
        let source = &request["args"][0];
        let page = number(&source["page"], 1.0).clamp(1.0, 10000.0);
        let query = text(source, "query")
            .trim()
            .chars()
            .take(120)
            .collect::<String>();
        let sort = if source["sort"] == "popular" {
            "popular"
        } else {
            "recent"
        };
        let page = if page.fract() == 0.0 {
            json!(page as u32)
        } else {
            json!(page)
        };
        let show_nsfw =
            source["showNsfw"] == true && self.library.settings["workshopShowNsfw"] == true;
        let mut options = json!({"query":query,"page":page,"sort":sort});
        // Older cache entries lack the Steam tags needed to verify their results.
        let mode = if show_nsfw { "unfiltered" } else { "filtered" };
        let key = format!("{mode}:{options}");
        options["showNsfw"] = json!(show_nsfw);
        let cache = &self.library.settings["workshopCache"][&key]["result"];
        let needs_result = cache.is_null();
        if !needs_result {
            let cached = cache.clone();
            self.ui.result(&request, Ok(cached));
        }
        let begin = !self.workshop_queries.contains_key(&key);
        let waiting = self.workshop_queries.entry(key.clone()).or_default();
        if needs_result {
            waiting.push(request);
        }
        if !begin {
            return Ok(());
        }
        let testing = self.testing;
        let events = self.events.clone();
        thread::spawn(move || {
            let result = (|| {
                if let Some(fixture) = env::var_os("DANCEDECK_WORKSHOP_FIXTURE").filter(|_| testing)
                {
                    let items: Vec<Value> = serde_json::from_slice(&fs::read(fixture)?)?;
                    let page = number(&options["page"], 1.0) as usize;
                    let total = items.len();
                    let items = items
                        .into_iter()
                        .skip((page - 1) * 30)
                        .take(30)
                        .filter(|item| show_nsfw || !workshop::is_explicit(item))
                        .collect::<Vec<_>>();
                    return Ok(
                        json!({"items":items,"page":page,"total":total,"hasMore":page*30<total}),
                    );
                }
                workshop::browse(&options)
            })()
            .map_err(|error: anyhow::Error| error.to_string());
            let _ = events.send(Incoming::Callback(Box::new(move |app| {
                let waiting = app.workshop_queries.remove(&key).unwrap_or_default();
                match &result {
                    Ok(value) => {
                        app.remember(array(&value["items"]));
                        let previous = &app.library.settings["workshopCache"][&key]["result"];
                        let changed = previous != value;
                        app.library.settings["workshopCache"][&key] =
                            json!({"result":value,"checked":now()});
                        let cache = app.library.settings["workshopCache"]
                            .as_object_mut()
                            .unwrap();
                        let mut keys = cache.keys().cloned().collect::<Vec<_>>();
                        keys.sort_by(|a, b| {
                            number(&cache[b]["checked"], 0.0)
                                .total_cmp(&number(&cache[a]["checked"], 0.0))
                        });
                        for key in keys.into_iter().skip(40) {
                            cache.remove(&key);
                        }
                        if let Err(error) = app.library.save() {
                            eprintln!("Could not save Workshop cache: {error}");
                        }
                        if changed {
                            app.ui.event(
                                1,
                                "workshop-updated",
                                json!({"options":options,"result":value}),
                            );
                        }
                    }
                    Err(error) => eprintln!("Workshop refresh failed: {error}"),
                }
                for request in waiting {
                    app.ui
                        .result(&request, result.clone().map_err(anyhow::Error::msg));
                }
            })));
        });
        Ok(())
    }

    pub fn workshop_item(&mut self, request: Value) -> Result<()> {
        let id = request["args"][0].as_str().unwrap_or("").to_owned();
        ensure!(valid_item(&id), "Enter the numeric Workshop item ID.");
        let events = self.events.clone();
        thread::spawn(move || {
            let result = workshop::details(&[json!(id)]);
            let _ = events.send(Incoming::Callback(Box::new(move |app| {
                if let Ok(items) = &result {
                    app.remember(items);
                }
                app.ui.result(&request, result.map(|items| json!(items)));
            })));
        });
        Ok(())
    }

    pub fn workshop_download(&mut self, request: Value) -> Result<()> {
        let id = request["args"][0].as_str().unwrap_or("").to_owned();
        ensure!(valid_item(&id), "Invalid Workshop item.");
        let requests = self.downloads.entry(id.clone()).or_default();
        requests.push(request);
        if requests.len() != 1 {
            return Ok(());
        }
        let events = self.events.clone();
        let ui = self.ui.clone();
        thread::spawn(move || {
            let result = (|| {
                let metadata = workshop::details(&[json!(id)])?;
                ensure!(
                    !metadata.is_empty(),
                    "This is not an available AnimaEngine Workshop item."
                );
                let report = |message: &str| {
                    ui.event(1, "download-progress", json!({"id":id,"message":message}))
                };
                report("Connecting to your Steam client…");
                let folder = steam::download(&id, report)?;
                Ok((metadata, folder))
            })();
            let _ = events.send(Incoming::Callback(Box::new(move |app| {
                let requests = app.downloads.remove(&id).unwrap_or_default();
                let result = result
                    .and_then(|(metadata, folder)| {
                        app.remember(&metadata);
                        app.library.downloaded(Path::new(&folder))
                    })
                    .map_err(|error| error.to_string());
                for request in requests {
                    app.ui
                        .result(&request, result.clone().map_err(anyhow::Error::msg));
                }
            })));
        });
        Ok(())
    }

    pub fn workshop_upload(&mut self, request: Value) -> Result<()> {
        ensure!(!self.publishing, "The Workshop upload form is busy.");
        let action = request["args"][0].as_str().unwrap_or("");
        match action {
            "reset" => {
                self.draft = Draft::default();
                self.ui.result(&request, Ok(Value::Null));
            }
            "agreement" | "view" => {
                let target = if action == "agreement" {
                    "agreement".to_owned()
                } else {
                    self.draft
                        .id
                        .context("No Workshop item has been published.")?
                        .to_string()
                };
                self.ui.result(
                    &request,
                    self.ui
                        .request("open-workshop-page", json!({"target":target})),
                );
            }
            "content" | "preview" => {
                self.publishing = true;
                let content = action == "content";
                let kind = if content {
                    "workshop-content"
                } else {
                    "workshop-preview"
                };
                let events = self.events.clone();
                let ui = self.ui.clone();
                thread::spawn(move || {
                    let selected = ui
                        .request("tool-file", json!({"window":1,"kind":kind}))
                        .and_then(|path| {
                            let Some(path) = path.as_str().map(PathBuf::from) else {
                                return Ok(None);
                            };
                            validate(&path, content)?;
                            Ok(Some(path))
                        });
                    let _ = events.send(Incoming::Callback(Box::new(move |app| {
                        app.publishing = false;
                        app.ui.result(
                            &request,
                            selected.map(|path| {
                                if let Some(path) = path {
                                    let name = path
                                        .file_name()
                                        .map(|name| name.to_string_lossy().into_owned());
                                    if content {
                                        app.draft.content = Some(path);
                                    } else {
                                        app.draft.preview = Some(path);
                                    }
                                    json!(name)
                                } else {
                                    Value::Null
                                }
                            }),
                        );
                    })));
                });
            }
            "publish" | "update" => {
                ensure!(!self.draft.published, "Open a new Workshop upload form.");
                let updating = action == "update";
                let input = request["args"][1].clone();
                let draft = self.draft.clone();
                let events = self.events.clone();
                self.publishing = true;
                thread::spawn(move || {
                    let result = publish(&input, &draft, updating, |id, agreement| {
                        let _ = events.send(Incoming::Callback(Box::new(move |app| {
                            app.draft.id = Some(id);
                            app.draft.agreement = agreement;
                        })));
                    });
                    let _ = events.send(Incoming::Callback(Box::new(move |app| {
                        app.publishing = false;
                        if let Ok(value) = &result {
                            app.draft.id = text(value, "id").parse().ok();
                            app.draft.published = true;
                        }
                        app.ui.result(&request, result);
                    })));
                });
            }
            _ => bail!("Unknown Workshop upload action."),
        }
        Ok(())
    }
}

fn validate(file: &Path, content: bool) -> Result<()> {
    let supported = if content {
        library::supported(file)
    } else {
        file.extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "png" | "jpg" | "jpeg" | "gif"
                )
            })
    };
    ensure!(supported, "Choose a supported file.");
    let size = fs::metadata(file)?;
    ensure!(
        size.is_file() && size.len() > 0,
        "Choose a file that is not empty."
    );
    ensure!(
        content || size.len() < 1_000_000,
        "Choose a Workshop preview image smaller than 1 MB."
    );
    Ok(())
}

fn publish(
    input: &Value,
    draft: &Draft,
    updating: bool,
    report: impl Fn(u64, bool),
) -> Result<Value> {
    let id = if updating {
        let id = text(input, "id");
        ensure!(
            valid_item(id) && id.parse::<u64>().is_ok_and(|id| id > 0),
            "Enter a valid Workshop item ID."
        );
        Some(id.to_owned())
    } else {
        draft.id.map(|id| id.to_string())
    };
    let title = text(input, "title").trim();
    let description = text(input, "description").trim();
    let visibility = &input["visibility"];
    ensure!(
        (updating || !title.is_empty()) && title.len() <= 128,
        "Use a title of up to 128 UTF-8 bytes."
    );
    ensure!(
        description.len() < 8000,
        "Use a description shorter than 8,000 UTF-8 bytes."
    );
    ensure!(
        (updating && visibility.is_null()) || visibility.as_u64().is_some_and(|value| value <= 3),
        "Choose a visibility setting."
    );
    if !updating || draft.content.is_some() {
        validate(
            draft
                .content
                .as_deref()
                .context("Choose a supported file.")?,
            true,
        )?;
    }
    if !updating || draft.preview.is_some() {
        validate(
            draft
                .preview
                .as_deref()
                .context("Choose a supported file.")?,
            false,
        )?;
    }
    ensure!(
        !updating
            || draft.content.is_some()
            || draft.preview.is_some()
            || !title.is_empty()
            || !description.is_empty()
            || !visibility.is_null(),
        "Choose at least one field or file to update."
    );
    let staging = tempfile::Builder::new()
        .prefix("dance-deck-workshop-")
        .tempdir()?;
    let mut options = json!({
        "title":(!title.is_empty()).then_some(title),
        "description":(!updating || !description.is_empty()).then_some(description),
        "visibility":visibility
    });
    if let Some(file) = &draft.content {
        let folder = staging.path().join("content");
        fs::create_dir(&folder)?;
        fs::copy(
            file,
            folder.join(file.file_name().context("Invalid filename.")?),
        )?;
        options["folder"] = json!(folder);
    }
    if let Some(file) = &draft.preview {
        let path = staging
            .path()
            .join(file.file_name().context("Invalid filename.")?);
        fs::copy(file, &path)?;
        options["preview"] = json!(path);
    }
    steam::upload(
        &options,
        id.as_deref(),
        !updating && draft.agreement,
        report,
    )
}
