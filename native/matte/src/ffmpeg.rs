use anyhow::{Context, Result, bail};
use std::{
    io::{self, Read},
    path::Path,
    process::{Child, Command, ExitStatus, Stdio},
    thread::{self, JoinHandle},
    time::Duration,
};
use wait_timeout::ChildExt;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

pub const LOCAL: [&str; 2] = ["-protocol_whitelist", "file,pipe"];

pub fn command(exe: &Path) -> Command {
    let mut command = Command::new(exe);
    #[cfg(windows)]
    command.creation_flags(0x08000000 | 0x00004000); // No window, below-normal priority.
    command
}

pub struct Tool {
    pub child: Child,
    errors: Option<JoinHandle<Vec<u8>>>,
}

impl Tool {
    pub fn start(command: &mut Command) -> Result<Self> {
        let mut child = command.stderr(Stdio::piped()).spawn()?;
        let mut stderr = child.stderr.take().unwrap();
        let errors = thread::spawn(move || {
            let mut tail = Vec::new();
            let mut buffer = [0; 4096];
            while let Ok(n @ 1..) = stderr.read(&mut buffer) {
                tail.extend_from_slice(&buffer[..n]);
                if tail.len() > 4096 {
                    tail.drain(..tail.len() - 4096);
                }
            }
            tail
        });
        Ok(Self {
            child,
            errors: Some(errors),
        })
    }

    pub fn finish(&mut self, timeout: Option<Duration>) -> Result<()> {
        let status = match timeout {
            Some(timeout) => self
                .child
                .wait_timeout(timeout)?
                .context("FFmpeg timed out.")?,
            None => self.child.wait()?,
        };
        self.status(status)
    }

    fn status(&mut self, status: ExitStatus) -> Result<()> {
        let output = self
            .errors
            .take()
            .and_then(|reader| reader.join().ok())
            .unwrap_or_default();
        if !status.success() {
            let error = String::from_utf8_lossy(&output);
            let error = error.trim();
            if !error.is_empty() {
                bail!("{error}");
            }
            bail!("FFmpeg stopped unexpectedly.");
        }
        Ok(())
    }
}

impl Drop for Tool {
    fn drop(&mut self) {
        if self.errors.is_some() {
            let _ = self.child.kill();
            let _ = self.child.wait();
            if let Some(reader) = self.errors.take() {
                let _ = reader.join();
            }
        }
    }
}

pub fn frame(input: &mut impl Read, buffer: &mut [u8]) -> Result<bool> {
    let count = loop {
        match input.read(buffer) {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            result => break result?,
        }
    };
    if count == 0 {
        return Ok(false);
    }
    input
        .read_exact(&mut buffer[count..])
        .context("FFmpeg returned an incomplete video frame.")?;
    Ok(true)
}
