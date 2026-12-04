use crate::library;
use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::{self, Read},
    path::Path,
};

const VERSION: &str = "2.9.8";
const ARCHIVE: &str = "deno-x86_64-pc-windows-msvc.zip";
const ARCHIVE_SHA256: &str = "cba84b26e0df5ae7f74fc66b86a95b866872a86292ebd84fa1e959927edd93bf";
const EXE_SHA256: &str = "924397800533d3eb0ed0c889b20ad70e18b970d93acd8135bc043f425e528266";
const EXE_SIZE: u64 = 98_081_568;

pub fn release() -> Value {
    json!({
        "url": format!("https://github.com/denoland/deno/releases/download/v{VERSION}/{ARCHIVE}"),
        "sha256": ARCHIVE_SHA256,
        "size": 42_917_472,
        "executable": format!("deno-{VERSION}.exe"),
        "executableSize": EXE_SIZE,
    })
}

pub fn extract(archive: &Path, target: &Path) -> Result<()> {
    ensure!(
        library::hash(archive)? == ARCHIVE_SHA256,
        "The downloader runtime archive failed verification."
    );
    let mut archive = zip::ZipArchive::new(File::open(archive)?)?;
    let entry = archive.by_name("deno.exe")?;
    ensure!(
        entry.is_file() && entry.size() == EXE_SIZE,
        "The downloader runtime archive is invalid."
    );
    let mut output = File::create_new(target)?;
    let result = (|| {
        let size = io::copy(&mut entry.take(EXE_SIZE + 1), &mut output)?;
        drop(output);
        ensure!(
            size == EXE_SIZE && library::hash(target)? == EXE_SHA256,
            "The downloader runtime executable failed verification."
        );
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(target);
    }
    result
}
