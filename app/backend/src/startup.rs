use anyhow::{Context, Result, bail};
use regex::Regex;
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    sync::LazyLock,
    time::Duration,
};
use wait_timeout::ChildExt;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

static RUN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"REG_SZ[^\S\r\n]+([^\r\n]+)").unwrap());
static APPROVED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)REG_BINARY\s+([0-9a-f]{2})").unwrap());
const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const APPROVED_KEY: &str =
    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const NAME: &str = "Dance Deck";

fn system32() -> PathBuf {
    std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
        .join("System32")
}

fn run(command: &mut Command) -> Result<Output> {
    #[cfg(windows)]
    command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    if child.wait_timeout(Duration::from_secs(15))?.is_none() {
        let _ = child.kill();
        let _ = child.wait();
        bail!("Windows startup operation timed out.");
    }
    Ok(child.wait_with_output()?)
}

fn task(mode: &str, script: &Path, executable: &str) -> Result<Output> {
    let output = run(
        Command::new(system32().join("WindowsPowerShell/v1.0/powershell.exe"))
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
            ])
            .arg(script)
            .args(["-Mode", mode, "-Executable", executable, "-Name", NAME]),
    )?;
    if !output.status.success() {
        bail!("Windows could not read or update the sign-in task.");
    }
    Ok(output)
}

fn query(key: &str) -> Result<String> {
    let output = run(Command::new(system32().join("reg.exe")).args(["query", key, "/v", NAME]))?;
    match output.status.code() {
        Some(0) => Ok(String::from_utf8_lossy(&output.stdout).into_owned()),
        Some(1) => Ok(String::new()),
        _ => bail!("Windows startup settings could not be read."),
    }
}

pub fn read(script: &Path, executable: &str) -> Result<bool> {
    let output = task("Read", script, executable)?;
    let task: Value =
        serde_json::from_slice(&output.stdout).context("Invalid Windows startup status.")?;
    if task["exists"] == true {
        return Ok(task["enabled"] == true);
    }
    let run = query(RUN_KEY)?;
    let command = RUN
        .captures(&run)
        .and_then(|value| value.get(1))
        .map_or("", |value| value.as_str().trim());
    if !command
        .to_lowercase()
        .starts_with(&format!("\"{}\"", executable.to_lowercase()))
        || !command.contains("--startup")
    {
        return Ok(false);
    }
    let approved = query(APPROVED_KEY)?;
    let disabled = APPROVED
        .captures(&approved)
        .is_some_and(|value| matches!(&value[1], "03" | "07"));
    Ok(!disabled)
}

pub fn set(script: &Path, executable: &str, enabled: bool) -> Result<bool> {
    task(
        if enabled { "Enable" } else { "Disable" },
        script,
        executable,
    )
    .context("Windows could not update the sign-in task. Please try again.")?;
    let actual = read(script, executable)?;
    if actual != enabled {
        bail!("Windows did not apply the startup change. Please try again.");
    }
    Ok(actual)
}
