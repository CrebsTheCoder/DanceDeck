use super::bridge::Incoming;
use crate::process;
use anyhow::{Context, Result, anyhow, bail};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Stdio},
    sync::{Arc, Mutex, mpsc},
    thread,
    time::Duration,
};
use wait_timeout::ChildExt;

struct Waiting {
    id: String,
    event: &'static str,
    result: mpsc::Sender<Value>,
}

struct Process {
    child: Child,
    input: ChildStdin,
    pending: Arc<Mutex<Vec<Waiting>>>,
}

pub struct Renderer {
    root: PathBuf,
    events: mpsc::Sender<Incoming>,
    current: Option<Process>,
    generation: u64,
}

impl Renderer {
    pub fn new(root: &Path, events: mpsc::Sender<Incoming>) -> Self {
        Self {
            root: root.to_owned(),
            events,
            current: None,
            generation: 0,
        }
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn start(&mut self) -> Result<bool> {
        if self
            .current
            .as_mut()
            .is_some_and(|process| matches!(process.child.try_wait(), Ok(None)))
        {
            return Ok(false);
        }
        self.current.take();
        self.generation += 1;
        let generation = self.generation;
        let executable = self.root.join("../native/DanceDeck.Renderer.exe");
        let mut child = process::command(&executable)
            .arg(self.root.join("media-bin/ffmpeg.exe"))
            .current_dir(executable.parent().unwrap())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let input = child
            .stdin
            .take()
            .context("Renderer input is unavailable.")?;
        let stdout = child
            .stdout
            .take()
            .context("Renderer output is unavailable.")?;
        let mut stderr = child
            .stderr
            .take()
            .context("Renderer error output is unavailable.")?;
        let pending = Arc::new(Mutex::new(Vec::<Waiting>::new()));
        let waiters = pending.clone();
        let events = self.events.clone();
        let (ready, waiting) = mpsc::channel();
        let errors = thread::spawn(move || {
            let mut tail = Vec::new();
            let mut block = [0; 4096];
            while let Ok(n @ 1..) = stderr.read(&mut block) {
                tail.extend_from_slice(&block[..n]);
                if tail.len() > 4096 {
                    tail.drain(..tail.len() - 4096);
                }
            }
            String::from_utf8_lossy(&tail).trim().to_owned()
        });
        thread::spawn(move || {
            let mut ready = Some(ready);
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let Ok(value) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let event = value["type"].as_str().unwrap_or("");
                if matches!(event, "fatal" | "host-ready")
                    && let Some(ready) = ready.take()
                {
                    let _ = ready.send(value.clone());
                }
                let id = value["id"].as_str().unwrap_or("");
                let mut waiters = waiters.lock().unwrap();
                if let Some(index) = waiters.iter().position(|waiter| {
                    waiter.id == id && (waiter.event == event || event == "error")
                }) {
                    let _ = waiters.remove(index).result.send(value.clone());
                }
                drop(waiters);
                let _ = events.send(Incoming::Renderer(generation, value));
            }
            waiters.lock().unwrap().clear();
            drop(ready);
            let message = errors.join().unwrap_or_default();
            let _ = events.send(Incoming::RendererExit(generation, message));
        });
        self.current = Some(Process {
            child,
            input,
            pending,
        });
        match waiting.recv_timeout(Duration::from_secs(15)) {
            Ok(value) if value["type"] == "host-ready" => Ok(true),
            result => {
                self.stop();
                let message = result
                    .ok()
                    .and_then(|value| value["message"].as_str().map(str::to_owned));
                bail!(
                    "{}",
                    message
                        .as_deref()
                        .unwrap_or("The native renderer did not start.")
                );
            }
        }
    }

    pub fn send(&mut self, command: Value) -> Result<()> {
        let process = self
            .current
            .as_mut()
            .context("The native renderer is stopped.")?;
        writeln!(process.input, "{command}")?;
        process.input.flush()?;
        Ok(())
    }

    pub fn notify(&mut self, command: Value) {
        let _ = self.send(command);
    }

    pub fn request(&mut self, command: Value, event: &'static str, seconds: u64) -> Result<Value> {
        let id = command["id"]
            .as_str()
            .context("Missing renderer ID.")?
            .to_owned();
        let pending = self
            .current
            .as_ref()
            .context("The native renderer is stopped.")?
            .pending
            .clone();
        let (result, receive) = mpsc::channel();
        pending.lock().unwrap().push(Waiting {
            id: id.clone(),
            event,
            result,
        });
        let response = self.send(command).and_then(|_| {
            receive
                .recv_timeout(Duration::from_secs(seconds))
                .map_err(|_| anyhow!("The native renderer did not respond."))
        });
        pending
            .lock()
            .unwrap()
            .retain(|waiter| waiter.id != id || waiter.event != event);
        let response = response?;
        if let Some(error) = response["error"].as_str().or_else(|| {
            (response["type"] == "error")
                .then(|| response["message"].as_str())
                .flatten()
        }) {
            bail!("{error}");
        }
        Ok(response)
    }

    pub fn stop(&mut self) {
        self.notify(json!({"op":"quit"}));
        if let Some(mut process) = self.current.take() {
            if !matches!(
                process.child.wait_timeout(Duration::from_millis(1500)),
                Ok(Some(_))
            ) {
                let _ = process.child.kill();
                let _ = process.child.wait();
            }
        }
    }
}

impl Drop for Renderer {
    fn drop(&mut self) {
        self.stop();
    }
}
