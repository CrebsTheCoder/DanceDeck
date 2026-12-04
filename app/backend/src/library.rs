use regex::Regex;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io,
    path::Path,
    sync::LazyLock,
    time::{SystemTime, UNIX_EPOCH},
};

static WORKSHOP_ITEM: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\\/]3474900[\\/]([0-9]+)[\\/]").unwrap());

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
#[derive(Clone)]
pub struct Asset {
    pub id: String,
    pub original: String,
    pub file: String,
    pub key: String,
    pub legacy_ids: Vec<String>,
    pub size: u64,
    pub mtime: f64,
    pub format: String,
    pub item_id: Option<String>,
}

pub fn inspect(original: &Path) -> Option<Asset> {
    let canonical = dunce::canonicalize(original).ok()?;
    let metadata = fs::metadata(&canonical).ok()?;
    let file = canonical.to_str()?.to_owned();
    let original_name = original.to_str()?;
    let key = file.to_lowercase();
    let extension = original.extension()?.to_str()?;
    let modified = metadata.modified().ok()?;
    let mtime = milliseconds(modified);
    let mut legacy_ids = vec![digest(original_name)];
    if original_name != file {
        legacy_ids.push(digest(&file));
    }
    Some(Asset {
        id: digest(&key),
        original: original_name.to_owned(),
        file,
        key,
        legacy_ids,
        size: metadata.len(),
        mtime,
        format: extension.to_uppercase(),
        item_id: WORKSHOP_ITEM
            .captures(original_name)
            .map(|match_| match_[1].to_owned()),
    })
}

pub fn scan(folder: &Path) -> Vec<Asset> {
    let mut assets = Vec::new();
    scan_at(folder, 0, &mut assets);
    assets
}

fn scan_at(folder: &Path, depth: u32, assets: &mut Vec<Asset>) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    // Keep the UTF-8 ordering of the previous directory scan.
    entries.sort_by_cached_key(|entry| entry.file_name().to_string_lossy().into_owned());
    for entry in entries {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if kind.is_dir() && depth < 5 {
            scan_at(&path, depth + 1, assets);
        } else if kind.is_file() && supported(&path) {
            assets.extend(inspect(&path));
        }
    }
}

pub fn supported(path: &Path) -> bool {
    let extension = path.extension().and_then(|extension| extension.to_str());
    matches!(
        extension.map(str::to_ascii_lowercase).as_deref(),
        Some("gif" | "apng" | "webp" | "png" | "mp4" | "webm" | "m4v")
    )
}

pub fn hash(file: &Path) -> io::Result<String> {
    let mut hash = Sha256::new();
    io::copy(&mut File::open(file)?, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

pub fn milliseconds(modified: SystemTime) -> f64 {
    match modified.duration_since(UNIX_EPOCH) {
        Ok(time) => time.as_secs() as f64 * 1000.0 + f64::from(time.subsec_nanos()) / 1e6,
        Err(error) => -error.duration().as_secs_f64() * 1000.0,
    }
}

pub fn digest(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_legacy_ids_and_workshop_item_ids_lossless() {
        assert_eq!(
            digest("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let original = r"C:\Steam\3474900\18446744073709551615\file.gif";
        assert_eq!(
            &WORKSHOP_ITEM.captures(original).unwrap()[1],
            "18446744073709551615"
        );
    }
}
