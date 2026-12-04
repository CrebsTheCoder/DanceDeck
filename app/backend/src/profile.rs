use anyhow::Result;
use serde_json::{Value, json};
use std::{
    fs,
    io::{self, Write},
    path::Path,
    thread,
    time::Duration,
};

pub fn read(current: &Path, legacy: &Path) -> Result<Value> {
    match fs::read_to_string(current).or_else(|_| fs::read_to_string(legacy)) {
        Ok(contents) => Ok(serde_json::from_str(&contents)?),
        Err(_) => Ok(json!({ "folders": [] })),
    }
}

pub fn write(target: &Path, settings: &Value) -> Result<()> {
    if let Some(directory) = target.parent() {
        fs::create_dir_all(directory)?;
    }
    let mut temporary = target.as_os_str().to_os_string();
    temporary.push(".next");
    let mut file = fs::File::create(&temporary)?;
    serde_json::to_writer_pretty(&mut file, settings)?;
    // Settings are also saved during live slider changes. Forcing a disk
    // flush on each update stalls the UI; close the completed temporary file
    // before the atomic rename and let the OS flush its write cache normally.
    file.flush()?;
    drop(file);
    for attempt in 0..3 {
        match fs::rename(&temporary, target) {
            Ok(()) => return Ok(()),
            Err(error) if retryable(&error) => {
                thread::sleep(Duration::from_millis(100 * (attempt + 1)))
            }
            Err(error) => return Err(error.into()),
        }
    }
    Ok(fs::rename(temporary, target)?)
}

fn retryable(error: &io::Error) -> bool {
    error.kind() == io::ErrorKind::PermissionDenied
        || (cfg!(windows) && matches!(error.raw_os_error(), Some(32 | 33)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_a_legacy_profile_and_replaces_existing_settings() -> Result<()> {
        let home = std::env::temp_dir().join(format!("dance-deck-profile-{}", std::process::id()));
        let current = home.join("Dance Deck").join("settings.json");
        let legacy = home.join("dance-deck").join("settings.json");
        let original = json!({ "folders": ["C:\\Dancers"], "unknownSetting": { "keep": true } });
        let updated = json!({ "folders": [], "unknownSetting": { "keep": true } });
        write(&legacy, &original)?;
        assert_eq!(read(&current, &legacy)?, original);
        write(&current, &original)?;
        write(&current, &updated)?;
        assert_eq!(read(&current, &legacy)?, updated);
        assert_eq!(read(&legacy, &current)?, original);
        fs::remove_dir_all(home)?;
        Ok(())
    }
}
