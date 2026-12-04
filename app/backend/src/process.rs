use anyhow::{Result, bail};
use std::{
    io::{BufRead, BufReader, Read},
    path::Path,
    process::{Command, ExitStatus, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

pub fn command(exe: impl AsRef<Path>) -> Command {
    let mut command = Command::new(exe.as_ref());
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command
}

pub fn checked(canceled: &AtomicBool, message: &str) -> Result<()> {
    if canceled.load(Ordering::Relaxed) {
        bail!("{message}");
    }
    Ok(())
}

pub struct Output {
    pub status: ExitStatus,
    pub stderr: String,
}

pub fn run(
    command: &mut Command,
    timeout: Duration,
    canceled: &AtomicBool,
    cancellation: &str,
    tree: bool,
    mut line: impl FnMut(&str) + Send,
) -> Result<Output> {
    checked(canceled, cancellation)?;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut stderr = child.stderr.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    thread::scope(|scope| {
        let errors = scope.spawn(move || -> Result<_> {
            let mut tail = Vec::new();
            let mut block = [0; 4096];
            loop {
                let count = stderr.read(&mut block)?;
                if count == 0 {
                    break;
                }
                tail.extend_from_slice(&block[..count]);
                if tail.len() > 4096 {
                    tail.drain(..tail.len() - 4096);
                }
            }
            Ok(String::from_utf8_lossy(&tail).trim().to_owned())
        });
        let reader = scope.spawn(move || {
            let mut buffer = Vec::new();
            while stdout
                .read_until(b'\n', &mut buffer)
                .is_ok_and(|count| count > 0)
            {
                line(String::from_utf8_lossy(&buffer).trim_end_matches(['\r', '\n']));
                buffer.clear();
            }
        });
        let start = Instant::now();
        let result = loop {
            if canceled.load(Ordering::Relaxed) || start.elapsed() >= timeout {
                if tree {
                    kill_tree(child.id());
                }
                let _ = child.kill();
                let _ = child.wait();
                break if canceled.load(Ordering::Relaxed) {
                    Err(anyhow::anyhow!("{cancellation}"))
                } else {
                    Err(anyhow::anyhow!("The media tool timed out."))
                };
            }
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) => thread::sleep(Duration::from_millis(25)),
                Err(error) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err(error.into());
                }
            }
        };
        let status = result?;
        reader
            .join()
            .map_err(|_| anyhow::anyhow!("Could not read tool progress."))?;
        let stderr = errors
            .join()
            .map_err(|_| anyhow::anyhow!("Could not read tool errors."))??;
        Ok(Output { status, stderr })
    })
}

#[cfg(windows)]
fn kill_tree(pid: u32) {
    let windows = std::env::var_os("SystemRoot")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from(r"C:\Windows"));
    let _ = command(windows.join("System32/taskkill.exe"))
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(not(windows))]
fn kill_tree(_pid: u32) {}

pub fn capture(
    command: &mut Command,
    seconds: u64,
    canceled: &AtomicBool,
    cancellation: &str,
) -> Result<String> {
    let limit = 2 * 1024 * 1024;
    let mut stdout = String::new();
    let mut too_much = false;
    let output = run(
        command,
        Duration::from_secs(seconds),
        canceled,
        cancellation,
        false,
        |line| {
            if stdout.len() + line.len() >= limit {
                too_much = true;
            } else if !too_much {
                stdout.push_str(line);
                stdout.push('\n');
            }
        },
    )?;
    if !output.status.success() {
        bail!("{}", output.stderr);
    }
    if too_much {
        bail!("The media stream metadata is too large.");
    }
    Ok(stdout)
}
