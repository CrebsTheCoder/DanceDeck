use anyhow::{Context, Result, anyhow};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{self, BufRead, Write},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};

pub enum Incoming {
    Host(Value),
    Renderer(u64, Value),
    RendererExit(u64, String),
    Callback(Box<dyn FnOnce(&mut super::Desktop) + Send>),
    Eof,
}

#[derive(Default)]
pub struct Bridge {
    next: AtomicU64,
    pending: Mutex<HashMap<u64, mpsc::Sender<Value>>>,
}

pub fn emit(message: Value) -> io::Result<()> {
    let mut output = io::stdout().lock();
    writeln!(output, "{message}")?;
    output.flush()
}

impl Bridge {
    pub fn read(self: &Arc<Self>, events: mpsc::Sender<Incoming>) {
        let bridge = self.clone();
        thread::spawn(move || {
            for line in io::stdin().lock().lines().map_while(Result::ok) {
                let Ok(message) = serde_json::from_str::<Value>(&line) else {
                    eprintln!("Invalid desktop message.");
                    continue;
                };
                if message["type"] == "reply" {
                    if let Some(id) = message["id"].as_u64()
                        && let Some(waiter) = bridge.pending.lock().unwrap().remove(&id)
                    {
                        let _ = waiter.send(message);
                    }
                } else if events.send(Incoming::Host(message)).is_err() {
                    break;
                }
            }
            bridge.pending.lock().unwrap().clear();
            let _ = events.send(Incoming::Eof);
        });
    }

    pub fn command(&self, operation: &str, data: Value) {
        let _ = emit(host(operation, data));
    }

    pub fn event(&self, window: u64, channel: &str, value: Value) {
        self.command(
            "event",
            json!({"window":window,"channel":channel,"value":value}),
        );
    }

    pub fn result(&self, request: &Value, result: Result<Value>) {
        if request["invoke"] != true {
            return;
        }
        let reply = match result {
            Ok(value) => {
                json!({"type":"result","id":request["id"],"window":request["window"],"value":value})
            }
            Err(error) => {
                json!({"type":"result","id":request["id"],"window":request["window"],"error":error.to_string()})
            }
        };
        let _ = emit(reply);
    }

    pub fn request(&self, operation: &str, data: Value) -> Result<Value> {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let mut message = host(operation, data);
        message["id"] = json!(id);
        let (send, receive) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, send);
        let result = emit(message).map_err(anyhow::Error::from).and_then(|_| {
            let timeout = if matches!(operation, "tool-file" | "folder") {
                3600
            } else {
                30
            };
            receive
                .recv_timeout(Duration::from_secs(timeout))
                .with_context(|| format!("Windows operation timed out: {operation}"))
        });
        self.pending.lock().unwrap().remove(&id);
        let response = result?;
        match response["error"].as_str() {
            Some(error) => Err(anyhow!("{error}")),
            None => Ok(response["value"].clone()),
        }
    }
}

fn host(operation: &str, data: Value) -> Value {
    let mut data = if data.is_object() { data } else { json!({}) };
    data["type"] = json!("host");
    data["op"] = json!(operation);
    data
}
