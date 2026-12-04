use crate::{
    library::{self, Asset},
    profile,
};
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};
use url::Url;

pub struct Library {
    path: PathBuf,
    pub settings: Value,
    pub assets: HashMap<String, Asset>,
    pub metadata: HashMap<String, Value>,
    dirty: bool,
}

pub fn text<'a>(value: &'a Value, name: &str) -> &'a str {
    value[name].as_str().unwrap_or("")
}

pub fn array(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

pub fn add(values: &mut Value, value: Value) {
    if let Some(values) = values.as_array_mut()
        && !values.contains(&value)
    {
        values.push(value);
    }
}

pub fn file_url(path: &Path) -> Result<String> {
    Url::from_file_path(path)
        .map(Into::into)
        .map_err(|_| anyhow::anyhow!("Invalid file path."))
}

impl Library {
    pub fn load(path: PathBuf, legacy: &Path, test_only: bool) -> Result<Self> {
        let mut settings = profile::read(&path, legacy)?;
        if !settings.is_object() {
            settings = json!({});
        }
        for name in ["folders", "stage", "hiddenAssets", "deletedContents"] {
            if !settings[name].is_array() {
                settings[name] = json!([]);
            }
        }
        for name in [
            "animations",
            "workshopCache",
            "labels",
            "deletedPaths",
            "fingerprints",
        ] {
            if !settings[name].is_object() {
                settings[name] = json!({});
            }
        }
        let mut dirty = false;
        if settings["autoCurveMigration"] != true {
            let mut beat = super::audio::settings(&settings["beatMotion"]);
            beat["curve"] = json!("auto");
            settings["beatMotion"] = beat;
            settings["autoCurveMigration"] = json!(true);
            dirty = true;
        }
        if settings["originalTimingMigration"] != true {
            for animation in settings["animations"].as_object_mut().unwrap().values_mut() {
                if animation["fps"] == 45 {
                    animation["fps"] = json!(0);
                }
            }
            settings["originalTimingMigration"] = json!(true);
            dirty = true;
        }
        if !test_only && cfg!(windows) {
            add(
                &mut settings["folders"],
                json!(r"C:\Program Files (x86)\Steam\steamapps\workshop\content\3474900"),
            );
        }
        let library = Self {
            path,
            settings,
            assets: HashMap::new(),
            metadata: HashMap::new(),
            dirty,
        };
        if dirty {
            library.save()?;
        }
        Ok(library)
    }

    pub fn save(&self) -> Result<()> {
        profile::write(&self.path, &self.settings)
    }

    pub fn preview_root(&self) -> PathBuf {
        self.path.parent().unwrap().join("media-cache-v1")
    }

    fn imports(&self) -> [PathBuf; 2] {
        ["Imported Media", "Imported GIFs"].map(|name| self.path.parent().unwrap().join(name))
    }

    pub fn imported(&self, asset: &Asset) -> bool {
        self.imports()
            .iter()
            .any(|dir| Path::new(&asset.key).starts_with(dir.to_string_lossy().to_lowercase()))
    }

    pub fn hash(&mut self, asset: &Asset) -> Option<String> {
        let record = &self.settings["fingerprints"][&asset.key];
        if record["size"] == asset.size && record["mtime"].as_f64() == Some(asset.mtime) {
            return record["hash"].as_str().map(ToOwned::to_owned);
        }
        let hash = library::hash(Path::new(&asset.file)).ok()?;
        self.settings["fingerprints"][&asset.key] =
            json!({"size":asset.size,"mtime":asset.mtime,"hash":hash});
        self.dirty = true;
        Some(hash)
    }

    pub fn removed(&mut self, asset: &Asset) -> bool {
        let settings = &self.settings;
        if settings["deletedPaths"][&asset.key] == true
            || array(&settings["hiddenAssets"])
                .iter()
                .any(|id| id == &asset.id)
        {
            return true;
        }
        !array(&settings["deletedContents"]).is_empty()
            && !self.imported(asset)
            && self.hash(asset).is_some_and(|hash| {
                array(&self.settings["deletedContents"])
                    .iter()
                    .any(|value| value == &hash)
            })
    }

    pub fn asset(&mut self, id: &str) -> Option<Asset> {
        self.assets
            .get(id)
            .cloned()
            .filter(|asset| !self.removed(asset))
    }

    pub fn name(&self, asset: &Asset) -> String {
        self.settings["labels"][&asset.id]
            .as_str()
            .filter(|name| !name.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| {
                Path::new(&asset.file)
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned()
            })
    }

    pub fn prefs(&self, id: &str) -> Value {
        let mut preferences = json!({"size":260,"fps":0,"opacity":1,"flipX":false,"flipY":false});
        if let Some(data) = self.settings["animations"][id].as_object() {
            preferences.as_object_mut().unwrap().extend(data.clone());
        }
        preferences
    }

    pub fn index(&mut self, asset: Asset) -> Option<Asset> {
        for legacy in &asset.legacy_ids {
            if legacy != &asset.id {
                if self.settings["animations"][&asset.id].is_null()
                    && self.settings["animations"][legacy].is_object()
                {
                    self.settings["animations"][&asset.id] =
                        self.settings["animations"][legacy].clone();
                    self.dirty = true;
                }
                for record in self.settings["stage"].as_array_mut().unwrap() {
                    if record["id"] == *legacy {
                        record["id"] = json!(asset.id);
                        self.dirty = true;
                    }
                }
            }
            if array(&self.settings["hiddenAssets"])
                .iter()
                .any(|value| value == legacy)
            {
                self.settings["deletedPaths"][&asset.key] = json!(true);
                self.dirty = true;
                if let Some(hash) = self.hash(&asset) {
                    add(&mut self.settings["deletedContents"], json!(hash));
                }
            }
        }
        let available = !self.removed(&asset);
        self.assets.insert(asset.id.clone(), asset.clone());
        available.then_some(asset)
    }

    pub fn list(&mut self) -> Result<Value> {
        let folders = array(&self.settings["folders"])
            .iter()
            .filter_map(Value::as_str)
            .map(PathBuf::from)
            .chain(self.imports())
            .collect::<Vec<_>>();
        let mut seen = HashSet::new();
        let mut items = Vec::new();
        for folder in folders {
            for asset in library::scan(&folder) {
                let Some(asset) = self.index(asset) else {
                    continue;
                };
                if !seen.insert(asset.id.clone()) {
                    continue;
                }
                let subscribers = asset
                    .item_id
                    .as_ref()
                    .and_then(|id| self.metadata.get(id))
                    .and_then(|value| value["subscribers"].as_f64());
                items.push(json!({
                    "id":asset.id,"name":self.name(&asset),"format":asset.format,"url":file_url(Path::new(&asset.original))?,
                    "fps":self.prefs(&asset.id)["fps"],"itemId":asset.item_id,"subscribers":subscribers,
                    "source":if asset.item_id.is_some() {"STEAM WORKSHOP"} else {"YOUR FILES"}
                }));
            }
        }
        if self.dirty {
            self.save()?;
            self.dirty = false;
        }
        Ok(json!(items))
    }

    pub fn import(&self, files: &Value) -> Result<Value> {
        let [folder, _] = self.imports();
        fs::create_dir_all(&folder)?;
        let files = array(files);
        let mut count = 0;
        for file in files.iter().filter_map(Value::as_str).map(Path::new) {
            if !file.is_absolute() || !library::supported(file) || !file.is_file() {
                continue;
            }
            let result = (|| -> Result<()> {
                let directory = tempfile::Builder::new()
                    .prefix("media-")
                    .tempdir_in(&folder)?;
                let pending = directory.path().join("import.part");
                fs::copy(file, &pending)?;
                fs::rename(
                    pending,
                    directory
                        .path()
                        .join(file.file_name().context("Invalid filename.")?),
                )?;
                let _ = directory.keep();
                Ok(())
            })();
            if result.is_ok() {
                count += 1;
            }
        }
        Ok(json!({"imported":count,"skipped":files.len()-count}))
    }

    pub fn downloaded(&mut self, folder: &Path) -> Result<Value> {
        if let Some(parent) = folder.parent() {
            add(&mut self.settings["folders"], json!(parent));
        }
        let files = library::scan(folder);
        let mut ids = HashSet::new();
        let mut hashes = HashSet::new();
        let mut extensions = Vec::new();
        for file in &files {
            self.index(file.clone());
            ids.insert(file.id.clone());
            ids.insert(library::digest(&file.file));
            ids.extend(file.legacy_ids.iter().cloned());
            self.settings["deletedPaths"]
                .as_object_mut()
                .unwrap()
                .remove(&file.key);
            if let Some(hash) = self.hash(file) {
                hashes.insert(hash);
            }
            if !extensions.contains(&file.format) {
                extensions.push(file.format.clone());
            }
        }
        self.settings["hiddenAssets"]
            .as_array_mut()
            .unwrap()
            .retain(|value| value.as_str().is_none_or(|id| !ids.contains(id)));
        self.settings["deletedContents"]
            .as_array_mut()
            .unwrap()
            .retain(|value| value.as_str().is_none_or(|hash| !hashes.contains(hash)));
        self.save()?;
        Ok(json!({"count":files.len(),"formats":extensions}))
    }
}
