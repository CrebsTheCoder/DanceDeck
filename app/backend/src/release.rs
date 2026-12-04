use anyhow::{Context, Result, bail};
use regex::Regex;
use serde_json::{Value, json};
use std::{cmp::Ordering, sync::LazyLock};

static VERSION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^v?([0-9]+)\.([0-9]+)\.([0-9]+)(-[-a-z0-9_.]+)?(?:\+[-a-z0-9_.]+)?$").unwrap()
});

pub fn check(current_version: &str) -> Result<Value> {
    let response = crate::http::agent(10)
        .get("https://api.github.com/repos/CrebsTheCoder/DanceDeck/releases/latest")
        .header("Accept", "application/vnd.github+json")
        .call();
    let mut response = match response {
        Err(ureq::Error::StatusCode(404)) => bail!("GitHub did not return a published release."),
        Err(ureq::Error::StatusCode(status)) => bail!("GitHub returned HTTP {status}."),
        result => result?,
    };
    compare(current_version, &response.body_mut().read_json()?)
}

fn parse(tag: &str) -> Result<([&str; 3], bool)> {
    let matched = VERSION
        .captures(tag.trim())
        .context("The release version could not be read.")?;
    let part = |index| matched.get(index).unwrap().as_str().trim_start_matches('0');
    Ok(([part(1), part(2), part(3)], matched.get(4).is_some()))
}

pub fn compare(current_version: &str, release: &Value) -> Result<Value> {
    let tag = release["tag_name"]
        .as_str()
        .context("The release version could not be read.")?;
    let (latest, latest_prerelease) = parse(tag)?;
    let (current, current_prerelease) = parse(current_version)?;
    if latest_prerelease || release["prerelease"] == true || release["draft"] == true {
        bail!("GitHub did not return a stable release.");
    }
    let order = latest
        .iter()
        .zip(current)
        .map(|(latest, current)| {
            latest
                .len()
                .cmp(&current.len())
                .then_with(|| latest.cmp(&current))
        })
        .find(|order| *order != Ordering::Equal)
        .unwrap_or(Ordering::Equal);
    let available = order == Ordering::Greater || order == Ordering::Equal && current_prerelease;
    Ok(json!({ "currentVersion": current_version, "tag": tag, "available": available }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_numbers_prereleases_and_large_components() -> Result<()> {
        assert_eq!(
            compare("1.9.0", &json!({"tag_name":"v1.10.0"}))?["available"],
            true
        );
        assert_eq!(
            compare("1.10.0", &json!({"tag_name":"1.9.0"}))?["available"],
            false
        );
        assert_eq!(
            compare("1.10.0-rc.1", &json!({"tag_name":"v1.10.0"}))?["available"],
            true
        );
        assert_eq!(
            compare(
                "1.999999999999999999999.0",
                &json!({"tag_name":"1.1000000000000000000000.0"})
            )?["available"],
            true
        );
        assert!(compare("1.2.0", &json!({"tag_name":"latest"})).is_err());
        assert!(compare("1.2.0", &json!({"tag_name":"v1.3.0", "prerelease":true})).is_err());
        Ok(())
    }
}
