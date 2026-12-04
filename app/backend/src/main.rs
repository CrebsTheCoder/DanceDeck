#![cfg_attr(windows, windows_subsystem = "windows")]

mod cache;
mod desktop;
mod downloader;
mod http;
mod library;
mod media;
mod process;
mod profile;
mod release;
mod stage;
mod startup;
mod steam;
mod workshop;

use anyhow::{Context, Result, bail};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    io::{self, BufRead, Write},
    sync::{Mutex, mpsc},
    thread,
};

#[derive(Deserialize)]
struct Request {
    id: u64,
    channel: String,
    args: Value,
}

fn execute(request: &Request) -> Result<Value> {
    let args = &request.args;
    let string = |index: usize| args[index].as_str().context("Expected a string argument.");
    match request.channel.as_str() {
        "profile-read" => profile::read(string(0)?.as_ref(), string(1)?.as_ref()),
        "profile-write" => {
            profile::write(string(0)?.as_ref(), &args[1])?;
            Ok(Value::Null)
        }
        "asset-inspect" => Ok(serde_json::to_value(library::inspect(string(0)?.as_ref()))?),
        "asset-scan" => Ok(serde_json::to_value(library::scan(string(0)?.as_ref()))?),
        "asset-hash" => Ok(json!(library::hash(string(0)?.as_ref()).ok())),
        "stage-restore-bounds" => stage::restore(args),
        "release-compare" => release::compare(string(0)?, &args[1]),
        "release-check" => release::check(string(0)?),
        "downloader-runtime-release" => Ok(downloader::release()),
        "downloader-runtime-extract" => {
            downloader::extract(string(0)?.as_ref(), string(1)?.as_ref())?;
            Ok(Value::Null)
        }
        "startup-get" => Ok(json!(startup::read(string(0)?.as_ref(), string(1)?)?)),
        "startup-set" => Ok(json!(startup::set(
            string(0)?.as_ref(),
            string(1)?,
            args[2].as_bool().context("Invalid startup setting.")?,
        )?)),
        "workshop-parse-page" => Ok(workshop::parse_page(string(0)?)),
        "workshop-details" => Ok(json!(workshop::details(
            args[0].as_array().context("Expected Workshop IDs.")?
        )?)),
        "workshop-browse" => workshop::browse(&args[0]),
        "cache-cancel" => {
            cache::at(string(0)?.as_ref())?.cancel_previews(args[1].as_u64().unwrap_or(0) as usize);
            Ok(Value::Null)
        }
        "cache-codec" => Ok(json!(
            cache::at(string(0)?.as_ref())?
                .webm_codec(
                    string(1)?.as_ref(),
                    &std::sync::atomic::AtomicBool::new(false)
                )
                .unwrap_or("")
        )),
        "cache-preview" | "cache-poster" | "cache-playback" => {
            let kind = match request.channel.as_str() {
                "cache-preview" => cache::JobKind::Preview,
                "cache-poster" => cache::JobKind::Poster,
                _ => cache::JobKind::Playback,
            };
            cache::at(string(0)?.as_ref())?.media(
                kind,
                string(1)?.as_ref(),
                args[2].as_f64().unwrap_or(0.0),
                args[3].as_u64().unwrap_or(4096) as usize,
                args[4].as_u64().unwrap_or(0) as usize,
                &|value| progress(request.id, json!(value)),
            )
        }
        "media-status" => media::status(string(0)?.as_ref()),
        "media-cancel" => {
            media::cancel(string(0)?.as_ref(), string(1)?);
            Ok(Value::Null)
        }
        "media-setup" | "media-update" | "media-download" | "media-background" => {
            let root = string(0)?.as_ref();
            let report = |value| progress(request.id, value);
            match request.channel.as_str() {
                "media-setup" => {
                    media::setup_model(root, string(1)?, &report)?;
                    Ok(Value::Null)
                }
                "media-update" => {
                    media::update(root, &report)?;
                    Ok(Value::Null)
                }
                "media-download" => Ok(json!(media::download(
                    root,
                    string(1)?,
                    string(2)?.as_ref(),
                    &report
                )?)),
                _ => Ok(json!(media::background(
                    root,
                    &args[1],
                    string(2)?.as_ref(),
                    &report
                )?)),
            }
        }
        "steam-download" => Ok(json!(steam::download(string(0)?, |message| {
            progress(request.id, json!({ "message": message }));
        })?)),
        "steam-upload" => steam::upload(
            &args[0],
            args[1].as_str(),
            args[2] == true,
            |id, agreement| {
                progress(
                    request.id,
                    json!({ "draftId": id.to_string(), "needsAgreement": agreement }),
                );
            },
        ),
        _ => bail!("Unknown backend action."),
    }
}

fn progress(id: u64, value: Value) {
    let _ = writeln!(
        io::stdout().lock(),
        "{}",
        json!({ "type": "progress", "id": id, "value": value })
    );
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|arg| arg == "--service") {
        return run_service();
    }
    desktop::run(&args)
}

fn run_service() -> Result<()> {
    let (send, receive) = mpsc::channel::<Request>();
    let (send_steam, receive_steam) = mpsc::channel::<Request>();
    let (send_cache, receive_cache) = mpsc::channel::<Request>();
    let (send_media, receive_media) = mpsc::channel::<Request>();
    let receive = Mutex::new(receive);
    let receive_steam = Mutex::new(receive_steam);
    let receive_cache = Mutex::new(receive_cache);
    let receive_media = Mutex::new(receive_media);
    let result = thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| serve(&receive));
            scope.spawn(|| serve(&receive_steam));
            scope.spawn(|| serve(&receive_cache));
            scope.spawn(|| serve(&receive_media));
        }
        let result = (|| {
            for line in io::stdin().lock().lines() {
                match serde_json::from_str::<Request>(&line?) {
                    Ok(request) => {
                        if matches!(request.channel.as_str(), "cache-cancel" | "media-cancel") {
                            reply(&request)?;
                            continue;
                        }
                        let queue = if request.channel.starts_with("steam-") {
                            &send_steam
                        } else if request.channel.starts_with("cache-") {
                            &send_cache
                        } else if request.channel.starts_with("media-") {
                            &send_media
                        } else {
                            &send
                        };
                        queue
                            .send(request)
                            .context("Backend request queue closed.")?;
                    }
                    Err(error) => eprintln!("Invalid backend request: {error}"),
                }
            }
            Ok(())
        })();
        steam::stop();
        media::stop();
        drop((send, send_steam, send_cache, send_media));
        result
    });
    steam::shutdown();
    result
}

fn serve(queue: &Mutex<mpsc::Receiver<Request>>) {
    loop {
        let next = queue.lock().expect("Request queue poisoned").recv();
        let Ok(request) = next else { break };
        if reply(&request).is_err() {
            break;
        }
    }
}

fn reply(request: &Request) -> io::Result<()> {
    let response = match execute(request) {
        Ok(value) => json!({"type":"result","id":request.id,"value":value}),
        Err(error) => json!({"type":"result","id":request.id,"error":error.to_string()}),
    };
    writeln!(io::stdout().lock(), "{response}")
}
